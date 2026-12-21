import assert from 'node:assert/strict'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { tempDir } from './fixtures/pack.ts'

test('conversation work looks up tasks by root through an index', (t) => {
  const dir = tempDir(t, 'wp-idx-')
  const p = new Pack(dir, crypto.randomUUID(), 'Index check')
  const plan = p.rows('explain query plan select id from tasks where root=?', 'x').map((r) => r.detail).join(' ')
  assert.match(plan, /tasks_by_root/)
})
