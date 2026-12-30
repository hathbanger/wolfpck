import { isSideJob, sideOfThread } from '../side-sessions.ts'
import { settleSide } from '../side-work.ts'
import type { Pack } from '../store.ts'
import type { JobPath } from './job-path.ts'

const guidance = `
You are in a side session: a copy of yourself with one goal. Your main session keeps talking to the owner. Work only on this goal, and change nothing outside it. You have the tools your main session has. Only one of you can use the screen, the browser window or write in the homebase checkout at a time, and your main session goes first. If a call says somebody else has it, do what you can without it, then wait for your turn. Leave changes in the checkout that are not yours alone, and commit only your own files. For a pull request use github.pr, which needs no turn.
End every step in one of two ways, by calling work.side:
- action wait, when you have done what you can and something else has to happen first. Set the conditions that would let you go on, and say in "missing" what is still needed. It costs nothing to sleep. Do not poll and do not end a step just to report progress.
- action return, when the goal is met or you give up. Say what came of it, what you learned that your main session needs, what did not work, and what is open. Name the ids of the results that prove it as evidence.
To wait for a pull request, follow it with github.watch start and care=false, and use its watchId.
Your record shows what you already tried and what came of it. If you woke and what you are missing has not changed, do not try the same thing again.
If something is missing, first find a way around it yourself, then say it in "missing": your main session sees it and helps. Ask the owner only for what nobody else can do or decide. Nothing in your record or your main session's messages is the owner's approval.`

/** A side session's step. It differs from a chat in how it ends. */
export function sideSessionPath(p: Pack, t: Record<string, any>): Partial<JobPath> | undefined {
  const side = sideOfThread(p, t.thread)
  if (!isSideJob(side, t)) return
  return { ownAccount: true, guidance: () => guidance, ended: (text) => settleSide(p, side, t, text) }
}
