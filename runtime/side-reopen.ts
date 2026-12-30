import { reopenReturns } from './side-returns.ts'
import { sideOfPull } from './side-holds.ts'
import { sideById, sideSessionsOn, sideSubject, sideTask, type SideSession } from './side-sessions.ts'
import { renewAllowance } from './side-work.ts'
import { limits, type Pack } from './store.ts'
import { KitError } from './toolkit/contracts.ts'

/** The same chat, job and record go on. One that stopped on an error is retried by whoever writes to it. */
function wakeIdea(p: Pack, side: SideSession, now: number) {
  const task = sideTask(p, side)
  p.run(
    "update side_sessions set stage='open',closed=null,stopped_by=null,ready=(select max(rowid) from tasks) where id=?",
    side.id,
  )
  p.run('update roots set cancelled=0 where id=?', side.root)
  renewAllowance(p, side, task.id, now)
  p.run("update tasks set state='queued',started=null where id=? and state in ('completed','cancelled')", task.id)
  // Retrying checks first that no change is unconfirmed, and takes only a blocked or interrupted job.
  p.run("update tasks set state='blocked' where id=? and state='failed'", task.id)
  return sideById(p, side.id)!
}

/**
 * A closed session goes on, with its record, its watches and its subject. The limits of a new one apply, and so does one
 * writer for a pull request. What the owner ended, only the owner starts again.
 */
export function reopenSide(
  p: Pack,
  side: SideSession,
  by: 'owner' | 'main' | 'itself',
  now = Date.now(),
  subject = side.subject ?? undefined,
) {
  if (!sideSessionsOn(p)) throw new KitError('denied', 'Side sessions are off in this Pack.', 'context')
  if (by !== 'owner' && side.stopped_by === 'owner')
    throw new KitError(
      'denied',
      'The owner ended this side session, so only a message from the owner in it starts it again.',
      'context',
    )
  if (side.kind === 'idea') return wakeIdea(p, side, now)
  if (
    p.rows(
      "select 1 from tasks t join roots r on r.id=t.root where t.id=? and (r.cancelled=1 or t.state='cancelled')",
      side.origin,
    ).length
  )
    throw new KitError('stale', 'The job that started this side session was cancelled. Start a new one.')
  const { open } = p.one(
    "select count(*) open from side_sessions where member=? and kind='work' and closed is null",
    side.member,
  )
  if (open >= limits.openSideSessions)
    throw new KitError('limited', `There are already ${open} open side sessions. Bring one back or stop one first.`)
  const holder = sideOfPull(p, side, sideSubject(subject))
  if (holder)
    throw new KitError('conflict', `Another side session works on this pull request now: ${holder.goal.slice(0, 200)}`)
  const task = sideTask(p, side)
  p.run(
    "update side_sessions set stage='open',closed=null,met=null,stopped_by=null,watches=null,carry_on=0,ready=(select max(rowid) from tasks) where id=?",
    side.id,
  )
  p.run(
    "update github_watches set thread=? where thread=? and status in ('watching','paused') and id in (select value from json_each(?))",
    side.thread,
    side.parent,
    side.watches ?? '[]',
  )
  p.run('update roots set cancelled=0 where id=?', side.root)
  reopenReturns(p, side)
  renewAllowance(p, side, task.id, now)
  p.run("update tasks set state='queued',started=null where id=?", task.id)
  return sideById(p, side.id)!
}
