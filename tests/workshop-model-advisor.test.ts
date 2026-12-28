import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID as uuid} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Pack} from '../runtime/store.ts'
import {agentPrincipal,invoke} from '../runtime/toolkit/host.ts'
import {recordModelUsage} from '../runtime/model-usage.ts'
import { saveOwnerReportPage } from '../runtime/owner-report-page.ts'
import { modelEvaluations, recordModelEvaluation, registeredModelEvaluator } from '../runtime/workshop/model-evaluations.ts'
import {CommandCenterCosts} from '../runtime/command-center-cost.ts'
import {mayRun} from '../server/roles.ts'
import {runtimeCommands} from '../runtime/command-surface.ts'
import {writeCostFile} from '../runtime/cost-ledger.ts'
import {writePrices} from '../runtime/model-prices.ts'
import {createWorkshop,connectWorkshop,developmentCheckout} from '../runtime/workshop/workspace.ts'
import {installReviews} from '../runtime/workshop/reviews.ts'
import {installModelAdvisor,modelAdvisor,workshopModelMetrics} from '../runtime/workshop/model-advisor.ts'
import {createOwnerRoutine} from '../runtime/owner-routines.ts'
import {chatRoutineList,dispatchChatRoutine} from '../runtime/chat-routines.ts'

const binding = {provider:'codex-account',model:'gpt-6.2-sol'} as const
const day=86_400_000
const now=Date.now()-1_000

function fixture(t: TestContext) {
  const root=mkdtempSync(join(tmpdir(),'wp-model-advisor-'))
  const dir=join(root,'packs')
  const first=new Pack(dir,uuid(),'First Pack'), second=new Pack(dir,uuid(),'Second Pack')
  const packs=new Set([first,second])
  let workshop=createWorkshop(dir,packs,developmentCheckout)
  installReviews(workshop)
  const resident=installModelAdvisor(workshop)!
  connectWorkshop(packs)
  t.after(()=>{for(const p of packs)p.db.close();rmSync(root,{recursive:true,force:true})})
  return {first,second,workshop,resident,packs,dir,root}
}
function principal(p:Pack,thread:string,text:string) {
  const id=p.message(thread,text)
  const task=p.claim()!
  assert.equal(task.id,id)
  const run=uuid()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  return {task,principal:agentPrincipal(p,task,run)}
}
function record(p:Pack,member:string,task:string|null,at:number,model:string, ms:number|undefined,outcome:string,tokens?:{input:number;cached:number;output:number;reasoning:number;total:number;cost?:number}) {
  recordModelUsage(p,{member,task,surface:'task',provider:'codex-account',model,ms,outcome,tokens})
  p.run('update model_usage set at=? where rowid=(select max(rowid) from model_usage)',at)
}

test('an outage that ended is marked as over, and one still happening is not', t=>{
  const {first,workshop}=fixture(t)
  const member=(name:string)=>first.one('select owner from threads where id=?',first.agent(name,'Works','W',binding)).owner as string
  const past=member('Past'),live=member('Live'),hour=3_600_000
  const used={input:1,cached:0,output:1,reasoning:0,total:2}
  for (let i=0;i<4;i++) record(first,past,null,now-4*day+i,'gpt-6.2-sol',5000,'failed')
  const failures=(name:string)=>workshopModelMetrics(workshop,{asOf:now},now).cohorts.find(c=>c.memberName===name)!.failures
  assert.deepEqual(failures('Past'),{lastAt:now-4*day+3,days:1,beforeStarting:4,packSuccessesSince:0,over:false},'quiet alone does not prove it works')
  for (let i=0;i<5;i++) record(first,past,null,now-3*day+i,'gpt-6.2-sol',100,'ok',used)
  assert.equal(failures('Past')!.over,true)
  record(first,live,null,now-hour,'gpt-6.2-sol',5000,'failed')
  for (let i=0;i<5;i++) record(first,live,null,now-hour+1+i,'gpt-6.2-sol',100,'ok',used)
  assert.equal(failures('Live')!.over,false)
})

