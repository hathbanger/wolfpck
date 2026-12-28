import { z } from 'zod'
import { bindingSchema, digest, type Pack, uid } from './store.ts'
import { cleanRecoveryTask, recoveryForTask, subscriptionAlternative, subscriptionBindingReady } from './subscription-recovery.ts'
import { modelEvaluations } from './workshop/model-evaluations.ts'
import { modelTaskClass } from './workshop/model-evaluation-schema.ts'
import { workshopOf } from './workshop/workspace.ts'
import { routineOwnerOrigin } from './chat-routines.ts'

type Binding = z.infer<typeof bindingSchema>
const policySchema = z.strictObject({
  primary: subscriptionAlternative,
  taskClass: modelTaskClass,
  candidates: z.array(subscriptionAlternative).max(5),
  automaticCandidates: z.boolean().default(false),
  minimumCases: z.number().int().min(2).max(100).default(30),
  canaryPercent: z.number().int().min(0).max(100).default(20),
  maximumTailRatio: z.number().min(1).max(5).default(1.25),
  maximumCostRatio: z.number().positive().max(5).optional(),
}).refine(value=>value.automaticCandidates || value.candidates.length>0,'Choose candidates or allow evaluated subscription models.')
type Policy = z.infer<typeof policySchema>
type Task = {id:string; root:string; owner:string; thread:string}
type Evaluation = ReturnType<typeof modelEvaluations>[number]
const routeSchema = z.strictObject({
  primary: bindingSchema,
  candidate: bindingSchema.optional(),
  taskClass: modelTaskClass,
  decision: z.enum(['baseline','canary','qualified','rollback','held']),
  reason: z.string(),
  evaluation: z.string().optional(),
  evidenceAt: z.number().optional(),
  failureAt: z.number().optional(),
  rollbackStarted: z.boolean().optional(),
  fallback: bindingSchema.optional(),
})
type Route = z.infer<typeof routeSchema>
type TaskClass = z.infer<typeof modelTaskClass>
const freshFor = 14 * 86_400_000

function parse<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
  try { return schema.parse(JSON.parse(String(value))) } catch { return undefined }
}

function same(a: {provider:string;model:string;effort?:string}, b: {provider:string;model:string;effort?:string}) {
  return a.provider===b.provider && a.model===b.model && a.effort===b.effort
}

export function modelPlacementPolicies(p: Pack) {
  return Object.fromEntries(p.rows('select member,body from model_placement_policies').flatMap(row => {
    const policy = parse(policySchema,row.body)
    return policy ? [[row.member,policy]] : []
  }))
}

export function setModelPlacementPolicy(p: Pack, member: string, raw: unknown) {
  p.one('select id from active_agents where id=?',uid(member))
  if (raw===null) {
    p.run('delete from model_placement_policies where member=?',member)
    return null
  }
  const policy = policySchema.parse(raw)
  const personalBindings=p.rows(`select h.binding from app_threads h where h.owner=? and h.peer is null
    and not exists(select 1 from groups g where g.id=h.id)`,member)
  if (!personalBindings.some(row=>same(policy.primary,bindingSchema.parse(JSON.parse(row.binding)))))
    throw Error('Choose a placement policy for the wolf’s current personal work model.')
  const unique = new Set(policy.candidates.map(candidate => JSON.stringify(candidate)))
  if (unique.size!==policy.candidates.length || policy.candidates.some(candidate=>same(candidate,policy.primary)))
    throw Error('Select distinct candidate models.')
  if (policy.candidates.some(candidate=>candidate.provider==='vercel-token-pass' && !p.rows(
    "select 1 from grants where member=? and scope='vercel-token-pass' and enabled=1",member).length))
    throw Error('Connect Token Pass to this wolf before allowing automatic placement.')
  p.run('insert or replace into model_placement_policies values(?,?)',member,JSON.stringify(policy))
  return policy
}

function policyFor(p:Pack,member:string,primary:Binding,taskClass:TaskClass|undefined) {
  const policy = parse(policySchema,p.rows('select body from model_placement_policies where member=?',member)[0]?.body)
  return policy && policy.taskClass===taskClass && same(policy.primary,primary) ? policy : undefined
}

function costRatio(e:Evaluation) {
  const {baseline,candidate,cases}=e
  if (baseline.reportedCostCalls===cases && candidate.reportedCostCalls===cases && baseline.reportedUsd!==undefined && candidate.reportedUsd!==undefined)
    return baseline.reportedUsd===0 ? candidate.reportedUsd===0 ? 1 : Infinity : candidate.reportedUsd/baseline.reportedUsd
  if (baseline.referencePricedCases===cases && candidate.referencePricedCases===cases && baseline.referenceUsd!==undefined && candidate.referenceUsd!==undefined)
    return baseline.referenceUsd===0 ? candidate.referenceUsd===0 ? 1 : Infinity : candidate.referenceUsd/baseline.referenceUsd
  return undefined
}

