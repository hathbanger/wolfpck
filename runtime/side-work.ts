import { missedTurns, sharedName, turnTaken } from './side-turns.ts'
import { conversationHasUnconfirmedEffects } from './conversation-work.ts'
import { jobToolAllowance } from './job-budget-renewals.ts'
import { renewSpentWindow } from './open-questions.ts'
import { forgetRefusals } from './refused-assignment.ts'
import { pausedBy } from './paused-jobs.ts'
import { expireSideCalls } from './side-calls.ts'
import { unreadMessages } from './side-news.ts'
import { SideRefused } from './side-origin.ts'
import { bringBack, closeReturned, noteStuck } from './side-returns.ts'
import {
  currentWait,
  sideById,
  sideSubject,
  sideTask,
  stopOrphanedSides,
  stopSide,
  type SideSession,
} from './side-sessions.ts'
import {
  armConditions,
  describePull,
  metConditions,
  unopenedFiles,
  nothingComes,
  progressMark,
  type ArmedCondition,
  type WaitCondition,
  type WaitScope,
  type Woken,
} from './side-waits.ts'
import type { Pack } from './store.ts'
import { KitError, type Row } from './toolkit/contracts.ts'

// How a side session sleeps and wakes. It costs nothing while asleep: no model call, no place and no process.

const stopped = 'It was stopped before it reported back.'
const scopeOf = (side: SideSession): WaitScope => ({ member: side.member, parent: side.parent, thread: side.thread })
const token = (wait: Row) => 'side-wait/' + wait.id
/** This many waits in a row with nothing new, and time alone stops waking it. */
const fruitless = 2

/** Saves what this step will sleep on. It falls asleep when the step ends. */
export function setWait(
  p: Pack,
  side: SideSession,
  task: { id: string; epoch: number },
  wanted: WaitCondition[],
  missing: string,
  now = Date.now(),
) {
  if (side.stage !== 'open') throw new KitError('stale', 'This side session is ending. Finish with a return.')
  // Somebody writing to it always wakes it.
  const conditions = armConditions(p, scopeOf(side), [
    ...wanted.filter((condition) => condition.on !== 'message'),
    { on: 'message' },
  ])
  p.run('delete from side_waits where side=? and slept is null', side.id)
  p.run("delete from side_returns where side=? and kind='return'", side.id)
  const last = p.rows('select * from side_waits where side=? order by id desc limit 1', side.id)[0]
  const progress = progressMark(p, scopeOf(side), conditions)
  const answered = last && (JSON.parse(last.woken) as Woken[]).some(({ on }) => ['job', 'message', 'turn'].includes(on))
  const repeats = last && !answered && last.progress === progress ? last.repeats + 1 : 0
  p.run(
    'insert into side_waits(side,task,epoch,conditions,missing,progress,repeats,stuck,at) values(?,?,?,?,?,?,?,?,?)',
    side.id,
    task.id,
    task.epoch,
    JSON.stringify(conditions),
    missing,
    progress,
    repeats,
    Number(repeats >= fruitless),
    now,
  )
  return { stuck: repeats >= fruitless, repeats }
}

function sleepOn(p: Pack, wait: Row, now: number) {
  p.waitForTaskEvent(wait.task, token(wait))
  p.run('update side_waits set slept=? where id=?', now, wait.id)
}

/**
 * A step that saved what it waits for and was then blocked only for a refused assignment had already decided how to go
 * on. It sleeps on that wait after all.
 */
function resumeWaits(p: Pack, now: number) {
  for (const wait of p.rows(
    `select w.* from side_waits w join side_sessions s on s.id=w.side join tasks t on t.id=w.task and t.epoch=w.epoch
      join run_stops r on r.task=t.id and r.epoch=t.epoch and r.cause='unassigned' and r.resumed is null
      where w.slept is null and w.ended is null and s.stage='open' and t.state='blocked' and (select paused from pack)=0
        and not exists(select 1 from cards where task=t.id and state='pending')`,
  ))
    p.tx(() => {
      forgetRefusals(p, wait.task)
      if (p.run("update tasks set state='queued',started=null where id=? and state='blocked'", wait.task).changes)
        sleepOn(p, wait, now)
    })
}

const hasNews = (p: Pack, side: SideSession) => unreadMessages(p, side).length > 0 || unopenedFiles(p, side.thread)

