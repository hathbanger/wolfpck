import { homeChat } from './side-origin.ts'
import {
  armConditions,
  describePull,
  describeWoken,
  fruitless,
  metConditions,
  progressMark,
  rearm,
  type ArmedCondition,
  type WaitCondition,
  type WaitScope,
  type Woken,
} from './side-waits.ts'
import { readTools } from './restart-recovery.ts'
import type { Pack } from './store.ts'
import { KitError, type Principal, type Row } from './toolkit/contracts.ts'
import type { WakeOn } from './toolkit/side-tool-input.ts'
import { pullWords, wakeWords, type Wake } from './watch-words.ts'

// What wakes a work watch. The conditions and how they are compared are those of a side session (side-waits.ts). Here is
// only what a watch adds: it starts a check instead of continuing a job, and it goes on after it was woken.

const minute = 60_000
const hour = 60 * minute
/** A watch that causes what it waits for would run without end. This many checks an hour, and the rest are combined. */
export const hourlyChecks = 6
const retries = 2
const retryAfter = 10 * minute

type Watch = { id: string; member: string; thread: string }
const scopeOf = ({ member, thread }: Watch): WaitScope => ({ member, parent: thread, thread })

const isOff = (p: Pack, member: string, tools: string[]) =>
  p.rows(
    `select 1 from kit_disabled where tool in (select value from json_each(?1))
      union all select 1 from kit_denials where member=?2 and resource in (select value from json_each(?1)) limit 1`,
    JSON.stringify(tools),
    member,
  ).length > 0

/** The same limits as a linked GitHub watch: what the agent may not read cannot wake it either. */
function readable(p: Pack, member: string, armed: { on: string; watch?: string }) {
  if (armed.on !== 'pull_request' || !armed.watch) return true
  const watch = p.rows('select resources from github_watches where id=?', armed.watch)[0]
  return !isOff(p, member, ['github.watch', 'github.issues', ...(watch ? JSON.parse(watch.resources) : [])])
}

type Saved = {
  asked: string
  conditions: ArmedCondition[]
  woken: Woken[]
  /** What there was to act on when the conditions were saved. */
  progress: string
  /** Checks in a row that were woken and found nothing new. */
  quiet: number
  /** Checks in a row that ended without a report. */
  failed: number
}
function savedWakes(p: Pack, id: string): Saved | undefined {
  const row = p.rows('select * from work_watch_wakes where routine=?', id)[0]
  return row && ({ ...row, conditions: JSON.parse(row.conditions), woken: JSON.parse(row.woken) } as Saved)
}

function save(p: Pack, watch: Watch, conditions: ArmedCondition[], asked = '[]') {
  p.run(
    `insert into work_watch_wakes(routine,asked,conditions,progress) values(?,?,?,?)
      on conflict(routine) do update set conditions=excluded.conditions,progress=excluded.progress`,
    watch.id,
    asked,
    JSON.stringify(conditions),
    progressMark(p, scopeOf(watch), conditions),
  )
}

/**
 * Sets what wakes the watch from now on. A pull request it already followed keeps the facts it was compared with, so a
 * change that came during the check still counts.
 */
export function setWakes(p: Pack, c: Principal, watch: Watch, wakeOn: WakeOn, now: number) {
  const before = savedWakes(p, watch.id)
  // Its own job ends whenever it stops working, so waiting for that would wake it for nothing, again and again.
  const mine = new Set(
    p
      .rows(
        'select task id from segments where id=? union select task from chat_routine_ticks where routine=?',
        c.run,
        watch.id,
      )
      .map(({ id }) => id),
  )
  if (wakeOn.some((one) => one.on === 'job' && mine.has(one.task)))
    throw new KitError('failed', 'That is this job. It ends when you stop, so it cannot wake the watch.')
  // Checks that keep finding nothing new come back hourly at most.
  const soonest = now + ((before?.quiet ?? 0) >= fruitless ? hour : 0)
  const wanted = wakeOn.map((one): WaitCondition =>
    one.on === 'time' ? { on: 'time', at: Math.max(soonest, now + one.minutes * minute) } : one,
  )
  const denied = wanted.find((one) => !readable(p, watch.member, one))
  if (denied) throw new KitError('denied', 'You have no access to that pull request, so it cannot wake the watch.')
  const armed = armConditions(p, scopeOf(watch), wanted).map((one) => {
    const old = before?.conditions.find(
      (had) => had.on === 'pull_request' && one.on === had.on && had.watch === one.watch,
    )
    return one.on === 'pull_request' && old?.on === 'pull_request'
      ? { ...one, facts: old.facts, signal: old.signal }
      : one
  })
  save(p, watch, armed, before?.asked ?? JSON.stringify(wakeOn))
}

