import { shownState } from './answerable.ts'
import { homeChat, openedBy } from './side-origin.ts'
import { randomUUID } from 'node:crypto'
import { connectedScheduleIntent } from './connected-message.ts'
import { setTaskTier } from './model-usage.ts'
import { occurrence } from './routines.ts'
import { slackReportRoutineAllowed, slackReportDestination } from './slack-report-routines.ts'
import type { Pack } from './store.ts'
import {
  KitError,
  deny,
  scrub,
  type Principal,
  type Row,
} from './toolkit/contracts.ts'
import { nameRoutine } from './routine-titles.ts'
import { beginWatchCheck, watchWakes } from './watch-wakes.ts'
import { publishWorkWatchStatus } from './work-watches.ts'

export const chatRoutineMigration = `
CREATE TABLE IF NOT EXISTS chat_routines(
  id TEXT PRIMARY KEY, member TEXT NOT NULL REFERENCES agents, thread TEXT NOT NULL REFERENCES threads,
  request_task TEXT NOT NULL REFERENCES tasks, instruction TEXT NOT NULL, every_minutes INTEGER NOT NULL,
  occurrences INTEGER, first_at INTEGER NOT NULL, next_at INTEGER, stopped INTEGER NOT NULL DEFAULT 0, UNIQUE(request_task,every_minutes)
);
CREATE INDEX IF NOT EXISTS chat_routines_due ON chat_routines(next_at) WHERE stopped=0;
CREATE TABLE IF NOT EXISTS chat_routine_ticks(
  task TEXT PRIMARY KEY REFERENCES tasks, routine TEXT NOT NULL REFERENCES chat_routines, slot INTEGER NOT NULL,
  UNIQUE(routine,slot)
);
CREATE TRIGGER IF NOT EXISTS removed_chat_routines AFTER INSERT ON removed_members BEGIN
  UPDATE chat_routines SET stopped=1,next_at=NULL WHERE member=new.member;
END;
PRAGMA user_version=45;`

export const chatRoutineControlsSchema = `
CREATE TABLE IF NOT EXISTS chat_routine_controls(
  routine TEXT PRIMARY KEY REFERENCES chat_routines(id),
  revision INTEGER NOT NULL,
  paused_next INTEGER,
  every_minutes INTEGER,
  first_at INTEGER
);
CREATE TABLE IF NOT EXISTS chat_routine_tick_schedule(
  task TEXT PRIMARY KEY REFERENCES chat_routine_ticks(task),
  scheduled_at INTEGER NOT NULL
);`

const minute = 60_000
const lastTick = `left join tasks last on last.id=(select task from chat_routine_ticks x where x.routine=r.id order by slot desc limit 1)`
const unfinished =
  "(last.state is not null and last.state not in ('completed','blocked','interrupted','cancelled'))"

// A scheduled occurrence has no new owner message. Resolve the original authorization
// through the saved schedule and keep the recurring instruction as the work scope.
export function routineOwnerOrigin(p: Pack, task: string, resource: 'team.consult' | 'connections.send' | '' = '') {
  return p.rows(`select r.id routine,x.slot,r.instruction,original.input original,e.id origin,e.body ownerBody,a.name ownerName,lead.owner,lead.thread
    from chat_routine_ticks x join chat_routines r on r.id=x.routine
    join tasks lead on lead.id=x.task and lead.owner=r.member and lead.thread=r.thread and lead.parent is null
    join roots job on job.id=lead.root and job.cancelled=0
    join tasks original on original.id=r.request_task and original.owner=r.member and original.thread=r.thread and original.parent is null
    join roots source on source.id=original.root and source.cancelled=0
    join active_threads h on h.id=r.thread and h.owner=r.member and h.peer is null
    join active_agents a on a.id=r.member
    join events e on e.task=original.id and e.thread=r.thread and e.author='owner' and e.kind='text'
    where x.task=? and lead.input=r.instruction and r.stopped=0 and (select paused from pack)=0
    and job.context_root=coalesce(source.context_root,source.id) and json_extract(e.body,'$.text')=original.input
    and not exists(select 1 from groups where id=h.id)
    and not exists(select 1 from hidden_messages where event=e.id)
    and (?!='connections.send' or not exists(select 1 from slack_report_routines where routine=r.id))
    and not exists(select 1 from kit_disabled where tool in ('routine.chat',?))
    and not exists(select 1 from kit_denials where member=r.member and resource in ('routine.chat',?))`,task,resource,resource,resource)[0]
}

