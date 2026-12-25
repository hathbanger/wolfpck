import { packAlphaContacts } from './command-center-home.ts'
import type { Pack } from './store.ts'
import { saveTeammateProfile } from './teammate-profile.ts'
import { KitError, type Principal } from './toolkit/contracts.ts'

type Added = { member: string; name: string; thread: string; skill: string }

const word = "[\\p{L}\\p{N}][\\p{L}\\p{N}'’-]*"
const properName = /^\p{Lu}[\p{L}\p{N}'’-]*(?: \p{Lu}[\p{L}\p{N}'’-]*){0,2}$/u
const singleName = new RegExp(`^${word}$`, 'u')
const addRequest =
  /^(?:(?:please|(?:can|could|would|will) you(?: please)?|go ahead and)\s+)?(?:add|hire|recruit|create)\s+(.+)$/iu
const describedMember =
  /^(?:(?:a|an|one)\s+)?(?:new\s+)?(?:agent|(?:pack |team )?member|teammate|wolf|specialist)\s+(?:named|called)\s+(.+)$/iu
// Conditions and second thoughts leave the decision with the owner.
const unsettled =
  /\b(?:don['’]?t|do not|never ?mind|not (?:yet|now)|wait|hold (?:off|on)|cancel|stop|instead|if|unless|until|after|once|when|later|before)\b/iu

function namedMember(sentence: string, alpha: string, pack: string): string | undefined {
  let request = sentence.replace(/[.!?]+$/u, '').trim()
  request = request.replace(/^(?:hey|hi|ok|okay|yes)[,\s]+/iu, '')
  const address = request.match(/^@?(.+?)[,:]?\s+(?=(?:please|can|could|would|will|go|add|hire|recruit|create)\b)/iu)
  if (address && address[1].toLowerCase() === alpha.toLowerCase()) request = request.slice(address[0].length)
  const wanted = request.match(addRequest)?.[1].replace(/,?\s+(?:please|thanks|thank you)$/iu, '')
  if (!wanted) return
  const [, subject, destination] = wanted.match(/^(.+?)\s+(?:to|into|in)\s+(.+)$/iu) ?? [, wanted]
  if (destination) {
    const place = destination.replace(/^(?:this|the|our|my)\s+/iu, '').toLowerCase()
    const here = pack.toLowerCase()
    if (!['pack', 'team', here, `${here} pack`].includes(place)) return
  }
  const described = subject!.match(describedMember)?.[1]
  const name = described ?? subject!
  return properName.test(name) || (described && singleName.test(name)) ? name : undefined
}

/** The one new member an owner message directly asks for. Anything ambiguous names nobody. */
export function requestedMember(text: string, alpha: string, pack: string): string | undefined {
  if (/["“”`]|^\s*>/mu.test(text) || unsettled.test(text)) return
  const [opening, ...rest] = text.trim().split(/(?<=[.!?])\s+|\n+/u)
  if (rest.some((sentence) => namedMember(sentence, alpha, pack))) return
  return namedMember(opening, alpha, pack)
}

/**
 * Add the member the owner asked for in the Alpha's personal chat.
 * Returns undefined when this turn has no such request, so the capacity check still decides.
 */
export function ownerNamedHire(p: Pack, c: Principal, input: { skill: string; name: string; role: string }) {
  return p.tx(() => {
    c.guard()
    const alpha = packAlphaContacts(p).alpha
    if (!c.packCapacityAlpha || !c.ownerPeople || alpha?.member !== c.member || alpha.thread !== c.session) return
    if (c.consultationScope && c.consultationScope.kind !== 'eligible') return
    // Only the newest owner message on this task counts, so a correction replaces the request.
    const message = p.rows(
      `select e.id,json_extract(e.body,'$.text') text,json_extract(e.body,'$.peopleOwner') direct
        from events e join segments s on s.task=e.task and s.thread=e.thread join tasks t on t.id=s.task
        where s.id=? and e.thread=? and t.owner=? and t.parent is null and e.author='owner' and e.kind='text'
          and not exists(select 1 from hidden_messages x where x.event=e.id)
        order by e.rowid desc limit 1`,
      c.run,
      c.session,
      c.member,
    )[0]
    if (message?.direct !== 1) return
    const name = requestedMember(String(message.text ?? ''), alpha.name, String(p.one('select name from pack').name))
    if (!name) return
    if (name.toLowerCase() !== input.name.toLowerCase())
      throw new KitError('denied', `The owner asked for ${name}. Add only that member for this request.`, 'context')
    const key = 'owner-hire:' + message.id
    const prior = p.rows('select result from commands where id=?', key)[0]
    if (prior) {
      const saved = JSON.parse(prior.result) as Added
      if (!p.rows('select 1 from active_agents where id=?', saved.member).length)
        throw new KitError('conflict', 'This request already added a member who has since been archived.')
      return { ...saved, reused: true }
    }
    const existing = p.rows('select id from active_agents where name=? collate nocase', name)[0]
    if (existing) {
      const earlier = p.rows(
        "select result from commands where id like 'owner-hire:%' and json_extract(result,'$.member')=?",
        existing.id,
      )[0]
      if (!earlier) throw new KitError('conflict', `${name} is already in the Pack. Use the existing member.`)
      return { ...(JSON.parse(earlier.result) as Added), reused: true }
    }
    const binding = JSON.parse(p.one('select binding from roster_agents where id=?', c.member).binding)
    // Pin an implicit lone Alpha before adding the second member.
    p.run('insert or ignore into pack_alpha(member,singleton) values(?,1)', c.member)
    const thread = p.agent(name, input.role, [...name][0].toUpperCase(), binding)
    const member = String(p.one('select owner from threads where id=?', thread).owner)
    p.run(
      'insert or ignore into kit_denials(member,resource) select ?,resource from kit_denials where member=?',
      member,
      c.member,
    )
    saveTeammateProfile(p, member, input.skill, input.role)
    const saved: Added = { member, name, thread, skill: input.skill }
    p.run('insert into commands values(?,?)', key, JSON.stringify(saved))
    return { ...saved, reused: false }
  })
}

/** Tell the Alpha which owner message works, so an unmatched wording never ends in a wait for a shortage. */
export function withOwnerHireHint<T>(p: Pack, c: Principal, name: string, hire: () => T): T {
  try {
    return hire()
  } catch (error) {
    const alpha = packAlphaContacts(p).alpha
    if (!(error instanceof KitError) || error.outcome !== 'denied' || !c.ownerPeople || alpha?.member !== c.member)
      throw error
    const ask = `Add ${name}`
    if (requestedMember(ask, alpha.name, String(p.one('select name from pack').name)) !== name) throw error
    throw new KitError(
      'denied',
      `${error.message} If the owner wants this member, ask them to send exactly “${ask}” in this chat; no shortage is needed. Do not set up a watch or report a blocker, because scheduled checks cannot add members.`,
      error.reason,
    )
  }
}
