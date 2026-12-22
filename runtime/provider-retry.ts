import { setTimeout as sleep } from 'node:timers/promises'
import { providerError } from './provider-errors.ts'

const brief = new Set([408, 500, 502, 503, 504, 520, 522, 524, 529])
const dropped = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
])
const attempts = 5
const longestWait = 60_000

export class ProviderFailure extends Error {
  readonly retry: boolean
  readonly after?: number
  constructor(message: string, retry: boolean, after?: number) {
    super(message)
    this.retry = retry
    this.after = after
  }
}

function requestedWait(headers: Headers) {
  const ms = Number(headers.get('retry-after-ms') ?? NaN)
  if (ms >= 0) return ms
  const value = headers.get('retry-after')
  if (!value) return
  const until = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(until) ? Math.max(0, until) : undefined
}

export function rejectedReply(text: string, status: number, headers: Headers, provider: string) {
  const message = providerError(text, status, provider)
  // An empty balance or spent plan can also arrive as 429, and waiting seconds will not fix it.
  const retry = brief.has(status) || (status === 429 && message === providerError('', 429))
  return new ProviderFailure(message, retry, requestedWait(headers))
}

export function lostConnection(error: unknown) {
  const { name, code, cause } = error as { name?: string; code?: string | number; cause?: { code?: string } }
  if (name === 'TimeoutError') return new ProviderFailure(providerError('timed out'), false)
  if (name === 'AbortError') return error
  if (!(error instanceof TypeError) && !code) return error
  return new ProviderFailure(providerError('network'), dropped.has(String(cause?.code ?? code)))
}

/** The whole reply is buffered before an agent sees any of it, so a failed attempt has had no effect. */
export async function withRetries<T>(
  run: () => Promise<T>,
  beforeRetry: (() => void) | undefined,
  signal?: AbortSignal,
  base = 1000,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      signal?.throwIfAborted()
      if (!beforeRetry || attempt >= attempts || !(error instanceof ProviderFailure) || !error.retry) throw error
      const wait = Math.max(error.after ?? 0, base * 2 ** (attempt - 1) * (0.75 + Math.random() / 2))
      if (wait > longestWait) throw error
      await sleep(wait, undefined, { signal })
      // Each attempt counts against the job. When its allowance is spent, report the provider's own failure.
      try {
        beforeRetry()
      } catch {
        throw error
      }
    }
  }
}
