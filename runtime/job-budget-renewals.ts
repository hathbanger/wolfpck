import type { Pack } from './store.ts'
import { toolCallActivity } from './toolkit/schema.ts'

export function migrateJobBudgetRenewals(p:Pack) {
  p.db.exec(`create table if not exists job_budget_renewals (
    root text not null references roots(id),
    allowance integer not null,
    task text not null references tasks(id),
    epoch integer not null,
    at integer not null,
    previous_compute_ms integer not null,
    previous_requests integer not null,
    primary key(root,allowance),
    unique(task,epoch)
  )`)
  if (!p.rows('pragma table_info(kit_activity)').some(row=>row.name==='job_allowance'))
    p.db.exec('alter table kit_activity add column job_allowance integer not null default 0')
}

export function jobToolAllowance(p:Pack, root:string) {
  return Number(p.one('select coalesce(max(allowance),0) n from job_budget_renewals where root=?',root).n)
}

export function jobToolkitCalls(p:Pack, root:string, allowance:number, member:string|null = null) {
  return Number(p.one(`select count(*) n from kit_activity k where root=? and job_allowance=?
    and outcome not in ('limited','denied')
    and (tool not like 'council.%' or tool in ('council.records','council.convene'))
    and (? is null or member=?) and ${toolCallActivity}`,root,allowance,member,member).n)
}
