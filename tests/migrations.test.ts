import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { applyLegacySchema } from '../runtime/legacy-schema.ts'
import { applyMigrations, migrationOrder, migrations, type Migration } from '../runtime/migrations.ts'
import { Pack } from '../runtime/store.ts'

function fixture(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-migrations-'))
  const id = randomUUID()
  const open = () => new Pack(dir, id, 'Migrations')
  let p = open()
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  return { get p() { return p }, reopen() { p.db.close(); p = open(); return p } }
}

test('the numbered ladder is frozen: a new schema change is a named migration', (t) => {
  const { p } = fixture(t)
  assert.equal(p.one('pragma user_version').user_version, 98,
    'Do not add version 99 to store.ts. Add an entry to runtime/migrations.ts instead.')
  const names = Object.keys(migrations)
  assert.deepEqual(names, [...names].sort(), 'keep runtime/migrations.ts in alphabetical order')
  assert.deepEqual(migrationOrder(migrations).sort(), names)
})

test('a table added to the numbered ladder fails here, because Packs already at 98 would never get it', () => {
  const p = Object.assign(Object.create(Pack.prototype), { db: new DatabaseSync(':memory:') }) as Pack
  p.db.function('issue_builds_conflict', () => 0)
  p.db.function('expired_task', () => 0)
  p.db.function('context_expired', () => 0)
  applyLegacySchema(p)
  const shape = p
    .rows("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name")
    .map(({ name }) => name + '(' + p.rows('select name from pragma_table_info(?) order by name', name).map((c) => c.name).join() + ')')
  p.db.close()
  assert.equal(createHash('sha256').update(shape.join('\n')).digest('hex').slice(0, 16), 'c04f7b1fc9e12864',
    'The tables made by legacy-schema.ts changed. Add an entry to runtime/migrations.ts instead, so existing Packs get it too.')
})

test('memory source context is installed on a new Pack and upgrades the previous view once', (t) => {
  const f = fixture(t)
  const migration = 'memory-source-context'
  const record = (p: Pack) => p.rows('select * from schema_migrations where name=?', migration)
  const installed = record(f.p)
  assert.equal(installed.length, 1)
  // Recreate main's pre-migration view and ledger, leaving the other named migrations intact.
  f.p.db.exec(`drop view expired_context;
    create view expired_context as select s.* from source_context s left join knowledge_docs d
      on d.id=s.doc and d.active=1 and d.head=s.version and d.name=s.name where d.id is null;`)
  f.p.run('delete from schema_migrations where name=?', migration)
  const thread = f.p.agent('Ada', 'Fixture', 'A', { provider: 'ollama', model: 'fixture' })
  const member = f.p.one('select owner from threads where id=?', thread).owner
  f.p.run("insert into kit_memory values('memory-fixture',?,'shared',1)", member)
  f.p.run("insert into kit_versions values('memory-fixture',1,'Fixture','decision','Sample',?,'active','fixture',1,'created')", member)
  f.p.run("insert into source_context values('old-context','memory/memory-fixture','1','')")
  assert.equal(f.p.rows("select * from expired_context where context='old-context'").length, 1)
  const upgraded = f.reopen()
  assert.equal(upgraded.one('pragma user_version').user_version, 98)
  assert.equal(upgraded.rows("select * from expired_context where context='old-context'").length, 0)
  upgraded.run("update kit_memory set head=2 where id='memory-fixture'")
  assert.equal(upgraded.rows("select * from expired_context where context='old-context'").length, 1)
  const receipt = record(upgraded)
  assert.equal(receipt.length, 1)
  assert.deepEqual(record(f.reopen()), receipt)
})

test('a Pack from before babysitting kept notification-only watches can still start a babysitter', (t) => {
  const f = fixture(t)
  f.p.db.exec("drop table watch_passive; delete from schema_migrations where name='watch-passive'")
  const p = f.reopen()
  assert.deepEqual(p.rows('select watch from watch_passive'), [])
})

