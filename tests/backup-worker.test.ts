import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { backups } from '../server/backup.ts'

function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-bw-root-'))
  const destination = mkdtempSync(join(tmpdir(), 'wolfpack-bw-dest-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(destination, { recursive: true, force: true }) })
  const pack = join(root, 'packs', '11111111-2222-4333-8444-555555555555')
  mkdirSync(pack, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(pack, 'state.sqlite'))
  db.exec('create table t(x text)')
  const insert = db.prepare('insert into t values (?)')
  db.exec('BEGIN')
  for (let i = 0; i < 20000; i++) insert.run('row ' + i + ' '.repeat(200))
  db.exec('COMMIT')
  db.close()
  mkdirSync(join(root, 'server'), { mode: 0o700 })
  const server = new DatabaseSync(join(root, 'server', 'server.sqlite'))
  server.exec('create table pairing_codes(code text)')
  server.close()
  const configure = (body: object) => writeFileSync(join(root, 'server', 'backup.json'), JSON.stringify(body), { mode: 0o600 })
  return { root, destination, configure }
}

test('a backup runs off the main thread, shares one in-flight run and keeps the newest snapshots', { timeout: 60_000 }, async (t) => {
  const { root, destination, configure } = fixture(t)
  configure({ destination, keep: 2 })
  let clock = Date.parse('2026-12-14T00:00:00Z')
  const backup = backups(root, () => clock)

  let ticks = 0
  const timer = setInterval(() => { ticks++ }, 1)
  const first = backup.run(true)
  assert.equal(backup.run(true), first)
  assert.equal(backup.status().running, true)
  assert.equal(await first, true)
  clearInterval(timer)
  assert.ok(ticks > 0, 'the event loop kept running during the backup')
  assert.equal(backup.status().running, false)

  for (let i = 1; i <= 3; i++) {
    clock += 86_400_000
    assert.equal(await backup.run(), true)
  }
  const saved = readdirSync(destination).filter(name => name.startsWith('wolfpack-')).sort()
  assert.equal(saved.length, 2)
  assert.equal(backup.status().lastSuccess?.snapshot, saved[1])
  assert.ok(saved[0].startsWith('wolfpack-2026-12-16T'))
})

test('an invalid keep value fails the attempt without touching snapshots', async (t) => {
  const { root, destination, configure } = fixture(t)
  configure({ destination, keep: 0 })
  const backup = backups(root)
  assert.equal(await backup.run(true), false)
  assert.equal(backup.status().lastAttempt?.error, 'Invalid backup configuration')
  assert.deepEqual(readdirSync(destination), [])
})

test('a backup includes each Pack’s Oracle', async (t) => {
  const { root, destination, configure } = fixture(t)
  const id = '22222222-3333-4444-8555-666666666666'
  mkdirSync(join(root, 'oracles', id), { recursive: true, mode: 0o700 })
  copyFileSync(join(root, 'packs', '11111111-2222-4333-8444-555555555555', 'state.sqlite'), join(root, 'oracles', id, 'state.sqlite'))
  configure({ destination })
  const backup = backups(root)
  assert.equal(await backup.run(true), true)
  const saved = new DatabaseSync(join(destination, backup.status().lastSuccess!.snapshot, 'data', 'oracles', id, 'state.sqlite'))
  t.after(() => saved.close())
  assert.equal(saved.prepare('select count(*) n from t').get()!.n, 20000)
})
