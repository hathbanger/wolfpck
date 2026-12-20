import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'

test('context_expired matches the expired_context view for documents and kit epochs', t => {
  const dir = mkdtempSync(join(tmpdir(), 'context-expired-'))
  const p = new Pack(dir, randomUUID(), 'Fixture')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Ada', 'fixture', 'F', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  p.run("insert into source_context values('doc-gone','missing','v1','guide.md')")
  p.run("insert into kit_epoch values(?,'kit',2)", member)
  p.run("insert into kit_exposure values('kit-old',?,'kit',1)", member)
  p.run("insert into kit_exposure values('kit-current',?,'kit',2)", member)
  for (const context of ['doc-gone', 'kit-old', 'kit-current', 'never-seen', null]) {
    const viaView = p.rows('select 1 from expired_context where context=?', context).length ? 1 : 0
    assert.equal(p.one('select context_expired(?) expired', context).expired, viaView, String(context))
  }
  assert.deepEqual(['doc-gone', 'kit-old', 'kit-current'].map(c => p.one('select context_expired(?) e', c).e), [1, 1, 0])
})
