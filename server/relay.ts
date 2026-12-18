import { randomUUID } from 'node:crypto'

type Desktop = { send: (event: Record<string, unknown>) => void; closed: AbortSignal }
type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; closed: AbortSignal; signal?: AbortSignal; credential?: () => string }

// Sends work that needs a real desktop (window capture, layout checks) to the connected desktop client.
export function desktopRelay(latestDesktop: () => Desktop | undefined, timeout = 150_000) {
  const pending = new Map<string, Pending>()
  return {
    async call(op: string, args: Record<string, unknown>, signal?: AbortSignal, credential?: () => string) {
      signal?.throwIfAborted()
      const desktop = latestDesktop()
      if (!desktop || desktop.closed.aborted) throw Error('No desktop connected')
      const id = randomUUID()
      const p = Promise.withResolvers<unknown>()
      pending.set(id, { ...p, closed: desktop.closed, signal, credential })
      const disconnected = () => p.reject(Error('No desktop connected'))
      const stop = () => {
        if (!desktop.closed.aborted) desktop.send({ type: 'brokerCancel', id })
        p.reject(signal?.reason ?? Error('Cancelled'))
      }
      signal?.addEventListener('abort', stop, { once: true })
      desktop.closed.addEventListener('abort', disconnected, { once: true })
      const timer = setTimeout(() => p.reject(Error('Desktop request timed out')), timeout)
      try {
        desktop.send({ type: 'broker', id, op, args })
        return await p.promise
      } finally {
        clearTimeout(timer)
        pending.delete(id)
        signal?.removeEventListener('abort', stop)
        desktop.closed.removeEventListener('abort', disconnected)
      }
    },
    settle(id: string, reply: { result?: unknown; error?: unknown }) {
      const p = pending.get(id)
      if (!p || p.closed.aborted) return false
      p.credential = undefined
      if (reply.error !== undefined) p.reject(Error(String(reply.error)))
      else p.resolve(reply.result)
      return true
    },
    takeCredential(id: string) {
      const request = pending.get(id)
      if (!request?.credential || request.signal?.aborted || request.closed.aborted) return undefined
      const take = request.credential
      request.credential = undefined
      try { return take() } catch { return undefined }
    },
    get size() {
      return pending.size
    },
  }
}
