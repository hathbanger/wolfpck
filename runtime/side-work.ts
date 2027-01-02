import { cancelSideCheck, checkOfStep } from './side-checks.ts'
import { noteTold, passFeedback } from './apps/merge-queue.ts'
import { continueWithQuestions } from './side-teammates.ts'
import { continuesItself } from './run-stops.ts'
import { missedTurns, sharedName, turnTaken } from './side-turns.ts'
import { conversationHasUnconfirmedEffects } from './conversation-work.ts'
import { jobToolAllowance } from './job-budget-renewals.ts'
import { forgetRefusals } from './refused-assignment.ts'
import { pausedBy } from './paused-jobs.ts'
import { expireSideCalls } from './side-calls.ts'
import { unreadMessages } from './side-news.ts'
import { IncompleteAccountTurn } from './account-errors.ts'
import { owedAnswer } from './side-answered.ts'
import { SideRefused } from './side-origin.ts'
import { bringBack, closeReturned, dropReturn, lastRefusal, noteStuck, refusedReturn } from './side-returns.ts'
import { reopenSide } from './side-reopen.ts'
import { sideTitle } from './side-titles.ts'
import {
  asksOwner,
  currentWait,
  sideById,
  sideSessionsOn,
  sideSubject,
  sideTask,
  stopOrphanedSides,
  stopSide,
  type SideSession,
} from './side-sessions.ts'
import {
  armConditions,
  describePull,
  describeWoken,
  feedbackFor,
  followable,
  fruitless,
  metConditions,
  unopenedFiles,
  nothingComes,
  own,
  progressMark,
  savedPulls,
  standingConditions,
  type ArmedCondition,
  type WaitCondition,
  type WaitScope,
  type Woken,
} from './side-waits.ts'
import { limits, type Pack } from './store.ts'
import { KitError, type Row } from './toolkit/contracts.ts'

// How a side session sleeps and wakes. It costs nothing while asleep: no model call, no place and no process.

const stopped = 'It was stopped before it reported back.'
const scopeOf = (side: SideSession): WaitScope => ({ member: side.member, parent: side.parent, thread: side.thread })
const token = (wait: Row) => 'side-wait/' + wait.id
/** What brings something new by itself. The others are only a reason to look. */
const news = ['job', 'message', 'turn', 'access', 'ability', 'feedback']

