import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { exclusiveLock } from '../server/lock.ts'
import { importProfile } from '../server/profile-import.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { secretStore } from '../runtime/secrets.ts'
import { importPaths } from '../server/profile-import-paths.ts'

const id = '12345678-1234-4234-8234-123456789abc'
const state = `packs/${id}/state.sqlite`
const marker = '.wolfpack-profile-import-v1'
const format = 'wolfpack-electron-profile-v1\n'

function fixture(t: TestContext) {
  const scratch = mkdtempSync(join(tmpdir(), 'wolfpack-import-test-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const source = join(scratch, 'source'), root = join(scratch, 'destination')
  mkdirSync(join(source, 'packs', id), { recursive: true })
  writeFileSync(join(source, marker), format)
  for (const [file, sql] of [[state, "CREATE TABLE history (body); INSERT INTO history VALUES ('old message');"],
    ['preferences.sqlite', "CREATE TABLE desktop_preferences (theme); INSERT INTO desktop_preferences VALUES ('dark');"]]) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { DatabaseSync } from 'node:sqlite'
      const db = new DatabaseSync(process.argv[1]);
      db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; ' + process.argv[2]);
      process.exit(0); // intentionally leave committed pages in the WAL
    `, join(source, file), sql], { encoding: 'utf8' })
    assert.equal(child.status, 0, child.stderr)
  }
  return { source, root }
}

function query(path: string, sql: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try { return { ...db.prepare(sql).get() } }
  finally { db.close() }
}

test('stages WAL history and preferences without source writes or replacing existing server data', (t) => {
  const { source, root } = fixture(t)
  const files = [state, 'preferences.sqlite'].flatMap(file => [file, file + '-wal', file + '-shm'])
  const digest = () => files.map(file => readFileSync(join(source, file)))
  const before = digest()
  mkdirSync(join(source, 'sealed'))
  writeFileSync(join(source, 'sealed', 'not-imported'), 'fixture')
  assert.deepEqual(importProfile(source, root), { packs: 1, preferences: true, secrets: { moved: 0, kept: 0, failed: [] } })
  assert.deepEqual(query(join(root, state), 'SELECT body FROM history'), { body: 'old message' })
  assert.deepEqual(query(join(root, 'preferences.sqlite'), 'SELECT theme FROM desktop_preferences'), { theme: 'dark' })
  assert.equal(existsSync(join(root, 'sealed')), false)
  const serverDb = new DatabaseSync(join(root, state))
  serverDb.exec("UPDATE history SET body='new server message'")
  serverDb.close()
  assert.deepEqual(importProfile(source, root), { packs: 0, preferences: false, secrets: { moved: 0, kept: 0, failed: [] } })
  assert.deepEqual(query(join(root, state), 'SELECT body FROM history'), { body: 'new server message' })
  assert.deepEqual(digest(), before)
})

test('refuses unknown profiles, source daemon ownership, aliases, and destination contention', (t) => {
  const { source, root } = fixture(t)
  const support = join(source, marker)
  rmSync(support)
  assert.throws(() => importProfile(source, root), /Unsupported desktop profile/)
  assert.equal(existsSync(root), false)
  writeFileSync(support, format)
  mkdirSync(join(source, 'server'))
  writeFileSync(join(source, 'server', 'wolfpackd.lock'), 'ambiguous')
  assert.throws(() => importProfile(source, root), /Cannot establish source ownership/)
  assert.equal(existsSync(root), false)
  rmSync(join(source, 'server'), { recursive: true })
  symlinkSync(source, root)
  assert.throws(() => importPaths(source, join(root, 'nested'), tmpdir()), /overlap/)
  rmSync(root)
  mkdirSync(join(root, 'server'), { recursive: true })
  const release = exclusiveLock(join(root, 'server', 'wolfpackd.lock'))
  try {
    assert.throws(() => importProfile(source, root), /already running/)
    assert.equal(existsSync(join(root, 'packs')), false)
  } finally { release() }
})


test('imported Pack opens through the runtime with an event committed only to the source WAL', (t) => {
  const { source, root } = fixture(t)
  for (const suffix of ['', '-shm', '-wal']) rmSync(join(source, state + suffix), { force: true })
  const base = join(source, 'packs')
  new Pack(base, id, 'Import fixture').db.close()
  const thread = crypto.randomUUID(), event = crypto.randomUUID()
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite'
    const db = new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
    db.prepare('INSERT INTO threads(id) VALUES(?)').run(process.argv[2]);
    db.prepare("INSERT INTO events(id,thread,kind,body,at) VALUES(?,?,'message','preserved history',1)").run(process.argv[3],process.argv[2]);
    process.exit(0);
  `, join(source, state), thread, event], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert(existsSync(join(source, state + '-wal')))
  importProfile(source, root)
  const imported = new Pack(join(root, 'packs'), id)
  try { assert.equal(imported.db.prepare('SELECT body FROM events WHERE id=?').get(event)?.body, 'preserved history') }
  finally { imported.db.close() }
})

test('imports sealed and legacy desktop secrets so their bindings open on the server', (t) => {
  const { source, root } = fixture(t)
  const master = randomBytes(32), member = randomUUID()
  const sealedRef = randomUUID(), legacyRef = randomUUID(), badRef = randomUUID(), presentRef = randomUUID()
  secretStore(join(source, 'sealed'), master).seal({ pack: id, ref: sealedRef, scope: 'anthropic', member }, 'sk-sealed')
  secretStore(join(root, 'sealed'), master).seal({ pack: id, ref: presentRef, scope: 'anthropic', member }, 'sk-present')
  secretStore(join(source, 'sealed'), master).seal({ pack: id, ref: presentRef, scope: 'anthropic', member }, 'sk-desktop-copy')
  const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a))
  mkdirSync(join(source, 'secure', id), { recursive: true })
  writeFileSync(join(source, 'secure', id, legacyRef), xor(Buffer.from(JSON.stringify({ pack: id, ref: legacyRef, scope: 'openai', member, value: 'sk-legacy' }))))
  writeFileSync(join(source, 'secure', id, badRef), 'not decryptable')
  const legacy = { key: () => master, protector: { decrypt: (b: Buffer) => { const text = xor(b).toString(); JSON.parse(text); return text } } }
  const first = importProfile(source, root, legacy)
  assert.deepEqual(first.secrets, { moved: 2, kept: 1, failed: [id + '/' + badRef] })
  const server = secretStore(join(root, 'sealed'), master)
  assert.equal(server.open({ pack: id, ref: sealedRef, member }, 'anthropic').value, 'sk-sealed')
  assert.equal(server.open({ pack: id, ref: legacyRef, member }, 'openai').value, 'sk-legacy')
  assert.equal(server.open({ pack: id, ref: presentRef, member }, 'anthropic').value, 'sk-present', 'a secret already on the server is not replaced')
  assert.deepEqual(importProfile(source, root, legacy).secrets, { moved: 0, kept: 3, failed: [id + '/' + badRef] }, 'a rerun moves nothing twice')
})