/**
 * The same for a run the owner started by hand: the message that opened it, if the routine's text was saved in the routine
 * editor and still stands. Text an agent wrote, or a run that joined a waiting job, gives nothing.
 */
export function handRunOrigin(p: Pack, task: string) {
  return p.rows(
    `select run.id event,r.instruction from tasks lead
      join roots job on job.id=lead.root and job.cancelled=0
      join events run on run.task=lead.id and run.thread=lead.thread and run.author='owner' and run.kind='text'
        and json_extract(run.body,'$.text')=lead.input
      join chat_routines r on r.id=json_extract(run.body,'$.routineText') and r.member=lead.owner and r.thread=lead.thread
        and r.instruction=lead.input and r.stopped=0
      join tasks original on original.id=r.request_task and original.owner=r.member and original.thread=r.thread and original.parent is null
      join roots source on source.id=original.root and source.cancelled=0
      join events saved on saved.task=original.id and saved.thread=r.thread and saved.author='owner' and saved.kind='text'
        and json_extract(saved.body,'$.text')=original.input and json_extract(saved.body,'$.ownerRoutineEditor')=1
      join active_threads h on h.id=r.thread and h.owner=r.member and h.peer is null
      join active_agents a on a.id=r.member
      where lead.id=? and lead.parent is null and (select paused from pack)=0
        and not exists(select 1 from groups where id=h.id)
        and not exists(select 1 from hidden_messages where event in (run.id,saved.id))
        and not exists(select 1 from kit_disabled where tool='routine.chat')
        and not exists(select 1 from kit_denials where member=r.member and resource='routine.chat') limit 1`,
    task,
  )[0]
}

export function routineHandoffOrigin(p: Pack, task: string, resource: 'team.consult' | 'connections.send' = 'team.consult') {
  return routineOwnerOrigin(p,task,resource)
}

export function chatRoutineList(p: Pack, thread?: string, id?: string, limit = 100) {
  return p.rows(
    `select r.id,r.thread,r.member,a.name,coalesce(w.title,named.title) title,r.instruction,(select den from den_routines where routine=r.id) den,coalesce(c.every_minutes,r.every_minutes) everyMinutes,
    r.occurrences,r.next_at nextAt,
    s.clock localClock,s.zone timeZone,json_extract(s.destination,'$.name') slackChannel,
    (select d.state from slack_report_deliveries d where d.tick=last.id) slackDelivery,
    coalesce((select enabled from routine_leadership_reports where routine=r.id),0) leadershipReport,
    coalesce(c.revision,0) scheduleRevision,c.paused_next pausedNextAt,
    case when r.stopped then 'stopped' when c.paused_next is not null then 'paused'
    when r.next_at is not null then 'scheduled'
    when ${unfinished} then 'finishing' when w.routine is not null and w.status!='done' then 'watching'
    when last.state in ('blocked','cancelled','interrupted') then last.state else 'ended' end status,
    ${shownState('last')} lastRun,w.title watchTitle,w.condition watchCondition,w.status watchStatus,
    w.observation watchObservation,w.checked watchCheckedAt,w.evidence watchEvidence
    from chat_routines r join active_agents a on a.id=r.member
    left join chat_routine_controls c on c.routine=r.id
    left join slack_report_routines s on s.routine=r.id
    left join work_watches w on w.routine=r.id
    left join routine_titles named on named.routine=r.id ${lastTick}
    where (? is null or r.thread=?) and (? is null or r.id=?) order by (r.next_at is not null) desc,r.first_at desc limit ?`,
    thread ?? null,
    thread ?? null,
    id ?? null,
    id ?? null,
    limit,
  ).map((r) => r.watchTitle && r.watchStatus !== 'done' && r.status !== 'stopped' ? { ...r, watchWakes: watchWakes(p, r as { id: string; member: string; thread: string }) } : r)
}

// Store a missed interval under its original cadence. One row covers even a long
// outage, without synthesizing tasks, notifications or delivery attempts.
function saveIntervalGap(p: Pack,id: string,firstAt: number,width: number,last: number,final: boolean) {
  if (last < 1) return
  const first = Number(p.one('select coalesce(max(slot),0)+1 n from chat_routine_ticks where routine=?',id).n)
  if (first <= last)
    p.run('insert into routine_missed_slots values(?,?,?,?,?,?)',id,first,last,
      firstAt+(first-1)*width,width,Number(final))
}

