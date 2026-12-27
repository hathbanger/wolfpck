import { obsoleteConversationAttempt, retainLateResult } from '../conversation-work.ts'
import { metered } from '../model-usage.ts'
import type { Turn } from './plan.ts'

import { runCodex } from './provider-codex.ts'
import { runClaude } from './provider-claude.ts'
import { runAntigravity } from './provider-antigravity.ts'
import { runPiModel } from './provider-pi.ts'
import type { TurnReady } from './plan.ts'

export async function callProvider(turn: Turn, plan: TurnReady) {
  const { p, t } = turn
  const {
    hostReply,
    ch,
    prJob,
    live,
    accountMode,
    lightRun,
    nativeMode,

    checkSources,

    claudeMode,
    antigravityMode,

    selectedReply,
    recalledMemory,
    hasMemorySources,
    segment,
  } = plan
  const { binding } = live
  const result =
    hostReply !== undefined
      ? { text: hostReply, file: ch.file, leaf: null }
      : await metered(
          p,
          {
            member: t.owner,
            task: t.id,
            root: t.root,
            surface: t.parent ? 'handoff' : prJob ? 'build' : 'task',
            provider: String(binding.provider),
            model: binding.model,
            effort: binding.effort ?? (accountMode && lightRun ? 'low' : null),
            tier: lightRun ? 'light' : 'standard',
          },
          async () =>
            nativeMode
              ? await runCodex(turn, plan)
              : claudeMode
                ? await runClaude(turn, plan)
                : antigravityMode
                  ? await runAntigravity(turn, plan)
                  : await runPiModel(turn, plan),
          () => live.suspended,
        )
  if (!live.suspended && (selectedReply || hasMemorySources)) checkSources()
  if (obsoleteConversationAttempt(p, t)) {
    p.tx(() => retainLateResult(p, t, result.text))
    throw Error('The execution attempt was superseded.')
  }
  if (live.suspended) return
  if (recalledMemory && hostReply === undefined) {
    // A reply citation is an explicit usage signal, not proof of causal impact.
    const cited = new Set(
      [...result.text.matchAll(/\[memory:([1-9]\d*)\]/gi)]
        .map((match) => Number(match[1]))
        .filter((n) => n <= recalledMemory.notes.length),
    )
    p.run("update segments set manifest=json_set(manifest,'$.memoryRecall.cited',?) where id=?", cited.size, segment)
  }

  return { result, draft: 'draft' in result ? result.draft : undefined }
}
