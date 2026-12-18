import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addSidebarDen,
  moveWolfToDen,
  readSidebarDen,
  saveSidebarDen,
  sidebarWolfGroups,
  toggleSidebarDen,
} from '../ui/sidebar-den.ts'

const rivet = { id: 'rivet', thread: 'existing-chat' }
const scout = { id: 'scout', thread: 'scout-chat' }
const ash = { id: 'ash', thread: 'ash-chat' }
const wolves = [scout, rivet, ash]
const idOf = (wolf: (typeof wolves)[number]) => wolf.id

function storage(values = new Map<string, string>()) {
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

test('moves between named Dens and outside place the same wolf exactly once', () => {
  const initial = readSidebarDen('a', storage())
  const added = addSidebarDen(initial, '  Night watch  ')
  const second = added.dens[1]!
  assert.equal(second.name, 'Night watch')
  assert.equal(addSidebarDen(added, '   '), added)
  const moved = moveWolfToDen(added, rivet.id, second.id)
  const grouped = sidebarWolfGroups(wolves, moved, idOf)
  assert.deepEqual(grouped.get('den'), [scout, ash])
  assert.deepEqual(grouped.get(null), [])
  assert.deepEqual(grouped.get(second.id), [rivet])
  assert.equal(grouped.get(second.id)?.[0], rivet)
  const taken = moveWolfToDen(moved, rivet.id, null)
  const firstClosed = toggleSidebarDen(taken, 'den')
  assert.deepEqual(firstClosed.dens.map((den) => den.collapsed), [true, false])
  const bothClosed = toggleSidebarDen(firstClosed, second.id)
  assert.deepEqual(bothClosed.dens.map((den) => den.collapsed), [true, true])
  const outside = sidebarWolfGroups(wolves, bothClosed, idOf)
  assert.deepEqual(outside.get(null), [rivet])
  assert.deepEqual(outside.get('den'), [scout, ash])
  assert.deepEqual(outside.get(second.id), [])
  const returned = moveWolfToDen(bothClosed, rivet.id, 'den')
  assert.deepEqual(sidebarWolfGroups(wolves, returned, idOf).get('den'), wolves)
})

test('migrates the old Den and reloads independent Pack layouts', () => {
  const values = new Map([['sidebar-den:a', JSON.stringify({ collapsed: true, outside: [rivet.id, 'retired'] })]])
  const before = readSidebarDen('a', storage(values))
  assert.deepEqual(before.dens, [{ id: 'den', name: 'Den', collapsed: true }])
  assert.deepEqual(sidebarWolfGroups(wolves, before, idOf).get('den'), [scout, ash])
  assert.deepEqual(sidebarWolfGroups(wolves, before, idOf).get(null), [rivet])
  const added = addSidebarDen(before, 'Night watch')
  const arranged = moveWolfToDen(added, ash.id, added.dens[1]!.id)
  saveSidebarDen('a', arranged, storage(values))
  const other = moveWolfToDen(readSidebarDen('b', storage(values)), scout.id, null)
  saveSidebarDen('b', other, storage(values))
  assert.deepEqual(readSidebarDen('b', storage(values)), other)
  assert.deepEqual(readSidebarDen('a', storage(values)), arranged)
})

test('invalid preferences and missing destinations do not hide wolves', () => {
  const invalid = storage(new Map([['sidebar-den:a', '{broken']]))
  const defaults = readSidebarDen('a', invalid)
  assert.equal(defaults.dens[0]?.collapsed, false)
  assert.deepEqual(sidebarWolfGroups(wolves, defaults, idOf).get('den'), wolves)
  invalid.setItem('sidebar-den:a', JSON.stringify({ ...defaults, placements: { rivet: 'missing' } }))
  const recovered = readSidebarDen('a', invalid)
  assert.deepEqual(sidebarWolfGroups(wolves, recovered, idOf).get('den'), wolves)
  assert.equal(moveWolfToDen(recovered, rivet.id, 'missing'), recovered)
})
