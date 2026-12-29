import { AsyncLocalStorage } from 'node:async_hooks'

// A Pack runs four tool calls at a time. A call that is only waiting for a model to read the owner's words does no work
// here, so its place is free until the answer comes. It then carries on at once, even when that makes five. Queueing
// again while it holds a lock could leave it waiting for calls that wait for that lock. A reading has its own time limit,
// so the call's own clock stops for it too.
const slot = new AsyncLocalStorage<(change: 1 | -1) => void>()
export const inSlot = <T>(reading: (change: 1 | -1) => void, work: () => T) => slot.run(reading, work)

export async function whileReading<T>(read: () => Promise<T>) {
  const reading = slot.getStore()
  reading?.(1)
  try {
    return await read()
  } finally {
    reading?.(-1)
  }
}

export type PausableTimeout = ReturnType<typeof pausableTimeout>

/** Like AbortSignal.timeout, but only the time spent running counts. */
export function pausableTimeout(ms: number) {
  const abort = new AbortController()
  let left = ms
  let since = 0
  let timer: NodeJS.Timeout | undefined
  const resume = () => {
    if (timer || abort.signal.aborted) return
    since = performance.now()
    timer = setTimeout(
      () => abort.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
      Math.max(0, left),
    )
    timer.unref()
  }
  const pause = () => {
    if (!timer) return
    clearTimeout(timer)
    timer = undefined
    left -= performance.now() - since
  }
  resume()
  return { signal: abort.signal, pause, resume }
}
