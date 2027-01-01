import { z } from 'zod'
import { KitError } from '../toolkit/contracts.ts'
import { describeInputError } from '../toolkit/input-errors.ts'
import type { Pack } from '../store.ts'
import { scrub } from '../credential-redaction.ts'
import { readOwnerReportPage } from '../owner-report-page.ts'
import { workshopOf } from './workspace.ts'

import { modelEvaluationInput, type Evaluation } from './model-evaluation-schema.ts'

export function registeredModelEvaluator(w: Pack) {
  if (workshopOf(w)!==w || !w.rows("select 1 from sqlite_schema where name='workshop_engineer' and type='table'").length) return undefined
  return w.rows(`select e.member,h.id thread from workshop_engineer e join active_agents a on a.id=e.member
    join app_threads h on h.owner=e.member and h.peer is null
    where e.id=1 and not exists(select 1 from groups g where g.id=h.id) order by h.id limit 1`)[0] as {member:string;thread:string}|undefined
}

export function installModelEvaluations(w: Pack) {
  w.db.exec(`create table if not exists model_evaluation_records(
    task text not null references tasks, key text not null, evaluator text not null references agents,
    report text, segment text not null, source_event text, provenance text not null, body text not null, updated integer not null, primary key(task,key,provenance));
    create index if not exists model_evaluation_placement on model_evaluation_records(
      json_extract(body,'$.cohort.taskClass'),json_extract(body,'$.baseline.provider'),json_extract(body,'$.baseline.model'),updated desc)
      where provenance='gauge_recorded' and json_valid(body)`)
}

export function recordModelEvaluation(w: Pack, task:string, raw:unknown, report?:string, segment?:string, now=Date.now()) {
  const evaluator=registeredModelEvaluator(w)
  const source=w.rows('select owner,thread,state from tasks where id=?',task)[0]
  if(!evaluator||!source||source.owner!==evaluator.member||source.thread!==evaluator.thread) throw new KitError('failed','A registered Gauge personal evaluation task is required.')
  const provenance=report?'owner_transcribed':'gauge_recorded'
  let sourceEvent:string|undefined
  if(report){
    const saved=readOwnerReportPage(w,report)
    if(!saved||saved.task!==task) throw new KitError('failed','The saved Gauge report does not match the evaluation task or is unavailable.')
    segment=String(saved.segment)
    sourceEvent=w.rows(`select e.id from events e where e.task=? and e.thread=? and e.author=? and json_extract(e.body,'$.ownerPage')=?
      and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid desc limit 1`,task,source.thread,evaluator.member,report)[0]?.id
    if(!sourceEvent) throw new KitError('failed','The saved report has no visible Gauge receipt.')
  } else {
    if(!segment||!w.rows('select 1 from segments where id=? and task=? and thread=?',segment,task,source.thread).length) throw new KitError('failed','The Gauge evaluation segment is unavailable.')
    sourceEvent=w.rows(`select e.id from events e where e.task=? and e.thread=? and e.author='owner' and e.kind='text'
      and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid limit 1`,task,source.thread)[0]?.id
  }
  const scheduled=isScheduledComparison(w,task)
  const parsed=modelEvaluationInput.safeParse(scheduled ? withoutClaimedMeasurements(raw) : raw)
  if(!parsed.success) throw new KitError('failed','Correct the comparison ('+[...new Set(parsed.error.issues.map(issue=>
    issue.code==='custom' ? [...issue.path,issue.message].join(': ') : describeInputError(modelEvaluationInput,new z.ZodError([issue]),raw)))].join(' ').slice(0,600)+').')
  const input=parsed.data
  if(scrub(JSON.stringify(input))!==JSON.stringify(input)) throw new KitError('failed','Remove credential material from the evaluation.')
  installModelEvaluations(w)
  if(scheduled) verifyScheduledComparison(w,task,input)
  w.run(`insert into model_evaluation_records values(?,?,?,?,?,?,?,?,?) on conflict(task,key,provenance) do update set report=excluded.report,segment=excluded.segment,source_event=excluded.source_event,body=excluded.body,updated=excluded.updated`,task,input.key,evaluator.member,report??null,segment!,sourceEvent??null,provenance,JSON.stringify(input),now)
  return {task,key:input.key,recordedAt:now}
}

function isScheduledComparison(w:Pack,task:string) {
  return w.rows(`select 1 from chat_routine_ticks x join chat_routines r on r.id=x.routine
    join events e on e.task=r.request_task and e.author='owner' and e.kind='text'
    where x.task=? and json_extract(e.body,'$.modelEvaluationRoutine')=1`,task).length>0
}

// Scheduled comparisons take these values from receipts. An evaluator's
// placeholders for them must not reject an otherwise valid grade.
const receiptMeasurements=new Set(['p50Ms','p90Ms','tokens','referenceUsd','referencePricedCases','reportedUsd','reportedCostCalls'])
function withoutClaimedMeasurements(raw:unknown):unknown {
  if(!raw||typeof raw!=='object') return raw
  const entry:Record<string,unknown>={...raw}
  for(const name of ['baseline','candidate']) {
    const sample=entry[name]
    if(sample&&typeof sample==='object') entry[name]=Object.fromEntries(Object.entries(sample).filter(([field])=>!receiptMeasurements.has(field)))
  }
  return entry
}

