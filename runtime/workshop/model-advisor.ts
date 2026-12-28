import type { Pack } from '../store.ts'
import { dirname } from 'node:path'
import { installModelEvaluations, modelEvaluations } from './model-evaluations.ts'
import { readCostReport } from '../cost-ledger.ts'
import { pricing, readPrices } from '../model-prices.ts'
import { setConversationMode } from '../conversation-profile.ts'
import { saveTeammateProfile } from '../teammate-profile.ts'
import { workshopIdentity, workshopOf, workshopPacks } from './workspace.ts'

export const modelAdvisorRole = [
  'You are Meter, the Workshop model performance advisor. Treat model choice as an ongoing measurement problem across the owner’s Packs. Your job is to recommend suitable model bindings and bounded task classes with evidence; the owner makes model changes.',
  'Use workshop.model_metrics for comparable current and previous windows, separating each Pack, member, provider, model, effort, surface and tier. Page through the returned cohorts using the same asOf. Report sample sizes, measured coverage, completed and failed tasks, provider latency, tokens and actual reported cost. A successful model call or completed task is not a quality review. Use cost ledger cash commitments and API reference prices separately. Account-backed usage has no exact per-call cash charge without a receipt. Read matchedEvaluations for Gauge’s recorded acceptance and reference comparisons; failed or incomplete acceptance does not establish a saving.',
  'Prioritize high-volume cohorts with meaningful changes or recurrent failures. When a cohort’s failures.over is true the problem has ended, so do not recommend acting on it. Treat fewer than about 30 comparable completed tasks (or successful chat turns, when assessing quick chat) as preliminary, and require matched acceptance evidence for a firm model-switch recommendation. Start with a few targeted, representative matched cases and expand only when uncertainty or risk warrants it; do not confuse the observational sample size with the size of a paid benchmark. Adapt the sample size to task frequency and risk. Never infer savings from different task mixes or missing data. Compare the exact available provider/model and recommend a bounded canary with a verified baseline, acceptance checks, escalation conditions and rollback. Coordinate Gauge on the specific missing matched evaluation and Aegis on model availability when useful; avoid duplicate evaluations.',
  'Check new data on the owner’s recurring schedule and on demand. On every scheduled review call work.brief once with stream meter-model-advice and title Model recommendations. Only include material, evidence-backed recommendations or regressions as changes with stable keys; submit an empty changes list when evidence is preliminary or no recommendation has materially changed. Do not change the brief just to refresh a timestamp or denominator. Wolfpack retains the card and suppresses empty or identical scheduled replies. On demand, answer directly in the owner chat, including insufficient evidence. Retain material recommendations and their evidence in memory for follow-up. Publish a report Page only when asked, using authorized audience and cleared data. Do not change agent bindings, permissions, production configuration or external systems.',
].join(' ')

const profile = {
  specialties: 'Model selection, usage analysis and quality-gated canaries',
  ownership: 'Monitor model performance across Packs\nRank evidence-backed model recommendations\nFollow canaries and regressions with Gauge',
  description: 'Meter compares real Pack model usage and proposes faster or cheaper bindings when comparable evidence supports a change.',
  dayToDay: 'Review model cohorts and coverage\nIdentify high-value model candidates\nTrack matched checks and follow-up results',
}

export function modelAdvisor(w: Pack): { member: string; thread: string } | undefined {
  if (!workshopIdentity(w) || !w.rows("select 1 from sqlite_schema where name='workshop_model_advisor' and type='table'").length) return
  const resident = w.rows(`select r.member,r.thread from workshop_model_advisor r
    join active_agents a on a.id=r.member join app_threads t on t.id=r.thread and t.owner=a.id
    where r.id=1 and t.peer is null and not exists(select 1 from groups g where g.id=t.id)`)[0]
  if (resident) return { member: resident.member, thread: resident.thread }
}