/** Saves what this step will sleep on. It falls asleep when the step ends. */
export function setWait(
  p: Pack,
  side: SideSession,
  task: { id: string; epoch: number },
  wanted: WaitCondition[],
  missing: string,
  now = Date.now(),
  asks = false,
) {
  if (side.stage !== 'open') throw new KitError('stale', 'This side session is ending. Finish with a return.')
  // An explicit empty wait must not turn a temporarily unavailable reader into an owner question.
  const progressReport = refusedReturn(p, side, task)
  const review = asks && !wanted.length ? progressReport : undefined
  if (review?.unread && !review.retrySpent && !review.owner) wanted = [{ on: 'time', at: now + unreadFor }]
  // Somebody writing to it always wakes it.
  const conditions = armConditions(p, scopeOf(side), [
    ...wanted.filter((condition) => condition.on !== 'message'),
    { on: 'message' },
  ]).concat(standingConditions(p, side.member, wanted))
  p.run('delete from side_waits where side=? and slept is null', side.id)
  dropReturn(p, side)
  const last = p.rows('select * from side_waits where side=? order by id desc limit 1', side.id)[0]
  const progress = progressMark(p, scopeOf(side), conditions)
  const woken = JSON.parse(last?.woken ?? '[]') as Woken[]
  const answered = woken.some((w) => news.includes(w.on) && !(w.on === 'message' && w.mainHelp))
  const same = !!last && !answered && !progressReport?.advanced && last.progress === progress
  const repeats = same ? last.repeats + 1 : 0
  const alone = last?.tried || woken.some((w) => w.on === 'alone' || (w.on === 'message' && w.mainHelp))
  // It looked for another way and is where it was, or has nothing left to wait for.
  const tried = alone && !answered && (same || !wanted.length)
  // Waiting for nothing at all asks the main session for help.
  const stuck = repeats >= fruitless || (asks && !wanted.length)
  p.run(
    'insert into side_waits(side,task,epoch,conditions,missing,progress,repeats,stuck,tried,at) values(?,?,?,?,?,?,?,?,?,?)',
    side.id,
    task.id,
    task.epoch,
    JSON.stringify(conditions),
    missing,
    progress,
    repeats,
    Number(stuck),
    Number(tried),
    now,
  )
  return { stuck, repeats }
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

const unreadFor = 15 * 60_000

/** One clear question, once. The answer wakes it, and so does any change in what it waits for. */
function askOwner(p: Pack, side: SideSession, wait: Row, now: number) {
  if (!p.run('update side_waits set told=? where id=? and told is null', now, wait.id).changes || asksOwner(p, side))
    return
  const card = p.askOwner(
    sideTask(p, side),
    `How should I continue “${sideTitle(side)}”?`,
    undefined,
    'I’ll resume when you reply or the blocker clears.',
    wait.missing,
  )
  p.run('update side_waits set card=? where id=?', card, wait.id)
}

const hasNews = (p: Pack, side: SideSession) => unreadMessages(p, side).length > 0 || unopenedFiles(p, side.thread)

function fallAsleep(p: Pack, side: SideSession, t: Row, now: number) {
  let wait = p.rows(
    'select * from side_waits where side=? and slept is null and task=? and epoch=?',
    side.id,
    t.id,
    t.epoch,
  )[0]
  const last = lastRefusal(p, side, t)
  if (!wait) {
    const refused = last?.epoch === t.epoch ? last : undefined
    // It ended its step with neither a wait nor a return. Work it handed out can still finish.
    const unread = hasNews(p, side)
    // Its return was refused in this step, so it sleeps on what could change that.
    const asked = asksOwner(p, side)
    const retry: WaitCondition[] = refused?.unread && !refused.retrySpent ? [{ on: 'time', at: now + unreadFor }] : []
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
      [
        ...jobs.slice(0, 7 - turns.length).map(({ id }) => ({ on: 'job' as const, task: id as string })),
        ...turns,
        ...retry,
        ...(refused || asked ? followable(p, side) : []),
      ].slice(0, 7),
      unread
        ? 'What arrived while the last step was ending.'
        : missed.length
          ? `Its turn with ${missed.map((what) => sharedName[what]).join(' and ')}.`
          : refused
            ? refused.missing?.join(' ') || 'Its report could not be checked. It is checked again when it returns next.'
            : asked
              ? 'The owner’s answer to its question.'
              : 'The last step ended without saying what it waits for.',
      now,
    )
    const awaits = jobs.length || unread || missed.length || asked || retry.length
    if (!awaits && !(refused && !refused.impossible && followable(p, side).length))
      p.run('update side_waits set stuck=1 where side=? and slept is null', side.id)
    wait = currentWait(p, side.id)!
  }
  p.finish(t, 'queued')
  sleepOn(p, wait, now)
  passFeedback(p, side.id, now)
  // A message is already there, and it may be the help.
  if (!wait.stuck || hasNews(p, side)) return
  // An external dependency stays open for evidence. A review disagreement first gets main help and one retry.
  // Leave the quest open for new evidence without starting another loop or manufacturing an owner decision.
  if (
    last &&
    !last.owner &&
    !last.impossible &&
    (last.external ||
      (((wait.tried && (last.exhausted || last.missing?.length)) || (last.unread && last.retrySpent)) &&
        !(JSON.parse(wait.conditions) as ArmedCondition[]).some(own)))
  ) {
    const gap =
      (last.external?.map((item) => item.what) ?? last.missing)?.join(' ') ||
      'The report is saved but could not be verified.'
    p.run('update side_waits set missing=? where id=?', gap, wait.id)
    return
  }
  // The main session had its turn on this, and so did the session itself. What is left is the owner.
  if (wait.tried) askOwner(p, side, wait, now)
  else p.run('update side_waits set help=? where id=?', noteStuck(p, side, wait.missing, now), wait.id)
}

