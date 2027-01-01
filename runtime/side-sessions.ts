import { beingChecked } from './answerable.ts'
import { randomUUID } from 'node:crypto'
import { stopWatch } from './github-watches.ts'
import { inheritOutside } from './outside-content.ts'
import { mainChat } from './side-origin.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'
import { KitError, type Row } from './toolkit/contracts.ts'
import { limits, type Pack } from './store.ts'

// A side session is a second chat of the same agent, with a parent chat, one goal and its own job. Work in it is
// recognised by its thread, because an agent that consults a teammate continues in a new task.
export const sideSchema = `
create table side_sessions(
  id text primary key, thread text not null unique references threads(id), member text not null references agents(id),
  parent text not null references threads(id), origin text not null references tasks(id),
  root text not null unique references roots(id), goal text not null, subject text, brief text not null,
  forked_at integer not null, seen_owner integer not null, heard integer not null default 0,
  given_owner integer not null default 0, given_heard integer not null default 0, given_run text, given_at integer,
  ready integer not null, woken integer, command_line_off integer,
  stage text not null default 'open' check(stage in ('open','returning','stopping','returned','stopped')),
  created integer not null, closed integer);
create unique index side_open_subject on side_sessions(subject) where closed is null and subject is not null;
create index side_by_parent on side_sessions(parent);
create index side_open on side_sessions(origin) where closed is null;
create table side_waits(
  id integer primary key, side text not null references side_sessions(id) on delete cascade, task text not null references tasks(id),
  epoch integer not null, conditions text not null, missing text not null, progress text not null, repeats integer not null default 0,
  stuck integer not null default 0, at integer not null, slept integer, ended integer, woken text,
  help text references tasks(id), told integer);
create index side_waits_side on side_waits(side,id);
create unique index side_waits_open on side_waits(side) where ended is null;
create table side_returns(
  id text primary key, side text not null references side_sessions(id) on delete cascade, kind text not null, body text not null, at integer not null,
  state text not null default 'waiting' check(state in ('waiting','attached','delivered')), run text);
create index side_returns_open on side_returns(side) where state!='delivered';
create table side_calls(
  invocation text primary key references kit_activity(id) on delete cascade, side text not null references side_sessions(id) on delete cascade,
  task text not null, tool text not null, effect text, input text, result text, cut integer not null default 0,
  outcome text not null, summary text not null, at integer not null);
create index side_calls_side on side_calls(side,at);
drop view app_threads;
create view app_threads as
  select h.* from active_threads h
  where not exists(select 1 from slack_conversations s where s.thread=h.id)
    and not exists(select 1 from telegram_owner_chats t where t.thread=h.id)
    and not exists(select 1 from side_sessions s where s.thread=h.id);`

export const sideGoalSchema = `
alter table side_sessions add column met integer;
alter table side_sessions add column stopped_by text;
alter table side_sessions add column watches text;
alter table side_sessions add column carry_on integer not null default 0;
alter table side_waits add column tried integer not null default 0;
alter table side_waits add column card text;
update side_sessions set met=0 where stage='stopped';
update side_sessions set met=0 where stage='returned' and exists(
  select 1 from side_returns r, json_each(r.body,'$.open') o where r.side=side_sessions.id and r.kind='return' and json_extract(o.value,'$.next')='main')
  and exists(select 1 from side_waits w, json_each(w.conditions) c, json_each(c.value,'$.changes') x
    join github_watches g on g.id=json_extract(c.value,'$.watch')
    where w.side=side_sessions.id and x.value='merged' and json_extract(g.snapshot,'$.state')='OPEN');
update side_sessions set carry_on=1 where stage='returned' and met=0 and exists(select 1 from side_calls c
  where c.side=side_sessions.id and c.tool='work.side' and c.outcome='ok' and json_valid(c.input) and json_extract(c.input,'$.action')='return');`

// 'work' goes on until its goal is met. 'idea' has no goal to meet: it answers, rests, and only a message wakes it.
export const sideKindSchema = `
alter table side_sessions add column kind text not null default 'work' check(kind in ('work','idea'));`

const settingKey = 'side-sessions'
export const sideSessionsOn = (p: Pack) =>
  p.rows("select 1 from owner_inputs where key=? and value='on'", settingKey).length > 0
export function setSideSessions(p: Pack, on: boolean) {
  if (on) p.run('insert or replace into owner_inputs(key,value) values(?,?)', settingKey, 'on')
  else p.run('delete from owner_inputs where key=?', settingKey)
}

