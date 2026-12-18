import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commandCenterAccess } from '../ui/command-center-access.ts'

const paired = (role?: 'viewer' | 'member' | 'operator' | 'admin') =>
  commandCenterAccess({ state: 'connected', role }, true)

test('paired Desktop checks access before opening Command Center', () => {
  for (const role of ['viewer', 'member'] as const) {
    assert.equal(paired(role).home, false)
    assert.equal(paired(role).chief, false)
    assert.match(paired(role).feedback, /You can still use your Packs/)
  }
  assert.equal(paired().home, false)
  assert.equal(paired().chief, false)
  assert.match(paired().feedback, /couldn’t verify/)
  assert.equal(commandCenterAccess({ state: 'offline', role: 'admin' }, true).home, false)
  assert.deepEqual(paired('operator'), { home: true, chief: false, feedback: '' })
  assert.deepEqual(paired('admin'), { home: true, chief: true, feedback: '' })
  for (const state of ['embedded', 'managed', 'connected'] as const)
    assert.deepEqual(commandCenterAccess({ state }, false), { home: true, chief: true, feedback: '' })
})
