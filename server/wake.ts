export function checkForWake(resume: () => void, now = Date.now) {
  let lastTick = now()
  return () => {
    const tick = now()
    const gap = tick - lastTick
    lastTick = tick
    if (gap > 30_000) resume()
  }
}
