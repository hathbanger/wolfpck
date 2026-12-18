type Viewport = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight' | 'scrollTo'>

const reducedMotionQuery = '(prefers-reduced-motion: reduce)'

export function atTranscriptEnd(el: Viewport) {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 1
}

export function transcriptFollower(
  schedule = (step: FrameRequestCallback) => requestAnimationFrame(step),
  cancel = (frame: number) => cancelAnimationFrame(frame),
  reduceMotion = () => matchMedia(reducedMotionQuery).matches,
) {
  let frame: number | undefined
  let last: number | undefined
  function stop() {
    if (frame !== undefined) cancel(frame)
    frame = last = undefined
  }
  function follow(el: Viewport, reduced = reduceMotion()) {
    if (reduced) {
      stop()
      el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
      return
    }
    if (frame !== undefined || atTranscriptEnd(el)) return
    function step(now: number) {
      // Growth changes the live destination, not the animation clock.
      const remaining = el.scrollHeight - el.clientHeight - el.scrollTop
      const elapsed = Math.min(now - (last ?? now - 16), 32)
      last = now
      const distance = Math.min(remaining, Math.max(1, remaining * (1 - Math.exp(-elapsed / 75))))
      if (remaining > 1) el.scrollTo({ top: el.scrollTop + distance, behavior: 'instant' })
      if (atTranscriptEnd(el)) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
        frame = last = undefined
      } else frame = schedule(step)
    }
    frame = schedule(step)
  }
  return { follow, stop }
}

// A scrollport can keep the same size while a row grows. Observe its children
// as well, without wrapping them or changing reading-position anchors.
export function watchTranscriptGeometry(el: HTMLElement, changed: () => void) {
  const resize = new ResizeObserver(changed)
  const rows = new Set<Element>()
  function syncRows() {
    const current = new Set(el.children)
    for (const row of rows) if (!current.has(row)) {
      resize.unobserve(row)
      rows.delete(row)
    }
    for (const row of current) if (!rows.has(row)) {
      resize.observe(row, { box: 'border-box' })
      rows.add(row)
    }
  }
  const children = new MutationObserver(() => { syncRows(); changed() })
  children.observe(el, { childList: true })
  resize.observe(el)
  syncRows()
  return () => { children.disconnect(); resize.disconnect() }
}

export function followsAfterScroll(el: Viewport, previous: number, following: boolean) {
  if (el.scrollTop === previous) return following
  // A growing viewport can clamp scrollTop backwards while still at the end.
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 1 || (following && el.scrollTop > previous)
}

export type ReadingPosition = { top: number; anchor?: string; offset: number }
type ReadingViewport = Pick<HTMLElement, 'scrollTop' | 'children' | 'getBoundingClientRect'>

export function captureReadingPosition(el: ReadingViewport): ReadingPosition {
  const y = el.getBoundingClientRect().top
  const row = Array.from(el.children).find(node => node.id && node.getBoundingClientRect().bottom > y)
  return { top: el.scrollTop, anchor: row?.id, offset: row ? row.getBoundingClientRect().top - y : 0 }
}

export function restoreReadingPosition(el: ReadingViewport, saved: ReadingPosition) {
  const row = saved.anchor && Array.from(el.children).find(node => node.id === saved.anchor)
  el.scrollTop = row
    ? el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset
    : saved.top
}

// Turning on Reduce Motion also ends a transition already in progress.
export function watchTranscriptMotion(
  settle: () => void,
  preference = matchMedia(reducedMotionQuery),
) {
  function changed(event: MediaQueryListEvent) {
    if (event.matches) settle()
  }
  preference.addEventListener('change', changed)
  return () => preference.removeEventListener('change', changed)
}