const rest = (p: Pack, side: SideSession, now: number) =>
  p.run("update side_sessions set stage='returned',closed=? where id=? and closed is null", now, side.id)

/**
 * An idea is open exactly while its job has something to do. A step that was cut off stays open while Wolfpack
 * is still going to finish its answer. Otherwise it rests, with the error in its chat, until it is retried.
 */
export function settleIdeas(p: Pack, now: number) {
  const ended = "('completed','failed','blocked','interrupted','cancelled')"
  const ideas = `select s.*,t.id job from side_sessions s join tasks t on t.root=s.root and t.thread=s.thread where s.kind='idea'`
  for (const side of p.rows(`${ideas} and s.stage='open' and t.state in ${ended}`))
    if (!continuesItself(p, side.job, now)) rest(p, side as SideSession, now)
  for (const { id } of p.rows(`${ideas} and s.stage='returned' and t.state not in ${ended}`))
    p.run("update side_sessions set stage='open',closed=null where id=?", id)
}

/** Settles a finished step. Call in its transaction, after its reply is recorded. */
export function settleSide(p: Pack, side: SideSession, t: Row, text: string, now = Date.now()) {
  const current = sideById(p, side.id)!
  if (current.kind === 'work' && !text.trim() && settleWordless(p, current, t, now)) return
  const reported = p.rows("select 1 from side_returns where side=? and kind='return'", side.id).length > 0
  if (current.stage === 'stopping') {
    p.finish(t, 'completed')
    stopSide(p, current, stopped, now)
  } else if (current.kind === 'idea') {
    // A message that came while it answered gets one more step. Otherwise it rests.
    const unread = hasNews(p, current)
    p.finish(t, unread ? 'queued' : 'completed')
    if (!unread) rest(p, current, now)
  } else if (current.stage === 'returning') closeReturned(p, current, t, text, now)
  else if (checkOfStep(p, t)) {
    // A check uses the current step's grants and tool budget. Resume once, with its receipt and any steering together.
    p.finish(t, 'queued')
  }
  // Something arrived after its last look. It goes on instead of closing over an unread message.
  else if (reported && !hasNews(p, current)) closeReturned(p, current, t, text, now)
  else {
    if (reported) dropReturn(p, side)
    fallAsleep(p, current, t, now)
  }
}

/**
 * A message woke it and it neither wrote nor did anything, for example because its main session asked for nothing. It
 * sleeps on what it already waited for, compared with the same facts, so nothing that changed meanwhile is lost. In case
 * the message did ask for something, it looks once more after a while.
 */
function sleepAgain(p: Pack, side: SideSession, t: Row, now: number) {
  const last = p.rows('select * from side_waits where side=? order by id desc limit 1', side.id)[0]
  const woken = JSON.parse(last?.woken ?? '[]') as Woken[]
  if (!woken.length || woken.some(({ on }) => on !== 'message')) return false
  const armed = JSON.parse(last.conditions) as ArmedCondition[]
  const ahead = armed.filter((condition) => condition.on !== 'time' || condition.at > now)
  p.run(
    `insert into side_waits(side,task,epoch,conditions,missing,progress,repeats,stuck,tried,at)
      select side,?,?,?,missing,progress,0,0,0,? from side_waits where id=?`,
    t.id,
    t.epoch,
    JSON.stringify([...ahead, { on: 'time', at: now + unreadFor }]),
    now,
    last.id,
  )
  return true
}

/**
 * Whether a step that wrote nothing goes straight on. Silence is fine for a session that did its work or had none, unless
 * the owner wrote here and still has no answer. A model can believe it answered, so its record then says nothing was sent.
 */