export function stopChatRoutine(p: Pack, id: string, thread?: string) {
  p.tx(() => {
    const r = p.rows(
      'select id from chat_routines where id=? and (? is null or thread=?)',
      id,
      thread ?? null,
      thread ?? null,
    )[0]
    if (!r)
      throw new KitError(
        'failed',
        'No matching routine in this chat. List the routines to find its ID.',
      )
    const state = chatRoutineList(p, thread, id)[0]?.status
    if (state && !['scheduled','finishing','paused','watching'].includes(state)) return
    const now=Date.now()
    const due = p.rows(`select r.next_at, r.occurrences, s.clock,
      coalesce(c.first_at,r.first_at) firstAt, coalesce(c.every_minutes,r.every_minutes) minutes
      from chat_routines r left join chat_routine_controls c on c.routine=r.id
      left join slack_report_routines s on s.routine=r.id
      where r.id=? and r.next_at is not null and r.stopped=0 and (r.occurrences is null or r.occurrences>1)
        and not exists(select 1 from work_watches where routine=r.id)`,id)[0]
    if (due && !due.clock && due.minutes>0) {
      const width=due.minutes*minute
      const elapsed=1+Math.floor((now-due.firstAt)/width)
      saveIntervalGap(p,id,due.firstAt,width,Math.min(elapsed,due.occurrences??elapsed),true)
    } else if (due?.clock && due.next_at<=now) {
      p.run("insert or ignore into routine_delivery_holds(routine,due,reason) values(?,?,'Stopped')",id,due.next_at)
    }
    p.run('update chat_routines set stopped=1,next_at=null where id=?', id)
    p.run('update chat_routine_controls set paused_next=null,revision=revision+1 where routine=?', id)
    for (const t of p.rows(
      "select t.root from chat_routine_ticks x join tasks t on t.id=x.task where x.routine=? and t.state not in ('completed','cancelled')",
      id,
    ))
      p.cancel(t.root)
    publishWorkWatchStatus(p,id)
  })
}

export function manageChatRoutines(
  p: Pack,
  c: Principal,
  a: Row,
  now = Date.now(),
  several = false,
) {
  c.guard()
  if (c.actor !== 'agent' || !c.privateAccess || c.goalRecipient || c.scheduled)
    deny()
  const chat = homeChat(p, c.session)
  if (a.action === 'list') return { routines: chatRoutineList(p, chat) }
  if (a.action === 'stop') {
    if (!a.id)
      throw new KitError(
        'failed',
        'List the routines and supply the ID to stop.',
      )
    stopChatRoutine(p, a.id, chat)
    return { routines: chatRoutineList(p, chat, a.id) }
  }
  if (!a.everyMinutes)
    throw new KitError(
      'failed',
      'Supply the interval in whole minutes and the occurrence count for a finite schedule.',
    )
  // Bind each schedule to its originating owner message. Replayed
  // tool calls for the same request return the existing schedule.
  const job = p.rows('select t.* from segments s join tasks t on t.id=s.task where s.id=? and t.thread=?', c.run, c.session)[0]
  const request = p.rows(
    `select t.id,t.input,e.body,m.name from tasks t join active_agents m on m.id=t.owner
    join events e on e.thread=t.thread and e.task=t.id and e.author='owner' and e.kind='text'
    where t.id=? and t.thread=? and t.owner=? and t.parent is null and json_extract(e.body,'$.text')=t.input
      and not exists(select 1 from hidden_messages where event=e.id) limit 1`,
    job ? openedBy(p, job).id : null,
    chat,
    c.member,
  )[0]
  if (!request)
    throw new KitError(
      'denied',
      'Create a routine from a direct owner message in this agent’s chat.',
    )
  // Only repeat the requested part. A one-time action in the same message
  // must not become part of every future turn.
  const delivery = JSON.parse(request.body).connectedScheduleOwner === true ? connectedScheduleIntent(request.input,request.name) : undefined
  if (delivery && (delivery.everyMinutes !== a.everyMinutes || delivery.occurrences !== (a.occurrences ?? null)))
    throw new KitError('denied','Use the exact cadence and occurrence count from the owner’s contact schedule.')
  const instruction = (delivery?.instruction ?? a.instruction ?? '').trim()
  if (!instruction || scrub(instruction) !== instruction)
    throw new KitError(
      'failed',
      'Supply a short instruction describing what to deliver on each occurrence, without credential material or one-time actions.',
    )
  // A request has one routine per interval. The interval of a watch only sets its first check, so another watch from the
  // same request takes the next free one.
  const taken = several ? new Map(p.rows('select every_minutes every,instruction from chat_routines where request_task=?', request.id)
    .map((r) => [Number(r.every), r.instruction])) : new Map()
  let every: number = [...taken].find(([, had]) => had === instruction)?.[0] ?? a.everyMinutes
  while (taken.has(every) && taken.get(every) !== instruction) every++
  const first = now + every * minute
  const row = p.one(
    `insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,occurrences,first_at,next_at)
    values(?,?,?,?,?,?,?,?,?) on conflict(request_task,every_minutes) do update set request_task=excluded.request_task returning id`,
    randomUUID(),
    c.member,
    chat,
    request.id,
    instruction,
    every,
    a.occurrences ?? null,
    first,
    first,
  )
  const routines = chatRoutineList(p, chat, row.id)
  if (c.side === 'side' && routines[0]?.instruction !== instruction)
    throw new KitError('conflict', 'This request already has a different routine at that interval.')
  // A request keeps its first routine at an interval, and that one is not renamed after another.
  if (routines[0]?.instruction !== instruction || !nameRoutine(p, row.id, a.title)) return { routines }
  return { routines: chatRoutineList(p, chat, row.id) }
}

