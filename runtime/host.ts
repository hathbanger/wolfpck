import { randomUUID } from 'node:crypto'
import { z } from 'zod'

import type { ChiefNotice } from './chief-notifications.ts'

export type Args = Record<string, any>
export type Host = {
  onCommand(handle: (action: string, args: Args, attachmentSession?: string) => Promise<unknown>): void
  broker(op: string, args: Args, signal?: AbortSignal): Promise<any>
  notice(notice: Args): void
  chiefNotice?(notice: ChiefNotice): void
  changed(pack: string, rev: number): void
  data?(pack: string): void
  ready(): void
  onResume(handle: () => void): void
  onShutdown(handle: () => Promise<void> | void): void
}

export const commandError = (e: unknown) =>
  e instanceof z.ZodError ? 'Invalid request' : e instanceof Error ? e.message : 'Runtime error'

export function forkHost(brokerTimeout = 110000): Host {
  const pending = new Map<string, ReturnType<typeof Promise.withResolvers<any>>>()
  let command: ((action: string, args: Args, attachmentSession?: string) => Promise<unknown>) | undefined
  let resume = () => {}
  const send = (message: Args, onError?: (error: Error) => void) => {
    if (!process.connected || !process.send) {
      onError?.(Error('Desktop disconnected'))
      return
    }
    // The parent can close the pipe after the connection check.
    process.send(message, error => { if (error) onError?.(error) })
  }
  process.on('message', async (msg: any) => {
    if (msg.reply) {
      const p = pending.get(msg.reply)
      if (msg.error) p?.reject(Error(msg.error))
      else p?.resolve(msg.result)
      return
    }
    try {
      if (msg.hostEvent === 'resume') return resume()
      if (!command) throw Error('Runtime unavailable')
      const result = await command(msg.action, msg.args ?? {})
      send({ id: msg.id, result })
    } catch (e) {
      send({ id: msg.id, error: commandError(e) })
    }
  })
  return {
    onCommand(handle) {
      command = handle
    },
    async broker(op, args, signal) {
      signal?.throwIfAborted()
      const id = randomUUID(),
        p = Promise.withResolvers<any>()
      const stop = () => {
        send({ cancelBroker: id })
        p.reject(signal?.reason)
      }
      signal?.addEventListener('abort', stop, { once: true })
      pending.set(id, p)
      const timer = setTimeout(() => p.reject(Error('Broker timed out')), brokerTimeout)
      try {
        send({ broker: id, op, args }, p.reject)
        return await p.promise
      } finally {
        clearTimeout(timer)
        pending.delete(id)
        signal?.removeEventListener('abort', stop)
      }
    },
    notice(notice) {
      if (notice.pushOnly !== true) send({ desktopNotice: notice })
    },
    changed(pack, rev) {
      send({ packChanged: { pack, rev } })
    },
    data(pack) {
      send({ packData: { pack } })
    },
    ready() {
      send({ ready: true })
    },
    onResume(handle) {
      resume = handle
    },
    onShutdown(handle) {
      process.on('disconnect', async () => {
        await handle()
        process.exit()
      })
    },
  }
}

export type LocalHost = Host & {
  command(action: string, args: Args, attachmentSession?: string): Promise<unknown>
  resume(): void
  shutdown(): Promise<void>
  started: Promise<void>
}

export function localHost(o: { broker: Host['broker']; notice: Host['notice']; chiefNotice?: Host['chiefNotice']; changed?: Host['changed']; data?: Host['data'] }): LocalHost {
  let handle: ((action: string, args: Args, attachmentSession?: string) => Promise<unknown>) | undefined
  let resume = () => {}
  const stops: (() => Promise<void> | void)[] = []
  const started = Promise.withResolvers<void>()
  return {
    onCommand: (h) => void (handle = h),
    broker: o.broker,
    notice: o.notice,
    chiefNotice: o.chiefNotice,
    changed: o.changed ?? (() => {}),
    data: o.data ?? (() => {}),
    ready: () => started.resolve(),
    onResume: (h) => void (resume = h),
    onShutdown: (h) => void stops.push(h),
    started: started.promise,
    async command(action, args, attachmentSession) {
      await started.promise
      if (!handle) throw Error('Runtime unavailable')
      return handle(action, args, attachmentSession)
    },
    resume: () => resume(),
    async shutdown() {
      await Promise.allSettled(stops.map((s) => s()))
    },
  }
}
