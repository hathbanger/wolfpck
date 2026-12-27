import { KitError } from '../toolkit/contracts.ts'
import { subscriptionBindingReady } from '../subscription-recovery.ts'
import { failWorkWatchDelivery } from '../work-watches.ts'
import { slackChannelTask } from '../slack-channel.ts'
import { runSlackChannelTask } from '../slack-channel-run.ts'
import { issueBuilderChatContext } from '../issue-builder-view.ts'
import { finishMemoryReview, memoryReviewInstructions, memoryReviewPrompt } from '../workshop/memory-reviews.ts'
import { saveScoutExample, scoutExampleForTask } from '../workshop/skill-scout.ts'
import { conversationDelivery, trackConversationMerges, workForTask } from '../conversation-work.ts'
import { verifyPlanWork } from '../page-work.ts'
import { startIssueBatch, configureIssueBuildWorkflow } from '../issue-batches.ts'
import { workshopOf } from '../workshop/workspace.ts'
import { reviewForTask } from '../workshop/reviews.ts'
import { checkReleaseGoal } from '../release-goals.ts'
import { requestOwnerWatchMerge, runWatchCheck } from '../github-watches.ts'
import { supersededReview } from '../task-inbox.ts'
import { runTriage } from '../routines.ts'
import { join } from 'node:path'
import { accountTurn } from '../codex-account.ts'
import { nativeTurn } from '../codex-turn.ts'
import { claudeCodeReply } from '../claude-code.ts'
import type { Turn, TurnSelection } from './plan.ts'
import { readJobPath } from './job-path.ts'
import { ReviewHeadChanged } from './review-head.ts'
import { mergeApprovalQuestion, ownerMergeClarification, ownerSimpleMerge } from '../toolkit/owner-merge.ts'
import { simpleMergeOrder } from '../toolkit/merge-approval-scope.ts'

// The shortcut can lose a race with a watch or a GitHub read. The agent then takes the request like any other.
async function quickMerge(p: Turn['p'], t: Turn['t'], signal: AbortSignal) {
  if (!ownerSimpleMerge(p, t, simpleMergeOrder)) return
  try {
    return await requestOwnerWatchMerge(p, t, signal)
  } catch (e) {
    if (
      signal.aborted ||
      !(e instanceof KitError) ||
      e.outcome !== 'stale' ||
      !e.message.startsWith('The PR watch changed')
    )
      throw e
  }
}