export type SideSession = {
  id: string
  kind: 'work' | 'idea'
  thread: string
  member: string
  parent: string
  origin: string
  root: string
  goal: string
  display_title?: string | null
  report_task?: string | null
  subject: string | null
  brief: string
  forked_at: number
  /** The last parent owner message, and the last message in its own chat, that a turn was given. */
  seen_owner: number
  heard: number
  given_owner: number
  given_heard: number
  given_run: string | null
  stage: 'open' | 'returning' | 'stopping' | 'returned' | 'stopped'
  woken: number | null
  created: number
  closed: number | null
  /** Whether its goal was met when it ended. Empty while it is open, and for one that ended before this was checked. */
  met: 0 | 1 | null
  /** Who stopped it. Only the owner continues one the owner stopped. */
  stopped_by: 'owner' | null
  /** The watches it had in its own chat when it ended. */
  watches: string | null
}
export type SideState =
  | 'working'
  | 'waiting'
  | 'sleeping'
  | 'stuck'
  | 'needs you'
  | 'returning'
  | 'stopping'
  | 'returned'
  | 'stopped'
  | 'resting'

/** Work that takes longer than this should not hold up a chat. Two of three jobs that reach it run 5 minutes more. */
export const longJobMs = 5 * 60_000

export const sideOfThread = (p: Pack, thread: string) =>
  p.rows('select * from side_sessions where thread=?', thread)[0] as SideSession | undefined
export const sideById = (p: Pack, id: string) =>
  p.rows('select * from side_sessions where id=?', id)[0] as SideSession | undefined
export const currentWait = (p: Pack, side: string) =>
  p.rows('select * from side_waits where side=? and ended is null', side)[0]
export const sideTask = (p: Pack, side: SideSession) =>
  p.one('select * from tasks where thread=? and root=? order by rowid desc limit 1', side.thread, side.root)

/** Pull request checks and other jobs can run in its chat too. Only its own job works on the goal. */
export const isSideJob = (side: SideSession | undefined, task: Row): side is SideSession =>
  side?.root === task.root && side?.member === task.owner

/** Whether this is an idea's own job. It answers and rests, so it neither manages sessions nor asks the owner. */
export const isIdeaJob = (p: Pack, task: Row) => {
  const side = sideOfThread(p, task.thread)
  return side?.kind === 'idea' && isSideJob(side, task)
}

/** What a job may do with side sessions: manage them from the main chat, or work in one. */
export function sideRole(p: Pack, task: Row): 'main' | 'side' | undefined {
  const side = sideOfThread(p, task.thread)
  if (side) return isSideJob(side, task) ? 'side' : undefined
  return !task.parent && sideSessionsOn(p) && p.rows(mainChat, task.thread, task.owner).length ? 'main' : undefined
}

/** A question of its own that the owner has not answered. It can sleep on other things meanwhile. */
export const asksOwner = (p: Pack, side: SideSession) =>
  p.rows(
    "select 1 from cards c join tasks t on t.id=c.task where t.root=? and t.thread=? and c.kind='input' and c.state='pending' limit 1",
    side.root,
    side.thread,
  ).length > 0

/** How an ended session is named wherever it is shown. */
export const endedAs = (met: 0 | 1) => (met ? 'Done' : 'Ended before it was done')

export function sideState(p: Pack, side: SideSession): SideState {
  if (side.kind === 'idea' && side.stage === 'returned') return 'resting'
  if (side.stage !== 'open') return side.stage
  const { state } = sideTask(p, side)
  if (state === 'waiting_for_teammate') return 'waiting'
  if (p.rows(`select 1 from tasks t where t.id=? and ${beingChecked()}`, sideTask(p, side).id).length) return 'working'
  if (state === 'waiting_for_event' && asksOwner(p, side)) return 'needs you'
  if (state === 'waiting_for_event') return currentWait(p, side.id)?.stuck ? 'stuck' : 'sleeping'
  if (state === 'waiting_for_input' || state === 'waiting_for_approval') return 'needs you'
  // An idea that was cut off and stays open is about to continue.
  return side.kind === 'work' && ['blocked', 'interrupted', 'failed'].includes(state) ? 'stuck' : 'working'
}

export const sideSubject = (text?: string) => {
  const subject = text?.trim()
  return subject ? (githubItemLink(subject)?.url ?? subject).toLowerCase() : null
}

/** An agent's own chat with the owner, shared with nobody else. */
export const ownerChat = (p: Pack, thread: string, owner: string) => p.rows(mainChat, thread, owner).length > 0
const openSides = (p: Pack, member: string) =>
  p.rows(
    "select * from side_sessions where member=? and kind='work' and closed is null order by created",
    member,
  ) as SideSession[]

export type StartedSide = { side: SideSession; existing: boolean }

