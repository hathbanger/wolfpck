import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'

test('a Pack database uses WAL with bounded journal, NORMAL sync, memory temp storage and mmap', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-pragmas-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pack = new Pack(join(dir, 'packs'), randomUUID(), 'North')
  assert.equal(pack.one('pragma journal_mode').journal_mode, 'wal')
  assert.equal(pack.one('pragma journal_size_limit').journal_size_limit, 16777216)
  assert.equal(pack.one('pragma synchronous').synchronous, 1)
  assert.equal(pack.one('pragma temp_store').temp_store, 2)
  assert.equal(pack.one('pragma mmap_size').mmap_size, 268435456)
  assert.equal(pack.one('pragma foreign_keys').foreign_keys, 1)
  pack.run("insert into agents(id,name) values(?,'Ada')", randomUUID())
  pack.maintain()
  assert.equal(pack.one('pragma wal_checkpoint(PASSIVE)').busy, 0)
})

test('maintenance returns free pages to the disk once a Pack uses incremental vacuum', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-reclaim-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fill = (pack: Pack) => {
    pack.db.exec(`create table filler(x blob); with recursive n(i) as (select 1 union all select i+1 from n where i<3000)
      insert into filler select randomblob(4000) from n; delete from filler`)
    return pack.one('pragma freelist_count').freelist_count
  }
  const legacy = new Pack(join(dir, 'packs'), randomUUID(), 'Legacy')
  const legacyFree = fill(legacy)
  legacy.maintain()
  assert.ok(legacy.one('pragma freelist_count').freelist_count > legacyFree - 64, 'a Pack that was never compacted is left alone')
  const pack = new Pack(join(dir, 'packs'), randomUUID(), 'North')
  pack.db.exec('pragma auto_vacuum=incremental; vacuum')
  const free = fill(pack)
  assert.ok(free > 2048)
  const pages = pack.one('pragma page_count').page_count
  pack.maintain()
  assert.ok(pack.one('pragma freelist_count').freelist_count < free - 2048)
  assert.ok(pack.one('pragma page_count').page_count < pages - 2048)
})
