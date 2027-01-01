import { finishInterruptedChecks } from '../side-checks.ts'
import { runSideCheck } from '../toolkit/side-check.ts'
import { replyFromHost } from './host-reply.ts'
import type { Turn, TurnContext } from './plan.ts'
import { callProvider } from './provider.ts'
import { refineReply } from './refine.ts'

export async function executeTurn(turn: Turn, context: TurnContext) {
  const host = await replyFromHost(turn, context)
  if (!host) return
  try {
    const reply = await callProvider(turn, { ...context, ...host })
    if (!reply) return
    await refineReply(turn, { ...context, ...reply })
    if (context.principal.side === 'side') await runSideCheck(turn.p, context.principal, turn.controller.signal)
    return { ...host, ...reply }
  } finally {
    if (context.principal.side === 'side') finishInterruptedChecks(turn.p, context.segment)
  }
}
