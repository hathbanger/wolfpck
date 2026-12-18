import { randomUUID } from 'node:crypto'
import { routineHandoffOrigin } from '../chat-routines.ts'
import { routineAllowsIssueWork } from '../goal-consultation.ts'
import type { Pack } from '../store.ts'
import { KitError, type Row } from '../toolkit/contracts.ts'
import { implementationIssue, workBrief } from '../work-handoffs.ts'
import { log } from './skills.ts'
import { workshopEngineer } from './watch-engineering.ts'
import { workshopIdentity, workshopOf } from './workspace.ts'

const nextScan = new WeakMap<Pack, number>()
const incidentKey = 'pack=? and routine=? and issue=? and first_slot=?'

// A denial contains no sharable chat text. Use the same issue-receipt and
// audience checks as an actual assignment. Ambiguous lookups stay in the Pack.
function observe(w: Pack, p: Pack, now: number) {
  const repeated = new Set<string>()
  const failures = p.rows(`select t.id,t.root,t.owner,a.name,x.routine,x.slot,k.at,
    (select lookup.id from kit_activity lookup join kit_provenance prov on prov.invocation=lookup.id
      where lookup.run=k.run and lookup.session=k.session and lookup.member=t.owner and lookup.root=t.root
      and lookup.tool='github.issues' and lookup.outcome='ok' and lookup.rowid<k.rowid
      and exists(select 1 from json_each(prov.refs) where value glob 'https://github.com/*/issues/[0-9]*')
      order by lookup.rowid desc limit 1) receipt
    from kit_activity k join segments s on s.id=k.run and k.session=s.thread
    join tasks t on t.id=s.task and t.root=k.root and t.owner=k.member
    join chat_routine_ticks x on x.task=t.id join active_agents a on a.id=t.owner
    where k.tool='team.consult' and k.actor='agent' and k.outcome in ('denied','failed','setup_required','stale') and k.at>=?
    and t.state in ('completed','blocked','interrupted') and not exists(select 1 from tasks child where child.parent=t.id)
    order by x.slot`, now - 86400000)
  for (const task of failures) {
    const origin = routineHandoffOrigin(p, task.id)
    if (!task.receipt || !origin || !routineAllowsIssueWork(origin, task.name)) continue
    let issue: string | undefined
    const peers = p.rows(`select id from active_agents a where id!=? and not exists(
      select 1 from kit_denials where member=a.id and resource='team.consult')`,task.owner)
    for (const peer of peers) {
      try { issue = implementationIssue(p, task, peer.id, undefined, task.receipt)?.refs[0] }
      catch (error) { if (!(error instanceof KitError)) throw error }
      if (issue) break
    }
    if (!issue) continue
    const previous = w.rows(`select * from dexter_handoff_incidents where pack=? and routine=? and issue=?
      order by first_slot desc limit 1`,p.id,task.routine,issue)[0]
    if (previous && task.slot <= previous.last_slot) continue
    if (previous && !previous.event) {
      const detected = w.rows("select at from improvement_log where subject=? and kind='handoff-interrupted' order by id limit 1",previous.source_task)[0]
      if (detected && task.at >= detected.at) repeated.add(previous.source_task)
      w.run(`update dexter_handoff_incidents set last_slot=? where ${incidentKey}`,
        task.slot, p.id, task.routine, issue, previous.first_slot)
    } else {
      w.run(`insert into dexter_handoff_incidents(pack,routine,issue,first_slot,last_slot,source_task) values(?,?,?,?,?,?)`,
        p.id,task.routine,issue,task.slot,task.slot,task.id)
      log(w,'handoff-interrupted',task.id,task.name+' could not deliver an issue assignment on occurrence '+task.slot+'.')
    }
  }
  return repeated
}