function settleWordless(p: Pack, current: SideSession, t: Row, now: number) {
  // What arrived while the step was ending wakes it at once.
  if (current.stage !== 'open' || hasNews(p, current)) return false
  const owed = owedAnswer(p, current)
  // A step that worked and saved no wait still sleeps on what it was missing.
  const worked = p.rows(
    'select 1 from kit_activity where run=(select id from segments where task=? order by rowid desc limit 1) limit 1',
    t.id,
  ).length
  // Silent twice, or cut short: the ordinary retry starts a fresh model session.
  if (owed ? owed.reminded : !worked && !sleepAgain(p, current, t, now))
    throw new IncompleteAccountTurn('The step ended without a reply. Retry the task.')
  if (!owed) return false
  p.run('delete from side_waits where side=? and slept is null', current.id)
  p.event(current.thread, t.id, 'system', 'outcome', {
    text: 'The last step ended without an answer to you. Going on to write it.',
    unanswered: 1,
  })
  p.finish(t, 'queued')
  return true
}

/** Which of its conditions count now. A stuck session needs something new, not only another reason to look. */
function reasons(p: Pack, side: SideSession, wait: Row, now: number) {
  const armed = JSON.parse(wait.conditions) as ArmedCondition[]
  const met = [...metConditions(p, scopeOf(side), armed, now), ...feedbackFor(p, side.id)]
  if (!met.length || !wait.stuck) return met
  const moved = progressMark(p, scopeOf(side), armed) !== wait.progress
  return met.filter((woken) => news.includes(woken.on) || (woken.on === 'pull_request' && moved))
}

/** Each time it goes on for a reason, it gets a fresh allowance, like a new job would. */
export function renewAllowance(p: Pack, side: SideSession, task: string, now: number) {
  if (conversationHasUnconfirmedEffects(p, side.root)) return
  const { ms, requests } = p.one('select ms,requests from roots where id=?', side.root)
  const { epoch } = p.one('select epoch from tasks where id=?', task)
  p.run(
    'insert or ignore into job_budget_renewals values(?,?,?,?,?,?,?)',
    side.root,
    jobToolAllowance(p, side.root) + 1,
    task,
    epoch,
    now,
    ms,
    requests,
  )
  // A full one, also when some of the last was left. Two requests are not enough for a new message.
  p.run(
    `update roots set budget_windows=max(budget_windows,1+cast((ms+?1-1)/?1 as integer),
      1+coalesce((requests+request_limit-1)/request_limit,0)) where id=?2`,
    limits.computeMs,
    side.root,
  )
}

function wake(p: Pack, side: SideSession, wait: Row, woken: Woken[], now: number) {
  // A plain response to our own request for help spends that retry. Owner input and new goals start a new round.
  if (wait.help && !wait.told && woken.some((w) => w.on === 'message') && !unopenedFiles(p, side.thread)) {
    const messages = unreadMessages(p, side)
    if (messages.length && messages.every((m) => m.author === side.member && !m.steer))
      for (const w of woken) if (w.on === 'message') w.mainHelp = true
  }
  p.run('update side_waits set ended=?,woken=? where id=? and ended is null', now, JSON.stringify(woken), wait.id)
  for (const one of woken)
    if (one.on === 'feedback')
      noteTold(
        p,
        side.id,
        one.links.map((link) => ({ watch: one.watch, link })),
        now,
      )
  renewAllowance(p, side, wait.task, now)
  // What it asked for changed by itself, so nobody has to answer any more.
  if (wait.card)
    p.run(
      "update cards set state='cancelled',answer=? where id=? and state='pending'",
      JSON.stringify({ note: 'What it was missing changed, so it went on.' }),
      wait.card,
    )
  p.run("delete from side_returns where side=? and kind='stuck' and state='waiting'", side.id)
  p.run('update side_sessions set woken=?,ready=(select max(rowid) from tasks) where id=?', now, side.id)
  p.continueTaskFromEvent(wait.task, token(wait), woken.map(describeWoken).join(' '), 'system')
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
  for (const { id, task } of p.rows(
    `select s.id,t.id task from side_sessions s join tasks t on t.root=s.root and t.thread=s.thread
      join roots r on r.id=t.root where s.closed is null and s.stage='open' and s.kind='work'
      and r.cancelled=0 and t.parent is null and t.state='waiting_for_teammate'`,
  ))
    p.tx(() => {
      const side = sideById(p, id)!
      if (continueWithQuestions(p, side, task, hasNews(p, side))) woke++
    })
  // One that waits for an answer reads what else it is told. Its question stays open, and it waits for that again after.
  for (const { id } of p.rows(
    `select s.id from side_sessions s join tasks t on t.root=s.root and t.thread=s.thread and t.parent is null
      where s.closed is null and s.stage='open' and t.state='waiting_for_input'`,
  ))
    p.tx(() => {
      const side = sideById(p, id)!
      if (!hasNews(p, side)) return
      const task = sideTask(p, side)
      if (
        !p.run("update tasks set state='queued',started=null where id=? and state='waiting_for_input'", task.id).changes
      )
        return
      renewAllowance(p, side, task.id, now)
      p.run('update side_sessions set woken=?,ready=(select max(rowid) from tasks) where id=?', now, side.id)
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
      const side = sideById(p, wait.side)!
      const last = lastRefusal(p, side, sideTask(p, side))
      if (last?.external && !last.owner && !last.impossible) {
        p.run(
          'update side_waits set stuck=1,missing=? where id=?',
          last.external.map((item) => item.what).join(' '),
          wait.id,
        )
        return
      }
      const help = noteStuck(p, side, missing, now)
      p.run('update side_waits set stuck=1,missing=?,help=? where id=?', missing, help, wait.id)
    })
  }
}

