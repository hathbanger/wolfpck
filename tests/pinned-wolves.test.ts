import { snapshotView } from './fixtures/snapshot-view.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { pinnedWolfChats, readWolfPins, saveWolfPins, toggleWolfPin } from '../ui/pinned-wolves.ts'

const rivet = Object.freeze({ id: 'rivet', name: 'Rivet' })
const scout = Object.freeze({ id: 'scout', name: 'Scout' })
const widgets = {
  pack: { id: 'widgets' },
  agents: Object.freeze([rivet, scout]),
  threads: [{ id: 'room', owner: rivet.id }, { id: 'home', owner: rivet.id }],
  groups: [{ id: 'room' }],
}
const other = { pack: { id: 'other' }, agents: Object.freeze([scout]), threads: [], groups: [] }

function storage(values = new Map<string, string>()) {
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

test('pin and unpin change the dock only, using the existing personal chat', () => {
  const initial: string[] = []
  const pins = toggleWolfPin(initial, rivet.id)
  assert.deepEqual(initial, [])
  assert.deepEqual(pinnedWolfChats(snapshotView(widgets), 'widgets', pins), [{ agent: rivet, thread: 'home' }])
  assert.equal(pinnedWolfChats(snapshotView(widgets), 'widgets', pins)[0]?.agent, rivet)
  assert.deepEqual(pinnedWolfChats(snapshotView(widgets), 'widgets', toggleWolfPin(pins, rivet.id)), [])
  assert.deepEqual(widgets.agents, [rivet, scout])
  assert.deepEqual(other.agents, [scout])
})

test('saved pins restore in order without leaking to another Pack', () => {
  const values = new Map<string, string>()
  const pins = toggleWolfPin(toggleWolfPin([], scout.id), rivet.id)
  saveWolfPins('widgets', pins, storage(values))
  const afterRestart = storage(values)
  assert.deepEqual(readWolfPins('widgets', afterRestart), [scout.id, rivet.id])
  assert.deepEqual(readWolfPins('other', afterRestart), [])
  assert.deepEqual(pinnedWolfChats(snapshotView(other), 'widgets', pins), [])
  assert.deepEqual(pinnedWolfChats(snapshotView(other), 'other', readWolfPins('other', afterRestart)), [])
  assert.deepEqual(pinnedWolfChats(snapshotView(widgets), 'widgets', pins).map(pin => pin.agent.id), pins)
  saveWolfPins('widgets', toggleWolfPin(pins, scout.id), afterRestart)
  assert.deepEqual(readWolfPins('widgets', storage(values)), [rivet.id])
})

test('malformed storage and missing wolves cannot add a dock entry', () => {
  const values = new Map([['pinned-wolves:widgets', '{broken']])
  assert.deepEqual(readWolfPins('widgets', storage(values)), [])
  values.set('pinned-wolves:widgets', JSON.stringify([rivet.id, rivet.id, {}, '', 'removed']))
  const pins = readWolfPins('widgets', storage(values))
  assert.deepEqual(pins, [rivet.id, 'removed'])
  assert.deepEqual(pinnedWolfChats(snapshotView(widgets), 'widgets', pins), [{ agent: rivet, thread: 'home' }])
})