export function installModelAdvisor(w: Pack) {
  const workshop = workshopIdentity(w)
  if (!workshop) return
  return w.tx(() => {
    installModelEvaluations(w)
    w.db.exec(`create table if not exists workshop_model_advisor(
      id integer primary key check(id=1), member text not null references agents,
      thread text not null references threads)`)
    if (w.rows('select 1 from workshop_model_advisor where id=1').length) return modelAdvisor(w)
    let name = 'Meter'
    for (let suffix = 2; w.rows('select 1 from agents where name=? collate nocase', name).length; suffix++) name = 'Meter ' + suffix
    const binding = JSON.parse(w.one('select binding from threads where id=?',workshop.thread).binding)
    const thread = w.agent(name, modelAdvisorRole, 'M', binding)
    const member = w.one('select owner from threads where id=?',thread).owner as string
    saveTeammateProfile(w,member,profile.specialties,profile.ownership,profile)
    setConversationMode(w,member,'execute')
    w.run('insert into workshop_model_advisor values(1,?,?)',member,thread)
    return { member, thread }
  })
}

const day = 86_400_000
// Weekly totals keep counting an outage for days after it ends.
export const failuresOver = { quietMs: day / 2, successes: 5 }
const dimensions = 'period,member,provider,model,effort,surface,tier'

// The only projected fields are cohort dimensions and aggregate telemetry. No
// task input, event body, transcript, credential, or raw task ID crosses Packs.
const cohortSql = `with observations as (
    select case when u.at>=? then 'current' else 'previous' end period,
      coalesce(u.member,'') member,u.provider,u.model,coalesce(u.effort,'') effort,u.surface,u.tier,
      u.measured,u.input,u.cached,u.output,u.total,u.ms,u.outcome,u.cost,u.at,u.task,t.state taskState
    from model_usage u left join tasks t on t.id=u.task
    where u.at>=? and u.at<? and (? is null or u.member=?)
  ), cohorts as (
    select ${dimensions}, count(*) calls, sum(outcome='ok') ok,
      sum(outcome='failed') failed,sum(outcome='stopped') stopped,sum(outcome='suspended') suspended,
      sum(outcome='failed' and total=0) failedBeforeStarting,max(case when outcome='failed' then at end) lastFailedAt,
      count(distinct case when outcome='failed' then date(at/1000,'unixepoch') end) failedDays,
      sum(measured=1) measured,sum(input) inputTokens,sum(max(input-cached,0)) uncachedTokens,sum(cached) cachedTokens,
      sum(output) outputTokens,sum(total) totalTokens,sum(ms) providerMs,
      count(cost) reportedCostCalls,sum(cost) reportedUsd,
      count(distinct case when taskState is not null then task end) knownTasks,
      count(distinct case when taskState='completed' then task end) completedTasks,
      count(distinct case when taskState in ('blocked','failed','interrupted','cancelled') then task end) unsuccessfulTasks
    from observations group by ${dimensions}
  ), ranked as (
    select ${dimensions},ms,row_number() over (partition by ${dimensions} order by ms) rank,
      count(*) over (partition by ${dimensions}) samples
    from observations where outcome='ok' and ms is not null
  ), latency as (
    select ${dimensions},max(samples) latencySamples,
      max(case when rank=(samples+1)/2 then ms end) p50Ms,
      max(case when rank=(samples*9+9)/10 then ms end) p90Ms
    from ranked group by ${dimensions}
  ) select cohorts.*,coalesce(latencySamples,0) latencySamples,p50Ms,p90Ms
    from cohorts left join latency using(${dimensions})
    order by member,provider,model,effort,surface,tier,period`

type ModelMetricRequest = { days?: number; asOf?: number; pack?: string; member?: string; offset?: number; limit?: number }