/** A watch set from a side session goes on in the main chat, so the pull requests it follows go there too. */
export function bringPulls(p: Pack, member: string, thread: string, wakeOn: WakeOn) {
  const chat = homeChat(p, thread)
  if (chat === thread) return
  for (const one of wakeOn)
    if (one.on === 'pull_request') {
      p.run('update github_watches set thread=? where id=? and member=? and thread=?', chat, one.watch, member, thread)
      p.run(
        'insert or ignore into watch_subscribers select watch,? from watch_subscribers where watch=? and thread=?',
        chat,
        one.watch,
        thread,
      )
    }
}

/** What the pull requests look like now, to compare with what the agent last read. */
export const pullsNow = (p: Pack, watch: Watch) =>
  (savedWakes(p, watch.id)?.conditions ?? []).flatMap((one) =>
    one.on === 'pull_request' ? describePull(p, scopeOf(watch), one.watch) : [],
  )

export const sameWakes = (p: Pack, id: string, wakeOn?: WakeOn) =>
  (p.rows('select asked from work_watch_wakes where routine=?', id)[0]?.asked ?? '[]') === JSON.stringify(wakeOn ?? [])

const happened = (p: Pack, watch: Watch, armed: ArmedCondition[], now: number) =>
  metConditions(
    p,
    scopeOf(watch),
    armed.filter((one) => readable(p, watch.member, one)),
    now,
  )

/** When its next check may start: now, unless it already had its share of the last hour. */
export function nextCheck(p: Pack, id: string, now: number) {
  const starts = p.rows(
    `select s.scheduled_at at from chat_routine_ticks x join chat_routine_tick_schedule s on s.task=x.task
      where x.routine=? and s.scheduled_at>? order by at desc limit ?`,
    id,
    now - hour,
    hourlyChecks,
  )
  return starts.length < hourlyChecks ? now : starts.at(-1)!.at + hour
}

/** Checks every sleeping watch against what it waits for. A running check comes first, and one more follows it. */
export function wakeWorkWatches(p: Pack, now = Date.now()) {
  const woke: string[] = []
  for (const row of p.rows(
    `select r.id,r.member,r.thread from work_watch_wakes v join work_watches w on w.routine=v.routine
      join chat_routines r on r.id=v.routine
      where v.conditions!='[]' and r.stopped=0 and w.status!='done' and (r.next_at is null or r.next_at>?)
        and (select paused from pack)=0
        and not exists(select 1 from chat_routine_controls c where c.routine=r.id and c.paused_next is not null)
        and not exists(select 1 from chat_routine_ticks x join tasks t on t.id=x.task
          where x.routine=r.id and t.state not in ('completed','blocked','interrupted','cancelled'))`,
    now,
  )) {
    const watch = row as Watch
    if (isOff(p, watch.member, ['work.watch', 'routine.chat'])) continue
    const { conditions, quiet, progress } = savedWakes(p, watch.id)!
    const met = happened(p, watch, conditions, now)
    if (!met.length || nextCheck(p, watch.id, now) > now) continue
    const news =
      met.some(({ on }) => on === 'job' || on === 'time') || progressMark(p, scopeOf(watch), conditions) !== progress
    if (!news && quiet >= fruitless && checkedSince(p, watch.id, now - hour)) continue
    p.run('update chat_routines set next_at=? where id=?', now, watch.id)
    woke.push(watch.id)
  }
  return woke
}

const checkedSince = (p: Pack, id: string, since: number) =>
  p.rows(
    `select 1 from chat_routine_ticks x join chat_routine_tick_schedule s on s.task=x.task
      where x.routine=? and s.scheduled_at>? limit 1`,
    id,
    since,
  ).length > 0

/** Call as a check is queued. It notes what happened and compares from here on, so later changes give one more check. */
export function beginWatchCheck(p: Pack, watch: Watch, now: number) {
  const saved = savedWakes(p, watch.id)
  if (!saved) return
  const met = happened(p, watch, saved.conditions, now)
  const left = saved.conditions.flatMap((one) =>
    readable(p, watch.member, one) ? (rearm(p, scopeOf(watch), one, now) ?? []) : [one],
  )
  const nothing =
    !met.some(({ on }) => on === 'job') && progressMark(p, scopeOf(watch), saved.conditions) === saved.progress
  // A check that failed dealt with nothing, so the next one hears of it again.
  const told = new Map([...(saved.failed ? saved.woken : []), ...met].map((one) => [JSON.stringify(one), one]))
  p.run(
    'update work_watch_wakes set conditions=?,woken=?,progress=?,quiet=?,retry_at=null where routine=?',
    JSON.stringify(left),
    JSON.stringify([...told.values()]),
    progressMark(p, scopeOf(watch), left),
    !met.length ? saved.quiet : nothing ? saved.quiet + 1 : 0,
    watch.id,
  )
}

/** The check reported. A retry that was planned for it is not needed any more. */
export function noteReported(p: Pack, id: string, foundNews: boolean) {
  p.run(
    `update chat_routines set next_at=null
      where id=? and next_at=(select retry_at from work_watch_wakes where routine=chat_routines.id)`,
    id,
  )
  p.run('update work_watch_wakes set failed=0,retry_at=null where routine=?', id)
  if (foundNews) p.run('update work_watch_wakes set quiet=0 where routine=?', id)
}

