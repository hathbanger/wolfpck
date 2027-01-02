import { bothMet, goalReader, type GoalVerdict, type GoalWork } from './authority/goal-reader.ts'
import { sharingCheckMs } from './authority/reader.ts'
import { runRevoked, toolRevoked } from './side-calls.ts'
import { mainGuidance } from './side-news.ts'
import { openedBy, ownerMessages } from './side-origin.ts'
import type { SideReport } from './side-returns.ts'
import { sideTask, type SideSession } from './side-sessions.ts'
import { savedPulls } from './side-waits.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'
import { whileReading } from './toolkit/slots.ts'

// Checks a return before it closes the session: what the goal needs, against saved facts and the session's own receipts.

const room = 60_000
const recentRoom = 5000
const minimumResult = 800

// Keep both ends of a long receipt. Count the escaped JSON, including separators, against the same budget.
function excerpt(text: string | null, budget: number) {
  if (!text || JSON.stringify(text).length <= budget) return text
  let half = Math.floor(Math.min(text.length, budget) / 2)
  while (half > 0) {
    const part = text.slice(0, half) + '…[omitted]…' + text.slice(-half)
    const size = JSON.stringify(part).length
    if (size <= budget) return part
    half = Math.floor((half * budget) / size)
  }
  return '…'
}

function history(p: Pack, side: SideSession, report: SideReport) {
  const named = new Set(report.evidence)
  // Rank before limiting. A citation can refer to the first step of a long quest.
  const calls = p
    .rows(
      `with chosen as (
       select c.rowid n from side_calls c join kit_activity a on a.id=c.invocation
       where c.side=? and c.tool!='work.side' and not (${runRevoked('a.run')} or ${toolRevoked('c.tool', 'a.member')})
       order by c.invocation in (select value from json_each(?)) desc,c.at desc,c.rowid desc limit 60
     )
     select c.* from chosen join side_calls c on c.rowid=chosen.n order by c.at desc,c.rowid desc`,
      side.id,
      JSON.stringify([...named]),
    )
    .map((call) => ({
      id: call.invocation as string,
      tool: call.tool as string,
      outcome: call.outcome as string,
      at: new Date(call.at).toISOString(),
      input: excerpt(call.input, 600),
      summary: excerpt(call.summary, 300),
      result: call.result as string | null,
    }))

  // Make as many receipts whole as possible, starting with the first citation. Hold back room for
  // every other citation (at most 19) and for recent evidence that may contradict the report.
  const cited = calls.filter((c) => named.has(c.id))
  const lead = report.evidence?.[0]
  const priority = (call: (typeof calls)[number]) => (call.id === lead ? -1 : (call.result?.length ?? 0))
  cited.sort((a, b) => priority(a) - priority(b))
  let left = room - 2
  for (const call of cited) left -= JSON.stringify({ ...call, result: '' }).length + 1
  for (const [i, call] of cited.entries()) {
    const budget = left - recentRoom - minimumResult * (cited.length - i - 1)
    call.result = excerpt(call.result, budget)
    left -= JSON.stringify(call.result).length - 2
  }
  return calls
    .filter((call) => {
      if (named.has(call.id)) return true
      call.result = excerpt(call.result, 1000)
      left -= JSON.stringify(call).length + 1
      return left >= 0
    })
    .reverse()
}

function workOf(p: Pack, side: SideSession, report: SideReport): GoalWork {
  return {
    goal: side.goal,
    guidance: mainGuidance(p, side),
    asked: [...new Set([openedBy(p, sideTask(p, side)), sideTask(p, side)])]
      .flatMap((task) => ownerMessages(p, task))
      .filter(({ id }, at, all) => all.findIndex((one) => one.id === id) === at)
      .map(({ body }) => String(JSON.parse(body).text ?? '')),
    report,
    calls: history(p, side, report),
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
  dependency?: Pick<GoalWork, 'blockedOn' | 'fresh'>,
): Promise<GoalCheck> {
  const read = goalReader(p)
  if (!read) return { unread: true }
  const work = { ...workOf(p, side, report), ...dependency }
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
