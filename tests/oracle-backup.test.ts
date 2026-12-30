import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { createOracle, oracleRow } from '../runtime/oracle/create.ts'
import { addIdea, listIdeas } from '../runtime/oracle/map.ts'
import { hasOracle, oracleBase, oracleId, openOracles, strayOracles } from '../runtime/oracle/store.ts'
import { Pack } from '../runtime/store.ts'
import { backups } from '../server/backup.ts'
import { fixtureBinding, tempDir } from './fixtures/pack.ts'

function profile(t: TestContext) {
  const root = tempDir(t)
  mkdirSync(join(root, 'server'), { mode: 0o700 })
  const server = new DatabaseSync(join(root, 'server', 'server.sqlite'))
  server.exec('create table pairing_codes(code text)')
  server.close()
  const host = new Pack(join(root, 'packs'), randomUUID(), 'Trailhead')
  host.agent('Bolt', 'Engineer', 'B', fixtureBinding)
  const store = createOracle(host, 'Sage', fixtureBinding)
  const { thread, member } = oracleRow(store)!
  const task = store.message(thread, 'What should we build?', true)
  store.event(thread, task, member, 'text', { text: 'Undo.' })
  store.run("update tasks set state='completed' where id=?", task)
  addIdea(store, { kind: 'strategist' }, { name: 'Undo', summary: 'Take back any action' })
  t.after(() => {
    for (const p of [host, store]) if (p.db.isOpen) p.db.close()
  })
  return { root, host, store }
}

/** The disposable restore from docs/Server.md: the snapshot's data in a fresh root. */
async function restore(t: TestContext, root: string) {
  const destination = tempDir(t)
  writeFileSync(join(root, 'server', 'backup.json'), JSON.stringify({ destination, keep: 1 }), { mode: 0o600 })
  assert.equal(await backups(root).run(true), true)
  const [snapshot] = readdirSync(destination)
  const restored = tempDir(t)
  cpSync(join(destination, snapshot!, 'data'), restored, { recursive: true })
  return restored
}

function reopen(t: TestContext, root: string, id: string) {
  const host = new Pack(join(root, 'packs'), id)
  const stores = openOracles([host], (_, error) => assert.fail(String(error)))
  t.after(() => [host, ...stores.values()].forEach((p) => p.db.close()))
  return { host, store: stores.get(host) }
}

test('a restored backup brings the Oracle back with its Pack', async (t) => {
  const f = profile(t)
  const root = await restore(t, f.root)
  const { store } = reopen(t, root, f.host.id)
  assert.deepEqual(
    listIdeas(store!).ideas.map((idea) => idea.name),
    ['Undo'],
  )
  const said = store!.rows("select json_extract(body,'$.text') text from events where kind='text' order by rowid")
  assert.deepEqual(
    said.map((row) => row.text),
    ['What should we build?', 'Undo.'],
  )
  assert.deepEqual(strayOracles(root), [])
})

test('a backup from before Oracles still restores', async (t) => {
  const f = profile(t)
  const root = await restore(t, f.root)
  rmSync(join(root, 'oracles'), { recursive: true })
  const { host, store } = reopen(t, root, f.host.id)
  assert.equal(host.rows('select 1 from active_agents').length, 1)
  assert.equal(store, undefined)
  assert.equal(hasOracle(host), false)
  const fresh = createOracle(host, 'Sage', fixtureBinding)
  t.after(() => fresh.db.close())
  assert.equal(listIdeas(fresh).total, 0, 'a new one can be made')
})

test('an Oracle whose Pack is gone is kept, reported and never run', (t) => {
  const f = profile(t)
  const path = join(oracleBase(f.host), oracleId(f.host))
  const pack = join(f.root, 'packs', f.host.id)
  const away = join(f.root, 'moved-away')
  f.store.db.close()
  f.host.db.close()
  assert.deepEqual(strayOracles(f.root), [])
  renameSync(pack, away)
  assert.deepEqual(strayOracles(f.root), [{ path, pack: 'Trailhead' }])
  assert.equal(openOracles([], () => assert.fail()).size, 0)
  renameSync(away, pack)
  assert.deepEqual(strayOracles(f.root), [])
  assert.equal(listIdeas(reopen(t, f.root, f.host.id).store!).total, 1, 'it is back with its Pack')
})