/**
 * The main session had its turn to help and the session is still stuck. It gets one step to find another way itself, and
 * after that the owner is asked once. One that stopped on an error cannot take that step.
 */
function afterHelp(p: Pack, now: number) {
  for (const wait of p.rows(
    `select w.*,job.state job from side_waits w join side_sessions s on s.id=w.side join tasks t on t.id=w.help
      join tasks job on job.id=w.task
      where w.ended is null and w.told is null and s.stage='open' and job.state not in ('queued','running') and t.state in ('completed','blocked','failed','cancelled','interrupted')`,
  ))
    p.tx(() => {
      const side = sideById(p, wait.side)!
      if (!wait.tried && wait.slept && wait.job === 'waiting_for_event') wake(p, side, wait, [{ on: 'alone' }], now)
      else askOwner(p, side, wait, now)
    })
}

/** Is somebody else working on a pull request this session would take up again? */
const taken = (p: Pack, url: string) =>
  p.rows(
    `select 1 from side_sessions where closed is null and subject=lower(?1) union all
      select 1 from side_waits w join side_sessions s on s.id=w.side and s.closed is null, json_each(w.conditions) c
        join github_watches g on g.id=json_extract(c.value,'$.watch') where w.ended is null and g.url=?1 collate nocase union all
      select 1 from tasks t join github_watches g on g.id in
        (select watch from watch_care_jobs where task=t.id union select watch from issue_batch_repairs where task=t.id)
        where t.state in ('queued','running') and g.url=?1 collate nocase limit 1`,
    url,
  ).length > 0