function fallAsleep(p: Pack, side: SideSession, t: Row, now: number) {
  let wait = p.rows(
    'select * from side_waits where side=? and slept is null and task=? and epoch=?',
    side.id,
    t.id,
    t.epoch,
  )[0]
  if (!wait) {
    // It ended its step with neither a wait nor a return. Work it handed out can still finish.
    const news = hasNews(p, side)
    // It was told somebody else has the screen, the browser or the homebase, so that is what it waits for.
    const missed = missedTurns(
      side.thread,
      p.rows('select id from segments where task=? order by rowid desc limit 1', t.id)[0]?.id,
    )
    const taken = missed.filter((what) => turnTaken(p, side.member, side.thread, what, now))
    const turns: WaitCondition[] = taken.length
      ? taken.map((what) => ({ on: 'turn', what }))
      : missed.length
        ? [{ on: 'time', at: now }]
        : []
    const jobs = p.rows(
      "select id from tasks where parent=? and state not in ('completed','cancelled','failed','blocked','interrupted')",
      t.id,
    )
    setWait(
      p,
      side,
      t as { id: string; epoch: number },
      [...jobs.slice(0, 7 - turns.length).map(({ id }) => ({ on: 'job' as const, task: id as string })), ...turns],
      news
        ? 'What arrived while the last step was ending.'
        : missed.length
          ? `Its turn with ${missed.map((what) => sharedName[what]).join(' and ')}.`
          : 'The last step ended without saying what it waits for.',
      now,
    )
    if (!jobs.length && !news && !missed.length)
      p.run('update side_waits set stuck=1 where side=? and slept is null', side.id)
    wait = currentWait(p, side.id)!
  }
  p.finish(t, 'queued')
  sleepOn(p, wait, now)
  if (wait.stuck) p.run('update side_waits set help=? where id=?', noteStuck(p, side, wait.missing, now), wait.id)
}

/** Settles a finished step. Call in its transaction, after its reply is recorded. */
export function settleSide(p: Pack, side: SideSession, t: Row, text: string, now = Date.now()) {
  const current = sideById(p, side.id)!
  const reported = p.rows("select 1 from side_returns where side=? and kind='return'", side.id).length > 0
  if (current.stage === 'stopping') {
    p.finish(t, 'completed')
    stopSide(p, current, stopped, now)
  } else if (current.stage === 'returning') closeReturned(p, current, t, text, now)
  // Something arrived after its last look. It goes on instead of closing over an unread message.
  else if (reported && !hasNews(p, current)) closeReturned(p, current, t, text, now)
  else {
    if (reported) p.run("delete from side_returns where side=? and kind='return'", side.id)
    fallAsleep(p, current, t, now)
  }
}

function describe(woken: Woken) {
  if (woken.on === 'time') return 'The time you set has come.'
  if (woken.on === 'message') return 'There is a message for you.'
  if (woken.on === 'turn') return `It is your turn with ${sharedName[woken.what]}.`
  if (woken.on === 'job') return `Job ${woken.task} ended: ${woken.state}.`
  return 'ended' in woken
    ? 'The watch on the pull request ended.'
    : 'The pull request changed: ' + woken.changed.join(', ') + '.'
}

/** Which of its conditions count now. A stuck session needs something new, not only another reason to look. */
function reasons(p: Pack, side: SideSession, wait: Row, now: number) {
  const armed = JSON.parse(wait.conditions) as ArmedCondition[]
  const met = metConditions(p, scopeOf(side), armed, now)
  if (!met.length || !wait.stuck) return met
  const moved = progressMark(p, scopeOf(side), armed) !== wait.progress
  return met.filter((woken) => ['job', 'message', 'turn'].includes(woken.on) || (woken.on === 'pull_request' && moved))
}

function wake(p: Pack, side: SideSession, wait: Row, woken: Woken[], now: number) {
  p.run('update side_waits set ended=?,woken=? where id=? and ended is null', now, JSON.stringify(woken), wait.id)
  // Each time it wakes for a reason, it gets a fresh allowance, like a new job would.
  if (!conversationHasUnconfirmedEffects(p, side.root)) {
    const { ms, requests } = p.one('select ms,requests from roots where id=?', side.root)
    const { epoch } = p.one('select epoch from tasks where id=?', wait.task)
    p.run(
      'insert or ignore into job_budget_renewals values(?,?,?,?,?,?,?)',
      side.root,
      jobToolAllowance(p, side.root) + 1,
      wait.task,
      epoch,
      now,
      ms,
      requests,
    )
    renewSpentWindow(p, side.root)
  }
  p.run("delete from side_returns where side=? and kind='stuck' and state='waiting'", side.id)
  p.run('update side_sessions set woken=?,ready=(select max(rowid) from tasks) where id=?', now, side.id)
  p.continueTaskFromEvent(wait.task, token(wait), woken.map(describe).join(' '), 'system')
}

