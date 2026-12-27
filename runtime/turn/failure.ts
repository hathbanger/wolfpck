import { movableRecoveryTask, nextRecoveryBinding, noteSubscriptionQuota } from '../subscription-recovery.ts'
import { rollbackModelPlacement } from '../model-placement.ts'
import { finishInterruptedSwarmWait } from '../swarm-state.ts'
import { failWorkWatchDelivery } from '../work-watches.ts'
import { scoutExampleForTask } from '../workshop/skill-scout.ts'
import { obsoleteConversationAttempt, switchWaitingConversationWork } from '../conversation-work.ts'
import { recordTaskInbox, supersededReview } from '../task-inbox.ts'
import { finishBehaviorDecision, recordUnreportedCare } from '../apps/watch-care.ts'
import { JobBudgetError } from '../store.ts'
import { noticeToolLimit } from '../job-budget-renewals.ts'
import { goalForTask } from '../durable-goals.ts'
import { freshBuildAllowance } from '../group-room.ts'
import { CodexRpcTimeout } from '../codex.ts'
import { AccountDeadlineError, accountSignedOut, IncompleteAccountTurn } from '../account-errors.ts'
import { AntigravityQuotaError } from '../antigravity.ts'
import { AgentSetupError } from '../agent-instructions.ts'
import { PackSetupError } from '../pack-config.ts'
import type { Turn, TurnSelection } from './plan.ts'
import { ReviewHeadChanged } from './review-head.ts'

export function failTurn(turn: Turn, plan: TurnSelection, e: unknown) {
  const { engine, controller, p, t } = turn
  const {
    live,
    placement,
    ch,
    modelEvaluationBinding,
    preferred,
    reflection,
    investigation,
    automaticReview,
    stillOwnsSelection,
  } = plan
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
        !reflection &&
        !investigation &&
        !automaticReview
      ) {
        p.guard(t)
        p.event(ch.id, t.id, 'system', 'model_recovery', {
          from: live.binding,
          to: next,
          reason: accountSignedOut(e) ? 'signed-out' : 'subscription-quota',
          text:
            (accountSignedOut(e) ? 'ChatGPT is signed out on this Mac.' : 'Subscription allowance reached.') +
            ' Continuing this assignment on ' +
            next.model +
            '.',
        })
        freshBuildAllowance(p, t.root)
        p.finish(t, 'queued', false)
        return
      }
      if (e instanceof IncompleteAccountTurn && !controller.signal.aborted && !budgetLimit) {
        const waitState = finishInterruptedSwarmWait(p, { id: t.id, root: t.root, epoch: t.epoch })
        if (waitState) {
          p.guard(t)
          p.finish(t, waitState)
          return
        }
      }
      if (reflection || scoutExampleForTask(p, t.id)) {
        p.finish(t, controller.signal.aborted ? 'interrupted' : 'blocked')
        return
      }
      if (investigation) {
        p.finish(t, controller.signal.aborted ? 'interrupted' : 'blocked')
        return
      }
      if (automaticReview) {
        const review = p.one('select status from improvement_reviews where task=?', t.id)
        p.finish(
          t,
          ['published', 'no-change', 'engineering'].includes(review.status)
            ? 'completed'
            : controller.signal.aborted
              ? 'interrupted'
              : 'blocked',
        )
        if (review.status === 'submitted')
          p.run(
            'insert into improvement_log(kind,subject,detail,at) values(?,?,?,?)',
            'review-interrupted',
            t.id,
            budgetLimit
              ? 'Review reached its execution limit.'
              : 'Review interrupted before Dexter recorded a decision.',
            Date.now(),
          )
        return
      }
      const quietCare = !!p.rows('select 1 from watch_care_jobs where task=?', t.id).length
      if (quietCare && finishBehaviorDecision(p, t)) return
      const providerLimit = e instanceof AntigravityQuotaError ? e : undefined
      const restoreBinding =
        !quietCare &&
        !modelEvaluationBinding &&
        ch.previous_binding &&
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
      if (quietCare) {
        const reason = budgetLimit
          ? 'The repair reached its time or execution limit.'
          : controller.signal.aborted
            ? 'The repair was interrupted.'
            : accountSignedOut(e)
              ? 'ChatGPT is signed out on this Mac and no backup model was free. Run codex login in Terminal.'
              : e instanceof AgentSetupError || e instanceof PackSetupError
                ? 'The repair could not start with the current agent or workspace configuration.'
                : e instanceof IncompleteAccountTurn
                  ? 'The model provider ended the repair turn early.'
                  : !p.rows('select 1 from segments where task=? limit 1', t.id).length
                    ? 'The repair stopped before opening a model session.'
                    : 'The repair runtime stopped before a result was recorded.'
        recordUnreportedCare(p, t.id, reason + ' Recheck the PR and completed operations before retrying.')
        return
      }
      const failure = budgetLimit
        ? ([e, controller.signal.reason].find((error): error is JobBudgetError => error instanceof JobBudgetError)
            ?.message ?? new JobBudgetError().message)
        : e instanceof Error
          ? e.message.slice(0, 240)
          : 'Run failed'
      failWorkWatchDelivery(p, t.id, failure)
      p.event(ch.id, t.id, 'system', 'error', {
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
          failure,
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