const spacing = 60_000
const carried = new WeakMap<Pack, number>()
/** Sessions that gave up before this was forbidden go on by themselves, once and one at a time. */
function carryOn(p: Pack, now: number) {
  if (now - (carried.get(p) ?? 0) < spacing) return
  carried.set(p, now)
  const side = p.rows(
    'select * from side_sessions where carry_on=1 and closed is not null order by closed limit 1',
  )[0] as SideSession | undefined
  if (!side) return
  p.tx(() => {
    const pulls = savedPulls(p, side).filter(
      ({ watch }) =>
        p.rows(
          `select 1 from side_waits w, json_each(w.conditions) c where w.side=? and json_extract(c.value,'$.watch')=? limit 1`,
          side.id,
          watch,
        ).length,
    )
    const open = pulls.length > 0 && pulls.every(({ state, url }) => state === 'OPEN' && !taken(p, url))
    try {
      if (open) {
        reopenSide(p, side, 'itself', now)
        steerSide(p, sideById(p, side.id)!, side.member, {
          text: 'You ended this before its goal was met. Go on until it is. Read the pull request as it is now, and do not repeat what your record shows did not work.',
        })
        p.event(side.parent, null, 'system', 'outcome', { text: `Carried on by itself: ${side.goal}`, side: side.id })
      }
    } catch (error) {
      // No room now. It is looked at again later.
      if (error instanceof KitError && error.outcome === 'limited') return
      if (!(error instanceof KitError)) throw error
    }
    p.run('update side_sessions set carry_on=0 where id=?', side.id)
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
      where s.kind='work' and s.stage='open' and t.state in ('blocked','interrupted','failed')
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
  settleIdeas(p, now)
  resumeWaits(p, now)
  wakeSides(p, now)
  noteBlocked(p, now)
  noteQuiet(p, now)
  afterHelp(p, now)
  if (sideSessionsOn(p)) carryOn(p, now)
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
  if (side.closed) {
    reopenSide(p, side, 'main', now, steer.subject)
    return steerSide(p, sideById(p, side.id)!, author, { ...steer, wake: true }, now)
  }
  if (side.stage !== 'open')
    throw new KitError(
      'stale',
      `This ${side.kind === 'idea' ? 'idea' : 'side session'} is ending. Write again once it has ended.`,
    )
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
    const armed = armConditions(p, scopeOf(side), [...conditions, { on: 'message' }]).concat(
      standingConditions(p, side.member, conditions),
    )
    p.run(
      'update side_waits set conditions=?,missing=?,progress=?,repeats=0,stuck=0,help=null,told=null,tried=0,slept=? where id=?',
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
  if (sideTask(p, side).state === 'running') {
    p.run("update side_sessions set stage='stopping' where id=?", side.id)
    cancelSideCheck(p, side.id)
  } else stopSide(p, side, stopped, now)
}

const answerWithin = 10 * 60_000

/**
 * What the owner wrote in its chat that it has not read or not answered. The main session has not seen it. `answers`
 * says whether the session is still going to answer it soon, and `later` whether the owner wrote in the main chat since.
 */
export function unansweredThere(p: Pack, side: SideSession, now = Date.now()) {
  const rows = p.rows(
    `select json_extract(e.body,'$.text') text,e.at,e.rowid position from events e
      where e.thread=?1 and e.author='owner' and e.kind='text' and e.id not in (select event from hidden_messages)
      and (e.rowid>(select heard from side_sessions where id=?2) or not exists(select 1 from events a
        where a.thread=?1 and a.rowid>e.rowid and a.kind='text' and a.author not in ('owner','system')
          and json_extract(a.body,'$.sideMessage') is null))
      order by e.rowid`,
    side.thread,
    side.id,
  )
  if (side.closed || !rows.length) return
  const { id, state } = sideTask(p, side)
  const able =
    ['queued', 'running', 'waiting_for_event', 'waiting_for_input', 'waiting_for_teammate'].includes(state) &&
    !pausedBy(p, id)
  const last = rows.at(-1)!.position as number
  return {
    words: rows.map(({ text }) => `“${String(text).slice(0, 500)}”`).join(' '),
    answers: able && now - rows[0].at < answerWithin,
    last,
    later:
      p.rows(
        "select 1 from events where thread=? and author='owner' and kind='text' and rowid>? limit 1",
        side.parent,
        last,
      ).length > 0,
  }
}

/** It ended without answering the owner, so their words go to the main chat, where the main session goes on with them. */
export function handOverWords(p: Pack, side: SideSession, words: string) {
  p.event(side.parent, null, 'system', 'outcome', {
    text: `The side quest ended before it answered your message: ${words}`,
    side: side.id,
  })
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
  if (side.closed)
    try {
      reopenSide(p, side, 'owner')
    } catch (error) {
      throw error instanceof KitError ? new SideRefused(error.message) : error
    }
  // It was ending, and its running step comes first. The owner has something new for it, so it goes on instead.
  p.run(
    "update side_sessions set stage='open',stopped_by=null where id=? and stage in ('returning','stopping')",
    side.id,
  )
  const event = write(sideTask(p, side).id)
  p.run('insert into commands values(?,?)', key, event)
  restart(p, side)
  const held = pausedBy(p, sideTask(p, side).id)
  if (held)
    p.event(side.thread, sideTask(p, side).id, 'system', 'outcome', {
      text: `Your message is saved. This side quest is on hold because “${held.title}” is paused. Resume that job in the main chat and it reads your message then.`,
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