function qualification(e:Evaluation,policy:Policy,pack:string,now:number) {
  const {baseline,candidate,cases}=e
  if (now-e.updated>freshFor || baseline.attempted!==cases || candidate.attempted!==cases ||
      baseline.accepted!==cases || candidate.accepted!==cases) return undefined
  const price = costRatio(e)
  if (policy.maximumCostRatio!==undefined && (price===undefined || price>policy.maximumCostRatio)) return undefined
  const latency = baseline.p50Ms && candidate.p50Ms!==undefined ? candidate.p50Ms/baseline.p50Ms : undefined
  if (!(latency!==undefined && latency<1) && !(price!==undefined && price<1)) return undefined
  const tail = baseline.p90Ms && candidate.p90Ms!==undefined ? candidate.p90Ms/baseline.p90Ms : undefined
  if (tail!==undefined && tail>policy.maximumTailRatio) return undefined
  // Shared evidence permits a measured canary; automatic expansion requires
  // the same Pack, exact acceptance and a measured tail.
  const qualified = e.cohort?.pack===pack && cases>=policy.minimumCases && tail!==undefined
  return {qualified, latency:latency??1, price:price??1}
}

function percentile(values:(number|undefined)[],share:number) {
  const known=values.filter(value=>value!==undefined).sort((a,b)=>a-b)
  return known.length===values.length ? known[Math.ceil(known.length*share)-1] : undefined
}

function total(values:(number|undefined)[]) {
  const known=values.filter(value=>value!==undefined)
  return known.length===values.length ? known.reduce((sum,value)=>sum+value,0) : undefined
}

// A scheduled comparison records one case at a time. Count the unbroken run of
// accepted single cases with the same scope, newest first, as one evaluation. A
// miss on either side, stale evidence or a live failure ends the run. The scope
// is never widened: shared cases still cannot promote a model outside the Workshop.
function consecutiveCases(latest:Evaluation,matching:Evaluation[],failedAt:number,now:number):Evaluation {
  if (latest.cases!==1) return latest
  const run:Evaluation[]=[]
  for (const row of matching) {
    if (row.cohort?.pack!==latest.cohort?.pack || row.cohort?.member!==latest.cohort?.member) continue
    if (row.cases!==1 || row.verdict!=='accepted' || row.updated<=failedAt || now-row.updated>freshFor) break
    run.push(row)
  }
  if (run.length<2) return latest
  const pooled=(side:'baseline'|'candidate')=>{
    const samples=run.map(row=>row[side])
    return {...latest[side],attempted:run.length,accepted:run.length,
      p50Ms:percentile(samples.map(row=>row.p50Ms),.5),p90Ms:percentile(samples.map(row=>row.p90Ms),.9),
      tokens:total(samples.map(row=>row.tokens)),
      referenceUsd:total(samples.map(row=>row.referenceUsd)),referencePricedCases:total(samples.map(row=>row.referencePricedCases)),
      reportedUsd:total(samples.map(row=>row.reportedUsd)),reportedCostCalls:total(samples.map(row=>row.reportedCostCalls))}
  }
  return {...latest,cases:run.length,baseline:pooled('baseline'),candidate:pooled('candidate')}
}

function evaluationRows(p:Pack,policy:Policy,member:string) {
  const workshop=workshopOf(p)
  // Comparisons run in the Workshop, so ones without a Pack are its own evidence
  // there. In every other Pack they stay shared.
  const own=workshop?.id===p.id
  return modelEvaluations(workshop,{taskClass:policy.taskClass,pack:p.id,member,baseline:policy.primary.provider,model:policy.primary.model})
    .filter(row=>same(row.baseline,policy.primary))
    .map(row=>own && row.cohort && !row.cohort.pack ? {...row,cohort:{...row.cohort,pack:p.id}} : row)
}

function writeRoute(p:Pack,t:Task,route:Route) {
  p.run('insert or replace into model_placement_routes values(?,?,?,?)',t.id,t.owner,JSON.stringify(route),Date.now())
  if (route.decision!=='baseline') p.event(t.thread,t.id,'system','model_placement',{...route})
}

function priorRoute(p:Pack,task:string) {
  return parse(routeSchema,p.rows('select body from model_placement_routes where task=?',task)[0]?.body)
}

