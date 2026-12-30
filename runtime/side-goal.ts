import { bothMet, goalReader, type GoalVerdict, type GoalWork } from './authority/goal-reader.ts'
import { sharingCheckMs } from './authority/reader.ts'
import { runRevoked, toolRevoked } from './side-calls.ts'
import { openedBy, ownerMessages } from './side-origin.ts'
import type { SideReport } from './side-returns.ts'
import { sideTask, type SideSession } from './side-sessions.ts'
import { savedPulls } from './side-waits.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'
import { whileReading } from './toolkit/slots.ts'

// Checks a return before it closes the session: what the goal needs, against saved facts and the session's own receipts.

const room = 60_000
const clip = (text: string | null, length: number) =>
  text && text.length > length ? text.slice(0, length) + '…' : text

function workOf(p: Pack, side: SideSession, report: SideReport): GoalWork {
  const named = new Set(report.evidence)
  const calls = p
    .rows(
      `select c.* from side_calls c join kit_activity a on a.id=c.invocation
        where c.side=? and c.tool!='work.side' and not (${runRevoked('a.run')} or ${toolRevoked('c.tool', 'a.member')})
        order by c.at desc,c.rowid desc limit 60`,
      side.id,
    )
    .map((call) => ({
      id: call.invocation as string,
      tool: call.tool as string,
      outcome: call.outcome as string,
      at: new Date(call.at).toISOString(),
      input: clip(call.input, 600),
      summary: call.summary,
      result: clip(call.result, named.has(call.invocation) ? 4000 : 1000),
    }))
  // What it names as evidence and the latest results come first when there is not room for all of them.
  const ordered = [...calls.filter(({ id }) => named.has(id)), ...calls.filter(({ id }) => !named.has(id))]
  let used = 0
  const kept = new Set(ordered.filter((call) => (used += JSON.stringify(call).length) <= room))
  return {
    goal: side.goal,
    asked: [...new Set([openedBy(p, sideTask(p, side)), sideTask(p, side)])]
      .flatMap((task) => ownerMessages(p, task))
      .filter(({ id }, at, all) => all.findIndex((one) => one.id === id) === at)
      .map(({ body }) => String(JSON.parse(body).text ?? '')),
    report,
    calls: calls.filter((call) => kept.has(call)).reverse(),
    pulls: savedPulls(p, side),
  }
}

export type GoalCheck = GoalVerdict | { unread: true }

/** Reads whether the goal is met. No answer is never a yes. */
export async function checkGoal(
  p: Pack,
  side: SideSession,
  report: SideReport,
  outer: AbortSignal,
): Promise<GoalCheck> {
  const read = goalReader(p)
  if (!read) return { unread: true }
  const work = workOf(p, side, report)
  const scope = { root: side.root, member: side.member, task: sideTask(p, side).id as string }
  const signal = AbortSignal.any([outer, AbortSignal.timeout(sharingCheckMs)])
  const one = () =>
    read(work, signal, scope).catch((error) => {
      outer.throwIfAborted()
      console.error(
        JSON.stringify({ event: 'side-goal.unread', error: scrub(String((error as Error)?.message)).slice(0, 200) }),
      )
      return undefined
    })
  const verdict = await whileReading(async () => bothMet(...(await Promise.all([one(), one()]))))
  outer.throwIfAborted()
  return verdict ?? { unread: true }
}
