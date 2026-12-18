import assert from 'node:assert/strict'
import test from 'node:test'
import { followsAfterScroll, transcriptFollower, watchTranscriptMotion, captureReadingPosition, restoreReadingPosition } from '../ui/transcript-scroll.ts'

function fixture() {
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  let now = 0
  const motion = transcriptFollower(step => { frames.set(++id, step); return id }, frame => { frames.delete(frame) }, () => false)
  const el = { scrollTop: 300, clientHeight: 200, scrollHeight: 1000,
    scrollTo(options?: ScrollToOptions | number) {
      if (typeof options === 'object') this.scrollTop = Math.min(options.top!, this.scrollHeight - this.clientHeight)
    } }
  function tick() {
    const pending = [...frames.values()]
    frames.clear()
    now += 16
    for (const step of pending) step(now)
  }
  return { el, motion, frames, tick }
}

test('enabling Reduce Motion settles the active animation and leaves history alone', () => {
  const { el, motion, frames, tick } = fixture()
  const preference = new EventTarget()
  const change = (matches: boolean) => preference.dispatchEvent(Object.assign(new Event('change'), { matches }))
  let following = true
  const stop = watchTranscriptMotion(() => { if (following) motion.follow(el, true) }, preference as MediaQueryList)
  motion.follow(el)
  tick()
  assert.ok(el.scrollTop > 300 && el.scrollTop < 800)
  change(true)
  assert.equal(el.scrollTop, 800)
  assert.equal(frames.size, 0)
  following = false
  el.scrollTop = 300
  change(true)
  assert.equal(el.scrollTop, 300)
  stop()
})

test('reversing cancels follow; only returning to the bottom reattaches', () => {
  const { el, motion, frames, tick } = fixture()
  motion.follow(el)
  motion.stop()
  tick()
  assert.equal(el.scrollTop, 300)
  assert.equal(frames.size, 0)
  assert.equal(followsAfterScroll(el, 301, true), false)
  el.scrollTop = 790
  assert.equal(followsAfterScroll(el, 300, false), false)
  el.scrollTop = 800
  assert.equal(followsAfterScroll(el, 790, false), true)
})

test('a taller viewport clamps the scroll offset without losing the latest message', () => {
  const { el } = fixture()
  el.clientHeight = 250
  el.scrollTop = 750
  assert.equal(followsAfterScroll(el, 800, true), true)
})

test('a transcript reflow keeps the same message at its viewport offset', () => {
  const viewport = {
    scrollTop: 300,
    children: [] as { id: string; getBoundingClientRect: () => { top: number; bottom: number } }[],
    getBoundingClientRect: () => ({ top: 100 }),
  }
  let readingTop = 290
  viewport.children = [
    { id: 'older', getBoundingClientRect: () => ({ top: 20, bottom: 90 }) },
    { id: 'reading', getBoundingClientRect: () => ({ top: readingTop - viewport.scrollTop + 100, bottom: 200 }) },
  ]
  const el = viewport as unknown as HTMLElement
  const saved = captureReadingPosition(el)
  assert.deepEqual(saved, { top: 300, anchor: 'reading', offset: -10 })
  readingTop += 160
  restoreReadingPosition(el, saved)
  assert.equal(viewport.scrollTop, 460)
  assert.equal(viewport.children[1].getBoundingClientRect().top, 90)
  viewport.children.pop()
  restoreReadingPosition(el, saved)
  assert.equal(viewport.scrollTop, 300)
})

test('activity and reply growth retarget the same animation to the compact viewport end', () => {
  const { el, motion, frames, tick } = fixture()
  el.scrollTop = 800
  el.clientHeight = 175
  el.scrollHeight += 80
  motion.follow(el)
  const firstFrame = [...frames.keys()][0]
  el.scrollHeight += 40
  motion.follow(el)
  assert.deepEqual([...frames.keys()], [firstFrame])
  tick()
  assert.ok(el.scrollTop > 800 && el.scrollTop < 945)
  el.scrollHeight += 120
  motion.follow(el)
  for (let n = 0; n < 60 && frames.size; n++) {
    const previous = el.scrollTop
    tick()
    assert.ok(el.scrollTop >= previous)
    assert.equal(followsAfterScroll(el, previous, true), true)
  }
  assert.equal(el.scrollTop, 1065)
  assert.equal(frames.size, 0)
  el.scrollTop = 800
  motion.follow(el, true)
  assert.equal(el.scrollTop, 1065)
  assert.equal(frames.size, 0)
})

test('short upward movement detaches follow until returning to the fractional end', () => {
  const { el } = fixture()
  el.scrollTop = 779.5
  assert.equal(followsAfterScroll(el, 799.5, true), false)
  el.scrollHeight += 150
  assert.equal(followsAfterScroll(el, 779.5, false), false)
  el.scrollTop = 949.5
  assert.equal(followsAfterScroll(el, 779.5, false), true)
})