function allowed(policy:Policy,candidate:Binding) {
  return !same(policy.primary,candidate) && (policy.automaticCandidates || policy.candidates.some(option=>same(option,candidate)))
}

function qualifiedNow(p:Pack,policy:Policy,member:string,candidate:Binding,evaluations=evaluationRows(p,policy,member)) {
  if (!allowed(policy,candidate) || !subscriptionBindingReady(p,member,candidate)) return
  const matching=evaluations.filter(row=>same(row.candidate,candidate))
  // Shared evidence can start a canary, but it cannot erase a more specific
  // comparison that has already measured this member or Pack.
  const evaluation=matching.find(row=>row.cohort?.member===member) ??
    matching.find(row=>row.cohort?.pack===p.id) ?? matching.find(row=>!row.cohort?.pack)
  if (!evaluation) return
  const failed = p.rows(`select max(json_extract(body,'$.failureAt')) at from model_placement_routes where member=?
    and json_extract(body,'$.candidate.provider')=? and json_extract(body,'$.candidate.model')=?
    and coalesce(json_extract(body,'$.candidate.effort'),'')=?`,member,candidate.provider,candidate.model,candidate.effort??'')[0]?.at
  if (typeof failed==='number' && failed>=evaluation.updated) return
  const now=Date.now()
  const judgment=qualification(consecutiveCases(evaluation,matching,typeof failed==='number'?failed:0,now),policy,p.id,now)
  return judgment ? {candidate,evaluation,...judgment} : undefined
}

