import { swarmRole } from '../swarm-state.ts'
import { modelReviewStillAuthorized, nativeModelReview } from '../workshop/model-finding.ts'
import { taskAssignment } from '../first-assignment.ts'
import { documentForTurn, expiredOutsideDocument } from '../document-proposals.ts'
import { dirname } from 'node:path'
import { assertAccountIdle } from '../codex-account.ts'
import { captureAgentWorkspace } from '../agent-instructions.ts'
import { PackSetupError, resolveWorkspace } from '../pack-config.ts'
import { reconcileSources, contextExpired, taskExpired } from '../source-context.ts'
import type { Turn, TurnSelection, TurnJob } from './plan.ts'

export function prepareWorkspace(turn: Turn, plan: TurnSelection & TurnJob) {
  const { p, t } = turn
  const { ch, modelEvaluationBinding, planAssignment } = plan
  const workshopModelReview = t.parent ? nativeModelReview(p, t.id) : undefined
  if (workshopModelReview && !modelReviewStillAuthorized(p, t.id, ch.peer, t.owner))
    throw Error('The registered model review route is no longer authorized.')
  const publicIssueOnly = !!t.parent && !!p.rows('select 1 from public_issue_handoffs where child=?', t.id).length
  const workspace =
    workshopModelReview || publicIssueOnly || modelEvaluationBinding
      ? { manifest: resolveWorkspace({}, dirname(p.dir)).manifest, context: '', files: [], system: '' }
      : captureAgentWorkspace(p, t.owner)
  const assignment = taskAssignment(p, t.id)
  if (assignment && assignment.homebase !== workspace.manifest.homebase)
    throw new PackSetupError(
      'This assignment belongs to a different homebase. Restore its homebase in Edit Pack, then resume the task.',
    )
  const buildConsultation = t.buildConsultation === true
  const currentSwarmRole = swarmRole(p, t.root, t.id)
  const taskScopedContext =
    planAssignment || !!currentSwarmRole || !!workshopModelReview || publicIssueOnly || !!modelEvaluationBinding
  const isolatedAccount = taskScopedContext || t.issueBuild === true || t.scopedReview === true || buildConsultation
  assertAccountIdle(p.dir, t.owner, isolatedAccount ? t.id : undefined)
  reconcileSources(p)
  const document = documentForTurn(p, t)
  const historicalEdit = document && !t.parent
  if (historicalEdit ? expiredOutsideDocument(p, t.id, document.id) : contextExpired(p, t.id))
    throw Error('A shared note used to write this assignment changed. Send a fresh request with the current brief.')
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
    publicIssueOnly,
    workspace,
    assignment,
    buildConsultation,
    currentSwarmRole,
    taskScopedContext,
    isolatedAccount,
    document,
    historicalEdit,
  }
}
