import { replyFromHost } from './host-reply.ts'
import type { Turn, TurnContext } from './plan.ts'
import { callProvider } from './provider.ts'
import { refineReply } from './refine.ts'

export async function executeTurn(turn: Turn, context: TurnContext) {
  const host = await replyFromHost(turn, context)
  if (!host) return
  const reply = await callProvider(turn, { ...context, ...host })
  if (!reply) return
  await refineReply(turn, { ...context, ...reply })
  return { ...host, ...reply }
}
