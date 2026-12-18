import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import type { PackChange } from '../ui/api'

const source = readFileSync(new URL('../ui/visible-interval.ts', import.meta.url), 'utf8')
  .replace(/^import .* from '\.\/api'\n/, '')
  .replace(/^export /gm, '')
const renderer = stripTypeScriptTypes(source) + '\nstartVisibleInterval'

test('a native restore reads once and later focus, Pack data, and reconnect still refresh', () => {
  let now = 0
  let nextTimer = 0
  let focused = false
  let push: ((change: PackChange) => void) | undefined
  const deferred = new Map<number, () => void>()
  const window = Object.assign(new EventTarget(), {
    setInterval: () => ++nextTimer,
    clearInterval: () => {},
    setTimeout(callback: () => void) {
      deferred.set(++nextTimer, callback)
      return nextTimer
    },
    clearTimeout(id: number) { deferred.delete(id) },
  })
  const document = Object.assign(new EventTarget(), { hidden: true, hasFocus: () => focused })
  const start = runInNewContext(renderer, {
    document, window, performance: { now: () => now },
    api: {
      onChanged(callback: (change: PackChange) => void) {
        push = callback
        return () => { push = undefined }
      },
    },
  }) as typeof import('../ui/visible-interval').startVisibleInterval
  let snapshots = 0
  let rail = 0
  const options = { refreshOnWake: true }
  const stopSnapshots = start(() => { snapshots++ }, 10_000, options)
  const stopRail = start(() => { rail++ }, 10_000, { ...options, allPacks: true })
  const visible = (shown: boolean) => {
    document.hidden = !shown
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const focus = () => {
    focused = true
    window.dispatchEvent(new Event('focus'))
  }
  const flushDeferred = () => {
    for (const [id, callback] of [...deferred]) {
      deferred.delete(id)
      callback()
    }
  }

  focus()
  push?.({ data: 'pack' })
  assert.deepEqual([snapshots, rail, deferred.size], [0, 0, 0])
  focused = false
  visible(true)
  assert.deepEqual([snapshots, rail, deferred.size], [0, 0, 2], 'unfocused visibility waits for confirmation')
  now += 22
  focus()
  focus()
  assert.deepEqual([snapshots, rail, deferred.size], [1, 1, 0], 'focus refreshes immediately and consumes the queued wake')

  push?.({ data: 'pack' })
  push?.({ data: 'pack' })
  assert.equal(deferred.size, 1)
  flushDeferred()
  assert.deepEqual([snapshots, rail], [1, 2], 'committed Pack data refreshes independently')
  push?.({ resync: true })
  assert.equal(deferred.size, 1, 'reconnection still queues a rail read')

  now += 20
  window.dispatchEvent(new Event('blur'))
  focus()
  assert.deepEqual([snapshots, rail], [2, 3], 'a genuine blur and refocus refreshes immediately')
  assert.equal(deferred.size, 0, 'the wake covers the queued rail read')

  focused = false
  visible(false)
  now += 15
  visible(true)
  visible(false)
  flushDeferred()
  assert.deepEqual([snapshots, rail], [2, 3], 'a momentary unfocused reveal never refreshes')
  focus()
  assert.deepEqual([snapshots, rail], [2, 3], 'focus before visibility does not consume the next wake')
  visible(true)
  focus()
  assert.deepEqual([snapshots, rail], [3, 4], 'a later restore uses a fresh wake')

  focused = false
  visible(false)
  visible(true)
  now += 50
  flushDeferred()
  assert.deepEqual([snapshots, rail], [4, 5], 'an unfocused window that stays visible still refreshes')

  visible(false)
  visible(true)
  stopSnapshots()
  stopRail()
  assert.equal(push, undefined)
  flushDeferred()
  focus()
  assert.deepEqual([snapshots, rail], [4, 5])
})

test('a visible async refresh keeps one follow-up per burst and discards old view work', async () => {
  let push: ((change: PackChange) => void) | undefined
  const window = Object.assign(new EventTarget(), {
    setInterval: () => 1,
    clearInterval: () => {},
  })
  const document = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true })
  const start = runInNewContext(renderer.replace(/startVisibleInterval$/, 'startVisibleRefresh'), {
    document, window, performance: { now: () => 0 },
    api: {
      onChanged(callback: (change: PackChange) => void) {
        push = callback
        return () => { push = undefined }
      },
    },
  }) as typeof import('../ui/visible-interval').startVisibleRefresh
  const pending: Array<() => void> = []
  const applied: number[] = []
  let reads = 0
  const stop = start(async (isCurrent) => {
    const read = ++reads
    await new Promise<void>(resolve => { pending.push(resolve) })
    if (isCurrent()) applied.push(read)
  }, 2500, { pack: 'pack', refreshOnWake: true })

  const settle = async () => {
    pending.shift()!()
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  assert.equal(reads, 1)
  push?.({ data: 'other' })
  await settle()
  assert.equal(reads, 1)

  push?.({ data: 'pack' })
  push?.({ data: 'pack' })
  push?.({ data: 'pack' })
  assert.equal(reads, 2, 'updates cannot overlap an open request')
  await settle()
  assert.equal(reads, 3, 'queued updates share one follow-up')

  push?.({ data: 'pack' })
  await settle()
  assert.equal(reads, 4, 'an update during the follow-up is still observed')

  push?.({ data: 'pack' })
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(reads, 4)
  assert.deepEqual(applied, [1, 2, 3], 'a hidden view does not apply the late result or start another read')

  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  assert.equal(reads, 5, 'restore performs one visible refresh')
  push?.({ data: 'pack' })
  stop()
  await settle()
  assert.equal(push, undefined)
  assert.equal(reads, 5)
  assert.deepEqual(applied, [1, 2, 3], 'closing the view discards queued and late work')
})

test('a change can start the first debounced read without leaving its timer', async () => {
  let push: ((change: PackChange) => void) | undefined
  let initial: (() => void) | undefined
  const window = Object.assign(new EventTarget(), {
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout(callback: () => void) { initial = callback; return 2 },
    clearTimeout() { initial = undefined },
  })
  const document = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true })
  const start = runInNewContext(renderer.replace(/startVisibleInterval$/, 'startVisibleRefresh'), {
    document, window, performance: { now: () => 0 },
    api: {
      onChanged(callback: (change: PackChange) => void) {
        push = callback
        return () => { push = undefined }
      },
    },
  }) as typeof import('../ui/visible-interval').startVisibleRefresh

  let reads = 0
  const pending: Array<() => void> = []
  const stop = start(async () => {
    reads++
    await new Promise<void>(resolve => { pending.push(resolve) })
  }, 2500, { pack: 'pack', refreshOnWake: true, initialDelay: 180 })

  assert.equal(typeof initial, 'function')
  push?.({ data: 'pack' })
  assert.equal(reads, 1)
  assert.equal(initial, undefined, 'the Pack push consumes the pending first read')
  push?.({ data: 'pack' })
  push?.({ data: 'pack' })
  pending.shift()!()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(reads, 2)
  stop()
  pending.shift()!()
})
