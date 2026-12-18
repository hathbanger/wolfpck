import { api, type PackChange } from './api'

// Pack views that read beyond the snapshot refresh when the server reports a committed write to their Pack.
// With that push available, their own interval only backs it up.
export const pushFallback = 30_000
const minimumInterval = 10_000
const wakeCoalesceMs = 150
const unfocusedRevealMs = 50
const listeners = new Map<string, Set<() => void>>()
const everyone = new Set<() => void>()
let unsubscribe: (() => void) | undefined

function dispatch(change: PackChange) {
  if ('resync' in change) for (const fns of [everyone, ...listeners.values()]) for (const fn of fns) fn()
  else if ('data' in change) {
    for (const fn of everyone) fn()
    for (const fn of listeners.get(change.data) ?? []) fn()
  }
}

function onPackData(pack: string | true, fn: () => void) {
  if (!api.onChanged) return undefined
  const set = pack === true ? everyone : listeners.get(pack) ?? new Set<() => void>()
  if (pack !== true) listeners.set(pack, set)
  set.add(fn)
  unsubscribe ??= api.onChanged(dispatch)
  return () => {
    set.delete(fn)
    if (pack !== true && !set.size) listeners.delete(pack)
    if (!listeners.size && !everyone.size) {
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
}

type VisibleIntervalOptions = { refreshOnWake?: boolean; pack?: string; allPacks?: boolean }

export function startVisibleInterval(
  callback: () => void,
  interval: number,
  { refreshOnWake = false, pack, allPacks = false }: VisibleIntervalOptions = {},
) {
  let timer: number | undefined
  let queued: number | undefined
  let reveal: number | undefined
  let lastWake = -Infinity
  const source = allPacks ? true : pack
  const stopPush = source ? onPackData(source, () => {
    if (!allPacks) tick()
    // Several Packs can publish staggered events for one Workshop update.
    else if (!document.hidden && queued === undefined)
      queued = window.setTimeout(() => { queued = undefined; tick() }, 1000)
  }) : undefined
  const every = Math.max(interval, stopPush ? pushFallback : minimumInterval)

  function tick() {
    if (!document.hidden) callback()
  }

  function start() {
    if (timer === undefined && !document.hidden)
      timer = window.setInterval(tick, every)
  }

  function cancelReveal() {
    if (reveal !== undefined) window.clearTimeout(reveal)
    reveal = undefined
  }

  function stop() {
    cancelReveal()
    if (timer !== undefined) window.clearInterval(timer)
    timer = undefined
    if (queued !== undefined) window.clearTimeout(queued)
    queued = undefined
  }

  function resetWake() {
    lastWake = -Infinity
  }

  function wake() {
    cancelReveal()
    if (document.hidden) return
    const now = performance.now()
    // A native restore can report visibility and focus separately.
    if (now - lastWake < wakeCoalesceMs) return
    lastWake = now
    stop()
    tick()
    start()
  }

  function visibilityChanged() {
    if (document.hidden) {
      resetWake()
      stop()
    } else if (!refreshOnWake && !stopPush) {
      start()
    } else if (document.hasFocus()) {
      wake()
    } else if (reveal === undefined) {
      // A minimized window can briefly report visible during its restore animation.
      // Focus wakes it immediately, and a return to hidden cancels this read.
      reveal = window.setTimeout(wake, unfocusedRevealMs)
    }
  }

  document.addEventListener('visibilitychange', visibilityChanged)
  if (refreshOnWake) {
    window.addEventListener('focus', wake)
    window.addEventListener('blur', resetWake)
  }
  start()

  return () => {
    stop()
    stopPush?.()
    document.removeEventListener('visibilitychange', visibilityChanged)
    if (refreshOnWake) {
      window.removeEventListener('focus', wake)
      window.removeEventListener('blur', resetWake)
    }
  }
}

// A Pack change during an async read still needs one later read of the current data.
export function startVisibleRefresh(
  read: (isCurrent: () => boolean) => Promise<void>,
  interval: number,
  { initialDelay, ...options }: VisibleIntervalOptions & { initialDelay?: number } = {},
) {
  let live = true
  let initial: number | undefined
  let pending = false
  let queued = false
  const isCurrent = () => live && !document.hidden

  async function refresh() {
    if (!isCurrent()) return
    if (initial !== undefined) {
      window.clearTimeout(initial)
      initial = undefined
    }
    if (pending) {
      queued = true
      return
    }
    pending = true
    try {
      do {
        queued = false
        await read(isCurrent)
      } while (queued && isCurrent())
    } finally {
      pending = false
    }
  }

  // A push or wake may start the first read before the debounce expires.
  if (initialDelay !== undefined) initial = window.setTimeout(refresh, initialDelay)
  const stop = startVisibleInterval(refresh, interval, options)
  if (initialDelay === undefined) void refresh()
  return () => {
    live = false
    if (initial !== undefined) window.clearTimeout(initial)
    stop()
  }
}