// Claim an occurrence and enqueue its normal agent turn in one transaction.
// Sleeping skips missed slots, and a busy chat never accumulates routine turns.
// A failed run is out of date once a later run of the same routine exists,
// or the routine has finished and the run's own interval has passed.
// Resuming it would replay a check nobody is waiting for.
export function staleRoutineTick(p: Pack, task: string, now = Date.now()) {
  const t = p.rows(`select x.slot,r.stopped,r.next_at,coalesce(c.every_minutes,r.every_minutes) every,
      coalesce(c.first_at,r.first_at) first,s.scheduled_at,
      exists(select 1 from slack_report_routines w where w.routine=r.id) wall,
      exists(select 1 from work_watches w where w.routine=r.id) watch,
      exists(select 1 from chat_routine_ticks later where later.routine=r.id and later.slot>x.slot) superseded
    from chat_routine_ticks x join chat_routines r on r.id=x.routine
    left join chat_routine_controls c on c.routine=r.id
    left join chat_routine_tick_schedule s on s.task=x.task where x.task=?`, task)[0]
  if (!t) return
  if (t.superseded) return 'A later run of this routine replaced it.'
  if (t.watch || (!t.stopped && t.next_at !== null)) return
  const width = t.wall ? 24 * 60 * minute : Number(t.every) * minute
  const scheduled = t.scheduled_at ?? Number(t.first) + (Number(t.slot) - 1) * width
  if (now > scheduled + width) return 'This routine has finished, and this run is out of date.'
}

export function closeStaleRoutineTicks(p: Pack, now = Date.now()) {
  let closed = 0
  for (const row of p.rows(`select t.id,t.root from chat_routine_ticks x join tasks t on t.id=x.task
    join roots r on r.id=t.root where t.state in ('blocked','interrupted') and r.cancelled=0`)) {
    if (!staleRoutineTick(p, row.id, now)) continue
    p.tx(() => p.cancel(row.root))
    closed++
  }
  return closed
}