// A task class comes from the original owner instruction, never from the
// worker's role, a retrieved document, an evaluator's claim or an amendment.
// Recognize explicit class declarations and a small set of direct requests.
export function assignmentModelTaskClass(p:Pack,t:Task,objective:string):TaskClass|undefined {
  if (p.rows('select 1 from conversation_work where task=? and revision>1',t.id).length) return
  const source = p.rows(`select 1 from events where task=? and author='owner' and kind='text'
    and json_extract(body,'$.text')=? and json_extract(body,'$.quote') is null`,t.id,objective)[0]
  if (!source) {
    const scheduled=routineOwnerOrigin(p,t.id)
    // The owner routine editor saves the exact entered instruction in the
    // originating owner event. Agent-authored schedule changes cannot assign
    // themselves a cohort.
    if (!scheduled || scheduled.instruction!==objective || !scheduled.original.startsWith('Routine · ') ||
        !scheduled.original.endsWith('\n\n'+objective)) return
  }
  const request = objective.trim().replace(/^(?:please\s+)?(?:this is a read[- ]only (?:task|assignment|job)|read[- ]only (?:task|assignment|job))\s*[.:;]\s*/i,'')
  const declared = /^task class\s*:\s*([a-z-]+)\s*(?=$|[.,:;\n])/i.exec(request)
  if (declared) {
    const parsed=modelTaskClass.safeParse(declared[1].toLowerCase())
    return parsed.success ? parsed.data : undefined
  }
  const direct = request.replace(/^(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i,'')
  if (/^(?:draft|prepare|write|give me|create) (?:me )?(?:(?:a|the|this) )?(?:(?:short|brief|concise|factual|status|daily) )*report\b/i.test(direct)) return 'report-draft'
  if (/^(?:triage\b|classify (?:the |these |supplied )?(?:incidents|issues|tickets|alerts|inbox)\b)/i.test(direct)) return 'triage-draft'
  if (/^(?:calculate|compute|extract|convert)\b/i.test(direct)) return 'routine-read'
  if (/^(?:draft|prepare) (?:a|the) (?:handoff|coordination|delegation)\b/i.test(direct)) return 'coordination-draft'
  if (/^(?:draft|prepare) (?:a|the) (?:research|literature) summary\b/i.test(direct)) return 'research-draft'
  if (/^(?:draft|prepare) (?:a|the) (?:factual|code|document) review\b/i.test(direct)) return 'review-draft'
  if (/^(?:draft|prepare) (?:a|the) (?:support|customer service) (?:reply|response)\b/i.test(direct)) return 'support-draft'
}

function recoverPlacement(p:Pack,t:Task,primary:Binding,old:Route) {
  const excluded=old.candidate!.provider
  const clean=cleanRecoveryTask(p,t)
  // Keep the clean rollback authoritative. Ordinary subscription recovery may
  // use a separate authorized provider, but never the rejected candidate.
  let fallback:Binding|undefined
  if (same(old.primary,primary)) {
    const recovery=recoveryForTask(p,t,primary,excluded)
    if (recovery?.kind==='use') fallback=recovery.binding
    else if (!recovery && subscriptionBindingReady(p,t.owner,primary)) fallback=primary
  }
  if (!clean && (!old.fallback || fallback && !same(old.fallback,fallback))) fallback=undefined
  const ready=!!fallback
  const route:Route={...old,rollbackStarted:true,decision:ready?'rollback':'held',
    reason:ready?'rollback-selected':'rollback-no-authorized-model',...(ready&&{fallback})}
  if (JSON.stringify(route)!==JSON.stringify(old)) writeRoute(p,t,route)
  return fallback ? {kind:'rollback' as const,binding:fallback,route} : {kind:'held' as const,route}
}

export function modelPlacementForTask(p:Pack,t:Task,primary:Binding,taskClass:TaskClass|undefined) {
  const old=priorRoute(p,t.id)
  if (old?.decision==='baseline') return
  if (old?.candidate && (old.decision==='rollback' || old.rollbackStarted)) return recoverPlacement(p,t,primary,old)
  const policy=taskClass ? policyFor(p,t.owner,primary,taskClass) : undefined
  if (old?.candidate) {
    const clean=cleanRecoveryTask(p,t)
    const stillAuthorized=policy && allowed(policy,old.candidate) &&
      subscriptionBindingReady(p,t.owner,old.candidate)
    // A resumed task with recorded activity must stick to its original
    // authorized model. A newer evaluation governs new work, not the receipt.
    if (policy && stillAuthorized && (!clean || qualifiedNow(p,policy,t.owner,old.candidate))) {
      const restored:Route=old.decision==='held'?{...old,decision:'canary',reason:'same-candidate-resumed'}:old
      if (restored!==old) writeRoute(p,t,restored)
      return {kind:'use' as const,binding:old.candidate,route:restored}
    }
    if (clean) return recoverPlacement(p,t,primary,{...old,rollbackStarted:true})
    const route:Route={...old,decision:'held',reason:'candidate-no-longer-qualified'}
    if (old.decision!==route.decision || old.reason!==route.reason) writeRoute(p,t,route)
    return {kind:'held' as const,route}
  }
  if (!policy || p.rows('select 1 from subscription_recovery_tasks where task=?',t.id).length || !cleanRecoveryTask(p,t)) return
  const evaluations=evaluationRows(p,policy,t.owner)
  const candidates=[...policy.candidates]
  if (policy.automaticCandidates) for (const row of evaluations) {
    const {provider,model,effort}=row.candidate
    const candidate=subscriptionAlternative.safeParse({provider,model,...(effort!==undefined&&{effort})})
    if (candidate.success && !candidates.some(option=>same(option,candidate.data))) candidates.push(candidate.data)
  }
  const pool=candidates.flatMap(candidate=>{
    const result=qualifiedNow(p,policy,t.owner,candidate,evaluations)
    return result?[result]:[]
  }).sort((a,b)=>Number(b.qualified)-Number(a.qualified)||a.latency-b.latency||a.price-b.price)
  const chosen=pool[0]
  const canary=chosen && parseInt(digest(t.id).slice(0,8),16)%100<policy.canaryPercent
  if (!chosen || !chosen.qualified&&!canary) {
    writeRoute(p,t,{primary,taskClass:policy.taskClass,decision:'baseline',reason:chosen?'canary-control':'no-qualified-candidate'})
    return
  }
  const route:Route={primary,candidate:chosen.candidate,taskClass:policy.taskClass,
    decision:chosen.qualified?'qualified':'canary',reason:'matched-evaluation',evaluation:chosen.evaluation.key,evidenceAt:chosen.evaluation.updated}
  writeRoute(p,t,route)
  return {kind:'use' as const,binding:chosen.candidate,route}
}

// Failure inhibits later promotion until Gauge supplies fresh matching evidence.
// Only work with no recorded effects can be replayed automatically on the incumbent.
export function rollbackModelPlacement(p:Pack,t:Task,binding:Binding,reason:string) {
  const route=priorRoute(p,t.id)
  if (!route?.candidate || !same(route.candidate,binding) || !['canary','qualified'].includes(route.decision)) return false
  const clean=cleanRecoveryTask(p,t)
  writeRoute(p,t,{...route,decision:clean?'rollback':'held',reason,failureAt:Date.now(),...(clean&&{rollbackStarted:true})})
  return clean
}

export function modelPlacementReceipts(p:Pack) {
  return p.rows('select task,member,body,updated from model_placement_routes order by updated desc limit 30').flatMap(row=>{
    const route=parse(routeSchema,row.body)
    return route?[{task:String(row.task),member:String(row.member),updated:Number(row.updated),...route}]:[]
  })
}
