import { requestedReadOnlyScope } from '../read-only.ts'
import type { Pack } from '../store.ts'
import { telegramTaskScope } from '../telegram-owner.ts'
import type { Row } from './contracts.ts'
import { githubItemLink } from './evidence-url.ts'

// An owner who asks for work to land has approved the merge. This reads that from the
// owner's own words and follows every handoff back to them. No card or set phrase.
type Ref = { repo?: string; number: number }
type Scope = { open: boolean; refs: Ref[]; held: Ref[] }
export type OwnerMerge = { event: string; lead: Row; scope: Scope }

const landing =
  /(?:^|[,;:]\s*|\b(?:and|then|please|also|now|just|ahead and)\s+)(?:review and |go ahead and )?(?:merge|land|ship)\b(?! (?:conflicts?|commits?|requests?|queues?|state|status|order)\b)/i
const asked =
  /\b(?:ask|have|get|tell|want|need|like|authori[sz]e|let|(?:can|could|will|would) you)\b[^.!?\n]{0,60}?\b(?:merge|land|ship)\b(?! (?:conflicts?|commits?|requests?|queues?|state|status|order)\b)/i
const outcome =
  /\bpush (?:this|it|these|them|that|the [\w -]{1,40}?) (?:along|through|forward|over the line)\b|\bget (?:this|it|these|them|that|the [\w -]{1,40}?) (?:in|merged|landed|shipped|over the line)\b|\btake (?:this|it|these|them) home\b/i
const undecided =
  /\b(?:safe|ready|whether|able|how|should (?:i|we|it|they)|if (?:i|we) (?:can|should))\b[^.!?\n]{0,30}\b(?:merge|land|ship)\b/i
const polite = /^(?:please |hey |ok(?:ay)? |\w+, )?(?:can|could|will|would) you\b/i
const refusal =
  /\b(?:do not|don['’]?t|never|not|hold(?: off)?|stop|no|without|cancel)\b[^.!?\n,;]{0,60}\b(?:merg\w*|land\w*|ship\w*)\b/i
const machineGate = /\b(?:until|unless|before)\b[^.!?\n]*\b(?:ci|checks?|tests?|reviews?|green|pass(?:es|ed)?)\b/i
const ownerGate =
  /\b(?:after|until|unless|once|when|if|before) (?:i|we)(?:['’]ve| have)? (?:approve|confirm|say|check|review|look|sign|ok)/i

function clauses(text: string) {
  return text
    .replace(/```[\s\S]*?```|“[^”]*”|"(?:\\.|[^"\\])*"|^\s*>.*$/gm, ' ')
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

function refuses(clause: string) {
  return ownerGate.test(clause) || (refusal.test(clause) && !machineGate.test(clause))
}

export function mergeScope(texts: string[]): Scope | undefined {
  let scope: Scope | undefined
  for (const text of texts) {
    if (requestedReadOnlyScope(text)) return
    const parts = clauses(text)
    const holds = parts.filter(refuses)
    if (holds.some((clause) => !refsIn(clause).length)) {
      scope = undefined
      continue
    }
    const held = holds.flatMap(refsIn)
    const asks = parts.filter(
      (clause) =>
        !holds.includes(clause) &&
        !undecided.test(clause) &&
        (!clause.endsWith('?') || polite.test(clause)) &&
        (landing.test(clause) || asked.test(clause) || outcome.test(clause)),
    )
    if (asks.length) {
      const named = asks.flatMap(refsIn)
      const refs = asks.every((clause) => refsIn(clause).length) ? named : refsIn(parts.join('\n'))
      scope = { open: !refs.length, refs, held }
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

// Rebuilt from stored events on every use, so cancelling, hiding or steering the
// original request also ends what each delegate may do.
export function ownerMerge(p: Pack, task: Row): OwnerMerge | undefined {
  const steps: string[] = []
  let current = task
  for (let hops = 0; hops < 12; hops++) {
    const link = handoffAbove(p, current)
    if (!link) break
    if (!link.above) return
    if (link.step !== undefined) steps.push(link.step)
    current = link.above
  }
  if (telegramTaskScope(p, current.root)) return
  const owner = p.rows(
    `select e.id,json_extract(e.body,'$.text') text from tasks t join roots r on r.id=t.root and r.cancelled=0
      join active_agents a on a.id=t.owner
      join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
      join events e on e.task=t.id and e.thread=h.id and e.author='owner' and e.kind='text'
      where t.id=? and t.parent is null and t.state!='cancelled' and json_extract(e.body,'$.text')=t.input
        and r.read_only_scope is null and not context_expired(t.id)
        and not exists(select 1 from groups where id=h.id)
        and not exists(select 1 from slack_conversations where thread=h.id)
        and not exists(select 1 from hidden_messages where event=e.id)
      order by e.rowid limit 1`,
    current.id,
  )[0]
  if (!owner) return
  const updates = p
    .rows('select text from conversation_instructions where task=? order by revision', current.id)
    .map((row) => String(row.text))
  const scope = mergeScope([String(owner.text), ...updates])
  if (!scope) return
  const held: Ref[] = []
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
