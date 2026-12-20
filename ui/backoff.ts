export function backoffDelay(attempt: number, base: number, cap: number, random = Math.random) {
  const ceiling = Math.min(cap, base * 2 ** Math.max(0, attempt))
  return Math.round(ceiling / 2 + random() * ceiling / 2)
}

export function startBackoffPoll(tick: () => unknown, base: number, cap: number, timers: Pick<Window, 'setTimeout' | 'clearTimeout'> = window) {
  let attempt = 0
  let timer: number | undefined
  const next = () => {
    timer = timers.setTimeout(() => {
      void tick()
      attempt++
      next()
    }, backoffDelay(attempt, base, cap))
  }
  next()
  return () => timers.clearTimeout(timer)
}
