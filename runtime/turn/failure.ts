import {
  coolingDown,
  movableRecoveryTask,
  nextRecoveryBinding,
  noteSubscriptionQuota,
} from '../subscription-recovery.ts'
import { rollbackModelPlacement } from '../model-placement.ts'
import { failWorkWatchDelivery } from '../work-watches.ts'
import { obsoleteConversationAttempt, switchWaitingConversationWork } from '../conversation-work.ts'
import { recordTaskInbox, supersededReview } from '../task-inbox.ts'
import { JobBudgetError } from '../store.ts'
import { allowanceText } from '../allowance-notice.ts'
import { noticeToolLimit } from '../job-budget-renewals.ts'
import { goalForTask } from '../durable-goals.ts'
import { renewSpentWindow, unsettledState } from '../open-questions.ts'
import { freshBuildAllowance } from '../group-room.ts'
import { CodexRpcTimeout } from '../codex.ts'
import { AccountDeadlineError, AccountSignedOut, IncompleteAccountTurn } from '../account-errors.ts'
import { changedSource, noteModelChange, noteStop, resumeNow, stillWaiting, stopCause } from '../run-stops.ts'
import { AntigravityQuotaError } from '../antigravity.ts'
import { AgentSetupError } from '../agent-instructions.ts'
import { PackSetupError } from '../pack-config.ts'
import type { Turn, TurnSelection } from './plan.ts'
import { readJobPath } from './job-path.ts'
import { ReviewHeadChanged } from './review-head.ts'

const signedOutOf = { 'codex-account': 'ChatGPT', 'claude-code': 'Claude Code', antigravity: 'Antigravity' }

