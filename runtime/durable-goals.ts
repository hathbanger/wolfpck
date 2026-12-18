import { swarmCriteria } from './swarm-state.ts'
import { createHash } from 'node:crypto'
import type { Pack } from './store.ts'

// Internal persistence primitive. A host check adapter, not model output, classifies evidence.
// This has no dispatch or grant surface. Scheduler integration owns task claims and authorization.
export const durableGoalSchema = `
create table if not exists durable_goals (
  root text primary key references roots(id),
  original_criteria text not null,
  checks text not null,
  state text not null check(state in ('waiting','blocked','done')),
  generation integer not null default 0
);
create table if not exists durable_goal_observations (
  root text not null references durable_goals(root),
  generation integer not null,
  check_id text not null,
  event_id text not null references events(id),
  verdict text not null check(verdict in ('met','waiting','uncertain')),
  primary key(root,check_id,event_id)
);
create table if not exists durable_goal_receipts (
  id text primary key, invocation text not null references kit_activity(id) on delete cascade,
  member text not null, session text not null, bytes blob not null, expires integer not null
);
create index if not exists durable_goal_receipts_expiry on durable_goal_receipts(expires);
create table if not exists durable_goal_tasks (
  task text primary key references tasks(id),
  root text not null unique references durable_goals(root)
);
create table if not exists durable_goal_watches (
  routine text primary key references work_watches(routine) on delete cascade,
  task text not null references durable_goal_tasks(task)
);
create table if not exists durable_goal_wakes (
  task text not null references durable_goal_tasks(task),
  receipt text not null,
  event text not null references events(id),
  consumed integer not null default 0,
  primary key(task,receipt)
);`

export type GoalCheck = { id:string; kind:'deterministic'|'judgment' }
type GoalState = 'waiting'|'blocked'|'done'
type Observation = { check:string; event:string; verdict:'met'|'waiting'|'uncertain' }

// An ingress or proof transaction may already own the atomic boundary.
const goalTx = <T>(p:Pack, fn:()=>T):T => p.db.isTransaction ? fn() : p.tx(fn)

export function defineDurableGoal(p:Pack, root:string, criteria:string, checks:readonly GoalCheck[]) {
  if (!criteria.trim() || !checks.length || checks.length > 32 ||
      new Set(checks.map(c=>c.id)).size !== checks.length ||
      checks.some(c=>!/^[\w-]{1,64}$/.test(c.id) || !['deterministic','judgment'].includes(c.kind)))
    throw Error('A durable goal requires original criteria and distinct named checks.')
  const encoded = JSON.stringify(checks.map(({id,kind})=>({id,kind})))
  return goalTx(p,()=>{
    p.run(`insert or ignore into durable_goals(root,original_criteria,checks,state) values(?,?,?,'waiting')`,root,criteria,encoded)
    const goal = p.one('select * from durable_goals where root=?',root)
    if (goal.original_criteria !== criteria || goal.checks !== encoded)
      throw Error('The original goal contract cannot be replaced.')
    return goal
  })
}

// A check batch is a single coherent observation. Missing checks never inherit an older success.
// On uncertainty the adapter must inspect the destination; this function sends no external action.
export function recordDurableGoalCheck(p:Pack, root:string, generation:number, observations:readonly Observation[]) {
  return goalTx(p,()=>{
    const goal = p.one('select * from durable_goals where root=?',root)
    if (goal.state==='done' || goal.generation!==generation) return {state:goal.state as GoalState, applied:false}
    const checks:GoalCheck[] = JSON.parse(goal.checks)
    if (!observations.length || observations.length !== new Set(observations.map(o=>o.check)).size ||
        observations.some(o=>!checks.some(c=>c.id===o.check) || !['met','waiting','uncertain'].includes(o.verdict)))
      throw Error('Use distinct observations for checks in the original goal.')
    let newEvidence = false
    for (const o of observations) {
      if (!p.rows(`select 1 from events e join tasks t on t.id=e.task where e.id=? and t.root=?`,o.event,root).length)
        throw Error('Evidence must belong to this root job.')
      const previous = p.rows(`select verdict from durable_goal_observations where root=? and check_id=? and event_id=?`,root,o.check,o.event)[0]
      if (previous && previous.verdict!==o.verdict) throw Error('An existing observation cannot be reclassified.')
      if (!previous) {
        p.run('insert into durable_goal_observations values(?,?,?,?,?)',root,generation,o.check,o.event,o.verdict)
        newEvidence = true
      }
    }
    if (!newEvidence) return {state:goal.state as GoalState, applied:false}
    const done = observations.length===checks.length && observations.every(o=>o.verdict==='met' &&
      p.one(`select generation from durable_goal_observations
        where root=? and check_id=? and event_id=?`,root,o.check,o.event).generation===generation)
    const state:GoalState = done ? 'done'
      : goal.state==='blocked' || observations.some(o=>o.verdict==='uncertain') ? 'blocked' : 'waiting'
    p.run('update durable_goals set state=?, generation=generation+1 where root=?',state,root)
    return {state,applied:true}
  })
}

