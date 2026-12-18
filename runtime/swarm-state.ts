import type { Pack } from './store.ts'

export const swarmSchema = `
create table if not exists swarm_sessions (
  root text primary key references roots(id) on delete cascade,
  lead text not null unique references durable_goal_tasks(task) on delete cascade
);
create table if not exists swarm_workers (
  root text not null references swarm_sessions(root) on delete cascade,
  task text not null unique references tasks(id) on delete cascade,
  member text not null references agents(id),
  primary key(root,member)
);
create table if not exists swarm_notes (
  id text primary key,
  root text not null references swarm_sessions(root) on delete cascade,
  seq integer not null,
  task text not null references tasks(id) on delete cascade,
  author text not null references agents(id),
  run text not null,
  key text not null,
  body text not null,
  mentions text not null,
  wakes text not null default '[]',
  unique(root,seq), unique(task,key)
);
create table if not exists swarm_wakes (
  task text not null references swarm_workers(task) on delete cascade,
  note text not null references swarm_notes(id) on delete cascade,
  consumed integer not null default 0,
  claim_epoch integer,
  primary key(task,note)
);
create table if not exists swarm_reads (
  run text not null references segments(id) on delete cascade,
  note text not null references swarm_notes(id) on delete cascade,
  primary key(run,note)
);
create table if not exists swarm_waits (
  task text primary key references swarm_workers(task) on delete cascade,
  run text not null,
  epoch integer not null
);`

export const swarmCriteria = (text: string) => /^\s*\/goal\s+swarm\s*:\s*([\s\S]*)$/i.exec(text)?.[1]?.trim()
export const swarmWakeLimit = 4

export function swarmRoster(p: Pack, root: string) {
  return p.rows(`select t.id task,t.owner member,t.state,a.name,'coordinator' role
    from swarm_sessions s join tasks t on t.id=s.lead and t.root=s.root
    join active_threads th on th.id=t.thread join active_agents a on a.id=t.owner where s.root=?
    union all
    select t.id,t.owner,t.state,a.name,'worker' from swarm_workers w
    join swarm_sessions s on s.root=w.root join tasks t on t.id=w.task and t.parent=s.lead and t.root=s.root and t.owner=w.member
    join active_threads th on th.id=t.thread join active_agents a on a.id=t.owner
    join work_handoffs h on h.child=t.id join goal_consultations g on g.child=t.id where w.root=?`,root,root)
}

export function swarmRole(p: Pack, root: string, task: string) {
  if (!p.rows(`select 1 from swarm_sessions s join roots r on r.id=s.root join durable_goals g on g.root=s.root
    where s.root=? and r.cancelled=0 and g.state!='done'`,root).length) return
  return swarmRoster(p,root).find(row=>row.task===task)?.role as 'coordinator' | 'worker' | undefined
}

export function swarmPending(p: Pack, task: string) {
  return !!p.rows(`select 1 from swarm_wakes w join tasks t on t.id=w.task
    where w.task=? and w.consumed=0 and w.claim_epoch is not t.epoch limit 1`,task).length
}

const swarmWait = `id=? and state='waiting_for_event'
  and exists(select 1 from swarm_waits w where w.task=tasks.id and w.epoch=tasks.epoch)
  and not exists(select 1 from task_event_waits e where e.task=tasks.id and e.event is null)
  and exists(select 1 from roots r where r.id=tasks.root and r.cancelled=0)`

export function canQueueSwarmWait(p: Pack, task: string) {
  return p.rows(`select 1 from tasks where ${swarmWait}`,task).length>0
}

export function queueSwarmWait(p: Pack, task: string) {
  p.run(`update tasks set state='queued' where ${swarmWait}`,task)
}

export function recoverSwarmWaits(p: Pack) {
  for (const {task} of p.rows('select distinct task from swarm_wakes where consumed=0')) queueSwarmWait(p,task)
  for (const {root} of p.rows('select root from swarm_sessions')) releaseOrphanSwarmWaits(p,root)
}

export function swarmPeerCanWake(p: Pack, root: string, task: string) {
  return swarmRoster(p,root).some(row=>row.role==='worker' && row.task!==task && ['running','queued'].includes(row.state))
}

export function finishSwarmWorker(p: Pack, task: {id:string; root:string}, run: string) {
  if (swarmPending(p,task.id)) return 'queued'
  if (p.rows('select 1 from swarm_waits where task=? and run=?',task.id,run).length && swarmPeerCanWake(p,task.root,task.id))
    return 'waiting_for_event'
}

// A durable wait is a successful control action even if the provider ends
// its turn without a final text reply. Only recover the wait of this attempt.
export function finishInterruptedSwarmWait(p: Pack, task: {id:string; root:string; epoch:number}) {
  const wait = p.rows(`select w.run from swarm_waits w join tasks t on t.id=w.task
    join segments s on s.id=w.run and s.task=t.id
    where t.id=? and t.root=? and t.epoch=? and w.epoch=t.epoch and t.state='running'
      and not exists(select 1 from segments later where later.task=t.id and later.rowid>s.rowid)
      and not exists(select 1 from task_event_waits e where e.task=t.id and e.event is null)`,task.id,task.root,task.epoch)[0]
  if (!wait || swarmRole(p,task.root,task.id)!=='worker') return
  return finishSwarmWorker(p,task,wait.run) ?? 'queued'
}

export function releaseOrphanSwarmWaits(p: Pack, root: string) {
  const workers = swarmRoster(p,root).filter(row=>row.role==='worker')
  if (workers.some(row=>['queued','running'].includes(row.state))) return
  for (const worker of workers) queueSwarmWait(p,worker.task)
}

export function swarmStatus(p: Pack, thread: string, task: string) {
  const goal = p.rows(`select s.root,t.state,g.state verdict,r.cancelled from swarm_sessions s
    join tasks t on t.id=s.lead join durable_goals g on g.root=s.root join roots r on r.id=s.root
    where t.id=? and t.thread=?`, task, thread)[0]
  if (!goal) return
  const roster = swarmRoster(p,goal.root)
  const notes = p.rows('select seq,author,id from swarm_notes where root=? order by seq',goal.root)
  const summary = roster.map(row=>`${row.name} (${row.role}): ${row.state}`).join('\n')
  const transcript = notes.map(note=>`#${note.seq} ${roster.find(row=>row.member===note.author)?.name ?? 'Former participant'} — ${note.id}`).join('\n')
  return `Swarm ${task}: ${goal.cancelled ? 'stopped' : goal.verdict==='done' ? 'verified' : goal.state}\n${summary}\n\nBoard receipt index (${notes.length}):\n${transcript || 'No findings posted.'}`
}
