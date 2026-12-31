import { hasOpenQuestion } from '../open-questions.ts'
import { otherRoutineText } from '../side-origin.ts'
import type { Pack } from '../store.ts'
import { scrub, type Row } from '../toolkit/contracts.ts'
import { decide, saidDigest } from './decide.ts'
import { shownCard } from './owner-request.ts'
import type { OwnerSaid, ProposedAction } from './reader.ts'

// A button names its answer exactly, so it needs no reading. These read what the owner typed instead. Typed words can
// approve the card's one action once, and nothing more.

/** What the owner typed on this card, then anything they wrote in the same chats afterwards, which can only hold it back. */
function typedOn(p: Pack, card: string): OwnerSaid[] {
  const row = p.rows('select c.*,t.thread,t.root from cards c join tasks t on t.id=c.task where c.id=?', card)[0]
  if (!row) return []
  const events = p.rows(
    `select e.id,e.at,e.body,json_extract(e.body,'$.request')=? answer,
        exists(select 1 from hidden_messages where event=e.id) hidden from events e
      where e.author='owner' and e.kind='text' and e.thread in (?,?) and not ${otherRoutineText(p, row.root)}
        and e.rowid>=(select min(rowid) from events where task=? and author='owner' and json_extract(body,'$.request')=?)
      order by e.rowid`,
    card,
    row.thread,
    JSON.parse(row.scope).originThread ?? row.thread,
    row.task,
    card,
  )
  return events.map((event) => ({
    id: String(event.id),
    text: String(JSON.parse(event.body).text),
    at: Number(event.at),
    ...(event.answer && !event.hidden
      ? { asked: shownCard({ ...row, card: row.id }) }
      : { limitsOnly: 'later in this chat' as const }),
  }))
}

/** Whether they wrote a message in the same chats after their newest answer on this card. Picking a choice on another card is none. */
export function wroteSince(p: Pack, card: string) {
  const said = typedOn(p, card)
  const later = said.slice(said.findLastIndex((one) => !one.limitsOnly) + 1).map((one) => one.id)
  return (
    p.rows(
      `select 1 from events e where id in (select value from json_each(?)) and not exists(
        select 1 from cards k, json_each(k.scope,'$.answers') choice
          where k.id=json_extract(e.body,'$.request') and choice.value=json_extract(e.body,'$.text')) limit 1`,
      JSON.stringify(later),
    ).length > 0
  )
}

export type TypedAnswer =
  | { state: 'approved'; current: () => boolean }
  | { state: 'held' }
  /** Not a clear yes. The card should stay open and say why. */
  | { state: 'open'; why: string }

export async function readTypedAnswer(
  p: Pack,
  scope: { root: string; member: string; task?: string },
  card: string,
  action: ProposedAction,
  lifetime: number,
  signal: AbortSignal,
): Promise<TypedAnswer> {
  const said = () => typedOn(p, card)
  const read = said()
  const decision = await decide(p, { scope, said, action }, signal)
  const last = read.findLast((one) => !one.limitsOnly)
  const words = `“${scrub(last?.text ?? '')
    .replace(/\s+/g, ' ')
    .slice(0, 120)}”`
  if (decision.unread === 'unavailable')
    return { state: 'open', why: 'I could not check your answer just now. Choose a button, or answer again.' }
  if (decision.unread === 'changed') return { state: 'open', why: 'You wrote again while I was reading your answer.' }
  if (decision.decision === 'held')
    // They wrote again since, so the hold may be over. Ask rather than guess.
    return read.at(-1) === last ? { state: 'held' } : { state: 'open', why: `You held this earlier, with ${words}.` }
  const approval = decision.decision === 'approved' && read.find((one) => one.id === decision.quoted)
  if (!approval) return { state: 'open', why: `I could not tell whether ${words} is a yes to this.` }
  if (decision.waits_for.length)
    return { state: 'open', why: `${words} sets a condition I cannot check. Answer again when it is met.` }
  const fresh = () => (approval.at ?? 0) + lifetime > Date.now()
  if (!fresh()) return { state: 'open', why: 'Your yes is more than six hours old.' }
  return { state: 'approved', current: () => fresh() && saidDigest(said()) === saidDigest(read) }
}

/** Puts the same card back in front of the owner. False when this job cannot take the card's answer. */
export function keepCardOpen(p: Pack, task: Row, card: string, why: string) {
  if (!reopen(p, task, card, why)) return false
  p.finish(task, 'waiting_for_input')
  return true
}

function reopen(p: Pack, task: Row, card: string, why: string) {
  const row = p.one('select * from cards where id=?', card)
  if (row.task !== task.id || row.state !== 'submitted') return false
  const scope = JSON.parse(row.scope)
  const context = scope.notice ? String(scope.context).slice(scope.notice.length + 2) : scope.context
  const waits = hasOpenQuestion(p, task.id)
  p.run(
    'update cards set state=?,answer=null,version=version+1,scope=? where id=?',
    waits ? 'queued' : 'pending',
    JSON.stringify({ ...scope, notice: why, context: why + '\n\n' + context }),
    card,
  )
  // The card moves to the end of the chat instead of showing twice.
  p.run(
    "insert or ignore into hidden_messages select id from events where task=? and kind='card' and json_extract(body,'$.id')=?",
    task.id,
    card,
  )
  if (!waits) p.announceQuestion(task, card)
  return true
}

/** Answers typed on an approval card that this job never acted on. */
const unused = (p: Pack, task: string) =>
  p.rows(
    `select c.*,(select e.id from events e where e.task=c.task and e.author='owner' and json_extract(e.body,'$.request')=c.id
        order by e.rowid desc limit 1) event from cards c join tasks t on t.id=c.task
      where c.task=? and t.state='running' and c.state='submitted' and json_extract(c.answer,'$.unread') is null
        and (json_extract(c.answer,'$.typed')=1 or not exists(select 1 from json_each(c.scope,'$.answers') where value=json_extract(c.answer,'$.answer')))
        and (exists(select 1 from mcp_approvals where card=c.id and state='asked')
          or exists(select 1 from workflow_run_approvals where card=c.id and state='asked'))
        and not exists(select 1 from cards x where x.task=c.task and (x.rowid>c.rowid or x.state in ('pending','queued')) and json_extract(x.scope,'$.approval')=1)
      order by c.rowid desc limit 1`,
    task,
  )[0]

/**
 * A job can end without using what the owner typed on a card. A no ends there. Anything else goes back to them, so
 * their answer is never dropped without a word. Nothing is approved here.
 */
export async function returnUnusedAnswer(p: Pack, task: Row, signal: AbortSignal) {
  const card = unused(p, task.id)
  if (!card?.event) return
  const refused = p.rows(
    "select 1 from owner_decisions d,json_each(d.messages) m where d.root=? and d.decision='held' and m.value=?",
    task.root,
    card.event,
  ).length
  if (refused) return
  const { question, context = '' } = JSON.parse(card.scope)
  const action = { kind: 'card_answer', summary: `Do exactly what this card proposes: ${question}`, facts: { context } }
  const scope = { root: String(task.root), member: String(task.owner), task: String(task.id) }
  const read = await readTypedAnswer(p, scope, card.id, action, Infinity, signal)
  if (read.state === 'held') return
  const why = read.state === 'open' ? read.why : 'You said yes, but I finished without doing this.'
  p.tx(() => {
    p.guard(task)
    if (unused(p, task.id)?.version === card.version) reopen(p, task, card.id, why)
  })
}