export function registerOwnerGoal(p: Pack, task: string, text: string) {
  const swarm = swarmCriteria(text)
  const criteria = swarm ?? /^\s*\/goal\s+([\s\S]+)$/i.exec(text)?.[1]?.trim()
  if (!criteria || /^release:/i.test(criteria)) return
  const lead = p.rows(`select t.root from tasks t join app_threads h on h.id=t.thread and h.owner=t.owner
    where t.id=? and t.parent is null and t.input=? and t.state='queued'
    and exists(select 1 from events e where e.task=t.id and e.author='owner' and e.kind='text' and json_extract(e.body,'$.text')=?)`,task,text,text)[0]
  if (!lead || p.rows('select 1 from durable_goal_tasks where root=?',lead.root).length) return
  defineDurableGoal(p,lead.root,criteria,[{id:'owner-criteria',kind:'judgment'}])
  p.run('insert into durable_goal_tasks values(?,?)',task,lead.root)
  if (swarm) p.run('insert into swarm_sessions values(?,?)',lead.root,task)
}

export function goalForTask(p: Pack, task: string) {
  return p.rows('select g.* from durable_goal_tasks l join durable_goals g on g.root=l.root where l.task=?',task)[0]
}

export function signalOwnerGoal(p: Pack, task: string, receipt: string, text: string) {
  const lead = p.rows(`select t.thread,t.state from durable_goal_tasks l join durable_goals g on g.root=l.root
    join tasks t on t.id=l.task join roots r on r.id=t.root
    where l.task=? and r.cancelled=0 and g.state!='done' and t.state in ('running','queued','waiting_for_event')
    and (select count(*) from durable_goal_wakes where task=l.task)<8
    and not exists(select 1 from durable_goal_wakes where task=l.task and receipt=?)`,task,receipt)[0]
  if (!lead) return
  const event = p.event(lead.thread,task,'system','task_continuation',{text,receipt})
  p.run('insert into durable_goal_wakes(task,receipt,event) values(?,?,?)',task,receipt,event)
  if (lead.state==='waiting_for_event') p.run("update tasks set state='queued' where id=?",task)
  return event
}

export function finishOwnerGoalTurn(p: Pack, task: string) {
  const goal = goalForTask(p,task)
  if (!goal || goal.state==='done') return 'completed'
  if (p.rows('select 1 from durable_goal_wakes where task=? and consumed=0 limit 1',task).length) return 'queued'
  return 'waiting_for_event'
}

// A worker can nominate receipts, never write an assessment.
export function submitOwnerGoalEvidence(p:Pack, task:string, thread:string, run:string, proof:string, ids:string[]) {
  const evidence = [...ids].sort()
  const fingerprint = createHash('sha256').update(JSON.stringify(evidence)).digest('hex')
  if (!p.rows(`select 1 from events where task=? and kind='goal_evidence' and author='system'
    and json_extract(body,'$.fingerprint')=?`,task,fingerprint).length)
    p.event(thread,task,'system','goal_evidence',{proof,run,evidence,fingerprint})
}

export function continueOwnerGoal(p:Pack, thread:string, task:string, key:string, text:string) {
  return goalTx(p,()=>{
    const note = 'New owner-supplied evidence (not a verified receipt): '+text
    const prior = p.rows(`select c.result,t.thread,json_extract(e.body,'$.text') text from commands c
      left join tasks t on t.id=c.result left join durable_goal_wakes w on w.task=t.id and w.receipt=c.id
      left join events e on e.id=w.event where c.id=?`,key)[0]
    if (prior) {
      if (prior.result===task && prior.thread===thread && prior.text===note) return task
      throw Error('This request key is already bound to another command or evidence.')
    }
    const goal = p.rows(`select 1 from durable_goal_tasks g join tasks t on t.id=g.task
      join roots r on r.id=t.root join app_threads h on h.id=t.thread and h.owner=t.owner
      where t.id=? and t.thread=? and t.state='waiting_for_event' and r.cancelled=0`,task,thread)[0]
    if (!goal || !signalOwnerGoal(p,task,key,note))
      throw Error('This goal is not waiting for evidence in this chat, or its continuation limit was reached.')
    p.run('insert into commands values(?,?)',key,task)
    return task
  })
}