export function failTurn(turn: Turn, plan: TurnSelection, e: unknown) {
  const { engine, controller, p, t } = turn
  const { live, placement, ch, modelEvaluationBinding, preferred, stillOwnsSelection } = plan
  const state = p.one('select state from tasks where id=?', t.id).state
  const changed =
    state === 'running' && (e instanceof ReviewHeadChanged || controller.signal.reason instanceof ReviewHeadChanged)
      ? supersededReview(p, t)
      : undefined
  if (changed)
    p.tx(() => {
      p.guard(t)
      recordTaskInbox(p, t.id, [changed.event], 'superseded')
      engine.contribute(
        p,
        t,
        'The head for [this pull request](' +
          changed.url +
          ') changed from `' +
          changed.pinned.slice(0, 7) +
          '` to `' +
          changed.head.slice(0, 7) +
          '`. The review for the earlier revision stopped. Request a review of the current revision to continue.',
      )
      p.finish(t, 'completed')
    })
  else if (state === 'running' && obsoleteConversationAttempt(p, t)) p.tx(() => p.finish(t, 'interrupted'))
  else if (state === 'running' && !live.suspended)
    p.tx(() => {
      const budgetLimit =
        e instanceof JobBudgetError ||
        e instanceof AccountDeadlineError ||
        controller.signal.reason instanceof JobBudgetError
      const quota = !budgetLimit && !controller.signal.aborted && noteSubscriptionQuota(p, t.owner, live.binding, e)
      if (
        placement?.kind === 'use' &&
        !budgetLimit &&
        !controller.signal.aborted &&
        rollbackModelPlacement(
          p,
          { id: t.id, root: t.root, owner: t.owner, thread: t.thread },
          live.binding,
          quota ? 'subscription-quota' : 'candidate-failure',
        )
      ) {
        p.guard(t)
        p.event(ch.id, t.id, 'system', 'model_recovery', {
          from: live.binding,
          reason: 'placement-rollback',
          text: 'The candidate failed. Selecting an authorized recovery model for this assignment.',
        })
        p.finish(t, 'queued', false)
        return
      }
      const path = readJobPath(p, t)
      const cause = stopCause(e, { budgetLimit, aborted: controller.signal.aborted, quota })
      const next =
        quota &&
        !modelEvaluationBinding &&
        nextRecoveryBinding(
          p,
          t.owner,
          preferred,
          'work',
          placement?.kind === 'rollback' ? placement.route.candidate?.provider : undefined,
        )
      if (
        next &&
        (next.provider !== live.binding.provider || next.model !== live.binding.model) &&
        movableRecoveryTask(p, { id: t.id, root: t.root }) &&
        path.changesModel
      ) {
        p.guard(t)
        p.event(ch.id, t.id, 'system', 'model_recovery', {
          from: live.binding,
          to: next,
          reason: e instanceof AccountSignedOut ? 'signed-out' : 'subscription-quota',
          text:
            (e instanceof AccountSignedOut
              ? signedOutOf[e.provider] + ' is signed out on this Mac.'
              : 'Subscription allowance reached.') +
            ' Continuing this assignment on ' +
            next.model +
            '.',
        })
        noteModelChange(p, t, cause, live.binding.provider)
        freshBuildAllowance(p, t.root)
        p.finish(t, 'queued', false)
        return
      }
      if (e instanceof IncompleteAccountTurn && !controller.signal.aborted && !budgetLimit) {
        const waitState = path.interrupted?.()
        if (waitState) {
          p.guard(t)
          p.finish(t, waitState)
          return
        }
      }
      if (path.stopped?.({ budgetLimit, aborted: controller.signal.aborted })) return
      const { reports } = path
      if (reports?.decision()) return
      if (cause === 'sources-changed' && resumeNow(p, t, cause)) return
      // The question outlives the allowance. The owner's answer continues the work with a fresh one.
      const unsettled = budgetLimit ? unsettledState(p, t.id) : undefined
      if (unsettled) {
        p.guard(t)
        if (unsettled === 'queued') renewSpentWindow(p, t.root)
        p.finish(t, unsettled)
        return
      }
      const providerLimit = e instanceof AntigravityQuotaError ? e : undefined
      const previousBinding = ch.previous_binding
        ? (() => {
            try {
              return JSON.parse(ch.previous_binding)
            } catch {
              return undefined
            }
          })()
        : undefined
      const restoreBinding =
        !reports &&
        !modelEvaluationBinding &&
        !!previousBinding &&
        !coolingDown(p, ch.owner, String(previousBinding.provider ?? '')) &&
        !budgetLimit &&
        !providerLimit &&
        !quota &&
        !(e instanceof PackSetupError) &&
        stillOwnsSelection()
      if (restoreBinding) {
        switchWaitingConversationWork(p, ch.id, ch.owner, ch.binding, ch.previous_binding)
        p.run('update threads set binding=previous_binding,previous_binding=NULL where id=?', ch.id)
        if (
          !ch.peer &&
          p.rows(
            'select 1 from app_threads h where h.id=? and h.owner=? and h.peer is null and not exists(select 1 from groups g where g.id=h.id)',
            ch.id,
            ch.owner,
          ).length
        ) {
          p.run('update agents set binding=? where id=?', ch.previous_binding, ch.owner)
        }
      }
      p.finish(t, controller.signal.aborted && !budgetLimit ? 'interrupted' : 'blocked')
      if (reports) {
        reports.failed(e, { budgetLimit, aborted: controller.signal.aborted })
        return
      }
      const failure = budgetLimit
        ? ([e, controller.signal.reason].find((error): error is JobBudgetError => error instanceof JobBudgetError)
            ?.message ?? new JobBudgetError().message)
        : e instanceof Error
          ? e.message.slice(0, 240)
          : 'Run failed'
      failWorkWatchDelivery(p, t.id, failure)
      const after =
        noteStop(p, t, cause, String(live.binding.provider)) || (cause === 'sources-changed' && changedSource(p, t.id))
      if (!restoreBinding && stillWaiting(p, t, cause)) return
      p.event(ch.id, t.id, 'system', 'error', {
        cause,
        ...(budgetLimit ? { budgetLimit: true, budgetEpoch: t.epoch } : {}),
        ...(e instanceof CodexRpcTimeout ? { codexRpcTimeout: e.method } : {}),
        ...(providerLimit ? { providerLimit: 'antigravity', resetsAt: providerLimit.resetsAt } : {}),
        ...(String(live.binding.provider) === 'codex-account' &&
        (e instanceof IncompleteAccountTurn || e instanceof AccountDeadlineError || budgetLimit)
          ? { checkpointRetry: true }
          : {}),
        ...(e instanceof AgentSetupError
          ? { repairAgent: t.owner }
          : e instanceof PackSetupError
            ? { repairWorkspace: true }
            : {}),
        text: [
          budgetLimit ? allowanceText([failure, after].filter(Boolean).join(' ')) : failure,
          !budgetLimit && after,
          restoreBinding ? 'Restored ' + JSON.parse(ch.previous_binding).model + ' for this conversation.' : '',
        ]
          .filter(Boolean)
          .join(' '),
      })
      // Posted last so it carries the recovery button. A model or provider limit keeps its own card.
      const segment = p.rows('select id from segments where task=? order by rowid desc limit 1', t.id)[0]?.id
      if (
        segment &&
        !budgetLimit &&
        !providerLimit &&
        !controller.signal.aborted &&
        !ch.peer &&
        !t.parent &&
        goalForTask(p, t.id)?.state !== 'done'
      )
        noticeToolLimit(p, t, segment)
    })
}