export function dispatchChatRoutine(p: Pack, now = Date.now(), only?: string) {
  const r = p.rows(
    `select r.*,src.root,coalesce(c.every_minutes,r.every_minutes) scheduleMinutes,
      coalesce(c.first_at,r.first_at) scheduleFirst,coalesce(c.revision,0) scheduleRevision,
      s.clock,s.zone,s.owner_event,s.destination,
      exists(select 1 from work_watches w where w.routine=r.id) workWatch
      from chat_routines r join tasks src on src.id=r.request_task
      join active_threads h on h.id=r.thread join active_agents a on a.id=r.member
      left join chat_routine_controls c on c.routine=r.id
      left join slack_report_routines s on s.routine=r.id,pack
      where r.stopped=0 and r.next_at<=? and pack.paused=0 and (? is null or r.id=?)
      order by exists(select 1 from manual_work_watch_checks m where m.routine=r.id and m.task is null) desc,
        r.next_at,r.id limit 1`,
    now,
    only ?? null, only ?? null,
  )[0]
  if (!r) return
  if (
    p.rows(
      `select 1 from kit_disabled where tool='routine.chat' or (tool='work.watch' and exists(select 1 from work_watches where routine=?1))
      union all select 1 from kit_denials where member=?2 and
      (resource='routine.chat' or (resource='work.watch' and exists(select 1 from work_watches where routine=?1)))`,
      r.id,r.member,
    ).length
  ) {
    stopChatRoutine(p, r.id)
    return
  }
  return p.tx(() => {
    // A second dispatcher or stop may have claimed this slot before the lock.
    if (
      !p.rows(
        `select 1 from chat_routines r left join chat_routine_controls c on c.routine=r.id
          where r.id=? and r.next_at=? and r.stopped=0 and coalesce(c.revision,0)=?
          and (select paused from pack)=0`,
        r.id,
        r.next_at,
        r.scheduleRevision,
      ).length
    )
      return
    const wall = !!r.clock
    if (wall && !slackReportRoutineAllowed(p, r.id, r.owner_event, slackReportDestination.parse(JSON.parse(r.destination)))) {
      p.run("insert or ignore into routine_delivery_holds(routine,due,reason) values(?,?,'Restricted')",r.id,r.next_at)
      p.run('update chat_routines set next_at=? where id=?', occurrence(now, r.clock, r.zone, false), r.id)
      return
    }
    const width = r.scheduleMinutes * minute
    const slot = r.workWatch || wall ? p.one('select coalesce(max(slot),0)+1 slot from chat_routine_ticks where routine=?',r.id).slot
      : 1 + Math.floor((now - r.scheduleFirst) / width)
    const end =
      r.occurrences === null ? null : r.scheduleFirst + (r.occurrences - 1) * width
    const saveGap = (last: number, final: boolean) => {
      if (!r.workWatch && !wall && r.occurrences!==1)
        saveIntervalGap(p,r.id,r.scheduleFirst,width,last,final)
    }
    if (end !== null && now > end + 30_000) {
      saveGap(r.occurrences, true)
      p.run('update chat_routines set next_at=null where id=?', r.id)
      return
    }

    if (
      p.rows(
        "select 1 from tasks t where thread=? and (state in ('queued','running') or (state not in ('completed','blocked','interrupted','cancelled') and exists(select 1 from chat_routine_ticks x where x.task=t.id and x.routine=?)))",
        r.thread, r.id,
      ).length
    ) {
      // Yield to other chats without moving this routine’s cadence.
      p.run('update chat_routines set next_at=? where id=?', now + 1500, r.id)
      return
    }
    const scheduled = wall ? occurrence(now, r.clock, r.zone, false, -1) : r.workWatch ? r.next_at : r.scheduleFirst + (slot - 1) * width
    if (wall && (scheduled < r.first_at || p.rows(`select 1 from chat_routine_ticks x
      join chat_routine_tick_schedule s on s.task=x.task where x.routine=? and s.scheduled_at=?`, r.id, scheduled).length)) {
      p.run('update chat_routines set next_at=? where id=?', occurrence(now, r.clock, r.zone, false), r.id)
      return
    }
    const root = randomUUID()
    saveGap(slot-1, false)
    const instruction = wall ? `${r.instruction}\n\nScheduled slot: ${new Date(scheduled).toISOString()} UTC; `+
      `daily at ${r.clock} ${r.zone}. Report window [start inclusive, end exclusive): `+
      `${new Date(scheduled-24*3600_000).toISOString()} to ${new Date(scheduled).toISOString()}. `+
      'Use this exact window even if execution started late; never substitute the current time.' : r.instruction
    p.run(
      'insert into roots(id,objective,context_root) values(?,?,(select coalesce(context_root,id) from roots where id=?))',
      root,
      instruction,
      r.root,
    )
    const task = p.task(root, r.member, r.thread, instruction)
    p.run('insert into chat_routine_ticks values(?,?,?)', task, r.id, slot)
    if (r.workWatch) {
      setTaskTier(p, task, 'auto')
      p.run('update manual_work_watch_checks set task=? where routine=? and task is null',task,r.id)
      beginWatchCheck(p, r as { id: string; member: string; thread: string }, now)
    }
    p.run('insert into chat_routine_tick_schedule values(?,?)', task, scheduled)
    p.run(
      'update chat_routines set next_at=? where id=?',
      r.workWatch || r.occurrences !== null && slot >= r.occurrences
        ? null
        : wall ? occurrence(now, r.clock, r.zone, false) : r.scheduleFirst + slot * width,
      r.id,
    )
    if (r.workWatch) publishWorkWatchStatus(p,r.id,true)
    return task
  })
}
