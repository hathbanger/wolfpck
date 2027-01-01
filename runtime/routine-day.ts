import { shownState } from './answerable.ts'
import type { Pack } from './store.ts'

const schema = `
create table if not exists routine_manual_runs(task text primary key references tasks, routine text not null, at integer not null);
create index if not exists routine_manual_runs_at on routine_manual_runs(at);`
const ready = new WeakSet<Pack>()
function prepare(p: Pack) {
  if (ready.has(p)) return
  p.db.exec(schema)
  ready.add(p)
}

export type RoutineRun = {
  /** The listing this run belongs to: a preset's kind or a scheduled task's ID. */
  routine: string
  task: string
  thread: string
  member: string
  at: number
  state: string
  outcome: string | null
  manual: boolean
}

const live = [
  'queued',
  'running',
  'waiting_for_input',
  'waiting_for_approval',
  'waiting_for_teammate',
  'waiting_for_event',
]

/** Every routine run scheduled inside one day, and every run still going whenever it began. */
export function routineDay(p: Pack, from: number, to: number, now = Date.now()) {
  prepare(p)
  const open = live.map((state) => `'${state}'`).join(',')
  const runs = p.rows(
    `select * from (
      select x.routine,x.task,t.thread,r.member,x.scheduled at,${shownState()} state,x.outcome,0 manual
        from routine_runs x join routines r on r.id=x.routine join tasks t on t.id=x.task
      union all
      select x.routine,x.task,t.thread,r.member,coalesce(s.scheduled_at,t.started,r.first_at) at,${shownState()} state,null outcome,0 manual
        from chat_routine_ticks x join chat_routines r on r.id=x.routine join tasks t on t.id=x.task
        left join chat_routine_tick_schedule s on s.task=x.task
      union all
      select m.routine,m.task,t.thread,t.owner member,m.at,${shownState()} state,null outcome,1 manual
        from routine_manual_runs m join tasks t on t.id=m.task
    ) where (at>=? and at<?) or state in (${open}) order by at limit 600`,
    from,
    to,
  ) as (Omit<RoutineRun, 'manual'> & { manual: number })[]
  return { from, to, now, runs: runs.map((run): RoutineRun => ({ ...run, at: Number(run.at), manual: !!run.manual })) }
}

/** Runs a scheduled task once, now, as the owner asking for it. Its timetable does not move. */
export function runRoutineNow(p: Pack, id: string, now = Date.now()) {
  prepare(p)
  return p.tx(() => {
    const routine = p.rows(
      `select r.id,r.thread,r.instruction,a.name from chat_routines r
        join active_threads h on h.id=r.thread join active_agents a on a.id=r.member
        where r.id=? and r.stopped=0
        and not exists(select 1 from work_watches w where w.routine=r.id)
        and not exists(select 1 from slack_report_routines s where s.routine=r.id)`,
      id,
    )[0]
    if (!routine) throw Error('This routine can’t be run by hand. Open its chat to ask the agent.')
    if (p.one('select paused from pack').paused) throw Error('This Pack is paused. Resume it in Tasks first.')
    if (p.rows("select 1 from tasks where thread=? and state in ('queued','running') limit 1", routine.thread).length)
      throw Error(`${routine.name} is busy in that chat. Try again when the current job finishes.`)
    const { last } = p.one('select coalesce(max(rowid),0) last from events')
    const task = p.message(routine.thread, routine.instruction)
    p.run('insert into routine_manual_runs(task,routine,at) values(?,?,?)', task, id, now)
    // The message may join a waiting job or go to a teammate, so it is found by when it was written and not by its job.
    p.run(
      `update events set body=json_set(body,'$.routineText',?) where rowid>? and author='owner' and kind='text'`,
      id,
      last,
    )
    return { task, thread: routine.thread as string }
  })
}
