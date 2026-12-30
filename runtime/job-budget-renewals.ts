import type { Pack } from './store.ts'
import { noteStop } from './run-stops.ts'
import { allowanceText, groupToolLimit } from './allowance-notice.ts'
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

// A Build is one root with many turns, so each turn counts its own calls, including work it delegated.
export function buildTurn(p:Pack, root:string, run:string): string | null {
  return p.rows(`with recursive up(id,parent) as (
      select t.id,t.parent from segments s join tasks t on t.id=s.task where s.id=?
      union all select t.id,t.parent from tasks t join up on t.id=up.parent)
    select id from up where parent is null
      and exists(select 1 from group_rounds where root=? and kind='build')`, run, root)[0]?.id ?? null
}

// One allowance covers the whole job, or one Build turn with the work it delegated.
const scope = `x.root=? and (? is null or x.id in (
  with recursive down(id) as (select ? union all select c.id from tasks c join down on c.parent=down.id)
  select id from down))`

// One owner question may pass a spent allowance. A refused or failed ask does not use it up.
export function takeLastAsk(p:Pack, root:string, run:string, allowance:number, call:string) {
  const turn = buildTurn(p, root, run)
  if (!p.rows('select 1 from segments where id=?', run).length) return false
  if (p.rows(`select 1 from segments s join tasks x on x.id=s.task
    join kit_activity k on k.id=json_extract(s.manifest,'$.jobToolkitAsk')
    where ${scope} and k.job_allowance=? and k.outcome in ('queued','running','ok','uncertain')`,
    root,turn,turn,allowance).length) return false
  p.run(`update segments set manifest=json_set(manifest,'$.jobToolkitAsk',?) where id=?`, call, run)
  return true
}

// Called when a top task settles or fails. Returns true when it must stop for the owner to continue.
export function noticeToolLimit(p:Pack, t:Record<string, any>, segment:string) {
  const allowance = jobToolAllowance(p, t.root)
  const turn = buildTurn(p, t.root, segment)
  // A limit recorded under an earlier allowance was already answered by Continue.
  const own = !!p.rows(`select 1 from segments where id=? and json_extract(manifest,'$.jobToolkitLimit')=1
    and json_extract(manifest,'$.jobToolkitAllowance')=?`, segment, allowance).length
  // A helper's limit is reported once no other work in the job is still on its way.
  if (!own && (!p.rows(`select 1 from segments s join tasks x on x.id=s.task
      where ${scope} and json_extract(s.manifest,'$.jobToolkitAllowance')=?`, t.root,turn,turn,allowance).length
    || p.rows(`select 1 from tasks x where ${scope} and x.id<>? and x.state in ('queued','running')`,
      t.root,turn,turn,t.id).length)) return false
  // An open question comes first; the notice follows if the limit still applies after the answer.
  if (p.rows(`select 1 from cards q join tasks x on x.id=q.task
    where ${scope} and q.kind='input' and q.state='pending'`, t.root,turn,turn).length) return false
  if (p.rows(`select 1 from events e join tasks x on x.id=e.task
    where ${scope} and e.kind='error' and json_extract(e.body,'$.toolAllowance')=?`,
    t.root,turn,turn,allowance).length) return own
  const group = p.rows('select 1 from groups where id=?',t.thread).length
  const message = group ? groupToolLimit : 'Toolkit allowance exhausted. Continue this task to use a fresh allowance.'
  p.event(t.thread, t.id, 'system', 'error', {
    toolBudgetLimit: true,
    budgetEpoch: t.epoch,
    toolAllowance: allowance,
    cause: 'allowance',
    text: allowanceText([message, noteStop(p, t, 'allowance')].filter(Boolean).join(' ')),
  })
  return true
}

export function jobToolkitCalls(p:Pack, root:string, allowance:number, member:string|null = null, turn:string|null = null) {
  return Number(p.one(`select count(*) n from kit_activity k where root=? and job_allowance=?
    and outcome not in ('limited','denied')
    and (tool not like 'council.%' or tool in ('council.records','council.convene'))
    and (? is null or member=?)
    and (? is null or run in (
      with recursive down(id) as (select ? union all select t.id from tasks t join down on t.parent=down.id)
      select s.id from segments s join down on s.task=down.id))
    and ${toolCallActivity}`,root,allowance,member,member,turn,turn).n)
}
