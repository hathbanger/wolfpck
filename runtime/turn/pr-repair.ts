import { AccountSignedOut, IncompleteAccountTurn } from '../account-errors.ts'
import { AgentSetupError } from '../agent-instructions.ts'
import { finishBehaviorDecision, recordUnreportedCare } from '../apps/watch-care.ts'
import { PackSetupError } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import { recoveryHandoff } from '../subscription-recovery.ts'
import type { Principal } from '../toolkit/contracts.ts'
import type { JobPath } from './job-path.ts'

type Task = Record<string, any>

// Work on a pull request that the host started: an issue build, its review, or a repair.
// It runs apart from the chat it was started in.
export const prJob = (t: Task): Partial<JobPath> => ({
  surface: 'build',
  manifest: { prJob: true },
  personal: false,
  ownSession: true,
  sessionTask: t.id,
  savesSession: false,
  homebase: false,
})

export function prRepairPath(p: Pack, t: Task): Partial<JobPath> | undefined {
  if (p.rows('select 1 from watch_care_jobs where task=?', t.id).length) return { ...prJob(t), ...watchedRepair(p, t) }
  if (
    p.rows(
      `select 1 from issue_batch_reviews where task=?
        union all select 1 from issue_batch_repairs where task=? limit 1`,
      t.id,
      t.id,
    ).length
  )
    return prJob(t)
}

// A repair started by a pull request watch. Its input is the whole assignment, and it answers to the watch.
function watchedRepair(p: Pack, t: Task): Partial<JobPath> {
  return {
    ownAccount: true,
    resumes: false,
    history: false,
    assignmentOnly: true,
    attachments: false,
    workGuidance: false,
    chatTools: false,
    readsToolLimits: false,
    keepsTools: true,
    prompt: (inputLimit) => {
      // A paused repair starts in a fresh session. Reserve room for its own receipts even when the brief is paged.
      const handoff = recoveryHandoff(p, t.id)
      const brief =
        Buffer.byteLength(t.input) + Buffer.byteLength(handoff) <= inputLimit
          ? t.input
          : t.input.slice(0, 4000) +
            '\nRead the rest of this repair assignment with assignment.brief starting at offset 4000. Follow each next offset before acting.'
      return brief + handoff
    },
    reports: {
      decision: () => finishBehaviorDecision(p, t),
      held: (reason) => recordUnreportedCare(p, t.id, reason),
      failed(e, { budgetLimit, aborted }) {
        const reason = budgetLimit
          ? 'The repair reached its time or execution limit.'
          : aborted
            ? 'The repair was interrupted.'
            : e instanceof AccountSignedOut
              ? 'ChatGPT is signed out on this Mac and no backup model was free. Run codex login in Terminal.'
              : e instanceof AgentSetupError || e instanceof PackSetupError
                ? 'The repair could not start with the current agent or workspace configuration.'
                : e instanceof IncompleteAccountTurn
                  ? 'The model provider ended the repair turn early.'
                  : !p.rows('select 1 from segments where task=? limit 1', t.id).length
                    ? 'The repair stopped before opening a model session.'
                    : 'The repair runtime stopped before a result was recorded.'
        recordUnreportedCare(p, t.id, reason + ' Recheck the PR and completed operations before retrying.')
      },
    },
  }
}

// Settles from the watch's record instead of posting a reply. Access is granted to every task under the
// repair's root, so this follows the principal and can cover a task that is not itself the repair.
export function settleRepair(
  p: Pack,
  t: Task,
  principal: Principal,
  finish: (state: 'completed' | 'blocked') => void,
): boolean {
  if (!principal.care) return false
  const { watch } = principal.care
  const status = p.rows('select disposition from watch_care where watch=? and task=?', watch, t.id)[0]
  if (!status) {
    p.finish(t, 'cancelled')
    return true
  }
  if (status.disposition === 'needs_decision' && finishBehaviorDecision(p, t)) return true
  if (!status.disposition)
    recordUnreportedCare(
      p,
      t.id,
      'The repair ended without recording an outcome. Verify the current commit and any completed GitHub operations before retrying.',
    )
  finish(status.disposition ? 'completed' : 'blocked')
  p.run("update github_watches set next_at=min(next_at,?) where id=? and status='watching'", Date.now(), watch)
  return true
}