/** Forks the chat this job runs in. Nothing is copied: the side session reads its parent up to this point. */
export function startSide(
  p: Pack,
  origin: { id: string; owner: string; thread: string },
  wanted: { goal: string; subject?: string; brief?: string; kind?: SideSession['kind'] },
  now = Date.now(),
): StartedSide {
  if (!p.db.isTransaction) return p.tx(() => startSide(p, origin, wanted, now))
  if (!sideSessionsOn(p)) throw new KitError('denied', 'Side sessions are off in this Pack.', 'context')
  if (sideOfThread(p, origin.thread))
    throw new KitError('denied', 'A side session cannot start another one. Return and let the main session start it.')
  if (!p.rows(mainChat, origin.thread, origin.owner).length)
    throw new KitError('denied', 'Start a side session from your own chat with the owner.', 'context')
  const kind = wanted.kind ?? 'work'
  const subject = kind === 'work' ? sideSubject(wanted.subject) : null
  const same =
    subject && (p.rows('select * from side_sessions where subject=? and closed is null', subject)[0] as SideSession)
  if (same) return { side: same, existing: true }
  const open = openSides(p, origin.owner)
  if (kind === 'work' && open.length >= limits.openSideSessions)
    throw new KitError(
      'limited',
      `You already have ${open.length} open side sessions. Bring one back first: ` +
        open.map((side) => `${side.id} (${sideState(p, side)}): ${side.goal.slice(0, 120)}`).join('; '),
    )
  const [id, thread, root] = [randomUUID(), randomUUID(), randomUUID()]
  const { binding } = p.one('select binding from threads where id=?', origin.thread)
  const { last } = p.one('select coalesce(max(rowid),0) last from events')
  p.run('insert into threads(id,owner,binding) values(?,?,?)', thread, origin.owner, binding)
  p.run('insert into roots(id,objective) values(?,?)', root, wanted.goal)
  const task = p.task(root, origin.owner, thread, wanted.goal)
  // It reads the parent chat, so it depends on the same outside text.
  const read = p.rows(
    'select distinct task from (select task from events where thread=? order by rowid desc limit 60) where task is not null',
    origin.thread,
  )
  inheritOutside(p, [...read.map((row) => String(row.task)), origin.id], task, now)
  p.run(
    `insert into side_sessions(id,kind,thread,member,parent,origin,root,goal,subject,brief,forked_at,seen_owner,ready,created)
      values(?,?,?,?,?,?,?,?,?,?,?,?,(select max(rowid) from tasks),?)`,
    id,
    kind,
    thread,
    origin.owner,
    origin.thread,
    origin.id,
    root,
    wanted.goal,
    subject,
    wanted.brief ?? '',
    last,
    last,
    now,
  )
  p.event(thread, task, 'system', 'text', { text: wanted.goal, sideGoal: 1 })
  p.event(origin.thread, origin.id, 'system', 'outcome', {
    text: (kind === 'idea' ? 'Started an idea: ' : 'Started a side quest: ') + wanted.goal,
    side: id,
    ...(kind === 'work' && { questPhase: 'start' }),
  })
  return { side: sideById(p, id)!, existing: false }
}

/** The pull requests it started following itself. */
export const watchesOf = (p: Pack, side: SideSession) =>
  p.rows("select id from github_watches where thread=? and status in ('watching','paused')", side.thread)

/** Its watches go to the main chat or stop when it ends, so a session that goes on finds them here. */
export const followed = (p: Pack, side: SideSession) => JSON.stringify(watchesOf(p, side).map(({ id }) => id))

/** Ends it without a return. Its record stays readable. */
export function stopSide(p: Pack, side: SideSession, why: string, now = Date.now()) {
  if (
    !p.run(
      "update side_sessions set stage='stopped',met=case kind when 'work' then 0 end,closed=?,watches=? where id=? and closed is null",
      now,
      followed(p, side),
      side.id,
    ).changes
  )
    return false
  p.run('update side_waits set ended=? where side=? and ended is null', now, side.id)
  p.cancel(side.root)
  for (const { id } of watchesOf(p, side))
    // Somebody asked for repairs on it, so they go on from the main chat.
    if (p.rows('select 1 from watch_care where watch=?', id).length)
      p.run('update github_watches set thread=? where id=?', side.parent, id)
    else stopWatch(p, id, { by: 'wolfpack' })
  p.event(side.thread, null, 'system', 'outcome', { text: why, side: side.id })
  p.event(side.parent, null, 'system', 'outcome', {
    text: `${side.kind === 'idea' ? 'Stopped' : endedAs(0)}: ${side.goal}. ${why}`,
    side: side.id,
    ...(side.kind === 'work' && { questPhase: 'end' }),
  })
  return true
}

const orphaned = `select s.* from side_sessions s join tasks t on t.id=s.origin join roots r on r.id=t.root
  where s.kind='work' and s.closed is null and (r.cancelled=1 or t.state='cancelled')`

/** The guard before every step. The next tick then closes the session. */
export const parentCancelled = (p: Pack, task: string) =>
  p.rows(orphaned + ' and s.thread=(select thread from tasks where id=?)', task).length > 0

export function stopOrphanedSides(p: Pack) {
  for (const side of p.rows(orphaned) as SideSession[])
    p.tx(() => stopSide(p, side, 'The job that started it was cancelled.'))
}

/** The conditions of a wait without the facts they are compared with. */
export const sideWakeTimes = (conditions: Row[]) =>
  conditions.flatMap(({ on, watch, changes, at, task, what }) =>
    ['message', 'access', 'ability'].includes(on)
      ? []
      : [{ on, watch, changes, task, ...(what && { what }), ...(at && { at: new Date(at).toISOString() }) }],
  )