export async function runSpecialJob(turn: Turn, plan: TurnSelection) {
  const { engine, controller, p, t } = turn
  const { modelEvaluationBinding, live, recovery, placement, ch, agent, deadline, reflection } = plan
  const { binding } = live
  if (modelEvaluationBinding && !subscriptionBindingReady(p, t.owner, binding))
    throw Error('The comparison model is not an available included subscription or local model.')
  if (recovery?.kind === 'held' || placement?.kind === 'held') {
    p.tx(() => {
      p.guard(t)
      const text =
        placement?.kind === 'held'
          ? placement.route.rollbackStarted
            ? 'The failed candidate is excluded and no authorized recovery model is available for this assignment.'
            : 'The previous selected model is no longer available for this assignment. Reconcile the recorded actions before choosing another provider.'
          : 'The previous fallback is no longer authorized. No new model ran. Reconcile this task’s recorded actions before moving it to another provider.'
      p.event(ch.id, t.id, 'system', 'model_recovery', {
        decision: 'held',
        from: recovery?.binding ?? placement?.route.candidate,
        reason: placement ? 'placement-no-longer-authorized' : 'fallback-no-longer-authorized',
        text,
      })
      p.finish(t, 'blocked')
      failWorkWatchDelivery(p, t.id, text)
      const { reports } = readJobPath(p, t)
      if (reports) reports.held(text)
      else p.event(ch.id, t.id, 'system', 'error', { text })
    })
    return
  }
  const planAssignment = !!p.rows('select 1 from page_work where root=?', t.root).length
  if (planAssignment) verifyPlanWork(p, t.root)
  const slackChannel = slackChannelTask(p, t.root)
  if (slackChannel) {
    await runSlackChannelTask(p, t, binding, slackChannel, agent, engine.broker, controller.signal, deadline)
    return
  }
  if (p.rows('select 1 from release_goal_checks where task=?', t.id).length) {
    await checkReleaseGoal(p, t, controller.signal)
    return
  }
  if (p.rows('select 1 from github_watch_checks where task=?', t.id).length) {
    await runWatchCheck(p, t, controller.signal)
    return
  }
  p.guard(t)
  if (supersededReview(p, t)) throw new ReviewHeadChanged()
  const example = scoutExampleForTask(p, t.id)
  if (reflection || example) {
    if (String(binding.provider) === 'antigravity') {
      if (reflection) finishMemoryReview(p, t, reflection, '[]')
      else p.finish(t, 'blocked')
      return
    }
    const prompt = reflection ? memoryReviewPrompt(p, reflection) : example?.prompt
    if (!prompt && reflection) {
      finishMemoryReview(p, t, reflection, '[]')
      return
    }
    const system = reflection
      ? memoryReviewInstructions
      : 'Demonstrate a draft skill on fictional input. Use only the supplied facts. This is a practice run. You have no tools and cannot perform any real action.'
    const dir = join(p.dir, 'native', reflection ? 'memory-review' : 'skill-scout', t.id)
    const provider = String(binding.provider)
    const common = {
      model: binding.model,
      prompt: prompt!,
      system,
      signal: controller.signal,
      reserve: () => p.reserve(t, provider === 'codex-account' || provider === 'claude-code'),
      opened: () => p.guard(t),
    }
    const result =
      provider === 'codex-account'
        ? await accountTurn({ ...common, packDir: p.dir, owner: t.owner, thread: t.id, deadline, answerOnly: true })
        : provider === 'claude-code'
          ? await (async () => {
              common.reserve()
              return claudeCodeReply(common)
            })()
          : provider === 'codex-local'
            ? await nativeTurn({ ...common, dir, executable: 'codex' })
            : await engine.runModel({
                dir,
                binding,
                instructions: system,
                prompt: prompt!,
                signal: controller.signal,
                tools: [],
                request: (body) => {
                  const ref =
                    binding.provider === 'ollama'
                      ? ''
                      : p.one(
                          'select ref from grants where member=? and scope=? and enabled=1 order by rowid desc limit 1',
                          t.owner,
                          binding.provider,
                        ).ref
                  p.reserve(t)
                  return engine.broker(
                    'provider',
                    { pack: p.id, member: t.owner, binding, ref, body, beforeRetry: () => p.reserve(t) },
                    controller.signal,
                  )
                },
              })
    if (reflection) finishMemoryReview(p, t, reflection, result.text)
    else saveScoutExample(p, t, result.text)
    return
  }
  const buildChat = issueBuilderChatContext(p, t.id)
  const selectedReview = workshopOf(p) === p && reviewForTask(p, t.id)
  const clarification =
    !planAssignment && !selectedReview && !buildChat && ownerMergeClarification(p, t, mergeApprovalQuestion)
  if (clarification) {
    p.tx(() => {
      p.guard(t)
      p.event(t.thread, t.id, t.owner, 'text', { text: clarification, ...conversationDelivery(p, t.id) })
      p.finish(t, 'completed')
    })
    return
  }
  const mergeReply = !planAssignment && !selectedReview && !buildChat && (await quickMerge(p, t, controller.signal))
  if (mergeReply) {
    p.tx(() => {
      p.guard(t)
      trackConversationMerges(
        p,
        t.id,
        mergeReply.ids,
        'expectedHead' in mergeReply ? mergeReply.expectedHead : undefined,
      )
      p.event(t.thread, t.id, t.owner, 'text', {
        text: mergeReply.text,
        ...(workForTask(p, t.id) ? {} : conversationDelivery(p, t.id)),
      })
      p.finish(t, 'completed')
    })
    return
  }
  if (
    !planAssignment &&
    !selectedReview &&
    !buildChat &&
    (configureIssueBuildWorkflow(p, t) || (await startIssueBatch(p, t, controller.signal)))
  )
    return
  if (p.rows('select 1 from routine_runs where task=?', t.id).length) {
    await runTriage(p, t, controller.signal)
    return
  }

  return { planAssignment, buildChat, selectedReview }
}
