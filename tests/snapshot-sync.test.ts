import { snapshotView } from './fixtures/snapshot-view.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { applySyncDelta, syncedRecently } from '../ui/snapshot-sync.ts'

const event = (id: string, thread: string, at: number, text = id): any => ({ id, thread, at, kind: 'text', body: { text } })

test('a sync delta replaces, appends and removes events and upserts rows by id', () => {
  const snapshot = snapshotView({
    rev: 7, syncSeq: 10, agents: [{ id: 'ada' }],
    events: [event('a1', 'a', 1), event('a2', 'a', 2), event('b1', 'b', 5)],
    tasks: [{ id: 't1', state: 'running' }],
    conversationWork: [{ id: 't1', state: 'running' }],
  })
  const next = applySyncDelta(snapshot, {
    seq: 14,
    events: [event('a2', 'a', 2, 'edited'), event('a3', 'a', 3), event('old', 'b', 1), event('c1', 'c', 9)],
    removedEvents: ['b1'],
    tasks: [{ id: 't1', state: 'completed' }, { id: 't2', state: 'queued' }],
    conversationWork: [{ id: 't1', state: 'completed' }],
  } as any)
  assert.deepEqual(next.events.map((e: { id: string }) => e.id), ['a1', 'a2', 'a3', 'c1'])
  assert.equal(next.events[1].body.text, 'edited')
  assert.deepEqual(next.tasks, [{ id: 't1', state: 'completed' }, { id: 't2', state: 'queued' }])
  assert.deepEqual(next.conversationWork, [{ id: 't1', state: 'completed' }])
  assert.equal(next.syncSeq, 14)
  assert.equal(next.rev, 7)
  assert.equal(next.agents, snapshot.agents)
  assert.deepEqual(snapshot.events.map(e => e.id), ['a1', 'a2', 'b1'])
})

test('an empty delta keeps every section and only advances the cursor', () => {
  const snapshot = snapshotView({ syncSeq: 3, events: [event('a1', 'a', 1)], tasks: [{ id: 't' }] })
  const next = applySyncDelta(snapshot, { seq: 3 })
  assert.deepEqual(next.events, snapshot.events)
  assert.equal(next.tasks, snapshot.tasks)
  assert.equal(syncedRecently(1_000, 10_999), true)
  assert.equal(syncedRecently(1_000, 11_000), false)
})
