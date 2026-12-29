import { randomUUID } from 'node:crypto'
import { claudeCodeReply } from '../claude-code.ts'
import { accountTurn } from '../codex-account.ts'
import { defaultChatModel, metered } from '../model-usage.ts'
import type { Pack } from '../store.ts'
import { noteSubscriptionQuota, subscriptionBindingReady } from '../subscription-recovery.ts'
import type { DecisionScope, Read } from './decide.ts'
import { checkedVerdict, readerInstructions, readerPrompt } from './reader.ts'

// Smaller models approved things they should not have, so this choice is not the lightest one available.
const claudeModel = 'sonnet'
const readingMs = 45_000

export const claudeRead =
  (model: string): Read =>
  async (said, action, signal) =>
    checkedVerdict(
      (await claudeCodeReply({ model, system: readerInstructions, prompt: readerPrompt(said, action), signal })).text,
      said,
    )

/** Reads with a subscription this Pack's agents already use, so messages never go to a provider the owner did not choose. */
export function packReader(p: Pack, { root, member, task }: DecisionScope): Read {
  const used = new Set(
    p.rows("select distinct json_extract(binding,'$.provider') provider from active_agents").map((row) => row.provider),
  )
  const bindings = [
    { provider: 'claude-code', model: claudeModel },
    { provider: 'codex-account', model: defaultChatModel('codex-account')! },
  ].filter(({ provider }) => used.has(provider))
  return async (said, action, outer) => {
    const signal = AbortSignal.any([outer, AbortSignal.timeout(readingMs)])
    const prompt = readerPrompt(said, action)
    let failure: unknown = Error('No model that can read this request is connected.')
    for (const one of bindings) {
      const binding = one as Parameters<typeof subscriptionBindingReady>[2]
      if (!subscriptionBindingReady(p, member, binding)) continue
      try {
        const { text } = await metered<{ text: string }>(
          p,
          { member, task, root, surface: 'authority', provider: one.provider, model: one.model },
          () =>
            one.provider === 'claude-code'
              ? claudeCodeReply({ model: one.model, system: readerInstructions, prompt, signal })
              : accountTurn({
                  packDir: p.dir,
                  owner: member + '-authority-' + randomUUID().slice(0, 8),
                  thread: root,
                  model: one.model,
                  system: readerInstructions,
                  prompt,
                  signal,
                  deadline: performance.now() + readingMs,
                  answerOnly: true,
                  ephemeral: true,
                  reserve: () => signal.throwIfAborted(),
                  opened: () => {},
                }),
        )
        return checkedVerdict(text, said)
      } catch (error) {
        outer.throwIfAborted()
        noteSubscriptionQuota(p, member, binding, error)
        failure = error
      }
    }
    throw failure
  }
}
