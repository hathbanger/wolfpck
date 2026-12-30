import assert from 'node:assert/strict'
import test from 'node:test'
import { followsAfterScroll, transcriptFollower, watchTranscriptMotion, captureReadingPosition, restoreReadingPosition } from '../ui/transcript-scroll.ts'

function fixture(round = false) {
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  let now = 0
  const motion = transcriptFollower(step => { frames.set(++id, step); return id }, frame => { frames.delete(frame) }, () => false)
  const el = { scrollTop: 300, clientHeight: 200, scrollHeight: 1000,
    scrollTo(options?: ScrollToOptions | number) {
      if (typeof options === 'object') {
        const top = round ? Math.round(options.top!) : options.top!
        this.scrollTop = Math.min(top, this.scrollHeight - this.clientHeight)
      }
    } }
  function tick(ms = 16) {
    const pending = [...frames.values()]
    frames.clear()
    now += ms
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

test('a large reply eases in, and new growth does not launch a new scroll impulse', () => {
  const { el, motion, frames, tick } = fixture(true)
  el.scrollTop = 800
  el.scrollHeight += 500
  motion.follow(el)
  tick()
  const firstStep = el.scrollTop - 800
  assert.ok(firstStep > 0 && firstStep <= 30, `first frame moved ${firstStep}px`)
  let movement = firstStep
  for (let frame = 0; frame < 5; frame++) {
    const before = el.scrollTop
    el.scrollHeight += 40
    motion.follow(el)
    tick()
    const step = el.scrollTop - before
    assert.ok(step > 0 && Math.abs(step - movement) <= 30, `movement changed from ${movement}px to ${step}px`)
    movement = step
  }
  for (let frame = 0; frame < 100 && frames.size; frame++) {
    const before = el.scrollTop
    tick(8)
    assert.ok(el.scrollTop >= before)
  }
  assert.equal(el.scrollTop, el.scrollHeight - el.clientHeight)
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
