import { subscriptionBindingReady } from '../subscription-recovery.ts'
import { noteStop } from '../run-stops.ts'
import { failWorkWatchDelivery } from '../work-watches.ts'
import { supersededReview } from '../task-inbox.ts'
import { join } from 'node:path'
import { accountTurn } from '../codex-account.ts'
import { nativeTurn } from '../codex-turn.ts'
import { claudeCodeReply } from '../claude-code.ts'
import type { Turn, TurnSelection } from './plan.ts'
import { readJobPath } from './job-path.ts'
import { ReviewHeadChanged } from './review-head.ts'

export async function runSpecialJob(turn: Turn, plan: TurnSelection) {
  const { engine, controller, p, t } = turn
  const { modelEvaluationBinding, live, recovery, placement, ch, agent, deadline } = plan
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
  const { verify, channel, check, reply, alone, coordinates, batch, routine } = readJobPath(p, t)
  verify?.()
  if (await channel({ binding, agent, broker: engine.broker, signal: controller.signal, deadline })) return
  if (check) {
    await check(controller.signal)
    return
  }
  p.guard(t)
  if (supersededReview(p, t)) throw new ReviewHeadChanged()
  if (reply) {
    const prompt = String(binding.provider) === 'antigravity' ? undefined : reply.prompt()
    if (!prompt) {
      reply.skip()
      return
    }
    const system = reply.instructions
    const dir = join(p.dir, 'native', reply.folder, t.id)
    const provider = String(binding.provider)
    const common = {
      model: binding.model,
      prompt,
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
                prompt,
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
    reply.save(result.text)
    return
  }
  if (coordinates && !alone && (await batch(controller.signal))) return
  if (await routine(controller.signal)) return

  return {}
}
