import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { packTemplate, usePackTemplate } from '../runtime/pack-template.ts'
import { Pack } from '../runtime/store.ts'
import { tempDir } from './fixtures/pack.ts'
import { buildPackTemplate } from './fixtures/pack-template.ts'

function withoutRunTime(table: string, row: Record<string, unknown>) {
  if (table === 'schema_migrations') return { name: row.name }
  const { at: _, ...rest } = row
  return table === 'kit_switch_offs' ? rest : { ...row }
}

function contents(p: Pack) {
  const schema = p
    .rows('select type,name,tbl_name,sql from sqlite_schema order by type,name')
    .map((row) => ({ ...row }))
  const rows = Object.fromEntries(
    schema
      .filter((row) => row.type === 'table' && !String(row.name).startsWith('sqlite_'))
      .map((row) => {
        try {
          return [
            row.name,
            p.rows(`select * from "${row.name}"`).map((value) => withoutRunTime(String(row.name), value)),
          ]
        } catch (error) {
          return [row.name, String(error)]
        }
      })
      .filter(([, value]) => value.length),
  )
  return {
    version: p.one('pragma user_version').user_version,
    vacuum: p.one('pragma auto_vacuum').auto_vacuum,
    schema,
    rows,
  }
}

test('a Pack started from the test template matches one that climbed the whole ladder', (t) => {
  const previous = packTemplate(),
    dir = tempDir(t),
    id = randomUUID()
  t.after(() => usePackTemplate(previous))
  usePackTemplate(undefined)
  const climbed = new Pack(join(dir, 'climbed'), id, 'Same Pack')
  t.after(() => climbed.db.close())
  usePackTemplate(buildPackTemplate(tempDir(t)))
  const copied = new Pack(join(dir, 'copied'), id, 'Same Pack')
  t.after(() => copied.db.close())
  assert.deepEqual(contents(copied), contents(climbed))
  assert.equal(copied.one('pragma journal_mode').journal_mode, 'wal')
})

test('a template never replaces a Pack that already exists', (t) => {
  const previous = packTemplate(),
    dir = tempDir(t),
    id = randomUUID()
  t.after(() => usePackTemplate(previous))
  usePackTemplate(undefined)
  const first = new Pack(dir, id, 'Kept')
  first.run("update pack set name='Renamed'")
  first.db.close()
  usePackTemplate(buildPackTemplate(tempDir(t)))
  const again = new Pack(dir, id, 'Kept')
  t.after(() => again.db.close())
  assert.equal(again.one('select name from pack').name, 'Renamed')
  assert.ok(existsSync(join(dir, id, 'state.sqlite')))
})
