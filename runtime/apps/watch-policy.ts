import { randomUUID } from 'node:crypto'
import { temporaryGithubRead } from './github-read.ts'
import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'

export const watchMinutes = 15
const babysittingMinutes = 1

export function packPolling(p: Pack): number {
  return p.one('select minutes from babysitting_polling where id=1').minutes
}

export function pollDelay(minutes: number, errors: number, failure: string) {
  const retry = Number(failure.match(/retry after (\d+) seconds/i)?.[1] ?? 0) * 1000
  const base = minutes * 60000
  if (temporaryGithubRead(failure)) return Math.max(retry, Math.min(5 * 60000, 60000 * 2 ** Math.max(0, Math.min(errors - 1, 3))))
  const ceiling = 12 * 3600000
  return Math.max(retry, base, Math.min(ceiling, base * 2 ** Math.min(errors, 6)))
}

function changeInterval(p: Pack, id: string, d: Row, minutes: number, now: number) {
  if (minutes === d.minutes) return
  p.run('update watch_details set minutes=? where watch=?', minutes, id)
  const w = p.one('select status,next_at,error,checked from github_watches where id=?', id)
  if (w.status !== 'watching') return
  let due = now + minutes * 60000
  if (d.errors && w.error && d.attempt) {
    due = Math.max(now, d.attempt + pollDelay(minutes, d.errors, w.error))
  } else if (minutes < d.minutes) {
    due = Math.min(w.next_at, Math.max(now, w.checked + minutes * 60000))
  }
  p.run('update github_watches set next_at=? where id=?', due, id)
}

export function inheritWatchPolling(p: Pack, id: string, managed: boolean, now: number) {
  const d = watchPolicy(p, id)
  if (!d.custom_minutes) changeInterval(p, id, d, managed ? packPolling(p) : watchMinutes, now)
}

// The caller holds the transaction for the setting and all affected deadlines.
function applyPackPolling(p: Pack, minutes: number, now: number) {
  p.run('update babysitting_polling set minutes=? where id=1', minutes)
  p.run('insert or ignore into watch_details(watch) select watch from watch_care')
  const inherited = p.rows('select d.* from watch_details d join watch_care c using(watch) where d.custom_minutes=0 and d.minutes!=?', minutes)
  for (const d of inherited) changeInterval(p, d.watch, d, minutes, now)
}

function validateMinutes(minutes: number) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
    throw Error('Choose a polling interval between 1 and 1440 minutes.')
}

export function setPackPolling(p: Pack, minutes: number, now = Date.now()) {
  validateMinutes(minutes)
  p.tx(() => applyPackPolling(p, minutes, now))
  return minutes
}

export function migrateWatchPolling(p: Pack) {
  p.db.exec('create table if not exists babysitting_polling(id integer primary key check(id=1), minutes integer not null check(minutes between 1 and 1440))')
  p.run('insert or ignore into babysitting_polling values(1,?)', babysittingMinutes)
  p.db.exec('create table if not exists watch_passive(watch text primary key)')
  if (!p.rows('pragma table_info(watch_details)').some(r => r.name === 'custom_minutes')) {
    p.db.exec('alter table watch_details add column custom_minutes integer not null default 0')
    p.run('update watch_details set custom_minutes=1 where minutes!=?', watchMinutes)
    applyPackPolling(p, packPolling(p), Date.now())
  }
}

export function watchPolicy(p: Pack, id: string) {
  p.run('insert or ignore into watch_details(watch) values(?)', id)
  return p.one('select * from watch_details where watch=?', id)
}
export function configureWatch(p: Pack, id: string, a: Row, now = Date.now()) {
  const d = watchPolicy(p, id)
  if (a.assist === true && !d.assist && d.failed_tasks >= 3) {
    p.run('insert or replace into watch_assist_reset values(?,?)', id, now)
    p.run('update watch_details set failed_tasks=0 where watch=?', id)
  }
  p.run(
    'update watch_details set policy=?,assist=? where watch=?',
    a.policy ?? d.policy,
    a.assist === undefined ? d.assist : Number(a.assist),
    id,
  )
  if (a.minutes !== undefined) {
    if (a.minutes !== null) validateMinutes(a.minutes)
    p.run('update watch_details set custom_minutes=? where watch=?', Number(a.minutes !== null), id)
    if (a.minutes === null) {
      inheritWatchPolling(p, id, !!p.rows('select 1 from watch_care where watch=?', id).length, now)
    } else changeInterval(p, id, d, a.minutes, now)
  }
}
// Called inside the same transaction as the accepted observation and its notification.
export function assistBlocker(
  p: Pack,
  w: Row,
  policy: Row,
  stamp: string,
  now: number,
) {
  if (!policy.assist) return
  const recent = p.rows(
    'select t.state from watch_events e join tasks t on t.id=e.task where e.watch=? and e.at>=coalesce((select at from watch_assist_reset where watch=?),0) order by e.id desc limit 3',
    w.id,
    w.id,
  )
  if (
    recent.length === 3 &&
    recent.every((j) => ['blocked', 'failed', 'interrupted'].includes(j.state))
  ) {
    p.run(
      'update watch_details set assist=0,failed_tasks=3 where watch=?',
      w.id,
    )
    return
  }
  const start =
    now - policy.window_start >= 86400000 ? now : policy.window_start
  const used = start === policy.window_start ? policy.used : 0
  if (
    used >= 3 ||
    now - policy.last_task < 30 * 60000 ||
    recent.some(
      (j) =>
        ![
          'completed',
          'failed',
          'cancelled',
          'blocked',
          'interrupted',
        ].includes(j.state),
    )
  )
    return
  const root = randomUUID(),
    label =
      'Investigate the new blocker on ' +
      w.url +
      ' at observed revision ' +
      JSON.parse(w.snapshot).head +
      '. Report evidence to this conversation. Monitor assistance authorizes diagnosis only.'
  p.run(
    'insert into roots(id,objective,context_root) values(?,?,(select root from threads where id=?))',
    root,
    label,
    w.thread,
  )
  const task = p.task(root, w.member, w.thread, label)
  p.run(
    'update watch_details set window_start=?,used=?,last_task=? where watch=?',
    start,
    used + 1,
    now,
    w.id,
  )
  p.run(
    'update watch_events set task=? where watch=? and stamp=?',
    task,
    w.id,
    stamp,
  )
  return task
}
