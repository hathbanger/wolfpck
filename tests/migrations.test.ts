import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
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
