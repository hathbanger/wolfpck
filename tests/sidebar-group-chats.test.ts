import { snapshotView } from './fixtures/snapshot-view.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { groupChatIdentity, sidebarGroupChats } from '../ui/sidebar-group-chats.ts'

const agents = [{ id: 'a', name: 'Summit' }, { id: 'b', name: 'Bastion' }]
const named = { id: 'room-1', title: '  Release prep  ', members: '["b","a"]' }
const unnamed = { id: 'room-2', members: '["a","b"]' }
const snapshot = { pack: { id: 'pack-a' }, groups: [named, unnamed, { ...named, id: 'sitting' }], councils: [{ id: 'sitting' }] }

test('room title and member names are shared by the directory and header', () => {
  assert.deepEqual(groupChatIdentity(named, agents), {
    title: 'Release prep', names: 'Bastion, Summit', members: [agents[1], agents[0]],
  })
  assert.equal(groupChatIdentity(unnamed, agents).title, 'Summit, Bastion')
  assert.equal(groupChatIdentity({ members: 'invalid' }, agents).title, 'Group chat')
})

test('only the current Pack’s non-Council rooms are listed, using the existing room IDs', () => {
  assert.deepEqual(sidebarGroupChats(snapshotView(snapshot), 'pack-a', agents, 'room-2').map(({ id, active }) => [id, active]), [
    ['room-1', false], ['room-2', true],
  ])
  assert.deepEqual(sidebarGroupChats(snapshotView(snapshot), 'pack-b', agents, 'room-2'), [])
  assert.deepEqual(sidebarGroupChats(snapshotView({ pack: { id: 'pack-b' }, groups: [] }), 'pack-b', agents), [])
})