function deliveredTo(p: Pack, incident: Row) {
  const children = p.rows(`select child.id,recipient.name from chat_routine_ticks x
    join tasks lead on lead.id=x.task join agents sender on sender.id=lead.owner
    join tasks child on child.parent=lead.id join agents recipient on recipient.id=child.owner
    join work_handoffs h on h.child=child.id join events e on e.task=child.id and e.thread=child.thread
    join inbox i on i.sender=sender.peer and i.id=json_extract(e.body,'$.message')
    where x.routine=? and x.slot>=? and e.author=lead.owner and e.kind='text' and json_extract(e.body,'$.workBrief')=1
    and exists(select 1 from json_each(h.checks) where json_extract(value,'$.tool')='github.issues'
      and json_extract(value,'$.refs[0]')=?) order by x.slot`,incident.routine,incident.last_slot,incident.issue)
  return children.find(child => workBrief(p,child.id)?.evidence.some(item => item.id===incident.issue))
}

function reconcile(w: Pack, p: Pack, repeated: Set<string>) {
  const identity = workshopIdentity(w)!
  for (const i of w.rows('select * from dexter_handoff_incidents where pack=? and event is null',p.id)) {
    if (!routineHandoffOrigin(p,i.source_task)) continue
    const key = [p.id,i.routine,i.issue,i.first_slot]
    const child = deliveredTo(p,i)
    if (child) {
      const title = child.name+' received the assignment for #'+i.issue.split('/').pop()
      const detail = 'I confirmed delivery in '+child.name+'’s conversation after an earlier scheduled handoff failed. '+i.issue
      const event = w.event(identity.thread,null,identity.dexter,'text',{text:title+'. '+detail,skillRelease:title,releaseDetail:detail})
      w.run('insert into dexter_watch_recoveries values(?)',event)
      w.run(`update dexter_handoff_incidents set event=? where ${incidentKey}`,event,...key)
      log(w,'handoff-delivered',i.source_task,title)
    } else if (repeated.has(i.source_task) && !i.engineering_task) {
      // The source clock owns retries. Only send a runtime repair to Workshop
      // after two distinct occurrences failed and there is still no delivery.
      const {owner,thread} = workshopEngineer(w)
      const input = 'Investigate a recurring Wolfpack issue handoff failure. On occurrences '+i.first_slot+' and '+i.last_slot+
        ', a scheduled agent read an issue and team.consult failed before it created a child task. Reproduce the scheduled GitHub issue handoff in a disposable Pack, trace the runtime cause, and fix and test the harness in the Workshop checkout. Preserve explicit owner restrictions and source permissions. The source routine owns the issue assignment.'
      const root = randomUUID()
      w.run('insert into roots(id,objective,request_limit) values(?,?,null)',root,input)
      const task = w.task(root,owner,thread,input)
      w.event(thread,task,identity.dexter,'text',{text:input})
      w.run(`update dexter_handoff_incidents set engineering_task=? where ${incidentKey}`,task,...key)
      log(w,'handoff-engineering-assigned',i.source_task,'Workshop Engineer is investigating the repeated delivery failure.')
    }
  }
}

export function scanRoutineHandoffs(w: Pack, packs: Set<Pack>, sources: Row[], now: number, changed=false) {
  if (!changed && (nextScan.get(w) ?? 0)>now) return
  for (const {pack} of sources) {
    const p = [...packs].find(source => source.id===pack)
    if (!p || p.one('select paused from pack').paused) continue
    w.tx(() => reconcile(w,p,observe(w,p,now)))
  }
  nextScan.set(w,now+30_000)
}

export function handoffRecoveryHint(p: Pack, routine: string, slot: number) {
  const w = workshopOf(p)
  const pending = w?.rows(`select i.issue from dexter_handoff_incidents i join dexter_sources s on s.pack=i.pack
    where i.pack=? and i.routine=? and i.event is null and i.last_slot between ? and ?
    and (select paused from pack)=0 order by i.last_slot desc limit 1`,p.id,routine,slot-3,slot-1)[0]
  return pending ? '\nDexter observed an undelivered issue handoff for '+pending.issue+
    '. Recheck the issue, assignee, linked PR and in-flight assignments. If it still qualifies under the saved routine, call team.consult with focus implement and its canonical issueTarget from this run’s github.issues lookup. Use the delivery receipt to report progress.' : ''
}
