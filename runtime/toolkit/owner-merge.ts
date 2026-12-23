import { requestedReadOnlyScope } from '../read-only.ts'
import type { Pack } from '../store.ts'
import { telegramTaskScope } from '../telegram-owner.ts'
import type { Row } from './contracts.ts'
import { githubItemLink } from './evidence-url.ts'

// An owner who asks for work to land has approved the merge. This reads that from the
// owner's own words and follows every handoff back to them. No card or set phrase.
type Ref = { repo?: string; number: number }
type Scope = { open: boolean; refs: Ref[]; held: Ref[]; base?: string; head?: string }
export type OwnerMerge = { event: string; lead: Row; scope: Scope }

const landing =
  /(?:^|[,;:]\s*|\b(?:and|then|please|also|now|just|ahead and)\s+)(?:review and |go ahead and )?(?:merge|land|ship)\b(?! (?:conflicts?|commits?|requests?|queues?|state|status|order)\b)/i
const asked =
  /\b(?:ask|have|get|tell|want|need|like|authori[sz]e|let|(?:can|could|will|would) you)\b[^.!?\n]{0,60}?\b(?:merge|land|ship)\b(?! (?:conflicts?|commits?|requests?|queues?|state|status|order)\b)/i
const outcome =
  /\b(?:push (?:this|it|these|them|that|(?:pr )?#\d+(?:(?:,| and|, and) #\d+)*|the [\w -]{1,40}?) (?:along|through|forward|over the line)|get (?:this|it|these|them|that|(?:pr )?#\d+(?:(?:,| and|, and) #\d+)*|the [\w -]{1,40}?) (?:in|merged|landed|shipped|over the line)|take (?:this|it|these|them) home)(?=\s*(?:$|[.!?,:;]|(?:please|now|today|asap|for me|to main|and|once|when|after|if)\b))/i
const undecided =
  /\b(?:safe|ready|whether|able|how|should (?:i|we|it|they)|if (?:i|we) (?:can|should))\b[^.!?\n]{0,30}\b(?:merge|land|ship)\b/i
const polite = /^(?:please |hey |ok(?:ay)? |\w+, )?(?:can|could|will|would) you\b/i
const refusal =
  /\b(?:do not|don['’]?t|never|not|hold(?: off)?|stop|no|without|cancel)\b[^.!?\n,;]{0,60}\b(?:merg\w*|land\w*|ship\w*)\b/i
const machineGate = /\b(?:until|unless|before)\b[^.!?\n]*\b(?:ci|checks?|tests?|reviews?|green|pass(?:es|ed)?)\b/i
const ownerGate =
  /\b(?:after|until|unless|once|when|if|before) (?:i|we)(?:['’]ve| have)? (?:approve|confirm|say|check|review|look|sign|ok)|\b(?:ask|tell|ping|message|show) (?:me|us)\b[^.!?\n]*\b(?:before|first)\b|\b(?:check|confirm|clear (?:it|this)) with (?:me|us)\b|\brun (?:it|this|them) (?:by|past) (?:me|us)\b|\bmy (?:ok(?:ay)?|approval|go[- ]?ahead|sign[- ]?off|say[- ]so|confirmation)\b|\blet me (?:merge|land|ship)\b|\bnot yet\b/i
const otherAction = /\b(?:deploy|releas|publish|delet|announc)\w*/i
const mergeVerb = /\b(?:merg|land|ship)\w*/i
// An approval that waits on a person or a date is not one Wolfpack can check, so the owner still decides.
const condition = /\b(?:after|once|when|until|unless|if|as soon as)\s+([^,;]*)/gi
const checkedSubject =
  /^(?:#\d|(?:ci|it|its|it['’]s|the|all|every\w*|checks?|tests?|you|your|you['’](?:re|ve)|they|they['’]re|these|those|both|each|required|reviews?|green|ready|needed|possible|necessary|that|this|there|appropriate|hosted|exact|github)\b)/i
const checkedOutcome =
  /^#\d|\b(?:ci|checks?|tests?|green|pass\w*|reviews?|reviewed|reviewing|ready|mergeable|clean|good|fine|safe|resolved|fixed|done|clear|needed|necessary|possible|appropriate)\b/i
const person = /\b(?:i|we|me|us|says?|signs?|signed|tells?|approv\w*|confirm\w*|back|team|someone|somebody)\b/i
const waits =
  /\b(?:wait(?:s|ing)? (?:for|on|until)\b(?![^.!?\n]*\b(?:ci|checks?|tests?|green|reviews?)\b)|myself\b|tomorrow\b|tonight\b|later\b|next week\b|(?:on|until|after) (?:mon|tues|wednes|thurs|fri|satur|sun)day\b)/i
const codeWork =
  /\b(?:prs?|pull requests?|branch(?:es)?|refactor\w*|fix(?:es)?|patch(?:es)?|stack|commits?|code|bugs?|issues?|ci|(?:in)?to (?:main|master|staging|dev)|merge (?:(?:it|them|these|those) all|everything))\b/i
const pasted =
  /\b(?:from|says?|said|wrote|writes|messages?|e-?mails?|comments?|issue|ticket|body|notes?|post|text|transcript|logs?|thread|reply|replies|description)\b[^.!?\n:]{0,60}:(?=\s)/i

const quoted = '\u0001'
const quotes = /```[\s\S]*?```|“[^”]*”|"(?:\\.|[^"\\])*"|^\s*>.*$/gm
function unquoted(text: string) {
  return text.replace(quotes, ' ')
}

// Whatever follows “this message from Sam:” is Sam's, so it can hold a merge but never ask for one.
// Quotation marks show where Sam's words end, so the writer's own words after them still count.
function ownWords(text: string) {
  const words = text.replaceAll(quoted, ' ').replace(quotes, quoted)
  for (const at of words.matchAll(new RegExp(pasted, 'gi'))) {
    const end = at.index + at[0].length
    if (!words.slice(end).trimStart().startsWith(quoted)) return words.slice(0, end).replaceAll(quoted, ' ')
  }
  return words.replaceAll(quoted, ' ')
}

function clauses(text: string) {
  return unquoted(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((clause) => clause.replace(/^[\s*#\-\d.)]*(?=[A-Za-z])/, '').trim())
    .filter(Boolean)
}

function refsIn(text: string): Ref[] {
  const links = [...text.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/gi)].flatMap(([url]) => {
    const link = githubItemLink(url)
    return link?.kind === 'PR' ? [{ repo: link.repo, number: link.number }] : []
  })
  const numbers = [...text.matchAll(/(?<![\w/])#([1-9]\d{0,8})\b/g)].map(([, number]) => ({ number: Number(number) }))
  return [...links, ...numbers]
}

const same = (a: Ref, b: Ref) => a.number === b.number && (!a.repo || !b.repo || a.repo === b.repo)

function forbids(clause: string) {
  return refusal.test(clause) && !machineGate.test(clause)
}

function refuses(clause: string) {
  if (otherAction.test(clause) && !mergeVerb.test(clause)) return false
  return (
    ownerGate.test(clause) ||
    (/\b(?:until|unless) i\b/i.test(clause) && mergeVerb.test(clause)) ||
    forbids(clause) ||
    (waits.test(clause) && mergeVerb.test(clause)) ||
    (/^(?:but )?wait\b/i.test(clause) && waits.test(clause))
  )
}

function asksToLand(clause: string) {
  return (
    !undecided.test(clause) &&
    (!clause.endsWith('?') || polite.test(clause)) &&
    (landing.test(clause) || asked.test(clause) || outcome.test(clause))
  )
}

function waitsForSomeone(clause: string) {
  const instruction = clause.replace(/\b(?:let me know|(?:tell|ping|message|notify) me|report back)\b.*/i, '')
  return [...instruction.matchAll(condition)].some(
    ([, rest]) => !checkedSubject.test(rest) || !checkedOutcome.test(rest) || person.test(rest),
  )
}

function targetIn(asks: string[]) {
  const bases = asks.flatMap((clause) =>
    [
      ...clause.matchAll(
        /\b(?:merg\w*|land|ship)\b[^.!?\n]*?\b(?:into\s+(?:the\s+)?|to\s+(?=`?[\w/.-]+`?(?:\s+branch)?\s*(?:$|[,;.!?])))`?([\w/-]+(?:\.[\w/-]+)*)/gi,
      ),
    ].map(([, base]) => base),
  )
  const heads = asks.flatMap((clause) =>
    [...clause.matchAll(/\b(?:at|commit|head|sha|revision)\s+`?([a-f0-9]{7,40})\b/gi)].map(([, head]) =>
      head.toLowerCase(),
    ),
  )
  return {
    bases: [...new Set(bases.filter((base) => !/^(?:one|an?|this|that|our|my|each|single)$/i.test(base)))],
    heads: [...new Set(heads)],
  }
}

export function mergeScope(texts: string[], selected?: { url?: string }): Scope | undefined {
  let scope: Scope | undefined
  const chosen = selected && githubItemLink(selected.url ?? '')
  for (const text of texts) {
    if (requestedReadOnlyScope(text)) return
    const words = ownWords(text)
    const own = new Set(clauses(words))
    const parts = clauses(text)
    const holds = parts.filter((clause) => refuses(clause) || (asksToLand(clause) && waitsForSomeone(clause)))
    if (holds.some((clause) => !refsIn(clause).length)) {
      scope = undefined
      continue
    }
    const held = holds.flatMap(refsIn)
    const asks = parts.filter((clause) => own.has(clause) && !holds.includes(clause) && asksToLand(clause))
    if (asks.length) {
      const named = asks.flatMap(refsIn)
      let refs = asks.every((clause) => refsIn(clause).length) ? named : refsIn([...own].join('\n'))
      if (!refs.length && text === texts[0] && selected) {
        if (chosen?.kind !== 'PR') continue
        refs = [{ repo: chosen.repo, number: chosen.number }]
      }
      const { bases, heads } = targetIn(asks)
      // Without a pull request, only a request about code can approve one. Everything else keeps the exact wording.
      const unclear = (!refs.length && !codeWork.test(words)) || bases.length > 1 || heads.length > 1
      if (unclear || (heads.length && (heads[0].length !== 40 || refs.length !== 1))) {
        scope = undefined
        continue
      }
      scope = { open: !refs.length, refs, held, base: bases[0], head: heads[0] }
    } else if (scope) scope = { ...scope, held: [...scope.held, ...held] }
  }
  return scope
}

// Returns the pull request to merge, taking the repository from the owner's link when the caller omits it.
export function mergeTarget(scope: Scope, target: Ref) {
  if (scope.held.some((ref) => same(ref, target))) return
  const matches = scope.refs.filter((ref) => same(ref, target))
  if (!scope.open && !matches.length) return
  const repos = new Set([target.repo, ...matches.map((ref) => ref.repo)].filter(Boolean))
  if (repos.size > 1) return
  const [repo] = repos
  return repo ? 'https://github.com/' + repo + '/pull/' + target.number : '#' + target.number
}

// Wolfpack also files briefs in the owner's name. Those quote agents and documents, so they never approve a merge.
const typed = `json_extract(e.body,'$.ownerHandoff') is null and json_extract(e.body,'$.firstAssignment') is null
  and json_extract(e.body,'$.composed') is null`

function composedTask(p: Pack, task: string) {
  return ['library_garden_runs', 'library_runs', 'live_message_actions'].some(
    (table) =>
      p.rows("select 1 from sqlite_master where type='table' and name=?", table).length > 0 &&
      p.rows(`select 1 from ${table} where task=?`, task).length > 0,
  )
}

function handoffAbove(p: Pack, task: Row) {
  // A lead resumes in a new task after a teammate replies. It is still the same request.
  const resumed = p.rows(
    `select lead.* from consultations c join tasks child on child.id=c.child join tasks lead on lead.id=child.parent
      where c.continuation=? and lead.owner=? and lead.root=?`,
    task.id,
    task.owner,
    task.root,
  )[0]
  if (resumed) return { above: resumed }
  if (!task.parent) return
  const link = p.rows(
    `select child.input from work_handoffs w join tasks child on child.id=w.child and child.input=w.question
      join tasks lead on lead.id=child.parent and lead.root=child.root
      join events e on e.id=w.request and e.task=lead.id
      where child.id=? and not exists(select 1 from hidden_messages where event=e.id)
        and not exists(select 1 from kit_disabled where tool='team.consult')
        and not exists(select 1 from kit_denials where member in (lead.owner,child.owner) and resource='team.consult')
        and not exists(select 1 from public_issue_handoffs h where h.child=child.id)
        and not exists(select 1 from model_evaluation_workers where task=child.id)`,
    task.id,
  )[0]
  const above = link && p.rows('select * from tasks where id=?', task.parent)[0]
  return { above, step: link && String(link.input) }
}

const agrees = /^\s*(?:yes|yep|yeah|yup|ok(?:ay)?|sure|approved?|go ahead|do it)\b[\s,.!:]*/i

// “Yes” to “Merge PR #42?” approves exactly what the question named.
function answered(answer: string, question: string) {
  const asked = question.trim().replace(/\?$/, '.')
  const single = /^(?:merge|land|ship)\b/i.test(asked) && !/\?|\bor\b|\n/i.test(asked) && refsIn(asked).length
  return single && agrees.test(answer) ? asked + '\n' + answer.replace(agrees, '') : answer
}

// Rebuilt from stored events on every use, so cancelling, hiding or steering the
// original request also ends what each delegate may do.
export function ownerMerge(p: Pack, task: Row): OwnerMerge | undefined {
  const steps: string[] = []
  const chain = [String(task.id)]
  let current = task
  for (let hops = 0; hops < 12; hops++) {
    const link = handoffAbove(p, current)
    if (!link) break
    if (!link.above) return
    if (link.step !== undefined) steps.push(link.step)
    current = link.above
    chain.push(String(current.id))
  }
  if (telegramTaskScope(p, current.root) || composedTask(p, current.id)) return
  const owner = p.rows(
    `select e.id,e.rowid position,json_extract(e.body,'$.text') text,json_extract(e.body,'$.appContext') selected
      from tasks t join roots r on r.id=t.root and r.cancelled=0
      join active_agents a on a.id=t.owner
      join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
      join events e on e.task=t.id and e.thread=h.id and e.author='owner' and e.kind='text'
      where t.id=? and t.parent is null and t.state!='cancelled' and json_extract(e.body,'$.text')=t.input
        and r.read_only_scope is null and not context_expired(t.id)
        and not exists(select 1 from groups where id=h.id)
        and not exists(select 1 from slack_conversations where thread=h.id)
        and not exists(select 1 from hidden_messages where event=e.id)
        and ${typed}
      order by e.rowid limit 1`,
    current.id,
  )[0]
  if (!owner) return
  const updates = p
    .rows(
      `select i.text,null question,e.rowid position from conversation_instructions i join events e on e.id=i.event where i.task=?
        union all select json_extract(e.body,'$.text'),coalesce(json_extract(c.scope,'$.question'),''),e.rowid
          from events e join cards c on c.id=json_extract(e.body,'$.request') and c.task=e.task
          where e.task in (select value from json_each(?)) and e.author='owner' and e.kind='text' and not exists(select 1 from hidden_messages where event=e.id)
        order by position`,
      current.id,
      JSON.stringify(chain),
    )
    .map((row) => (row.question === null ? String(row.text) : answered(String(row.text), String(row.question))))
  const selected = owner.selected ? (JSON.parse(owner.selected) as { source?: string; url?: string }) : undefined
  const scope = mergeScope([String(owner.text), ...updates], selected?.source === 'GitHub' ? selected : undefined)
  if (!scope) return
  const held: Ref[] = []
  // “Do not merge” sent as a new message in the same chat stops work that is already under way.
  const later = p.rows(
    `select json_extract(e.body,'$.text') text from events e where e.thread=? and e.rowid>? and e.author='owner'
      and e.kind='text' and (e.task is null or e.task!=?) and json_extract(e.body,'$.addedInstruction') is null
      and not exists(select 1 from hidden_messages where event=e.id) and ${typed}`,
    current.thread,
    owner.position,
    current.id,
  )
  for (const clause of later.flatMap((row) => clauses(String(row.text))).filter(forbids)) {
    const refs = refsIn(clause)
    if (!refs.length) return
    held.push(...refs)
  }
  for (const step of steps) {
    if (requestedReadOnlyScope(step)) return
    for (const clause of clauses(step).filter(refuses)) {
      const refs = refsIn(clause)
      if (!refs.length) return
      held.push(...refs)
    }
  }
  return { event: owner.id, lead: current, scope: { ...scope, held: [...scope.held, ...held] } }
}

export function ownerMergeGuidance(scope: Scope) {
  const names = scope.refs.map((ref) => (ref.repo ? ref.repo : '') + '#' + ref.number)
  return (
    '\nThe owner’s request already approves merging ' +
    (scope.open ? 'the pull requests it asks to land' : names.join(', ')) +
    '. Wolfpack verified this from the owner’s message, through every handoff. Do not ask the owner to approve it again or in another chat. ' +
    'Once your review passes, call github.watch with action=merge_when_ready and the exact PR as target. It still waits for required checks and reviews. ' +
    'A teammate you hand this work to has the same approval. It does not cover a deploy, a release or a different pull request.'
  )
}