export function wakeSides(p: Pack, now = Date.now()) {
  let woke = 0
  for (const { side: id } of p.rows(
    `select w.side from side_waits w join side_sessions s on s.id=w.side join tasks t on t.id=w.task
      where w.ended is null and w.slept is not null and s.closed is null and t.state='waiting_for_event' order by w.id`,
  ))
    p.tx(() => {
      const side = sideById(p, id)!
      const wait = currentWait(p, id)
      const woken = wait && reasons(p, side, wait, now)
      if (!wait || !woken?.length) return
      wake(p, side, wait, woken, now)
      woke++
    })
  return woke
}

const quietFor = 24 * 60 * 60_000
/** A sleep that nothing would end. No model is needed to see it. */
function noteQuiet(p: Pack, now: number) {
  for (const wait of p.rows(
    `select w.* from side_waits w join side_sessions s on s.id=w.side join tasks t on t.id=w.task
      where w.ended is null and w.slept is not null and w.stuck=0 and s.stage='open' and t.state='waiting_for_event'`,
  )) {
    const why = nothingComes(p, JSON.parse(wait.conditions), now - wait.slept >= quietFor)
    if (!why) continue
    p.tx(() => {
      const missing = `${wait.missing} ${why}`
      const help = noteStuck(p, sideById(p, wait.side)!, missing, now)
      p.run('update side_waits set stuck=1,missing=?,help=? where id=?', missing, help, wait.id)
    })
  }
}

/** The main session had its turn to help and the session is still stuck, so the owner is told once. */
function tellOwner(p: Pack, now: number) {
  for (const wait of p.rows(
    `select w.id,w.missing,s.id side,s.parent,s.goal from side_waits w join side_sessions s on s.id=w.side join tasks t on t.id=w.help
      join tasks job on job.id=w.task
      where w.ended is null and w.told is null and s.closed is null and job.state not in ('queued','running') and t.state in ('completed','blocked','failed','cancelled','interrupted')`,
  ))
    p.tx(() => {
      p.run('update side_waits set told=? where id=?', now, wait.id)
      const text = `A side session is stuck: ${wait.goal}\n\nWhat it is missing: ${wait.missing}`
      p.event(wait.parent, null, 'system', 'text', { text, side: wait.side })
    })
}

/** An end that was asked for while a step ran, when that step never settled. */
function finishEnding(p: Pack, now: number) {
  for (const row of p.rows("select * from side_sessions where stage in ('returning','stopping') and closed is null")) {
    const side = row as SideSession
    if (sideTask(p, side).state === 'running') continue
    p.tx(() => (side.stage === 'stopping' ? stopSide(p, side, stopped, now) : bringBack(p, side, now)))
  }
}

const blockedFor = 10 * 60_000
/** A step can also stop on an error that nothing repairs by itself. The main session hears of it like any other. */
function noteBlocked(p: Pack, now: number) {
  for (const row of p.rows(
    `select s.*,t.id job,t.epoch,(select json_extract(body,'$.text') from events where task=t.id and kind='error' order by rowid desc limit 1) error
      from side_sessions s join tasks t on t.root=s.root and t.thread=s.thread
      where s.stage='open' and t.state in ('blocked','interrupted','failed')
        and coalesce((select max(at) from events where task=t.id),s.created)<?
        and not exists(select 1 from side_waits w where w.side=s.id and w.ended is null and w.task=t.id and w.epoch=t.epoch and (w.slept is not null or w.help is not null))`,
    now - blockedFor,
  ))
    p.tx(() => {
      const side = sideById(p, row.id)!
      setWait(
        p,
        side,
        { id: row.job, epoch: row.epoch },
        [],
        `Its last step stopped: ${row.error ?? 'no reason was recorded'}`,
        now,
      )
      const help = noteStuck(p, side, currentWait(p, side.id)!.missing, now)
      p.run('update side_waits set stuck=1,help=? where side=? and ended is null', help, side.id)
    })
}

const checked = new WeakMap<Pack, number>()
/** Runs on every engine tick, and looks at sleeping sessions once a second. */
export function tickSides(p: Pack, now = Date.now()) {
  stopOrphanedSides(p)
  if (now - (checked.get(p) ?? 0) < 1000) return
  checked.set(p, now)
  finishEnding(p, now)
  resumeWaits(p, now)
  wakeSides(p, now)
  noteBlocked(p, now)
  noteQuiet(p, now)
  tellOwner(p, now)
  expireSideCalls(p, now)
}

export type Steer = {
  text?: string
  goal?: string
  subject?: string
  conditions?: WaitCondition[]
  missing?: string
  wake?: boolean
}

/**
 * The main session steers it, at any time. It arrives as one message: a sleeping session wakes for it, a working one
 * gets it with its next tool result, before it can change anything else. It is the agent's own word, never the owner's.
 */