test('only repositories a review bot already reviewed keep waiting for that bot', (t) => {
  const f = fixture(t)
  f.p.db.exec("delete from schema_migrations where name='repository-review-bots'")
  const thread = f.p.agent('Triage', 'PR care', 'T', { provider: 'ollama', model: 'fixture' })
  const owner = f.p.one('select owner from threads where id=?', thread).owner
  const watch = (repository: string, number: number, reviewers: object) =>
    f.p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,?,?,'[]',?,'watching',0,0)`, randomUUID(), owner, thread, repository, number,
    `https://github.com/${repository}/pull/${number}`, JSON.stringify({ reviewers }))
  watch('Example/Reviewed', 1, { Sentinel: { open: 0 }, Sentry: { open: null } })
  watch('example/reviewed', 2, { Sentinel: { open: null }, Sentry: { open: null, pending: true } })
  watch('example/plain', 3, { Sentinel: { open: null, links: [] }, Sentry: { open: null, links: [] } })
  const p = f.reopen()
  assert.deepEqual(p.rows('select repository,reviewers from repository_merge_reviewers').map((row) => ({ ...row })),
    [{ repository: 'example/reviewed', reviewers: '["Sentinel","Sentry"]' }])
})

test('a named migration runs once per Pack and survives reopening', (t) => {
  const f = fixture(t)
  let runs = 0
  const list: Record<string, Migration> = {
    'widgets-table': { up(p) { runs++; p.db.exec('create table widgets(id text primary key)') } },
  }
  assert.deepEqual(applyMigrations(f.p, list), ['widgets-table'])
  assert.deepEqual(applyMigrations(f.p, list), [])
  assert.deepEqual(applyMigrations(f.reopen(), list), [])
  assert.equal(runs, 1)
  assert.equal(f.p.rows("select name from schema_migrations where name='widgets-table'").length, 1)
})

test('two migrations added on separate branches both apply, whichever a Pack saw first', (t) => {
  const f = fixture(t)
  const mine: Record<string, Migration> = { 'alpha-notes': { up(p) { p.db.exec('create table alpha_notes(id text)') } } }
  const theirs: Record<string, Migration> = { 'zeta-notes': { up(p) { p.db.exec('create table zeta_notes(id text)') } } }
  assert.deepEqual(applyMigrations(f.p, theirs), ['zeta-notes'])
  assert.deepEqual(applyMigrations(f.p, { ...mine, ...theirs }), ['alpha-notes'])
  assert.equal(f.p.rows("select name from sqlite_master where name in ('alpha_notes','zeta_notes')").length, 2)
})

test('a migration waits for the ones it names, and a failed one leaves nothing behind', (t) => {
  const f = fixture(t)
  const list: Record<string, Migration> = {
    'a-widget-colour': { after: ['widgets-table'], up(p) { p.db.exec('alter table widgets add column colour text') } },
    'widgets-table': { up(p) { p.db.exec('create table widgets(id text primary key)') } },
  }
  assert.deepEqual(migrationOrder(list), ['widgets-table', 'a-widget-colour'])
  assert.deepEqual(applyMigrations(f.p, list), ['widgets-table', 'a-widget-colour'])

  const broken: Record<string, Migration> = {
    'half-done': { up(p) { p.db.exec('create table half_done(id text)'); throw Error('stop') } },
  }
  assert.throws(() => applyMigrations(f.p, broken), /stop/)
  assert.equal(f.p.rows("select 1 from sqlite_master where name='half_done'").length, 0)
  assert.equal(f.p.rows("select 1 from schema_migrations where name='half-done'").length, 0)
  assert.throws(() => migrationOrder({ a: { after: ['missing'], up() {} } }), /does not exist/)
  assert.throws(() => migrationOrder({ a: { after: ['b'], up() {} }, b: { after: ['a'], up() {} } }), /depends on itself/)
})
