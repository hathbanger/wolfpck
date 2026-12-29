import { subscriptionBindingReady } from '../subscription-recovery.ts'
import { noteStop } from '../run-stops.ts'
import { failWorkWatchDelivery } from '../work-watches.ts'
import { slackChannelTask } from '../slack-channel.ts'
import { runSlackChannelTask } from '../slack-channel-run.ts'
import { finishMemoryReview, memoryReviewInstructions, memoryReviewPrompt } from '../workshop/memory-reviews.ts'
import { saveScoutExample, scoutExampleForTask } from '../workshop/skill-scout.ts'
import { verifyPlanWork } from '../page-work.ts'
import { startIssueBatch, configureIssueBuildWorkflow } from '../issue-batches.ts'
import { checkReleaseGoal } from '../release-goals.ts'
import { runWatchCheck } from '../github-watches.ts'
import { supersededReview } from '../task-inbox.ts'
import { runTriage } from '../routines.ts'
import { join } from 'node:path'
import { accountTurn } from '../codex-account.ts'
import { nativeTurn } from '../codex-turn.ts'
import { claudeCodeReply } from '../claude-code.ts'
import type { Turn, TurnSelection } from './plan.ts'
import { readJobPath } from './job-path.ts'
import { ReviewHeadChanged } from './review-head.ts'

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
          : [
              'The backup model this job moved to is no longer allowed, and no other allowed model can take it over now.',
              noteStop(p, t, 'backup-revoked', String(binding.provider)),
            ]
              .filter(Boolean)
              .join(' ')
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
  const { alone } = readJobPath(p, t)
  if (
    !planAssignment &&
    !alone &&
    (configureIssueBuildWorkflow(p, t) || (await startIssueBatch(p, t, controller.signal)))
  )
    return
  if (p.rows('select 1 from routine_runs where task=?', t.id).length) {
    await runTriage(p, t, controller.signal)
    return
  }

  return { planAssignment }
}
