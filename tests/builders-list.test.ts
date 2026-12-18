import assert from 'node:assert/strict'
import test from 'node:test'
import { buildsPage, type BuildTone } from '../ui/agent-apps/builders-list.ts'

const rows = Array.from({ length: 25 }, (_, i) => ({
  id: i + 1,
  tone: (i < 12 ? 'held' : 'pr') as BuildTone,
  state: 'blocked', builder: i < 12 ? 'bolt' : 'tally',
  search: `${101 + i} ${i < 12 ? 'Bolt' : 'Tally'}`,
}))

test('Builders keeps order within each priority and shows at most ten matches', () => {
  const pages = [1, 2, 3].map(page => buildsPage(rows, 'all', '', '', page))
  assert.deepEqual(pages.map(page => page.rows.length), [10, 10, 5])
  assert.deepEqual(pages.flatMap(page => page.rows), [...rows.slice(12), ...rows.slice(0,12)])
  for (const count of [0, 10, 11]) {
    const first = buildsPage(rows.slice(0, count), 'all', '', '', 1)
    const last = buildsPage(rows.slice(0, count), 'all', '', '', 2)
    assert.equal(first.pages, count > 10 ? 2 : 1)
    assert.equal(first.end, Math.min(count, 10))
    assert.equal(last.page, first.pages)
    assert.equal(last.end, count)
  }
})

test('Builders combines status, exact builder identity and search before paging', () => {
  assert.deepEqual(buildsPage(rows, 'held', 'bolt', '', 2).rows.map(row => row.id), [11, 12])
  assert.equal(buildsPage(rows, 'held', 'bolt', '#111', 1).rows[0]?.id, 11)
  assert.equal(buildsPage(rows, 'pr', 'bolt', '', 2).total, 0)
  assert.equal(buildsPage(rows, 'held', 'missing', '', 2).total, 0)
})

test('deferred rows stay unfinished but do not inflate the Blocked filter', () => {
  const fixtures = [
    { id: 1, tone: 'held' },
    { id: 2, tone: 'held', preflight: 'branch' },
    { id: 3, tone: 'held', preflight: 'dependency' },
    { id: 4, tone: 'held', preflight: 'triage' },
    { id: 5, tone: 'held', preflight: 'scope', current: false },
  ].map(row => ({ ...row, tone: row.tone as BuildTone, state:'queued', builder:'bolt', search:'' }))
  assert.deepEqual(buildsPage(fixtures, 'held', '', '', 1).rows.map(row=>row.id), [1])
  assert.deepEqual(buildsPage(fixtures, 'deferred', '', '', 1).rows.map(row=>row.id), [2,3,4])
  assert.deepEqual(buildsPage(fixtures, 'unfinished', '', '', 1).rows.map(row=>row.id), [1,2,3,4])
  assert.equal(buildsPage(fixtures, 'all', '', '', 1).total, 5)
})

test('Builders clamps a stale page to the last populated page', () => {
  assert.equal(buildsPage(rows.slice(0, 10), 'all', '', '', 3).page, 1)
})

test('Unfinished retains blocked, interrupted and open-PR work but hides completed, closed and cancelled builds', () => {
  const examples = [
    { tone: 'held', state: 'blocked' }, { tone: 'neutral', state: 'interrupted' },
    { tone: 'pr', state: 'completed' }, { tone: 'completed', state: 'completed' },
    { tone: 'closed', state: 'completed' }, { tone: 'neutral', state: 'cancelled' },
  ].map((row, index) => ({ ...row, tone: row.tone as BuildTone, builder: 'bolt', search: '', index }))
  assert.deepEqual(buildsPage(examples, 'unfinished', '', '', 1).rows.map(row => row.index), [2, 0, 1])
  assert.deepEqual(buildsPage(examples, 'all', '', '', 1).rows, [examples[2], ...examples.slice(0,2), ...examples.slice(3)])
})

test('active builds and PR work move ahead of a full page of holds', () => {
  const fixtures = [
    { id: 26, tone: 'pr', state: 'completed', activity: 'queued' },
    { id: 27, tone: 'pr', state: 'completed', activity: 'working' },
    { id: 28, tone: 'running', state: 'running' },
    { id: 29, tone: 'held', state: 'queued' },
    { id: 30, tone: 'closed', state: 'completed', activity: 'working' },
  ] as const
  const builds=[...rows, ...fixtures.map(row=>({...row,builder:'bolt',search:''}))]
  assert.deepEqual(buildsPage(builds, 'all', '', '', 1).rows.slice(0,3).map(row=>row.id), [27,28,26])
  assert.deepEqual(buildsPage(builds, 'pr', 'bolt', '', 1).rows.map(row=>row.id), [27,26])
  assert.equal(buildsPage(builds, 'all', '', '', 3).rows.at(-1)?.id,30)
})
