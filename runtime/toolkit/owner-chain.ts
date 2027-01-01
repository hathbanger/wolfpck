import { limits, type Pack } from '../store.ts'
import type { Row } from './contracts.ts'

// An owner's yes or directive travels limits.depth handoffs from the chat it was given in.
// Rebuild every handoff from this task back to the one holding the owner's message.
// Each link needs the stored question the worker received, the message that caused it,
// and both participants' current handoff access. One bad link ends the chain.
// With resumed, the first link may come from the task that continued the lead's request after a background reply.
// That finds the request's files. It is not enough to act on the owner's word.
export function handoffChain(p: Pack, id: string, resumed = false): { lead: string; links: Row[] } | undefined {
  const links: Row[] = []
  let current = id
  for (;;) {
    const task = p.rows('select parent from tasks where id=?', current)[0]
    if (!task) return
    if (!task.parent) return { lead: current, links }
    if (links.length >= limits.depth) return
    const link = p.rows(
      `select child.id, child.parent, child.input, child.owner, lead.owner sender, w.request, e.kind, e.body from work_handoffs w
      join tasks child on child.id=w.child and child.input=w.question
      join tasks lead on lead.id=child.parent and lead.root=child.root and lead.state!='cancelled'
      join events e on e.id=w.request and e.thread=lead.thread and (e.task=lead.id or (?=1 and lead.parent is null
        and exists(select 1 from tasks first where first.id=e.task and first.root=lead.root and first.thread=lead.thread
          and first.owner=lead.owner and first.input=lead.input and first.parent is null and first.state!='cancelled')
        and exists(select 1 from consultations where continuation=lead.id)))
      where child.id=? and not exists(select 1 from hidden_messages where event=e.id)
        and (lead.parent is null or (e.kind='text' and json_extract(e.body,'$.workBrief')=1
          and e.author=(select owner from tasks where id=lead.parent)))
        and not exists(select 1 from kit_disabled where tool='team.consult')
        and not exists(select 1 from kit_denials where member in (lead.owner,child.owner) and resource='team.consult')
        and not exists(select 1 from public_issue_handoffs h where h.child=child.id)
        and not exists(select 1 from model_evaluation_workers where task=child.id)`,
      Number(resumed),
      current,
    )[0]
    if (!link) return
    links.push(link)
    current = String(link.parent)
  }
}

// What the owner answered on this task's own question cards, in order. Each answer must
// still match both the submitted card and the owner's message in the same chat. One a lesson gave is not theirs to pass on.
export function ownerAnswers(p: Pack, task: string): string[] {
  return p
    .rows(
      `select json_extract(e.body,'$.text') text from cards c join tasks t on t.id=c.task
      join events e on e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
        and json_extract(e.body,'$.request')=c.id and json_extract(e.body,'$.text')=json_extract(c.answer,'$.answer')
        and json_extract(e.body,'$.lesson') is null
      where t.id=? and c.kind='input' and c.state='submitted' and json_extract(c.scope,'$.assignmentQuestion')=1
        and not exists(select 1 from hidden_messages where event=e.id) order by e.rowid`,
      task,
    )
    .map((row) => String(row.text))
}

// A yes at the start, then nothing that narrows, delays or questions it. Unclear wording approves nothing.
const agreed = String.raw`(?:yes|yep|yeah|yup|ok(?:ay)?|sure|approved?|go ahead|go for it|go|do (?:it|that)|let['’]?s (?:do it|go)|run it|sounds good)`
const approval = new RegExp(
  String.raw`^\s*${agreed}(?:[\s*]*(?:$|[.!\n])|[\s,:;–—-]+(?:please|go|do|let['’]?s|run|send|make|have|get|start|ship)\b)`,
  'iu',
)
const hedge =
  /\?|\b(?:no|not|never|nothing|none|cannot|\w+n['’]?t|only|just|but|except|without|instead|rather|unless|until|if|when|before|after|first|later|tomorrow|wait|hold|skip|stop|cancel|maybe)\b/iu
export const approvesPlan = (text: string) => approval.test(text) && !hedge.test(text)
// On its own, "ok" under a chat message may only mean "seen". On a question card it is the answer.
const seen = /^\s*ok(?:ay)?[\s.!*]*$/iu

// The plans the owner said yes to on this task: a question card they answered, or the lead's message
// directly above theirs in the same private chat. The text is what the host showed the owner.
// Hiding a plan stops new handoffs of it. Work already sent keeps its limits, so those readers pass hidden.
export function approvedPlans(p: Pack, id: string, hidden = false): { task: string; text: string; answer: string }[] {
  const cards = p
    .rows(
      `select c.scope,json_extract(e.body,'$.text') answer from cards c join tasks t on t.id=c.task
      join events e on e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
        and json_extract(e.body,'$.request')=c.id and json_extract(e.body,'$.text')=json_extract(c.answer,'$.answer')
        and json_extract(e.body,'$.lesson') is null
      where t.id=? and c.kind='input' and c.state='submitted' and json_extract(c.scope,'$.assignmentQuestion')=1
        and json_extract(c.scope,'$.originThread')=t.thread
        and not exists(select 1 from hidden_messages where event=e.id) order by e.rowid`,
      id,
    )
    .filter((row) => approvesPlan(String(row.answer)))
    .map((row) => {
      const { question, context } = JSON.parse(row.scope)
      return { task: id, answer: String(row.answer), text: [question, context].filter(Boolean).join('\n') }
    })
  const said = p.rows(
    `select e.rowid position,e.thread,t.owner,t.input from tasks t
      join app_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
      join events e on e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
        and json_extract(e.body,'$.text')=t.input and json_extract(e.body,'$.request') is null
        and json_extract(e.body,'$.workingRequest') is null
      where t.id=? and t.parent is null and not exists(select 1 from groups where id=h.id)
        and not exists(select 1 from hidden_messages where event=e.id) order by e.rowid limit 1`,
    id,
  )[0]
  if (!said || !approvesPlan(said.input) || seen.test(said.input)) return cards
  const above = p.rows(
    `select e.author,e.task,json_extract(e.body,'$.text') text,
        exists(select 1 from hidden_messages where event=e.id) or context_expired(e.task) gone
      from events e where e.thread=? and e.rowid<? and e.kind='text' order by e.rowid desc limit 1`,
    said.thread,
    said.position,
  )[0]
  if (!above?.task || !above.text || (above.gone && !hidden) || above.author !== said.owner) return cards
  return [{ task: String(above.task), text: String(above.text), answer: String(said.input) }, ...cards]
}

export function chainMembers(p: Pack, id: string): string[] {
  return [...new Set((handoffChain(p, id)?.links ?? []).flatMap((link) => [String(link.owner), String(link.sender)]))]
}
