import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'

test('conversation work looks up tasks by root through an index', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-idx-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const p = new Pack(dir, crypto.randomUUID(), 'Index check')
  const plan = p.rows('explain query plan select id from tasks where root=?', 'x').map((r) => r.detail).join(' ')
  assert.match(plan, /tasks_by_root/)
})
