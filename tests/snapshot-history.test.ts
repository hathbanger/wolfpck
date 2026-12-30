import { snapshotView } from './fixtures/snapshot-view.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { addHistoryPage, mergeSnapshotHistory, olderHistoryCursor, retainSnapshotHistory, type PackHistory } from '../ui/snapshot-history.ts'
import type { Row } from '../ui/cards.tsx'

const event = (n: number, extra: Row = {}): any => ({ id: 'e' + n, thread: 'a', kind: 'text', task: null, body: { text: 'Message ' + n }, ...extra })
const snapshot = (events: Row[], cursor?: string, extra: Row = {}) =>
  snapshotView({ pack: { id: 'pack' }, events, tasks: [], roots: [], liveMessages: [], eventHistory: cursor ? { a: cursor } : {}, ...extra })
const ids = (rows: Row[]) => rows.filter(row => row.thread === 'a').map(row => row.id)

test('an older page lands before the window, and the next cursor comes from the page', () => {
  const history: PackHistory = new Map()
  const current = snapshot([event(5), event(6)], 'e5')
  assert.equal(olderHistoryCursor(current, history, 'a'), 'e5')
  const page: any = { thread: 'a', events: [event(3), event(4, { task: 't' })], tasks: [{ id: 't', root: 'r', state: 'completed' }], roots: [{ id: 'r' }], conversationWork: [{ id: 't', origin: 'e3', thread: 'a' }], liveMessages: [], historyBefore: 'e3' }
  assert.equal(addHistoryPage(history, 'e5', page), true)
  const merged = mergeSnapshotHistory(current, history)
  assert.deepEqual(ids(merged.events), ['e3', 'e4', 'e5', 'e6'])
  assert.deepEqual(merged.tasks.map((task: Row) => task.id), ['t'])
  assert.deepEqual(merged.roots.map((root: Row) => root.id), ['r'])
  assert.deepEqual(merged.conversationWork.map((work: Row) => work.id), ['t'])
  assert.equal(olderHistoryCursor(merged, history, 'a'), 'e3')
  assert.equal(addHistoryPage(history, 'e5', page), false)
  addHistoryPage(history, 'e3', { thread: 'a', events: [event(1), event(2)], historyBefore: null } as any)
  assert.equal(olderHistoryCursor(current, history, 'a'), undefined)
  assert.deepEqual(ids(mergeSnapshotHistory(current, history).events), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'])
})

test('events that slide out of the window stay in the transcript, with fresher copies and hidden state from the snapshot', () => {
  const history: PackHistory = new Map()
  const first = snapshot([event(1), event(2), event(3)], 'e1', { liveMessages: [{ id: 'e2', revision: 1 }] })
  const second = snapshot([event(3, { body: { text: 'Edited' } }), event(4)], 'e3', { hiddenEvents: ['e2'] })
  retainSnapshotHistory(history, first, second)
  const merged = mergeSnapshotHistory(second, history)
  assert.deepEqual(ids(merged.events), ['e1', 'e2', 'e3', 'e4'])
  assert.equal(merged.events[1].hidden, 1)
  assert.equal(merged.events[2].body.text, 'Edited')
  assert.deepEqual(merged.liveMessages, [{ id: 'e2', revision: 1 }])
  assert.equal(olderHistoryCursor(second, history, 'a'), 'e1')
})

test('old events the shell still needs stay out of the transcript until their page loads', () => {
  const history: PackHistory = new Map()
  const current = snapshot([event(1, { kind: 'card' }), event(8), event(9)], 'e8')
  const merged = mergeSnapshotHistory(current, history)
  assert.deepEqual([...merged.pinnedEvents!], ['e1'])
  addHistoryPage(history, 'e8', { thread: 'a', events: [event(1, { kind: 'card' }), event(2)], historyBefore: null } as any)
  const paged = mergeSnapshotHistory(current, history)
  assert.deepEqual([...paged.pinnedEvents!], [])
  assert.deepEqual(ids(paged.events), ['e1', 'e2', 'e8', 'e9'])
})

test('a conversation that leaves the snapshot drops its history, and a short conversation passes through unchanged', () => {
  const history: PackHistory = new Map()
  addHistoryPage(history, 'e5', { thread: 'a', events: [event(4)], historyBefore: null } as any)
  const other = snapshotView({ pack: { id: 'pack' }, events: [{ id: 'x', thread: 'b' }], tasks: [], eventHistory: {} })
  assert.equal(mergeSnapshotHistory(other, history), other)
  assert.equal(history.size, 0)
})