test('registered advisor compares all Packs without exposing task text, raw events, or false cost/quality evidence', async t=>{
  const {first,second,workshop,resident,root}=fixture(t)
  writePrices(root,{prices:{'codex-account':{'gpt-6.2-sol':{input:2,cached:.1,output:10}}}})
  writeCostFile(root,{entries:[{id:'owner-plan',vendor:'Provider',label:'Monthly plan',kind:'recurring',scope:'shared',category:'subscription',amount:200,currency:'USD',cadence:'monthly',startsAt:now-day,source:{type:'receipt',reference:'PRIVATE_INVOICE_REFERENCE',checkedAt:now}},{id:'missing',vendor:'Provider',label:'PRIVATE_PENDING_ANNOTATION',kind:'pending',scope:'shared',category:'electricity',source:{type:'owner_estimate',reference:'PRIVATE_INVOICE_REFERENCE',checkedAt:now}}]})
  const th=first.agent('Dibs','Intake','D',binding),member=first.one('select owner from threads where id=?',th).owner
  const firstTask=first.message(th,'PRIVATE_FIXTURE_SECRET never share this transcript')
  const secondTask=first.message(th,'other private task')
  first.run("update tasks set state='completed' where id=?",firstTask)
  first.run("update tasks set state='blocked' where id=?",secondTask)
  const tokens={input:70,cached:40,output:30,reasoning:0,total:100,cost:.01}
  record(first,member,firstTask,now-day,'gpt-6.2-sol',100,'ok',tokens)
  record(first,member,firstTask,now-day+1,'gpt-6.2-sol',300,'ok',{...tokens,cost:.02})
  record(first,member,secondTask,now-day+2,'gpt-6.2-sol',500,'failed')
  record(first,member,secondTask,now-8*day,'gpt-6.2-sol',200,'ok',{input:70,cached:40,output:30,reasoning:0,total:100})
  const other=second.agent('Triage','Read triage','T',binding),otherMember=second.one('select owner from threads where id=?',other).owner
  record(second,otherMember,null,now-day,'gpt-6-luna',42,'ok',tokens)
  const direct=principal(workshop,resident.thread,'Compare the Pack model cohorts.')
  const result=await invoke(workshop,direct.principal,'workshop.model_metrics',{asOf:now,days:7,limit:1})
  assert.equal(result.outcome,'ok',result.summary)
  const data=result.data as ReturnType<typeof workshopModelMetrics>
  assert.equal(data.totalCohorts,2);assert.equal(data.nextOffset,1);assert.equal(data.coverage.current.calls,4);assert.equal(data.coverage.current.measured,3)
  const [cohort]=data.cohorts
  assert.equal(cohort.pack,first.id);assert.equal(cohort.memberName,'Dibs');assert.deepEqual(cohort.personalBinding,binding);assert.equal(cohort.current!.calls,3);assert.equal(cohort.current!.knownTasks,2);assert.equal(cohort.current!.completedTasks,1);assert.equal(cohort.current!.failed,1);assert.equal(cohort.current!.measured,2);assert.equal(cohort.current!.reportedUsd,.03);assert.equal(cohort.current!.reportedCostCalls,2);assert.equal(cohort.current!.p50Ms,100);assert.equal(cohort.current!.p90Ms,300);assert.equal(cohort.previous!.reportedUsd,null)
  const center=new CommandCenterCosts()
  const costs=center.read(root,workshop,now)
  assert.equal(costs.pool.runRateMonthly,200)
  assert.equal(costs.priorPool.runRateMonthly,0)
  assert.equal(costs.evidence?.coverage.current.calls,4)
  assert.equal(costs.evidence?.cohorts[0].member,'Dibs')
  assert.equal(costs.evidence?.cohorts[0].current?.p50Ms,100)
  assert.equal(costs.meter?.target.thread,resident.thread)
  assert.equal(costs.meter?.recommendation,null)
  assert.doesNotMatch(JSON.stringify(costs),/PRIVATE_FIXTURE_SECRET|other private task|PRIVATE_INVOICE_REFERENCE|PRIVATE_PENDING_ANNOTATION/)
  assert.deepEqual(costs.missing,['electricity: 1 pending'])
  let attempts=0
  const backoff=new CommandCenterCosts(()=>{if(++attempts>1)throw Error('fixture fault');return costs.evidence!})
  backoff.read(root,workshop,now)
  const stale=backoff.read(root,workshop,now+300_000)
  assert.equal(stale.evidence?.asOf,now)
  assert.ok(stale.evidenceError)
  backoff.read(root,workshop,now+300_001)
  backoff.read(root,workshop,now+300_002)
  assert.equal(attempts,2)
  assert.equal(center.read(root,workshop,now+1).evidence?.asOf,now)
  assert.equal(center.read(root,workshop,now+300_000).evidence?.asOf,now+300_000)
  assert.equal(center.read(root,undefined,now).evidence,null)
  assert.equal(center.read(root,undefined,now).pool.runRateMonthly,200)
  assert.ok(runtimeCommands.has('commandCenterCost'))
  assert.equal(mayRun('admin','commandCenterCost'),true)
  for(const role of ['operator','member','viewer'] as const) assert.equal(mayRun(role,'commandCenterCost'),false)
  assert.equal(data.ownerCosts.pool.runRateMonthly,200)
  assert.equal(data.ownerCosts.attributed.runRateMonthly,0)
  assert.equal(cohort.current!.referencePricedCalls,2)
  assert.ok(Math.abs(cohort.current!.apiReferenceUsd!-0.000728)<1e-10)
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE_FIXTURE_SECRET|other private task|PRIVATE_INVOICE_REFERENCE/)
  assert.doesNotMatch(JSON.stringify(data),new RegExp(firstTask))
  const page=workshopModelMetrics(workshop,{asOf:now,days:7,offset:data.nextOffset!,limit:1});assert.equal(page.cohorts[0].pack,second.id);assert.equal(page.nextOffset,null);assert.equal(page.cohorts[0].current!.knownTasks,0);assert.equal(page.cohorts[0].previous,null)
  assert.equal(workshopModelMetrics(workshop,{asOf:now,pack:second.id}).totalCohorts,1)
  assert.equal(workshopModelMetrics(workshop,{asOf:now,member}).totalCohorts,1)
  assert.throws(()=>workshopModelMetrics(workshop,{pack:uuid()}),/unavailable/)
  assert.equal((await invoke(workshop,{...direct.principal,externalConversation:true},'workshop.model_metrics',{})).outcome,'denied')
  workshop.finish(direct.task,'completed')
  const impostor=workshop.agent('Meter copy','Model advisor','M',binding),own=principal(workshop,impostor,'Read model metrics')
  assert.equal((await invoke(workshop,own.principal,'workshop.model_metrics',{})).outcome,'denied')
  const ordinary=principal(second,other,'Read model metrics')
  assert.equal((await invoke(second,ordinary.principal,'workshop.model_metrics',{})).outcome,'denied')
})