/** A check that ended without a report must not lose what woke it. It is tried again, twice at most. */
export function retryCheck(p: Pack, id: string, task: string, now = Date.now()) {
  // Somebody stopped it, or it goes on by itself after the owner's answer.
  if (
    p.rows(
      `select 1 from tasks t join roots r on r.id=t.root where t.id=?1
        and (r.cancelled=1 or exists(select 1 from cards where task=t.id and state='pending'))`,
      task,
    ).length
  )
    return
  if (
    !p.run("update work_watch_wakes set failed=failed+1 where routine=? and woken!='[]' and failed<?", id, retries)
      .changes
  )
    return
  const at = Math.max(now + retryAfter, nextCheck(p, id, now))
  if (p.run('update chat_routines set next_at=? where id=? and stopped=0 and next_at is null', at, id).changes)
    p.run('update work_watch_wakes set retry_at=? where routine=?', at, id)
}

/** Something new is due at the time of a planned retry, so a report no longer takes that check back. */
export const keepNextCheck = (p: Pack, id: string) =>
  p.run('update work_watch_wakes set retry_at=null where routine=?', id)

/**
 * Everything that can still wake it, besides a check that is already planned. The only answer to that question: its card,
 * its row in Routines, its agent and the cleanup of idle watches all ask here.
 */
export function watchWakes(p: Pack, watch: Watch): Wake[] {
  const off = isOff(p, watch.member, ['work.watch', 'routine.chat']) ? { held: 'watches are off for this agent' } : {}
  const pull = (id: string, words: (number: number) => string, unseen = false): Wake[] =>
    p
      .rows(
        "select number,status from github_watches where id=? and (? or status in ('watching','paused'))",
        id,
        +unseen,
      )
      .map(({ number, status }) => ({
        text: words(number),
        ...(status === 'paused' && { held: 'its GitHub watch is paused' }),
        ...(!readable(p, watch.member, { on: 'pull_request', watch: id }) && {
          held: 'this agent has no access to it',
        }),
        ...off,
      }))
  const linked = p.rows('select github from work_watch_sources where routine=? and github is not null', watch.id)
  return [
    ...linked.flatMap(({ github }) => pull(github, (number) => `when #${number} changes`)),
    ...(savedWakes(p, watch.id)?.conditions ?? []).flatMap((one): Wake[] => {
      if (one.on === 'time') return [{ at: one.at, ...off }]
      if (one.on === 'pull_request') {
        // Its GitHub watch can be over while nobody was told yet, for example in a paused Pack.
        const unseen = metConditions(p, scopeOf(watch), [one]).length > 0
        return pull(one.watch, (number) => pullWords(number, one.changes), unseen)
      }
      if (one.on !== 'job') return []
      const job = p.rows('select a.id,a.name from tasks t join agents a on a.id=t.owner where t.id=?', one.task)[0]
      return [
        { text: job && job.id !== watch.member ? `when ${job.name}’s job ends` : 'when its other job ends', ...off },
      ]
    }),
  ]
}

/** For the check itself: why it runs, and what is left that can wake the watch after it. */
export function wokenContext(p: Pack, watch: Watch) {
  const saved = savedWakes(p, watch.id)
  if (!saved) return ''
  const why = saved.woken.map((one) => {
    const url = 'watch' in one && p.rows('select url from github_watches where id=?', one.watch)[0]?.url
    return describeWoken(one) + (url ? ' ' + url : '')
  })
  const cutOff = p
    .rows(
      `select distinct k.tool from chat_routine_ticks x join tasks t on t.id=x.task join kit_activity k on k.root=t.root
        where x.routine=? and k.outcome in ('unknown','interrupted') and k.tool not in (select value from json_each(?))
        and k.at>coalesce((select checked from work_watches where routine=x.routine),0)`,
      watch.id,
      readTools,
    )
    .map(({ tool }) => tool)
  const wakes = wakeWords(watchWakes(p, watch))
  const left = saved.conditions.flatMap((one): object[] =>
    one.on === 'pull_request'
      ? [{ on: one.on, watch: one.watch, changes: one.changes }]
      : one.on === 'job'
        ? [one]
        : [],
  )
  return (
    (why.length ? '\nThis check runs because of this: ' + [...new Set(why)].join(' ') : '') +
    (cutOff.length
      ? `\nAn earlier check was cut off during ${cutOff.join(', ')}, so nobody knows whether that finished. Do not repeat it.`
      : '') +
    (wakes
      ? `\nAfter this check the watch wakes ${wakes}${left.length ? ': ' + JSON.stringify(left) : ''}. wakeOn in your report replaces that.`
      : '\nNothing is left that can wake this watch after this check. Set wakeOn in your report if it should go on.')
  )
}
