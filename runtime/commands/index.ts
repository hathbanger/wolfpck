import { uid } from '../store.ts'
import { unhandled, type RuntimeContext } from './context.ts'
import { globalCommands } from './global.ts'
import { packCommands } from './pack.ts'
import { threadCommands } from './thread.ts'
import { transactionCommands } from './transaction.ts'

export type { RuntimeContext } from './context.ts'

export function commandHandler(rt: RuntimeContext) {
  return async function handleCommand(action: string, a: Record<string, any>, attachmentSession?: string): Promise<any> {
    const early = await globalCommands(rt, action, a)
    if (early !== unhandled) return early
    const p = rt.findPack(uid(a.pack))
    const scoped = await packCommands(rt, p, action, a, attachmentSession)
    if (scoped !== unhandled) return scoped
    const threaded = await threadCommands(rt, p, action, a)
    if (threaded !== unhandled) return threaded
    return transactionCommands(rt, p, action, a)
  }
}