// An owner-enrolled occurrence contributes the actual pair it just ran. The
// evaluator grades the replies; identity, measurements and receipt coverage
// come from the execution record, including failed provider attempts.
function verifyScheduledComparison(w:Pack,task:string,input:Evaluation) {
  const workers=w.rows(`select t.id,t.state,b.binding,c.answer from model_evaluation_workers b
    join tasks t on t.id=b.task join consultations c on c.child=t.id where t.parent=?`,task)
  // The workers ran in this Workshop. Keep its explicit scope so that this
  // grade cannot become shared evidence for placement in another Pack.
  if(input.cohort?.member || (input.cohort?.pack && input.cohort.pack!==w.id))
    throw new KitError('failed','Scheduled comparisons can target only this Workshop or a shared task class, never a member.')
  if(workers.length!==2 || input.cases!==1)
    throw new KitError('failed','Record this occurrence as one shared matched comparison with both worker receipts.')
  if(w.rows("select 1 from model_evaluation_records where task=? and provenance='gauge_recorded' and key<>?",task,input.key).length)
    throw new KitError('failed','Use the existing comparison key to update this occurrence’s grade.')
  const selected=new Set<string>()
  for(const sample of [input.baseline,input.candidate]) {
    const same=(binding:{provider:string;model:string;effort?:string|null})=>
      binding.provider===sample.provider && binding.model===sample.model && (binding.effort??'')===(sample.effort??'')
    const worker=workers.find(row=>same(JSON.parse(row.binding)))
    if(!worker || selected.has(worker.id)) throw new KitError('failed','The comparison must identify both distinct pinned models.')
    selected.add(worker.id)
    const usage=w.rows('select provider,model,effort,tier,ms,total,measured,cost,outcome from model_usage where task=?',worker.id)
    if(usage.some(row=>!same(row as Parameters<typeof same>[0]) || row.tier!=='standard'))
      throw new KitError('failed','A comparison worker ran another model or tier. Do not qualify this comparison.')
    if(sample.attempted!==Number(usage.length>0) || sample.accepted &&
      (worker.state!=='completed' || !worker.answer || !usage.some(row=>row.outcome==='ok')))
      throw new KitError('failed','The claimed attempts or acceptance do not match the receiving reply and execution receipts.')
    const duration=usage.length && usage.every(row=>typeof row.ms==='number') ? usage.reduce((sum,row)=>sum+row.ms,0) : undefined
    sample.p50Ms=duration
    sample.p90Ms=duration
    sample.tokens=usage.length && usage.every(row=>row.measured===1) ? usage.reduce((sum,row)=>sum+row.total,0) : undefined
    const priced=usage.length>0 && usage.every(row=>typeof row.cost==='number')
    sample.reportedUsd=priced ? usage.reduce((sum,row)=>sum+row.cost,0) : undefined
    sample.reportedCostCalls=priced ? 1 : undefined
    sample.referenceUsd=undefined
    sample.referencePricedCases=undefined
  }
}

function comparison(entry:Evaluation) {
  const complete=entry.baseline.attempted===entry.cases&&entry.candidate.attempted===entry.cases
  const accepted=complete&&entry.baseline.accepted===entry.cases&&entry.candidate.accepted===entry.cases
  const verdict=accepted?'accepted':entry.candidate.attempted===entry.cases&&entry.candidate.accepted<entry.cases?'acceptance_failed':!complete?'incomplete':'acceptance_failed'
  const referenceReduction=accepted&&entry.baseline.referencePricedCases===entry.cases&&entry.candidate.referencePricedCases===entry.cases&&entry.baseline.referenceUsd!==undefined&&entry.candidate.referenceUsd!==undefined
    ? entry.baseline.referenceUsd-entry.candidate.referenceUsd : null
  return {verdict,referenceReduction,cashSavingsUsd:null}
}

type PlacementFilter = { taskClass: NonNullable<Evaluation['cohort']>['taskClass']; pack: string; member: string; baseline: Evaluation['baseline']['provider']; model: string }

export function modelEvaluations(w: Pack | undefined, filter?: PlacementFilter) {
  if(!w||!w.rows("select 1 from sqlite_schema where name='model_evaluation_records' and type='table'").length) return []
  const evaluator = filter ? registeredModelEvaluator(w) : undefined
  if (filter && !evaluator) return []
  const scoped = filter ? `and r.evaluator=? and r.provenance='gauge_recorded' and json_valid(r.body)
    and json_extract(r.body,'$.cohort.taskClass')=?
    and (json_extract(r.body,'$.cohort.pack') is null or json_extract(r.body,'$.cohort.pack')=?)
    and (json_extract(r.body,'$.cohort.member') is null or json_extract(r.body,'$.cohort.member')=?)
    and json_extract(r.body,'$.baseline.provider')=? and json_extract(r.body,'$.baseline.model')=?` : ''
  const params = filter ? [evaluator!.member,filter.taskClass,filter.pack,filter.member,filter.baseline,filter.model] : []
  return w.rows(`select r.*,t.thread,(select e.id from events e where e.task=t.id and e.thread=t.thread and e.author=t.owner
    and e.kind='text' and json_extract(e.body,'$.segment')=r.segment and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid desc limit 1) event
    from model_evaluation_records r join tasks t on t.id=r.task where t.state in ('completed','blocked','interrupted') ${scoped} order by r.updated desc,r.rowid desc limit ?`,...params,filter?100:20).flatMap(row=>{
    if(row.report && !readOwnerReportPage(w,String(row.report))) return []
    if(row.source_event && w.rows('select 1 from hidden_messages where event=?',row.source_event).length) return []
    let body:unknown
    try {body=JSON.parse(row.body)} catch {return []}
    const parsed=modelEvaluationInput.safeParse(body)
    if(!parsed.success) return []
    const event=row.report?row.source_event:row.event??row.source_event
    return [{...parsed.data,...comparison(parsed.data),provenance:row.provenance as 'owner_transcribed'|'gauge_recorded',...(row.report&&{report:String(row.report)}),updated:Number(row.updated),target:{pack:w.id,thread:String(row.thread),...(event&&{event:String(event)})}}]
  })
}
