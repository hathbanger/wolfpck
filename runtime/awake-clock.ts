export type SleepGap = { seq: number; end: number; ms: number }

export const observeEveryMs = 1000
export const sleepGapMs = 60_000

let last = performance.now()
let seq = 0
let slept = 0
const gaps: SleepGap[] = []

export function observeSleep() {
  const at = performance.now()
  const gap = at - last
  last = at
  if (gap > sleepGapMs) {
    const ms = Math.round(gap - observeEveryMs)
    slept += ms
    gaps.push({ seq: ++seq, end: Date.now(), ms })
    if (gaps.length > 256) gaps.shift()
  }
  return seq
}

export function sleepGapsAfter(after: number) {
  observeSleep()
  return gaps.filter((gap) => gap.seq > after)
}

export function awakeNow() {
  observeSleep()
  return performance.now() - slept
}

export function awakeTimeout(fire: () => void, ms: number) {
  const due = awakeNow() + ms
  let timer: ReturnType<typeof setTimeout>
  const arm = (wait: number) => {
    timer = setTimeout(() => {
      const left = due - awakeNow()
      if (left > 0) arm(left)
      else fire()
    }, wait)
  }
  arm(ms)
  return { clear: () => clearTimeout(timer) }
}

setInterval(observeSleep, observeEveryMs).unref()
