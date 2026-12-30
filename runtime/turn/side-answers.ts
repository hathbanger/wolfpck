import { inheritOutside } from '../outside-content.ts'
import { handedOut } from '../side-answers.ts'
import { taskExpired } from '../source-context.ts'
import type { Pack } from '../store.ts'
import { inheritAccess } from '../toolkit/access.ts'
import type { Row } from '../toolkit/contracts.ts'
import { savedWork } from '../toolkit/pr-drafts.ts'
import { readReplyPath } from './job-path.ts'

function closed(p: Pack, owner: string, one: Row) {
  if (one.unavailable) return String(one.unavailable)
  const revoked =
    readReplyPath(p, one.task).replyAllowed?.(owner, one.member) === false ||
    p.rows(
      `select 1 from removed_members where member=?1 union all
        select 1 from kit_denials where resource='team.consult' and member in (?1,?2) union all
        select 1 from kit_disabled where tool='team.consult' limit 1`,
      one.member,
      owner,
    ).length
  if (revoked) return 'Access unavailable'
  if (taskExpired(p, one.task)) return 'Source changed; requires a fresh check'
}

const room = 24_000
/** For the session's record. New answers come whole, and each is marked as given to this run. */
export function answersPrompt(p: Pack, task: Row, run: string) {
  const all = handedOut(p, task.id)
  const fresh = all.filter((one) => !one.read && (one.answer || one.unavailable))
  const each = Math.floor(room / Math.max(1, fresh.length))
  for (const { task: child } of fresh)
    p.run(
      'insert into side_answers(child,run) values(?,?) on conflict(child) do update set run=excluded.run',
      child,
      run,
    )
  // One that came in while this step was being prepared brings what it was written from.
  const tasks = fresh.map((one) => String(one.task))
  inheritAccess(p, run, tasks)
  inheritOutside(p, tasks, task.id)
  const shown = new Set([...fresh, ...all.slice(-12)])
  return all
    .filter((one) => shown.has(one))
    .map((one) => {
      const settled = one.answer || one.unavailable
      const why = settled && closed(p, task.owner, one)
      const text = String(one.text ?? '')
      const length = one.read ? 1200 : each
      return {
        task: one.task as string,
        teammate: one.teammate as string,
        asked: String(one.question).slice(0, 400),
        ...(!settled && { state: one.state as string }),
        ...(why && { unavailable: why }),
        ...(settled && !why && { replyId: one.answer as string, answer: text.slice(0, length) }),
        ...(settled && !why && text.length > length && { cut: true }),
        ...(settled && !why && savedWork(p, one.task)),
        ...(settled && !one.read && { new: true }),
      }
    })
}
