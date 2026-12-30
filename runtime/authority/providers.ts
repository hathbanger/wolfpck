import { randomUUID } from 'node:crypto'
import { claudeCodeReply } from '../claude-code.ts'
import { accountTurn } from '../codex-account.ts'
import { defaultChatModel, metered, type CallTrace } from '../model-usage.ts'
import type { Pack } from '../store.ts'
import { noteSubscriptionQuota, subscriptionBindingReady } from '../subscription-recovery.ts'
import type { DecisionScope, Read } from './decide.ts'
import { checkedVerdict, limitedReadingMs, readerInstructions, readerPrompt, readingMs } from './reader.ts'

// Smaller models approved things they should not have, so this choice is not the lightest one available.
const claudeModel = 'sonnet'

export const claudeRead =
  (model: string): Read =>
  async (said, action, signal) =>
    checkedVerdict(
      (
        await claudeCodeReply({
          model,
          system: readerInstructions(action, said),
          prompt: readerPrompt(said, action),
          signal,
        })
      ).text,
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
  trace?: CallTrace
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
    return checkedVerdict(
      (await askChatgpt({ ...ask, system: readerInstructions(action, said) }, ms)).text,
      said,
      action,
    )
  }

/** One ChatGPT answer outside a Pack, for measuring other readers. */
export const chatgptAnswer = async (
  packDir: string,
  ask: { system: string; prompt: string; signal: AbortSignal },
  ms: number,
) =>
  (
    await askChatgpt(
      { ...ask, packDir, owner: 'reader-' + randomUUID().slice(0, 8), thread: randomUUID(), model: chatgptModel },
      ms,
    )
  ).text

type Asking<T> = { name: string; system: string; prompt: string; ms: number; check: (text: string) => T }

/** Takes the first provider that answers. Each has its own time, so one that stalls leaves the next a full turn. */
export async function firstAnswer<B, T>(
  providers: readonly B[],
  ms: number,
  outer: AbortSignal,
  ask: (provider: B, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  let failure: unknown = Error('No model that can read this request is connected.')
  for (const provider of providers)
    try {
      return await ask(provider, AbortSignal.any([outer, AbortSignal.timeout(ms)]))
    } catch (error) {
      outer.throwIfAborted()
      failure = error
    }
  throw failure
}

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
  type Ready = Parameters<typeof subscriptionBindingReady>[2]
  const ready = bindings.filter((one) => subscriptionBindingReady(p, member, one as Ready))
  // With nobody else to ask, it is worth waiting for a rate limit to reset.
  const each = ready.length === 1 ? Math.max(ms, limitedReadingMs) : ms
  return firstAnswer(ready, each, outer, async (one, signal) => {
    const trace: CallTrace = {}
    try {
      const { text } = await metered<{ text: string }>(
        p,
        { member, task, root, surface: 'authority', provider: one.provider, model: one.model, trace },
        () =>
          one.provider === 'claude-code'
            ? claudeCodeReply({ model: one.model, system, prompt, signal })
            : askChatgpt(
                {
                  packDir: p.dir,
                  owner: member + '-' + name + '-' + randomUUID().slice(0, 8),
                  ...{ thread: root, model: one.model, system, prompt, signal, trace },
                },
                each,
              ),
      )
      return check(text)
    } catch (error) {
      if (!outer.aborted) noteSubscriptionQuota(p, member, one as Ready, error)
      throw error
    }
  })
}

export const packReader =
  (p: Pack, scope: DecisionScope): Read =>
  (said, action, signal) =>
    askPack(
      p,
      scope,
      {
        name: 'authority',
        system: readerInstructions(action, said),
        prompt: readerPrompt(said, action),
        ms: readingMs,
        check: (text) => checkedVerdict(text, said, action),
      },
      signal,
    )
