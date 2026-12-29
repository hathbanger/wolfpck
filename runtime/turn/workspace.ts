import { taskAssignment } from '../first-assignment.ts'
import { documentForTurn, expiredOutsideDocument } from '../document-proposals.ts'
import { dirname } from 'node:path'
import { assertAccountIdle } from '../codex-account.ts'
import { captureAgentWorkspace } from '../agent-instructions.ts'
import { PackSetupError, resolveWorkspace } from '../pack-config.ts'
import { reconcileSources, contextExpired, SourcesChanged, taskExpired } from '../source-context.ts'
import { readJobPath } from './job-path.ts'
import type { Turn, TurnSelection, TurnJob } from './plan.ts'

export function prepareWorkspace(turn: Turn, plan: TurnSelection & TurnJob) {
  const { p, t } = turn
  const path = readJobPath(p, t)
  path.authorize?.()
  const workspace = path.bareWorkspace
    ? { manifest: resolveWorkspace({}, dirname(p.dir)).manifest, context: '', files: [], system: '' }
    : captureAgentWorkspace(p, t.owner)
  const assignment = taskAssignment(p, t.id)
  if (assignment && assignment.homebase !== workspace.manifest.homebase)
    throw new PackSetupError(
      'This assignment belongs to a different homebase. Restore its homebase in Edit Pack, then resume the task.',
    )
  const taskScopedContext = path.taskScoped || path.bareWorkspace
  const isolatedAccount = taskScopedContext || path.ownAccount || t.scopedReview === true
  assertAccountIdle(p.dir, t.owner, isolatedAccount ? t.id : undefined)
  reconcileSources(p)
  const document = documentForTurn(p, t)
  const historicalEdit = document && !t.parent
  if (historicalEdit ? expiredOutsideDocument(p, t.id, document.id) : contextExpired(p, t.id))
    throw new SourcesChanged(
      'A shared note used to write this assignment changed. Send a fresh request with the current brief.',
    )
  // A saved choice label can itself have been generated from retired source material.
  if (
    (taskExpired(p, t.id) ||
      p.rows('select 1 from retired_working_segments x join segments s on s.id=x.segment where s.task=? limit 1', t.id)
        .length) &&
    t.input.startsWith('Continue after the owner’s decision: ')
  )
    turn.t = {
      ...t,
      input: 'Continue after the recorded decision using current sources.',
    }

  return {
    workspace,
    assignment,
    taskScopedContext,
    isolatedAccount,
    document,
    historicalEdit,
  }
}
