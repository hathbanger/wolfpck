import type { Pack } from '../store.ts'
import { scrub } from '../toolkit/contracts.ts'
import { permitsSharedEvidence } from '../work-handoffs.ts'
import { workshopIdentity } from './workspace.ts'

// Both evaluation queues were explicitly registered to return their result to
// Dexter. Relay only the evaluator's visible final reply, not its tool context.
export function relayWorkshopEvaluationResults(w:Pack,available:readonly string[]) {
  const identity=workshopIdentity(w)
  if (!identity || w.one('select paused from pack').paused) return
  const gauge=w.rows('select member from workshop_engineer where id=1')[0]?.member
  if (!gauge || !permitsSharedEvidence(w,[identity.dexter,gauge],['team.consult'])) return
  if (!w.rows(`select 1 from active_threads t join active_agents a on a.id=t.owner
    where t.id=? and t.owner=? and t.peer is null`,identity.thread,identity.dexter).length) return
  w.tx(()=>{
    const jobs=w.rows(`select j.task,j.name,j.ref,'scout' kind from dexter_skill_scout_evaluations j
      join tasks t on t.id=j.task
      where t.state='completed' and t.owner=? and exists(select 1 from dexter_skill_scout where enabled=1)
      and not exists(select 1 from workshop_evaluation_receipts x where x.task=j.task)
      union all
      select j.task,p.name,j.candidate,'canary' kind from skill_canary_jobs j
      join improvement_proposals p on p.id=j.proposal join improvement_reviews r on r.id=p.review
      join dexter_sources s on s.pack=r.pack join tasks t on t.id=j.task
      where t.state='completed' and t.owner=? and r.pack in (select value from json_each(?))
      and not exists(select 1 from workshop_evaluation_receipts x where x.task=j.task)`,gauge,gauge,JSON.stringify(available))
    for (const job of jobs) {
      const completed=w.rows(`select e.id,e.body from tasks t join events e on e.task=t.id and e.thread=t.thread and e.author=t.owner
        where t.id=? and t.owner=? and t.state='completed' and e.kind='text'
        and e.body->>'defaultView'='full'
        order by e.rowid desc limit 1`,job.task,gauge)[0]
      if (!completed || w.rows('select 1 from hidden_messages where event=?',completed.id).length) continue
      const report=scrub(String(JSON.parse(completed.body).text??'')).trim().slice(0,6000)
      if (!report) continue
      const result={task:job.task,sourceEvent:completed.id,name:job.name,ref:job.ref,kind:job.kind}
      const event=w.event(identity.thread,null,gauge,'text',{
        text:'Gauge evaluation for **'+job.name+'**\n'+report,
        workshopEvaluationResult:result,
      })
      w.run('insert into workshop_evaluation_receipts values(?,?,?)',job.task,completed.id,event)
    }
  })
}
