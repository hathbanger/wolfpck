import { snapshotView } from './fixtures/snapshot-view.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { agentChatRoutes } from '../ui/agent-chat-routes.ts'

const nova = { id: 'nova', name: 'Nova' }
const data = {
  pack: { id: 'widgets', name: 'Widgets' },
  agents: [nova],
  threads: [
    { id: 'room', owner: nova.id },
    { id: 'council', owner: nova.id },
    { id: 'peer', owner: nova.id, peer: 'another-agent' },
    { id: 'slack', owner: nova.id, surface: 'slack' },
    { id: 'home', owner: nova.id },
    { id: 'alternate', owner: nova.id },
    { id: 'third', owner: nova.id },
    { id: 'unknown', owner: 'removed-agent' },
  ],
  groups: [{ id: 'room' }],
  councils: [{ id: 'council' }],
  events: [
    { thread: 'home', text: 'QW-01' },
    { thread: 'home', text: 'QW-02' },
    { thread: 'alternate', text: 'Other receipt' },
  ],
}

test('one Nova route selects the transcript with both fixture receipts', () => {
  const routes = agentChatRoutes(snapshotView(data), 'widgets')
  assert.deepEqual([...routes.personal], [['nova', 'home']])
  const selected = routes.personal.get('nova')
  assert.deepEqual(data.events.filter(event => event.thread === selected).map(event => event.text), ['QW-01', 'QW-02'])
  assert.deepEqual([...routes.conversations], ['room', 'council', 'peer', 'slack'])
  assert.equal(routes.conversations.has('alternate'), false)
  assert.equal(routes.conversations.has('third'), false)
})

test('a stale snapshot cannot offer another Pack’s agent or conversation routes', () => {
  const routes = agentChatRoutes(snapshotView(data), 'wolfpack')
  assert.equal(routes.personal.size, 0)
  assert.equal(routes.conversations.size, 0)
})
