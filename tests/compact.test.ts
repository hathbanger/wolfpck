import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { compactPacks } from '../server/compact.ts'

test('compact reclaims free Pack pages, turns on incremental vacuum and refuses while wolfpackd holds the lock', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-compact-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'server'))
  const id = randomUUID(), dir = join(root, 'packs', id)
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'state.sqlite'))
  db.exec("pragma journal_mode=wal; create table events(id integer primary key, body text); with recursive n(x) as (select 1 union all select x+1 from n where x<2000) insert into events(body) select hex(randomblob(2000)) from n")
  db.exec('delete from events where id % 4 != 0')
  db.close()
  writeFileSync(join(root, 'server', 'wolfpackd.lock'), String(process.pid))
  assert.throws(() => compactPacks(root), /already running/)
  rmSync(join(root, 'server', 'wolfpackd.lock'))
  const [first] = compactPacks(root)
  assert.equal(first.pack, id)
  assert.ok(first.compacted && first.freePercent >= 50)
  assert.ok(first.afterBytes < first.beforeBytes / 2)
  const after = new DatabaseSync(join(dir, 'state.sqlite'))
  assert.equal(after.prepare('pragma auto_vacuum').get()!.auto_vacuum, 2)
  assert.equal(after.prepare('select count(*) n from events').get()!.n, 500)
  after.close()
  assert.ok(statSync(join(dir, 'state.sqlite')).size <= first.afterBytes)
  const [second] = compactPacks(root)
  assert.equal(second.compacted, false)
})
