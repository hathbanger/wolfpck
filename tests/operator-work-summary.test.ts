import assert from 'node:assert/strict'
import test from 'node:test'
import { operatorLanes, operatorLaneSummary, operatorUpdate, operatorWork } from '../ui/operator-lane.ts'

const slot = (id: string, kind: string, body: Record<string, unknown> = {}, task?: string) => ({ id, kind, body, task })
const op = (id: string, operator: string, task?: string) => slot(id, 'text', { lane: 'operator', operator }, task)

test('adjacent mixed operational rows fold once, with exact rows and distinct work states', () => {
  const rows = [op('a', 'Andrew', 'work'), slot('progress', 'live_message'), op('b', 'Build desk'),
    slot('failure', 'error', { conversationTurn: 'b' }), slot('routine', 'orchestration_receipt', { anchorEvent: 'a' }),
    slot('merge', 'orchestration_receipt', { sourceEvent: 'a' }),
    slot('human', 'text', { text: 'Queued “Old text”. I’ll post the result here.' }, 'work'),
    op('c', 'Andrew'), slot('question', 'card', { ownerQuestion: true }, 'work'),
    slot('human-failure', 'error', { conversationTurn: 'human' }, 'work'),
    slot('human-receipt', 'orchestration_receipt', { anchorEvent: 'human' }),
    slot('unknown-receipt', 'orchestration_receipt', { label: 'Routine created' }),
    slot('approval', 'approval', { lane: 'operator' }, 'work')]
  const events = new Map(rows.map(row => [row.id, row]))
  const work = new Map([['work', { id: 'work', origin: 'a', state: 'queued' }]])
  const labels = operatorWork(work.values(), events)
  const turns = new Map([['b', { state: 'failed' }]])
  const updates = new Map(rows.flatMap(row => {
    const update = operatorUpdate(row, { events, labels, work, turns, source: row.id === 'progress' ? 'task/work' : undefined })
    return update ? [[row.id, update] as const] : []
  }))
  const runs = operatorLanes(rows, undefined, updates)
  const run = runs.get('a')!
  assert.deepEqual(run.ids, ['a', 'progress', 'b', 'failure', 'routine', 'merge'])
  assert.equal(operatorLaneSummary(run), 'Work updates · 6 updates · 1 queued · 1 failed')
  assert.equal(runs.get('failure'), run)
  assert.equal(updates.get('failure')?.label, 'Build desk')
  assert.equal(updates.get('merge')?.label, 'Andrew')
  assert.equal(operatorLaneSummary(runs.get('c')!), 'Work updates · 1 update')
  for (const id of ['human', 'question', 'human-failure', 'human-receipt', 'unknown-receipt', 'approval'])
    assert.equal(runs.has(id), false, id)

  // Group and other non-owner-chat transcripts still use their original label folds.
  const unchanged = operatorLanes(rows, new Map([['progress', 'Andrew']]))
  assert.equal(operatorLaneSummary(unchanged.get('a')!), 'Andrew · 2 updates')
  assert.equal(operatorLaneSummary(unchanged.get('b')!), 'Build desk · 1 update')
  assert.equal(unchanged.has('failure'), false)
})
