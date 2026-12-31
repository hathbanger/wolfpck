import assert from 'node:assert/strict'
import test from 'node:test'
import { held, steadyOrder } from '../ui/routine-order.ts'

const now = 1_000_000
const chat = (id: string, title: string, next: number | null, status = 'scheduled') => ({
  id,
  kind: 'chat',
  title,
  next,
  record: { status, nextAt: next },
})
const ids = (items: Parameters<typeof steadyOrder>[0]) => steadyOrder(items, now).map((item) => item.id)

test('routines waiting for a busy agent keep their place while the server retries them', () => {
  const later = chat('later', 'Daily report', now + 60_000)
  const first = [chat('a', 'Traffic report', now + 900), later, chat('b', 'Required test', now - 200)]
  const second = [chat('a', 'Traffic report', now - 600), later, chat('b', 'Required test', now + 1200)]
  assert.deepEqual(ids(first), ['b', 'a', 'later'])
  assert.deepEqual(ids(second), ['b', 'a', 'later'])
  assert.deepEqual(
    first.map((item) => held(item.record, now)),
    [true, true, false],
  )
  assert.equal(held({ status: 'paused', nextAt: now }, now), false)
})

test('watched GitHub items do not trade places with every poll, and ended ones keep the server order', () => {
  const watch = (number: number, next: number) => ({
    id: String(number),
    kind: 'watch',
    title: `#${number} · Fix`,
    next,
    record: {},
  })
  assert.deepEqual(ids([watch(120, 5), watch(9, 1)]), ['9', '120'])
  assert.deepEqual(ids([watch(120, 1), watch(9, 5)]), ['9', '120'])
  const ended = [1916, 1700, 12].map((number) => ({ ...watch(number, 5), past: true }))
  assert.deepEqual(ids(ended), ['1916', '1700', '12'])
  assert.deepEqual(ids([chat('new', 'Z', null, 'ended'), chat('old', 'A', null, 'ended')]), ['new', 'old'])
})
