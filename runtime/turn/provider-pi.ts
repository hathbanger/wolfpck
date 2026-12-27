import { editInstructions } from '../document-proposals.ts'
import { recallLabel } from '../held-message.ts'
import { piToolkit } from '../toolkit/adapters.ts'
import { join } from 'node:path'
import { toolsFor } from '../interactions.ts'
import type { Turn } from './plan.ts'

import type { TurnReady } from './plan.ts'

export async function runPiModel(turn: Turn, plan: TurnReady) {
  const { engine, controller, p, t } = turn
  const {
    path,
    live,

    lightRun,

    composing,
    capacity,

    followup,
    buildChat,
    telegramRepository,
    workspace,
    providerThread,

    prompt,
    attachments,
    taskBoundary,
    composeInstructions,
    sys,
    speaker,
    editing,

    availableTeammates,

    segment,

    checkSources,
    recordSegment,

    file,
    suspend,
    principal,
    handoffMembers,
    composeWorking,
    readNotebookOnly,
    personalWork,
    delegation,
    noTools,
    toolkitAllowed,
    onConsult,
  } = plan
  const { binding } = live
  return engine.runModel({
    dir: join(p.dir, 'native', providerThread),
    cwd: !path.homebase || buildChat || telegramRepository ? undefined : (workspace.manifest.homebase ?? undefined),
    file: capacity.recoveringContext ? undefined : file,
    binding,
    light: lightRun,
    instructions:
      workspace.system +
      taskBoundary +
      (composing ? composeInstructions : sys + speaker + (editing ? '\n' + editInstructions : '')),
    prompt,
    images: attachments.images,
    signal: controller.signal,
    tools: (buildChat || telegramRepository
      ? []
      : toolsFor(p, t, suspend, segment, availableTeammates.length ? availableTeammates : undefined)
    )
      .filter((tool) => {
        if (principal.reviewId) return false
        if (
          tool.name === 'request_secret' &&
          (recallLabel(t.input) || (handoffMembers.length && /\b(?:secret|surprise|message|note)\b/i.test(t.input)))
        )
          return false
        if (!path.chatTools || editing || followup || composing || composeWorking || readNotebookOnly) return false
        if (tool.name === 'save_working_note' && !personalWork) return false
        if (tool.name === 'team_delegate' && !delegation) return false
        if (t.parent || noTools) return tool.name === 'knowledge_search' && !noTools && p.noteNames().length > 0
        if (p.rows("select id from cards where task=? and state='submitted'", t.id).length)
          return tool.name === 'knowledge_search'
        return true
      })
      .concat(toolkitAllowed ? piToolkit(p, principal, controller.signal, onConsult) : []),
    opened: (path, native) => recordSegment(native, path, !!file && !capacity.recoveringContext),
    request: async (body) => {
      checkSources()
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
        {
          pack: p.id,
          member: t.owner,
          ref,
          binding,
          body,
          beforeRetry: () => {
            checkSources()
            p.reserve(t)
          },
        },
        controller.signal,
      )
    },
  })
}