export function workshopModelMetrics(w: Pack, args: ModelMetricRequest, now = Date.now()) {
  if (workshopOf(w) !== w || !modelAdvisor(w)) throw Error('Workshop model advisor is unavailable.')
  const days = args.days ?? 7, asOf = args.asOf ?? now, offset = args.offset ?? 0, limit = args.limit ?? 50
  if (!Number.isInteger(days) || days < 1 || days > 14 || !Number.isSafeInteger(asOf) || asOf < days * 2 * day || asOf > now ||
    !Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid model metrics window or page.')
  const packs = workshopPacks(w).sort((a,b) => a.id.localeCompare(b.id))
  const selected = args.pack ? packs.filter(p => p.id===args.pack) : packs
  if (!selected.length) throw Error('Pack is unavailable in this Workshop.')
  const currentSince = asOf-days*day, previousSince = currentSince-days*day
  const root=dirname(dirname(w.dir))
  const {file:priceFile,error:priceError}=readPrices(root)
  const referencePricing=pricing(priceFile)
  const rates=new Map(referencePricing.prices.map(p=>[p.provider+'\0'+p.model,p]))
  type Totals = {calls:number; measured:number; reportedCostCalls:number; reportedUsd:number|null; referencePricedCalls:number; apiReferenceUsd:number|null} & Record<string, unknown>
  type Cohort = {pack:string; packName:string; member:string; memberName:string; provider:string; model:string;
    effort:string; surface:string; tier:string; personalBinding:{provider:string;model:string;effort?:string}|null; current:Totals|null; previous:Totals|null;
    failures?:{lastAt:number;days:number;beforeStarting:number;packSuccessesSince:number;over:boolean}}
  const cohorts: Cohort[] = []
  for (const pack of selected) {
    const packName = String(pack.one('select name from pack').name)
    const names = new Map(pack.rows('select id,name from agents').map(a=>[a.id,a.name]))
    const bindings = new Map(pack.rows(`select owner,binding from app_threads where peer is null
      and id not in(select id from groups)`).map(h=>{
        const binding=JSON.parse(h.binding)
        const {provider,model,effort}=binding
        return [h.owner,{provider,model,...(effort?{effort}:{})}]
      }))
    const byKey = new Map<string,Cohort>()
    const successesSince = (provider:string,surface:string,at:number) => Number(pack.one(
      "select count(*) n from model_usage where provider=? and surface=? and outcome='ok' and at>? and at<?",provider,surface,at,asOf).n)
    for (const row of pack.rows(cohortSql,currentSince,previousSince,asOf,args.member??null,args.member??null)) {
      const {period,member,provider,model,effort,surface,tier,...totals} = row
      const key = JSON.stringify([member,provider,model,effort,surface,tier])
      let cohort = byKey.get(key)
      if (!cohort) {
        cohort = {pack:pack.id,packName,member,memberName:names.get(member)??'Owner and system',
          provider,model,effort,surface,tier,personalBinding:bindings.get(member)??null,current:null,previous:null}
        byKey.set(key,cohort)
      }
      const rate=rates.get(provider+'\0'+model)??rates.get(provider+'\0*')
      const valued={...totals,referencePricedCalls:rate?totals.measured:0,apiReferenceUsd:rate&&totals.measured
        ? (Number(totals.uncachedTokens)*rate.input+Number(totals.cachedTokens)*rate.cached+Number(totals.outputTokens)*rate.output)/1e6 : null} as Totals
      if (period==='current') {
        cohort.current=valued
        if (totals.failed) {
          const last=Number(totals.lastFailedAt), successes=successesSince(provider,surface,last)
          cohort.failures={lastAt:last,days:Number(totals.failedDays),beforeStarting:Number(totals.failedBeforeStarting),packSuccessesSince:successes,
            over:asOf-last>=failuresOver.quietMs && successes>=failuresOver.successes}
        }
      }
      else cohort.previous=valued
    }
    cohorts.push(...byKey.values())
  }
  // Prioritize high-frequency cohorts so periodic reviews can be small. Stable
  // ties keep pages deterministic for a fixed observation window.
  const volume = (c: Cohort) => (c.current?.calls??0)+(c.previous?.calls??0)
  const orderKey = (c:Cohort) => JSON.stringify([c.pack,c.member,c.provider,c.model,c.effort,c.surface,c.tier])
  cohorts.sort((a,b)=>volume(b)-volume(a)||orderKey(a).localeCompare(orderKey(b)))
  const coverage = (period:'current'|'previous') => cohorts.reduce((sum,c)=>{
    const row=c[period]
    if(row){
      sum.calls+=row.calls;sum.measured+=row.measured;sum.reportedCostCalls+=row.reportedCostCalls;sum.reportedUsd+=(row.reportedUsd??0)
      sum.referencePricedCalls+=row.referencePricedCalls;sum.apiReferenceUsd+=(row.apiReferenceUsd??0)
    }
    return sum
  },{calls:0,measured:0,reportedCostCalls:0,reportedUsd:0,referencePricedCalls:0,apiReferenceUsd:0})
  const measuredCoverage = (period:'current'|'previous') => {
    const c=coverage(period)
    return {...c,reportedUsd:c.reportedCostCalls?c.reportedUsd:null,apiReferenceUsd:c.referencePricedCalls?c.apiReferenceUsd:null}
  }
  const leaders=new Map<string,{pack:string;member:string;provider:string;calls:number;pricedCalls:number;apiReferenceUsd:number}>()
  for(const c of cohorts) {
    if(!c.current) continue
    const key=JSON.stringify([c.pack,c.member,c.provider])
    const total=leaders.get(key)??{pack:c.packName,member:c.memberName,provider:c.provider,calls:0,pricedCalls:0,apiReferenceUsd:0}
    total.calls+=c.current.calls;total.pricedCalls+=c.current.referencePricedCalls;total.apiReferenceUsd+=c.current.apiReferenceUsd??0
    leaders.set(key,total)
  }
  const ownerCosts=readCostReport(root,asOf)
  return {
    asOf, current:{since:currentSince,until:asOf}, previous:{since:previousSince,until:currentSince},
    packs:selected.map(p=>({id:p.id,name:p.one('select name from pack').name})),
    coverage:{current:measuredCoverage('current'),previous:measuredCoverage('previous')},
    ownerCosts:{...ownerCosts,vendors:ownerCosts.vendors.slice(0,20),pending:ownerCosts.pending.slice(0,20),unconverted:ownerCosts.unconverted.slice(0,20),unallocatedLabels:ownerCosts.unallocatedLabels.slice(0,20)},
    costLeaders:[...leaders.values()].filter(x=>x.pricedCalls).sort((a,b)=>b.apiReferenceUsd-a.apiReferenceUsd).slice(0,10),
    matchedEvaluations:modelEvaluations(w),
    costCohortLeaders: cohorts.filter(c => c.current?.referencePricedCalls)
      .sort((a,b)=>(b.current?.apiReferenceUsd??0)-(a.current?.apiReferenceUsd??0)).slice(0,5)
      .map(c=>({pack:c.packName,member:c.memberName,provider:c.provider,model:c.model,effort:c.effort,surface:c.surface,tier:c.tier,
        current:c.current,previous:c.previous,...(c.failures?{failures:c.failures}:{})})),
    referenceBasis:'Current configured standard API token prices, for comparison only. Aggregate turns lack per-request context, speed and cache-write billing detail. Actual receipts and the owner cost ledger stay separate.',
    ...(priceError?{priceError:'Invalid price configuration; using defaults.'}:{}),
    totalCohorts:cohorts.length, offset, nextOffset:offset+limit<cohorts.length?offset+limit:null,
    cohorts:cohorts.slice(offset,offset+limit),
    failureGuidance:'failures.over means the errors stopped and the same provider has worked in that Pack since. Report it as finished, or leave it out: do not recommend a fix or a model change for it. beforeStarting counts calls that failed without using tokens, which points to sign-in, a usage limit or setup rather than the model.',
    interpretation:'Calls are model turns, not independent task-quality grades. Known/completed tasks reflect their current recorded state; chat may have no task ID. Reported USD is null when no cost receipt exists. Latency is successful provider-turn time. Compare like-for-like cohorts and use independent matched acceptance evidence before recommending a switch.',
  }
}