test('Meter is idempotent and a native owner routine can read aggregate data after restart', async t=>{
  const {workshop,resident,packs,dir}=fixture(t)
  assert.deepEqual(installModelAdvisor(workshop),resident)
  const schedule=createOwnerRoutine(workshop,{member:resident.member,instruction:'Review model cohorts and suggest a verified next candidate.',everyMinutes:360,firstAt:now+5_000},now)
  assert.equal(schedule.member,resident.member)
  const saved=chatRoutineList(workshop,resident.thread)[0]
  assert.equal(saved.everyMinutes,360)
  const id=workshop.id
  packs.delete(workshop);workshop.db.close()
  const reopened=new Pack(dir,id)
  packs.add(reopened);connectWorkshop(packs)
  assert.deepEqual(modelAdvisor(reopened),resident)
  assert.deepEqual(installModelAdvisor(reopened),resident)
  assert.equal(chatRoutineList(reopened,resident.thread)[0].id,saved.id)
  const tick=dispatchChatRoutine(reopened,now+6000)
  assert.ok(tick)
  const task=reopened.claim()!
  assert.equal(task.owner,resident.member)
  const run=uuid();reopened.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  const scheduledPrincipal=agentPrincipal(reopened,task,run)
  const result=await invoke(reopened,scheduledPrincipal,'workshop.model_metrics',{asOf:now,days:7})
  assert.equal(result.outcome,'ok',result.summary)
  assert.equal((result.data as ReturnType<typeof workshopModelMetrics>).totalCohorts,0)
  assert.equal((result.data as ReturnType<typeof workshopModelMetrics>).coverage.current.reportedUsd,null)
  const brief={stream:'meter-model-advice',title:'Model recommendations',changes:[]}
  const quiet=await invoke(reopened,scheduledPrincipal,'work.brief',brief)
  assert.equal(quiet.outcome,'ok',quiet.summary)
  assert.equal((quiet.data as {changed:boolean}).changed,false)
  assert.equal(reopened.one('select changed from work_brief_runs where task=?',task.id).changed,0)
  assert.equal(reopened.rows("select 1 from live_messages where thread=? and app='Brief'",resident.thread).length,0)
  reopened.finish(task,'completed')
  assert.equal(dispatchChatRoutine(reopened,now+6000),undefined)
  const recommendation={...brief,changes:[{key:'intake-haiku',change:'Trial Haiku for intake',impact:'Matched fixture passed; keep Sol available for escalation'}]}
  const submit=async(p:Pack)=>{
    const next=chatRoutineList(p,resident.thread)[0].nextAt!
    assert.ok(dispatchChatRoutine(p,next))
    const task=p.claim()!,run=uuid()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    const r=await invoke(p,agentPrincipal(p,task,run),'work.brief',recommendation)
    assert.equal(r.outcome,'ok',r.summary)
    p.finish(task,'completed')
    return (r.data as {changed:boolean;card:string}).changed
  }
  assert.equal(await submit(reopened),true)
  const costCenter = new CommandCenterCosts().read(join(dir,'..'),reopened,Date.now())
  assert.equal(costCenter.meter?.recommendation?.changes[0].title,'Trial Haiku for intake')
  assert.equal(costCenter.meter?.recommendation?.target.thread,resident.thread)
  const original=reopened.one("select id,revision from live_messages where thread=? and app='Brief'",resident.thread)
  packs.delete(reopened);reopened.db.close()
  const again=new Pack(dir,id);packs.add(again);connectWorkshop(packs)
  assert.equal(await submit(again),false)
  assert.deepEqual(again.one("select id,revision from live_messages where thread=? and app='Brief'",resident.thread),original)
})


