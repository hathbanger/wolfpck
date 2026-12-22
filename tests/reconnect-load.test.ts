import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { backoffDelay, startBackoffPoll } from '../ui/backoff.ts'
import { sharedReads, singleFlight } from '../ui/single-flight.ts'

const { retryDelay } = createRequire(import.meta.url)('../desktop/wolfpackd.cjs')

test('desktop reconnects retry at once, then back off exponentially with jitter up to five seconds', () => {
  assert.equal(retryDelay(1, () => 0.99), 0)
  const low = [2, 3, 4, 5, 6, 7, 8, 20].map(n => retryDelay(n, () => 0))
  const high = [2, 3, 4, 5, 6, 7, 8, 20].map(n => retryDelay(n, () => 1))
  assert.deepEqual(high, [250, 500, 1000, 2000, 4000, 5000, 5000, 5000])
  assert.deepEqual(low, high.map(n => n / 2))
})

test('maintenance polling backs off with jitter and stops cleanly', () => {
  assert.equal(backoffDelay(0, 1500, 15_000, () => 1), 1500)
  assert.equal(backoffDelay(10, 1500, 15_000, () => 1), 15_000)
  assert.equal(backoffDelay(10, 1500, 15_000, () => 0), 7500)
  const queued: { ms: number; run: () => void }[] = []
  let cleared = 0
  const timers = {
    setTimeout: ((run: () => void, ms: number) => queued.push({ ms, run })) as unknown as Window['setTimeout'],
    clearTimeout: (() => { cleared++ }) as Window['clearTimeout'],
  }
  let ticks = 0
  const stop = startBackoffPoll(() => { ticks++ }, 1500, 15_000, timers)
  const ceilings = [1500, 3000, 6000, 12000, 15000, 15000]
  for (const ceiling of ceilings) {
    const next = queued.shift()!
    assert.ok(next.ms >= ceiling / 2 && next.ms <= ceiling, `${next.ms} within ${ceiling}`)
    next.run()
  }
  assert.equal(ticks, ceilings.length)
  stop()
  assert.equal(cleared, 1)
})

test('identical in-flight snapshot reads share one request; sends are never shared', async () => {
  const calls: string[] = []
  const pending: (() => void)[] = []
  const command = singleFlight((action, args) => {
    calls.push(action + JSON.stringify(args))
    return new Promise(resolve => pending.push(() => resolve({ action, args })))
  }, sharedReads)
  const a = command('snapshot', { pack: 'p', history: 'window' })
  const b = command('snapshot', { pack: 'p', history: 'window' })
  const other = command('snapshot', { pack: 'q', history: 'window' })
  const first = command('message', { pack: 'p', key: 'k', text: 'hi' })
  const second = command('message', { pack: 'p', key: 'k', text: 'hi' })
  assert.equal(calls.length, 4)
  assert.equal(a, b)
  for (const resolve of pending.splice(0)) resolve()
  await Promise.all([a, other, first, second])
  command('snapshot', { pack: 'p', history: 'window' })
  assert.equal(calls.length, 5, 'a settled read does not answer later reads')
})

test('task activity reads do not refresh the Pack or restart when the renderer re-renders', () => {
  const thinking = readFileSync(new URL('../ui/TaskThinking.tsx', import.meta.url), 'utf8')
  assert.match(thinking, /\}, \[open, running, task\]\)/)
  const main = readFileSync(new URL('../ui/app/TasksPage.tsx', import.meta.url), 'utf8')
  assert.match(main, /<TaskThinking\s[^>]*act=\{\(op, args\) => api\.command\(op, \{ pack, \.\.\.args \}\)\}/)
})
