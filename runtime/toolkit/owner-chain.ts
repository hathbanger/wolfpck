import { limits, type Pack } from '../store.ts'
import type { Row } from './contracts.ts'

// An owner's yes or directive travels limits.depth handoffs from the chat it was given in.
// Rebuild every handoff from this task back to the one holding the owner's message.
// Each link needs the stored question the worker received, the message that caused it,
// and both participants' current handoff access. One bad link ends the chain.
export function handoffChain(p: Pack, id: string): { lead: string; links: Row[] } | undefined {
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
      join events e on e.id=w.request and e.task=lead.id and e.thread=lead.thread
      where child.id=? and not exists(select 1 from hidden_messages where event=e.id)
        and (lead.parent is null or (e.kind='text' and json_extract(e.body,'$.workBrief')=1
          and e.author=(select owner from tasks where id=lead.parent)))
        and not exists(select 1 from kit_disabled where tool='team.consult')
        and not exists(select 1 from kit_denials where member in (lead.owner,child.owner) and resource='team.consult')
        and not exists(select 1 from public_issue_handoffs h where h.child=child.id)
        and not exists(select 1 from model_evaluation_workers where task=child.id)`,
      current,
    )[0]
    if (!link) return
    links.push(link)
    current = String(link.parent)
  }
}

export function chainMembers(p: Pack, id: string): string[] {
  return [...new Set((handoffChain(p, id)?.links ?? []).flatMap((link) => [String(link.owner), String(link.sender)]))]
}
