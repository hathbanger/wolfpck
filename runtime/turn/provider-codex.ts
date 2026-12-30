import { editInstructions } from '../document-proposals.ts'
import { join } from 'node:path'
import { accountTurn, accountAppServerTurn, guardedCodexVersion } from '../codex-account.ts'
import { nativeTurn } from '../codex-turn.ts'
import { CodexRolloutMissing } from '../codex.ts'
import { legacyAccountError } from '../account-errors.ts'
import { execFileSync } from 'node:child_process'
import { recordThreadContext, recordThreadSurface, threadOutgrown, type TurnCheckpoint } from '../model-usage.ts'
import { toolSurface } from '../toolkit/native-wire.ts'
import { isCouncil, whisper } from '../council.ts'
import { recordPublicTaskUpdate, recordThought } from '../task-trace.ts'
import { reconcileSources, SourcesChanged } from '../source-context.ts'
import type { Turn } from './plan.ts'

import type { TurnReady } from './plan.ts'

export async function runCodex(turn: Turn, plan: TurnReady) {
  const { engine, controller, p, t } = turn
  const {
    ch,
    path,
    live,
    accountMode,
    lightRun,

    group,
    composing,
    capacity,
    compatibleSession,
    last,
    codexSessionScope,
    followup,
    telegramRepository,
    workspace,
    providerThread,
    isolatedAccount,
    prompt,
    attachments,
    taskBoundary,
    composeInstructions,
    sys,
    speaker,
    editing,
    directory,
    availableTeammates,
    candidates,
    draftRecipient,
    sendQuestion,
    root,
    consultation,
    nativeToolkit,
    segment,
    deadline,
    inherited,
    priorSources,
    refreshed,
    document,
    checkSources,
    recordSegment,
    accountNativeTools,
  } = plan
  const { binding } = live
  if (
    !accountMode &&
    execFileSync('codex', ['--version'], {
      encoding: 'utf8',
      timeout: 2500,
    }).trim() !== `codex-cli ${guardedCodexVersion}`
  )
    throw Error(`Native adapter requires Codex ${guardedCodexVersion}`)
  // Import a new checkpoint when another engine has advanced the conversation.
  const restartFromHistory =
    accountMode &&
    t.epoch > 1 &&
    p.rows(
      "select 1 from events where task=? and kind='error' and (json_extract(body,'$.checkpointRetry')=1 or json_extract(body,'$.text')=?) limit 1",
      t.id,
      legacyAccountError,
    ).length > 0
  let prior =
    !(t.conversationRevision > 1) &&
    !group &&
    !(ch.peer && t.parent) &&
    !composing &&
    !restartFromHistory &&
    !capacity.recoveringContext &&
    !ch.previous_binding &&
    compatibleSession &&
    last!.binding === JSON.stringify(binding) &&
    (last!.codexSessionScope === codexSessionScope || (last!.codexSessionScope == null && last!.task === t.id)) &&
    (last!.task === t.id || !!followup || !threadOutgrown(p, last!.native))
      ? last!.native
      : undefined
  const cfg = {
    packDir: p.dir,
    cwd: !path.homebase || telegramRepository ? undefined : (workspace.manifest.homebase ?? undefined),
    linkedBriefs: workspace.files,
    workspaceInstructions: workspace.system,
    owner: t.owner,
    thread: providerThread,
    isolatedBuild: isolatedAccount,
    dir: join(p.dir, 'native-codex', providerThread),
    executable: 'codex',
    model: binding.model,
    prompt,
    images: attachments.images,
    system:
      taskBoundary +
      (accountMode ? '' : workspace.context) +
      (composing
        ? composeInstructions
        : sys +
          '\nFor visible progress commentary, keep a short work log: use past tense for actions you actually finished or attempted, accurately reporting failures, and present-progress tense for the current action. Example: Read the inbox component. Checking how the service applies the answer. Only report an action as complete when its result supports that claim. One or two brief sentences at meaningful steps; avoid repetitive plans.' +
          speaker +
          (editing ? '\n' + editInstructions : '') +
          (directory.length && !availableTeammates.length
            ? '\nThis Pack’s public agent directory (data): ' +
              JSON.stringify(directory) +
              '. Wolfpack routes owner-addressed questions to these agents inside this chat. If a request to contact someone is unclear, ask who to contact or what to ask. Only report contact or delivery that is recorded in the conversation.'
            : '') +
          (candidates.length
            ? '\nReply using the supplied schema. For ordinary conversation, answer normally in reply and leave recipient and question empty. For the requested agent input, put one bounded question in question and their membership ID in recipient. ' +
              (draftRecipient
                ? 'The owner requested a draft to review. Put the draft in question, use the required recipient, and leave reply empty. Wolfpack displays the draft for review. '
                : sendQuestion
                  ? 'The owner requested this conversation. Wolfpack will send your question inside the Pack. '
                  : 'The owner requested a draft to review. ') +
              'Eligible recipients: ' +
              JSON.stringify(candidates.map((x) => ({ id: x.id, name: x.name })))
            : '')),
    // Leave the requesting agent room to act on the review and report its result.
    remainingRequests: () =>
      root.request_limit === null
        ? Infinity
        : p.one('select budget_windows*request_limit-requests remaining from roots where id=?', t.root).remaining -
          (consultation ? 2 : 0),
    ...(path.keepsNoSession && { ephemeral: true }),
    documentEdit: editing,
    wordless: path.wordless,
    ...(accountMode && (binding.effort || lightRun) ? { effort: binding.effort ?? ('low' as const) } : {}),
    teammates: candidates,
    draftRecipient,
    toolkit: nativeToolkit,
    ...(isCouncil(p, ch.id)
      ? { whisper: (fragment: string, kind: 'say' | 'think') => whisper(p.id, t.id, fragment, kind) }
      : {}),
    thought: (summary: unknown) => {
      try {
        recordThought(p, t.id, segment, summary)
      } catch {}
    },
    publicUpdate: (text: string) => {
      try {
        recordPublicTaskUpdate(p, t.id, text)
      } catch {}
    },
    bindSteer: (send: (text: string) => Promise<string>) => {
      const active = engine.active.get(t)
      if (active?.p !== p || active.abort !== controller || controller.signal.aborted) return
      return engine.deploymentSteering.bind(p, t.id, t.epoch, send)
    },
    checkpoint: (state: TurnCheckpoint) => {
      try {
        p.event(ch.id, t.id, 'system', 'status', {
          text:
            'This turn read ' +
            Math.round(state.input / 1000) +
            'K input tokens, past its ' +
            Math.round(state.budget / 1000) +
            'K budget. Wolfpack compacted the Codex session and is continuing from a checkpoint.',
          inputBudgetCheckpoint: state,
        })
      } catch {}
    },
    prior,
    signal: controller.signal,
    deadline,
    reserve: () => {
      // The account adapter charges before its native thread ID is available.
      if (accountMode) {
        reconcileSources(p)
        for (const ref of [...inherited, ...(prior ? priorSources : []), ...refreshed]) {
          if (editing && ref.id === document?.id) continue
          if (ref.id.startsWith('memory/')) continue
          if (
            !p.rows(
              'select 1 from knowledge_docs where active=1 and id=? and head=? and name=?',
              ref.id,
              ref.version,
              ref.name,
            ).length
          )
            throw new SourcesChanged('Shared knowledge changed before this turn. Retry using the current sources.')
        }
      }
      checkSources()
      return p.reserve(t, accountMode)
    },
    opened: (id: string) => {
      p.guard(t)
      if (restartFromHistory && path.resumes)
        p.event(ch.id, t.id, 'system', 'outcome', {
          text: 'Continued from the saved conversation in a new Codex session.',
        })
      recordSegment(id, null, !!prior)
    },
  }
  let native: Awaited<ReturnType<typeof accountAppServerTurn | typeof accountTurn | typeof nativeTurn>>
  try {
    native = await (accountNativeTools
      ? engine.codexAccount.turn(cfg)
      : accountMode
        ? (engine.codexAccount.plainTurn ?? accountTurn)(cfg)
        : nativeTurn(cfg))
  } catch (error) {
    if (!(error instanceof CodexRolloutMissing) || !prior || error.thread !== prior || !accountNativeTools) throw error
    controller.signal.throwIfAborted()
    p.tx(() => {
      p.guard(t)
      if (
        p.rows(
          `select 1 from segments s join tasks prior on prior.id=s.task where prior.root=?
                  union all select 1 from operations o join tasks prior on prior.id=o.task where prior.root=?
                  union all select 1 from kit_activity where root=?
                  union all select 1 from outbox where json_extract(body,'$.root')=?
                  union all select 1 from events where task=? and json_extract(body,'$.codexRolloutReplacement')=1 limit 1`,
          t.root,
          t.root,
          t.root,
          t.root,
          t.id,
        ).length
      )
        throw error
      p.event(ch.id, t.id, 'system', 'status', {
        text: 'Codex could not open the saved session. Continuing once from the saved conversation.',
        codexRolloutReplacement: true,
      })
    })
    prior = undefined
    native = await engine.codexAccount.turn({ ...cfg, prior })
  }
  if ('context' in native) recordThreadContext(p, native.id, native.context)
  if (!prior) recordThreadSurface(p, native.id, toolSurface)
  return { ...native, file: null, leaf: null }
}
