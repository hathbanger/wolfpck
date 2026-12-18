import assert from 'node:assert/strict'
import test from 'node:test'
import { liveMessageSlot } from '../ui/live-message-slot.ts'

test('a task card anchored to the owner message follows that task’s earlier replies', () => {
  const events = [
    { id: 'ask', task: 't', author: 'owner' },
    { id: 'queued', task: 't', author: 'agent' },
    { id: 'card', task: null, author: 'agent' },
    { id: 'later', task: 'other', author: 'agent' },
  ]
  const order = new Map(events.map((e, i) => [e.id, i]))
  const timeline = events.filter(e => e.id !== 'card')
  assert.equal(liveMessageSlot(timeline, 'ask', 't', 'card', order), 2)
  assert.equal(liveMessageSlot(timeline, 'ask', undefined, 'card', order), 1)
})

test('replies the task posted after the card stay below it, and owner messages are never skipped', () => {
  const events = [
    { id: 'ask', task: 't', author: 'owner' },
    { id: 'card', task: null, author: 'agent' },
    { id: 'update', task: 't', author: 'agent' },
  ]
  const order = new Map(events.map((e, i) => [e.id, i]))
  assert.equal(liveMessageSlot(events.filter(e => e.id !== 'card'), 'ask', 't', 'card', order), 1)
  const withOwner = [{ id: 'ask', task: 't', author: 'owner' }, { id: 'again', task: 't', author: 'owner' }, { id: 'reply', task: 't', author: 'agent' }]
  assert.equal(liveMessageSlot(withOwner, 'ask', 't', 'card', new Map([['ask', 0], ['again', 1], ['reply', 2], ['card', 3]])), 1)
})