export function steerSide(p: Pack, side: SideSession, author: string, steer: Steer, now = Date.now()) {
  if (side.stage !== 'open')
    throw new KitError('stale', 'This side session is ending or has ended. Read its record or start a new one.')
  const subject = steer.subject ? sideSubject(steer.subject) : side.subject
  if (
    subject !== side.subject &&
    p.rows('select 1 from side_sessions where subject=? and closed is null and id!=?', subject, side.id).length
  )
    throw new KitError('conflict', 'Another open side session already works on that subject.')
  const goal = steer.goal ?? side.goal
  p.run('update side_sessions set goal=?,subject=? where id=?', goal, subject, side.id)
  const { text, conditions, missing } = steer
  const wait = currentWait(p, side.id)
  // Only another thing to wait for: it can go on sleeping.
  if (conditions && wait?.slept && !text && !steer.goal && !steer.subject && !steer.wake) {
    const armed = armConditions(p, scopeOf(side), [...conditions, { on: 'message' }])
    p.run(
      'update side_waits set conditions=?,missing=?,progress=?,repeats=0,stuck=0,help=null,told=null,slept=? where id=?',
      JSON.stringify(armed),
      missing ?? wait.missing,
      progressMark(p, scopeOf(side), armed),
      now,
      wait.id,
    )
    return
  }
  const changed = {
    ...(steer.goal && { goal }),
    ...(steer.subject && { subject }),
    ...(conditions && { waitFor: conditions }),
    ...(missing && { missing }),
  }
  p.event(side.thread, sideTask(p, side).id, author, 'text', {
    text: text ?? (steer.goal ? 'New goal: ' + goal : 'Look again now.'),
    sideMessage: 1,
    ...(Object.keys(changed).length && { steer: JSON.stringify(changed) }),
  })
  restart(p, side)
}

/** The main session stops it. A running step may be in the middle of a change, so that ends first and is recorded. */
export function endSide(p: Pack, side: SideSession, now = Date.now()) {
  if (side.closed) return
  if (sideTask(p, side).state === 'running') p.run("update side_sessions set stage='stopping' where id=?", side.id)
  else stopSide(p, side, stopped, now)
}

type OwnerWords = { peopleOwner: boolean; connectedOwner?: boolean; quote?: Row }

/** What the owner writes in its chat is an owner message like any other. */
export function ownerToSide(p: Pack, side: SideSession, key: string, text: string, from: OwnerWords) {
  return deliverToSide(p, side, key, (task) =>
    p.event(side.thread, task, 'owner', 'text', {
      text,
      requestKey: key,
      ...(from.quote && { quote: from.quote }),
      ...(from.peopleOwner && { peopleOwner: 1 }),
      ...(from.connectedOwner && !from.quote && { ownerReportAuthorized: 1 }),
    }),
  )
}

/** Files for a side session, with or without a message. They belong to its one job, so every later step opens them. */
export function filesToSide(
  p: Pack,
  side: SideSession,
  key: string,
  caption: string,
  from: OwnerWords,
  save: (task: string, message?: string) => string,
) {
  const message = caption ? ownerToSide(p, side, key, caption, from) : undefined
  const task = sideTask(p, side).id
  return message ? save(task, message) : deliverToSide(p, side, key, (job) => save(job))
}

function deliverToSide(p: Pack, side: SideSession, key: string, write: (task: string) => string) {
  const prior = p.rows('select result from commands where id=?', key)[0]
  if (prior) return prior.result as string
  if (side.closed) throw new SideRefused('This side session has ended. Write in the main chat.')
  const event = write(sideTask(p, side).id)
  p.run('insert into commands values(?,?)', key, event)
  restart(p, side)
  const held = pausedBy(p, sideTask(p, side).id)
  if (held)
    p.event(side.thread, sideTask(p, side).id, 'system', 'outcome', {
      text: `Your message is saved. This side session is on hold because “${held.title}” is paused. Resume that job in the main chat and it reads your message then.`,
    })
  return event
}

/** A step that stopped on an error tries again when somebody has something new for it. */
function restart(p: Pack, side: SideSession) {
  const { id, state } = sideTask(p, side)
  if (state !== 'blocked' && state !== 'interrupted') return
  try {
    p.retry(id)
  } catch {
    // A change nobody confirmed holds it. The message stays unread until that is settled.
  }
}

/** The saved state of each pull request it is about to wait on, so it can see a change that came while it was working. */
export function currentFacts(p: Pack, side: SideSession) {
  const wait = currentWait(p, side.id)
  return ((wait ? JSON.parse(wait.conditions) : []) as ArmedCondition[]).flatMap((condition) =>
    condition.on === 'pull_request' ? describePull(p, scopeOf(side), condition.watch) : [],
  )
}
