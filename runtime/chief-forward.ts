import { createHash } from 'node:crypto'
import { z } from 'zod'
import { chiefChat } from './command-center.ts'
import { commandCenterPack } from './command-center-id.ts'
import { trackConversationWork } from './conversation-work.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'

const sourceRef = z.strictObject({ pack: z.literal(commandCenterPack), thread: z.uuid(), event: z.uuid() })
const sendRef = sourceRef.extend({
  key: z.uuid(), revision: z.string().regex(/^[a-f0-9]{64}$/),
  destinationPack: z.uuid(), member: z.uuid(), destinationThread: z.uuid(),
  instruction: z.string().max(16000).transform(text => text.trim()),
})
const digest = (fields: unknown) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')

function selectedReply(center: Pack | undefined, ref: z.infer<typeof sourceRef>) {
  const chief = chiefChat(center)
  if (!center || !chief || chief.thread !== ref.thread) throw Error('Open Chief’s personal chat and select a reply.')
  const row = center.rows(`select json_extract(e.body,'$.text') text from events e
    where e.id=? and e.thread=? and e.author=? and e.kind='text' and json_type(e.body,'$.text')='text'
    and not exists(select 1 from hidden_messages where event=e.id)
    and not exists(select 1 from expired_source_tasks where task=e.task)
    and not exists(select 1 from expired_context where context=json_extract(e.body,'$.segment'))
    and not exists(select 1 from issue_build_chat where task=e.task)
    and not exists(select 1 from issue_build_tasks where task=e.task)
    and json_extract(e.body,'$.draft') is null and json_extract(e.body,'$.heldReceipt') is null
    and json_extract(e.body,'$.pair') is null and json_extract(e.body,'$.chiefConnector') is null
    and not exists(select 1 from tasks t join tasks origin on origin.root=t.root
      join events o on o.task=origin.id and o.thread=e.thread and o.author='owner'
      where t.id=coalesce((select lead from chief_review_turns where task=e.task),e.task)
        and json_extract(o.body,'$.chiefConnector') is not null)`, ref.event, ref.thread, chief.member)[0]
  const text = row?.text as string | undefined
  if (!text?.trim()) throw Error('This Chief reply is no longer available to forward.')
  if (scrub(text) !== text) throw Error('This reply may contain credentials and cannot be forwarded.')
  const quote = { pack: ref.pack, thread: ref.thread, event: ref.event, sender: 'Chief', text }
  return { center, quote, revision: digest(quote) }
}

// Same personal-chat boundary as Chief staff assignments; omit internal roster
// entries and connected conversations. Use this query for both preview and send.
function recipients(pack: Pack) {
  return pack.rows(`select h.id thread,a.id member,a.name from app_threads h
    join roster_agents a on a.id=h.owner where h.peer is null
    and not exists(select 1 from groups where id=h.id) order by a.name collate nocase,a.id,h.id`) as
      { thread: string; member: string; name: string }[]
}

function projectOptions(projects: Pack[]) {
  return projects.map(pack => ({
    id: pack.id, name: pack.one('select name from pack').name as string, recipients: recipients(pack),
  })).sort((a,b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

export function chiefForwardOptions(center: Pack | undefined, projects: Pack[], input: unknown) {
  const { quote, revision } = selectedReply(center, sourceRef.parse(input))
  return { quote, revision, packs: projectOptions(projects) }
}

export function chiefForwardReply(chief: Pack | undefined, projects: Pack[], input: unknown) {
  const ref = sendRef.parse(input)
  const { center, quote, revision } = selectedReply(chief, ref)
  if (revision !== ref.revision) throw Error('The Chief reply changed. Close this panel and select it again.')
  if (scrub(ref.instruction) !== ref.instruction) throw Error('Remove credentials from the instruction before forwarding.')
  const pack = projects.find(candidate => candidate.id === ref.destinationPack)
  const { key, member, destinationThread: thread } = ref
  const binding = digest(ref)
  const targetAvailable = (target: Pack) => recipients(target).some(row => row.member === member && row.thread === thread)
  // Check the durable binding even when eligibility has changed. Only a key that
  // never reached reservation may be offered a fresh selection.
  const accepted = center.tx(() => {
    const prior = center.rows('select binding from chief_forwards where id=?', key)[0]
    if (prior && prior.binding !== binding)
      throw Error('This forward attempt is bound to a different reply, destination, or instruction.')
    if (!pack || !targetAvailable(pack)) {
      if (prior) throw Error('The selected agent or personal chat is no longer available in this Pack. The previous attempt may have been delivered.')
      return false
    }
    if (!prior) center.run('insert into chief_forwards values(?,?)', key, binding)
    return true
  })
  if (!accepted || !pack) return { status: 'target-unavailable-unreserved' as const, packs: projectOptions(projects) }
  return pack.tx(() => {
    if (!targetAvailable(pack)) throw Error('The selected agent or personal chat is no longer available in this Pack.')
    const prior = pack.rows(`select e.thread,e.task,t.owner,t.root,json_extract(e.body,'$.chiefForward') binding
      from events e left join tasks t on t.id=e.task where e.id=? and e.author='owner' and e.kind='text'`,key)[0]
    if (prior) {
      if (prior.binding !== binding || prior.thread !== thread || prior.owner !== member || prior.root !== key)
        throw Error('This forward attempt conflicts with an existing destination message.')
      return { pack: pack.id, thread, event: key, task: prior.task as string }
    }
    const text = ref.instruction || 'Please review this reply I forwarded from Chief.'
    // New bounded owner turn. Keep the quote as data; do not inherit Chief’s
    // context, go through chat intent parsing, or grant connector/desktop access.
    pack.run('insert into roots(id,objective) values(?,?)', key, text)
    const task = pack.task(key, member, thread, text)
    const event = pack.event(thread, task, 'owner', 'text', { text, quote, chiefForward: binding }, key)
    trackConversationWork(pack, thread, task, text, event)
    return { pack: pack.id, thread, event, task }
  })
}