test('registered Gauge records matched acceptance and provenance without manufacturing cash savings',async t=>{
  const {workshop,resident,root}=fixture(t)
  const {thread,member}=registeredModelEvaluator(workshop)!
  const turn=principal(workshop,thread,'Compare three identical Dexter acceptance fixtures.')
  const data={key:'dexter-fact-summaries',subject:'Dexter fact summaries',cases:3,baseline:{provider:'codex-account',model:'gpt-6.2-astra',attempted:3,accepted:3,referenceUsd:0.35,referencePricedCases:3},candidate:{provider:'claude-code',model:'claude-haiku-5-5',attempted:3,accepted:2,referenceUsd:0.00318,referencePricedCases:3,p50Ms:4758,p90Ms:5315},acceptance:'Preserve facts and uncertain states.',finding:'Candidate reported unconfirmed activation as not activated.'}
  assert.equal((await invoke(workshop,turn.principal,'workshop.model_evaluation',data)).outcome,'ok')
  assert.equal(modelEvaluations(workshop).length,0,'in-progress evaluator reports are not receiving evidence')
  const failed=await invoke(workshop,turn.principal,'workshop.model_evaluation',{...data,subject:'Confidential evaluation annotation',candidate:{...data.candidate,accepted:4}})
  assert.notEqual(failed.outcome,'ok')
  assert.match(failed.summary,/candidate: Measurements must fit the matching fixture count/)
  assert.doesNotMatch(failed.summary,/Confidential evaluation annotation/)
  const unpriced=await invoke(workshop,turn.principal,'workshop.model_evaluation',{...data,baseline:{...data.baseline,referencePricedCases:undefined}})
  assert.match(unpriced.summary,/baseline: Reference dollars require the number of cases with measured prices/)
  assert.ok(workshop.rows("select input from toolkit_failure_inputs where input like '%Confidential evaluation annotation%'").length,'failed input is retained for authorized therapy')
  workshop.event(thread,turn.task.id,member,'text',{text:'Completed three matched fixtures.',segment:turn.principal.run})
  workshop.finish(turn.task,'completed')
  const [result]=modelEvaluations(workshop)
  assert.equal(result.verdict,'acceptance_failed')
  assert.equal(result.referenceReduction,null,'failed work cannot establish savings')
  assert.equal(result.cashSavingsUsd,null)
  assert.equal(result.target.thread,thread)
  assert.equal(new CommandCenterCosts().read(root,workshop).evaluations[0].candidate.accepted,2)
  assert.throws(()=>recordModelEvaluation(workshop,turn.task.id,data,'a'.repeat(48)),/does not match/)
  const accepted={...data,key:'full-pricing',candidate:{...data.candidate,accepted:3}}
  recordModelEvaluation(workshop,turn.task.id,accepted,undefined,turn.principal.run)
  assert.ok(Math.abs(modelEvaluations(workshop).find(x=>x.key==='full-pricing')!.referenceReduction!-0.34682)<1e-8)
  recordModelEvaluation(workshop,turn.task.id,{...accepted,key:'partial-pricing',candidate:{...accepted.candidate,referencePricedCases:2}},undefined,turn.principal.run)
  assert.equal(modelEvaluations(workshop).find(x=>x.key==='partial-pricing')!.referenceReduction,null)
  const source=workshop.one("select id from events where task=? and author='owner' and kind='text'",turn.task.id).id
  const report=saveOwnerReportPage(workshop,{id:turn.task.id,thread,owner:member,root:turn.task.root},turn.principal.run,source,'Saved exact Gauge evaluation.')!
  const event=workshop.event(thread,turn.task.id,member,'text',{text:`[Open report](#owner-page/${report})`,ownerPage:report,segment:turn.principal.run})
  recordModelEvaluation(workshop,turn.task.id,data,report)
  const imported=modelEvaluations(workshop).find(x=>x.key===data.key&&x.provenance==='owner_transcribed')!
  assert.equal(imported.target.event,event)
  assert.equal(imported.report,report)
  assert.ok(modelEvaluations(workshop).some(x=>x.key===data.key&&x.provenance==='gauge_recorded'))
  workshop.run('insert into hidden_messages(event) values(?)',event)
  assert.ok(!modelEvaluations(workshop).some(x=>x.report===report))
  assert.throws(()=>recordModelEvaluation(workshop,turn.task.id,data,report),/unavailable/)
  const strangerThread=workshop.agent('Cost Data Observer','Read only','O',binding)
  const stranger=principal(workshop,strangerThread,'Read generic Pack data.')
  const raw=await invoke(workshop,stranger.principal,'pack.query',{sql:'select body from model_evaluation_records'})
  assert.notEqual(raw.outcome,'ok')
  const schema=await invoke(workshop,stranger.principal,'pack.schema',{})
  assert.doesNotMatch(JSON.stringify(schema.data),/model_evaluation_records|toolkit_failure_inputs/)
  assert.notEqual((await invoke(workshop,stranger.principal,'pack.query',{sql:'select input from toolkit_failure_inputs'})).outcome,'ok')
  workshop.finish(stranger.task,'completed')
  const other=principal(workshop,resident.thread,'Ordinary Meter reads evidence.')
  assert.equal((await invoke(workshop,other.principal,'workshop.model_evaluation',data)).outcome,'denied')
  assert.equal((await invoke(workshop,other.principal,'workshop.model_metrics',{})).outcome,'ok')
})
