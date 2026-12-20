import { z } from 'zod'
import { chiefAssignmentOrigin, chiefChat } from './command-center.ts'
import { applyTaskAmendment } from './conversation-work.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'

const command = /^\/amend task(?=\s|$)/u
export const isChiefTaskAmendment = (text: string) => command.test(text)
const scope = {
  assignment: z.uuid(), pack: z.uuid(), task: z.uuid(), thread: z.uuid(), member: z.uuid(),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER-1),
  text: z.string().min(1).max(8000).refine(text => Boolean(text.trim())),
}
const amendment = z.discriminatedUnion('mode', [
  z.strictObject({...scope,mode:z.literal('steer')}),
  z.strictObject({...scope,mode:z.literal('continue')}),
  z.strictObject({...scope,mode:z.literal('artifact'),artifact:z.uuid()}),
])

function parse(text: string) {
  try { return amendment.parse(JSON.parse(text.replace(command,''))) }
  catch { throw Error('Use /amend task followed by JSON with assignment, pack, task, thread, member, revision, mode and text. Artifact mode also requires the original result event ID in artifact.') }
}

export function chiefTaskAmendment(center: Pack, packs: ReadonlySet<Pack>, input: {
  pack: string; thread: string; key: string; text: string; authenticatedOwner: boolean; directComposer: boolean;
}) {
  const { pack, thread, key, text } = input
  const chief = chiefChat(center)
  if (!input.authenticatedOwner || !input.directComposer || pack !== center.id || chief?.thread !== thread ||
    !center.rows(`select 1 from active_threads t join active_agents a on a.id=t.owner
      where t.id=? and t.owner=? and t.peer is null`,thread,chief.member).length)
    throw Error('Send the amendment directly as the owner in Chief’s personal chat.')
  if (center.rows("select 1 from kit_disabled where tool='chief.staff' union all select 1 from kit_denials where member=? and resource='chief.staff'",chief.member).length)
    throw Error('Chief assignment access has been revoked.')
  const update = parse(text)
  if (scrub(update.text) !== update.text || scrub(text) !== text)
    throw Error('Remove credentials from the amendment.')
  const target = [...packs].find(p=>p.id === update.pack && p !== center)
  const assignment = center.rows(`select a.* from chief_assignments a join tasks t on t.id=a.lead
    where a.id=? and a.pack=? and t.thread=? and t.owner=?`,update.assignment,update.pack,thread,chief.member)[0]
  if (!target || !assignment) throw Error('The original Chief assignment is unavailable in that Pack.')
  const assignedTask = target.rows(`select t.id from tasks t join events e on e.task=t.id and e.thread=t.thread
    where t.root=? and t.thread=? and t.owner=? and t.parent is null and e.author='system'
      and json_extract(e.body,'$.chiefAssignment')=t.root
      and not exists(select 1 from hidden_messages x where x.event=e.id)`,assignment.id,assignment.thread,assignment.member)[0]
  if (!assignedTask || !chiefAssignmentOrigin(target,assignedTask.id))
    throw Error('The original Chief assignment is no longer authorized.')
  // The explicitly named task may be that assignment or a separate, directly owner-originated
  // task in its Pack. The coordinator cannot nominate destinations or lend them its grants.
  if (assignedTask.id !== update.task && !target.rows(`select 1 from conversation_work w
    join tasks t on t.id=w.task and t.thread=w.thread join events e on e.id=w.origin and e.task=t.id and e.thread=t.thread
    where t.id=? and t.thread=? and t.owner=? and t.parent is null and e.author='owner' and e.kind='text'
      and not exists(select 1 from hidden_messages h where h.event=e.id)
      and not exists(select 1 from slack_conversations s where s.thread=t.thread)`,update.task,update.thread,update.member).length)
    throw Error('The named task is not an available original owner task in that Pack.')
  // Journal the authenticated text before the cross-Pack write. Never rebind a
  // command key, even if a process stopped before displaying the receipt.
  center.tx(()=>{
    const prior = center.rows(`select c.result,e.thread,e.author,json_extract(e.body,'$.text') text,
      json_extract(e.body,'$.chiefTaskAmendmentRequest') bound from commands c left join events e on e.id=c.result
      where c.id=?`,key)[0]
    if (prior) {
      if (prior.result !== key || prior.thread !== thread || prior.author !== 'owner' || prior.text !== text || prior.bound !== assignment.id)
        throw Error('This request key is already bound to another command.')
      return
    }
    center.event(thread,null,'owner','text',{text,requestKey:key,chiefTaskAmendmentRequest:assignment.id},key)
    center.run('insert into commands values(?,?)',key,key)
  })
  const origin = { pack:center.id,thread,task:assignment.lead,event:key,assignment:assignment.id }
  const receipt = target.tx(()=>applyTaskAmendment(target,{...update,origin}))
  center.tx(()=>{
    if (center.rows(`select 1 from events where thread=? and author=?
      and json_extract(body,'$.chiefTaskAmendmentReceipt.request')=?`,thread,chief.member,key).length) return
    const result = update.mode==='artifact' ? 'Saved a correction on the original output. No execution was queued.' :
      'Saved the amendment on the original task. This receipt does not confirm execution.'
    center.event(thread,null,chief.member,'text',{text:`${result} Task ${update.task}, revision ${receipt.revision}.`,
      chiefTaskAmendmentReceipt:{request:key,pack:target.id,task:update.task,thread:update.thread,member:update.member,...receipt}})
  })
  return key
}
