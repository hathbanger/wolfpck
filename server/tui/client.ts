import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Call } from '../agents-cli.ts'

export type Remembered = { pack?: string; threads: Record<string, string> }
export type Connection = {
  call: Call
  watch: (
    signal: AbortSignal,
    onEvent: (event: { type: string; pack?: string }) => void,
    onOnline: (online: boolean) => void,
  ) => Promise<void>
  remembered: () => Remembered
  remember: (state: Remembered) => void
}

export class Offline extends Error {}

export function connect(root: string): Connection {
  const dir = join(root, 'server')
  const saved = join(dir, 'terminal.json')
  const address = () => {
    if (!existsSync(join(dir, 'server.json'))) throw new Offline('Wolfpack isn’t running.')
    const { port } = JSON.parse(readFileSync(join(dir, 'server.json'), 'utf8')) as { port: number }
    return {
      base: `http://127.0.0.1:${port}`,
      authorization: 'Bearer ' + readFileSync(join(dir, 'control.token'), 'utf8').trim(),
    }
  }
  return {
    async call(method, path, body, timeout = 30_000) {
      const { base, authorization } = address()
      const response = await fetch(base + path, {
        method,
        headers: { authorization, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
      })
      const data = await response.json()
      if (!response.ok) throw Error(data.error ?? `HTTP ${response.status}`)
      return data
    },
    async watch(signal, onEvent, onOnline) {
      let wait = 250
      while (!signal.aborted) {
        try {
          const { base, authorization } = address()
          const response = await fetch(base + '/v1/events', { headers: { authorization }, signal })
          if (!response.ok || !response.body) throw Error(`HTTP ${response.status}`)
          onOnline(true)
          wait = 250
          let buffer = ''
          for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
            buffer += chunk
            const frames = buffer.split('\n\n')
            buffer = frames.pop() ?? ''
            for (const frame of frames) {
              const data = frame.split('\n').find((line) => line.startsWith('data:'))
              if (data) onEvent(JSON.parse(data.slice(5)))
            }
          }
        } catch {}
        if (signal.aborted) return
        onOnline(false)
        await delay(wait, undefined, { signal }).catch(() => {})
        wait = Math.min(wait * 2, 4000)
      }
    },
    remembered() {
      try {
        const value = JSON.parse(readFileSync(saved, 'utf8'))
        return {
          pack: typeof value.pack === 'string' ? value.pack : undefined,
          threads: value.threads && typeof value.threads === 'object' ? value.threads : {},
        }
      } catch {
        return { threads: {} }
      }
    },
    remember(state) {
      try {
        writeFileSync(saved, JSON.stringify(state), { mode: 0o600 })
      } catch {}
    },
  }
}
