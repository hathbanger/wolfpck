import type { Principal } from './toolkit/contracts.ts'
import type { RateLimits } from './model-usage.ts'
import { awakeNow } from './awake-clock.ts'
import { limits, type Pack } from './store.ts'

// Read at delivery, not from the root row captured on admission.
function providerQuota(p: Pack, provider: string | undefined) {
  if (!provider) return
  const row = p.rows('select body,at from model_rate_limits where provider=?',provider)[0]
  if (!row) return
  const limits = JSON.parse(row.body) as RateLimits
  if (!limits.windows.length) return
  return { provider, asOf: row.at as number, windows: limits.windows }
}

export function resourceBudget(p: Pack, root: string, awakeDeadline: number, provider?: string) {
  const deadlineRemainingMs = Math.max(0, Math.floor(awakeDeadline - awakeNow()))
  p.settleSleep()
  const sampledAt = Date.now()
  const row = p.one(`select r.requests,r.native_turns,r.request_limit,r.budget_windows,
    r.ms+coalesce(sum(max(0,?-t.started-t.slept)),0) as used
    from roots r left join tasks t on t.root=r.id and t.state='running' where r.id=?`, sampledAt, root)
  const computeLimitMs = limits.computeMs * row.budget_windows
  const requestLimit = row.request_limit === null ? null : row.request_limit * row.budget_windows
  return {
    sampledAt,
    quota: providerQuota(p,provider),
    deadlineRemainingMs,
    computeLimitMs,
    computeUsedMs: row.used as number,
    computeRemainingMs: Math.max(0, computeLimitMs - row.used),
    managedRequestsUsed: row.requests - row.native_turns,
    nativeTurnsUsed: row.native_turns as number,
    requestRemaining: requestLimit === null ? null : Math.max(0, requestLimit - row.requests),
  }
}

export function resourceBudgetText(s: ReturnType<typeof resourceBudget>) {
  const seconds = (ms: number) => Math.ceil(ms / 1000) + ' s'
  return [
    `Snapshot at ${new Date(s.sampledAt).toISOString()}; sibling work can consume shared budget after sampling.`,
    `Run timer: ${seconds(s.deadlineRemainingMs)} of awake time left; shared compute can stop it earlier.`,
    `Shared root compute: ${seconds(s.computeUsedMs)} of ${seconds(s.computeLimitMs)} used, ${seconds(s.computeRemainingMs)} left (includes running work).`,
    `Counted so far: ${s.managedRequestsUsed} managed requests; ${s.nativeTurnsUsed} native turns (not a count of requests inside a native turn).`,
    s.requestRemaining === null
      ? 'Shared request-unit count has no finite cap. The shared compute and run deadline still apply.'
      : `Shared request-unit headroom: ${s.requestRemaining} units before task-specific reservations.`,
    s.quota ? `Provider quota last observed at ${new Date(s.quota.asOf).toISOString()}: ${s.quota.windows.map(w => `${w.name} ${Math.round(w.usedPercent)}% used${w.resetsAt ? `, resets ${new Date(w.resetsAt * 1000).toISOString()}` : ''}`).join('; ')}. Shared account usage can change after sampling.`
      : 'Current provider quota unavailable in this snapshot; host budget is not provider quota.',
  ].join(' ')
}

function activeTask(p: Pack, c: Principal) {
  if (c.actor !== 'agent' || !c.root) return undefined
  return p.rows(`select t.id,json_extract(s.binding,'$.provider') provider from segments s join tasks t on t.id=s.task and t.thread=s.thread
    where s.id=? and t.root=? and t.thread=? and t.owner=? and t.state='running'
      and not exists(select 1 from segments later where later.task=t.id and later.rowid>s.rowid)`,
    c.run,c.root,c.session,c.member)[0] as {id:string;provider:string} | undefined
}


// A fresh snapshot of host accounting, not an allocation or a guarantee of future calls.
export function jobBudgetSignal(p: Pack, c: Principal, provider: 'managed' | 'native', now = Date.now()) {
  const task = activeTask(p,c)
  if (!task) return undefined
  p.settleSleep()
  const r = p.rows(`select requests,request_limit,budget_windows,cancelled,
    ms+coalesce((select sum(max(0,?-t.started-t.slept)) from tasks t
      where t.root=roots.id and t.state='running'),0) computeUsed
    from roots where id=?`,now,c.root)[0]
  if (!r) return undefined
  const remainingUnits = r.request_limit===null ? null : Math.max(0,r.budget_windows*r.request_limit-r.requests)
  const remainingComputeMs = Math.max(0,limits.computeMs*r.budget_windows-r.computeUsed)
  const quota = providerQuota(p,task.provider)
  const deadlineRemainingMs = c.awakeDeadline === undefined ? undefined : Math.max(0, Math.floor(c.awakeDeadline - awakeNow()))
  return { scope:'shared_root_job' as const, asOf:now, remainingUnits,
    ...(deadlineRemainingMs !== undefined && {deadlineRemainingMs}),
    unit:provider==='managed' ? 'host_request_budget_units' : 'host_budget_units_not_native_model_calls',
    remainingComputeMs, ...(quota && {providerQuota:quota}), status:r.cancelled || remainingComputeMs===0 || remainingUnits===0 ? 'exhausted'
      : remainingComputeMs<=60000 || remainingUnits!==null && remainingUnits<=3 ? 'low' : 'available' }
}
