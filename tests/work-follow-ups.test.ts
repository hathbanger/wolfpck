import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { operatorLanes, operatorWork } from '../ui/operator-lane.ts'
import { followUpTask, latestFollowUps } from '../ui/work-follow-ups.ts'

const owner = (id: string, task: string | null, body: Record<string, unknown> = {}) =>
  ({ id, author: 'owner', kind: 'text', task, body: { text: id, ...body } })

test('a follow-up added to open work gets the task’s status beside it, on the latest follow-up only', () => {
  const events = [
    owner('ask', 'w1'),
    { id: 'live', author: 'dibs', kind: 'live_message', task: 'w1', body: {} },
    { id: 'reply', author: 'dibs', kind: 'text', task: 'w1', body: { text: 'Working on it' } },
    owner('first-follow-up', 'w1'),
    owner('steered', null, { steeredTask: 'w1' }),
    owner('chat', null),
    owner('other-ask', 'w2'),
    owner('other-follow-up', 'w2'),
    owner('done-follow-up', 'w3'),
  ]
  const work = [
    { id: 'w1', origin: 'ask', state: 'queued' },
    { id: 'w2', origin: 'other-ask', state: 'running' },
    { id: 'w3', origin: 'done-ask', state: 'completed' },
  ]
  assert.equal(followUpTask(events[4]), 'w1')
  assert.equal(followUpTask(events[2]), undefined)
  const rows = latestFollowUps(events, work, task => task.id === 'w2')
  assert.deepEqual([...rows].map(([event, task]) => [event, task.id]), [['steered', 'w1']])
  const all = latestFollowUps(events, work, () => false)
  assert.deepEqual([...all.keys()], ['steered', 'other-follow-up'])
  assert.equal(latestFollowUps([owner('early', 'w1'), ...events.slice(0, 2)], work, () => false).size, 0)
})

test('an operator-started task’s status row folds into the operator lane', () => {
  const op = { lane: 'operator', operator: 'Claude Code' }
  const events = [
    owner('owner-ask', 'w0'),
    owner('op-ask', 'w1', op),
    { id: 'op-live', kind: 'live_message', body: {} },
    { id: 'op-receipt', author: 'dibs', kind: 'text', body: { text: 'Started.', ...op } },
    { id: 'owner-live', kind: 'live_message', body: {} },
  ]
  const byId = new Map(events.map(event => [event.id, event]))
  const lanes = operatorWork([{ id: 'w0', origin: 'owner-ask' }, { id: 'w1', origin: 'op-ask' }], byId)
  assert.deepEqual([...lanes], [['w1', 'Claude Code']])
  const runs = operatorLanes(events, new Map([['op-live', lanes.get('w1')!]]))
  assert.deepEqual(runs.get('op-live'), { head: 'op-ask', label: 'Claude Code', ids: ['op-ask', 'op-live', 'op-receipt'] })
  assert.equal(runs.get('owner-live'), undefined)
  assert.equal(runs.get('owner-ask'), undefined)

  const read = (file: string) => readFileSync(new URL('../ui/app/' + file, import.meta.url), 'utf8')
  assert.match(read('operatorLanes.tsx'), /const dockedTask = \(task: Row\) =>\s*[^\n]*&& !operatorTasks\.has\(task\.id\)/)
  assert.match(read('chatStatus.tsx'), /const replies = \[\.\.\.conversationTurns\.values\(\)\]\.filter\(\s*\(turn\) => !operatorLaneLabel\(/)
  assert.match(read('entryFrame.tsx'), /\{followUp && \(\s*<div className="work-status chat-reply-progress task-follow-up">\s*<ActivityPhrase activity=\{followUp\.state\} \/>/)
})
