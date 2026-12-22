import { editInstructions } from '../document-proposals.ts'
import { antigravityNativeTask, antigravityToolkitTask } from '../antigravity.ts'
import { recordRateLimits } from '../model-usage.ts'
import type { Turn } from './plan.ts'

import type { TurnReady } from './plan.ts'

export async function runAntigravity(turn: Turn, plan: TurnReady) {
  const { controller, p, t } = turn
  const {
    live,

    composing,

    workspace,
    providerThread,

    prompt,
    attachments,
    taskBoundary,
    composeInstructions,
    sys,
    speaker,
    editing,

    root,
    consultation,
    nativeToolkit,

    deadline,

    checkSources,

    recordSegment,
  } = plan
  const { binding } = live
  return {
    ...(await (process.env.WOLFPACK_EXPERIMENT_NATIVE_GEMINI !== '0' ? antigravityNativeTask : antigravityToolkitTask)({
      packDir: p.dir,
      owner: t.owner,
      thread: providerThread,
      deadline,
      model: binding.model,
      prompt,
      images: attachments.images,
      system:
        workspace.system +
        taskBoundary +
        (composing ? composeInstructions : sys + speaker + (editing ? '\n' + editInstructions : '')),
      signal: controller.signal,
      toolkit: nativeToolkit,
      remainingRequests: () =>
        root.request_limit === null
          ? Infinity
          : p.one('select budget_windows*request_limit-requests remaining from roots where id=?', t.root).remaining -
            (consultation ? 2 : 0),
      quotaObserved: (limits) => recordRateLimits(p, 'antigravity', limits),
      reserve: () => {
        checkSources()
        p.reserve(t, true)
      },
      opened: (id) => recordSegment(id, null, false),
    })),
    file: null,
    leaf: null,
  }
}
