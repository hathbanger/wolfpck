import assert from 'node:assert/strict'
import test from 'node:test'
import { chatStatus, currentSchedule, held, steadyOrder, watchCadence } from '../ui/routine-order.ts'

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

test('a watch keeps its place whether it sleeps, is woken, or has a check or a retry planned', () => {
  const watch = (title: string, next: number | null) => {
    const item = chat(title, title, next, next === null ? 'watching' : 'scheduled')
    return { ...item, record: { ...item.record, watchTitle: title } }
  }
  const routine = () => chat('routine', 'Daily report', now + 60_000)
  for (const next of [null, now, now + 30_000, now + 600_000])
    assert.deepEqual(ids([watch('C', now + 5_000), routine(), watch('B', next), watch('A', null)]), [
      'A',
      'B',
      'C',
      'routine',
    ])
})

test('a watch whose check is due says that its agent is busy, not what would wake it', () => {
  const watch = (nextAt: number | null, more = {}) => ({
    status: nextAt === null ? 'watching' : 'scheduled',
    name: 'Bolt',
    nextAt,
    watchWakes: [{ text: 'when #7 is merged' }],
    ...more,
  })
  const line = (r: ReturnType<typeof watch>) => [watchCadence(r, now), chatStatus(r, now)]
  assert.deepEqual(line(watch(null)), ['Wakes when #7 is merged', 'Waiting'])
  assert.deepEqual(line(watch(now + 600_000)), ['Wakes when #7 is merged', undefined])
  for (const watchStatus of ['waiting', 'blocked'])
    assert.deepEqual(line(watch(now - 500, { watchStatus })), ['Check due', 'Waiting for Bolt to be free'])
  assert.deepEqual(line(watch(null, { watchStatus: 'blocked' })), ['Wakes when #7 is merged', 'Blocked'])
})

test('the list separates local calendar days, including the midnight boundary', () => {
  const now = new Date(2026, 11, 31, 22, 10).getTime()
  const midnight = new Date(2027, 0, 1).getTime()
  const nextDay = new Date(2027, 0, 2).getTime()
  const entries = [
    { id: 'held', next: now + 1500, record: {} },
    { id: 'eve', next: midnight - 1, record: {} },
    { id: 'first', next: midnight, record: {} },
    { id: 'second', next: nextDay, record: {} },
    { id: 'paused', status: 'Paused', record: {} },
    { id: 'unavailable', status: 'Needs an agent', record: {} },
  ]
  assert.deepEqual(
    currentSchedule(entries, [], now).map(({ item, group, state }) => [item.id, group, state]),
    [
      ['unavailable', 'Needs attention', 'Needs an agent'],
      ['held', 'Right now', 'Due now'],
      ['eve', 'Today', 'Scheduled'],
      ['first', 'Tomorrow', 'Scheduled'],
      ['second', 'Later', 'Scheduled'],
      ['paused', 'Paused', 'Paused'],
    ],
  )
})

test('requests for help and active runs stay distinct from the next scheduled time', () => {
  const entries = [
    { id: 'first', next: now - 500, record: { lastRun: 'completed' } },
    { id: 'second', next: now + 60000, record: { lastRun: 'running' } },
    { id: 'third', status: 'Paused', record: {} },
    { id: 'last', status: 'Finishing', record: {} },
    { id: 'fifth', next: now + 120000, record: { lastRun: 'waiting_for_input' } },
  ]
  const runs = [
    { routine: 'fifth', state: 'running' },
    { routine: 'third', state: 'waiting_for_approval' },
    { routine: 'third', state: 'running' },
    { routine: 'second', state: 'completed' },
    { routine: 'elsewhere', state: 'running' },
  ]
  const rows = currentSchedule(entries, runs, now)
  assert.deepEqual(
    rows.map(({ item, state }) => [item.id, state]),
    [
      ['third', 'Needs approval'],
      ['fifth', 'Needs input'],
      ['first', 'Due now'],
      ['second', 'Running'],
      ['last', 'Finishing'],
    ],
  )
  assert.equal(rows[0].paused, true)
})
