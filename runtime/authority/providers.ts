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
export const readingMs = 45_000

export const claudeRead =
  (model: string): Read =>
  async (said, action, signal) =>
    checkedVerdict(
      (await claudeCodeReply({ model, system: readerInstructions(action), prompt: readerPrompt(said, action), signal }))
        .text,
      said,
      action,
    )

type ChatgptAsk = {
  packDir: string
  owner: string
  thread: string
  model: string
  system: string
  prompt: string
  signal: AbortSignal
}
const askChatgpt = (ask: ChatgptAsk, ms: number) =>
  accountTurn({
    ...ask,
    deadline: performance.now() + ms,
    answerOnly: true,
    ephemeral: true,
    reserve: () => ask.signal.throwIfAborted(),
    opened: () => {},
  })

/** What a Pack whose agents run on ChatGPT reads with. */
export const chatgptModel = defaultChatModel('codex-account')!

/** One ChatGPT reading outside a Pack, asked exactly as a Pack asks it. */
export const chatgptRead =
  (packDir: string, model = chatgptModel, ms = readingMs): Read =>
  async (said, action, outer) => {
    const signal = AbortSignal.any([outer, AbortSignal.timeout(ms)])
    const prompt = readerPrompt(said, action)
    const ask = { packDir, owner: 'reader-' + randomUUID().slice(0, 8), thread: randomUUID(), model, prompt, signal }
    return checkedVerdict((await askChatgpt({ ...ask, system: readerInstructions(action) }, ms)).text, said, action)
  }

type Asking<T> = { name: string; system: string; prompt: string; ms: number; check: (text: string) => T }

/** Asks a subscription this Pack's agents already use, so messages never go to a provider the owner did not choose. */
export async function askPack<T>(
  p: Pack,
  { root, member, task }: DecisionScope,
  { name, system, prompt, ms, check }: Asking<T>,
  outer: AbortSignal,
): Promise<T> {
  const used = new Set(
    p.rows("select distinct json_extract(binding,'$.provider') provider from active_agents").map((row) => row.provider),
  )
  const bindings = [
    { provider: 'claude-code', model: claudeModel },
    { provider: 'codex-account', model: chatgptModel },
  ].filter(({ provider }) => used.has(provider))
  const signal = AbortSignal.any([outer, AbortSignal.timeout(ms)])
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
            ? claudeCodeReply({ model: one.model, system, prompt, signal })
            : askChatgpt(
                {
                  packDir: p.dir,
                  owner: member + '-' + name + '-' + randomUUID().slice(0, 8),
                  ...{ thread: root, model: one.model, system, prompt, signal },
                },
                ms,
              ),
      )
      return check(text)
    } catch (error) {
      outer.throwIfAborted()
      noteSubscriptionQuota(p, member, binding, error)
      failure = error
    }
  }
  throw failure
}

export const packReader =
  (p: Pack, scope: DecisionScope): Read =>
  (said, action, signal) =>
    askPack(
      p,
      scope,
      {
        name: 'authority',
        system: readerInstructions(action),
        prompt: readerPrompt(said, action),
        ms: readingMs,
        check: (text) => checkedVerdict(text, said, action),
      },
      signal,
    )
