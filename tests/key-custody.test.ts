import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { migrateLegacySecrets, type Protector } from '../runtime/key-custody.ts'
import { writeExport } from '../runtime/exports.ts'
import { secretStore } from '../runtime/secrets.ts'

const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a))
const encrypt = (t: string) => xor(Buffer.from(t))
const protector: Protector = { decrypt: (b) => xor(b).toString() }

function folder(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-custody-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('legacy desktop secrets move into the sealed store once, and bad records are skipped', (t) => {
  const dir = folder(t)
  const pack = randomUUID(),
    ref = randomUUID(),
    other = randomUUID()
  mkdirSync(join(dir, 'secure', pack), { recursive: true })
  const record = { pack, ref, scope: 'anthropic', member: randomUUID(), value: 'sk-test' }
  writeFileSync(join(dir, 'secure', pack, ref), encrypt(JSON.stringify(record)))
  writeFileSync(join(dir, 'secure', pack, other), encrypt(JSON.stringify({ ...record, ref: randomUUID() })))
  writeFileSync(join(dir, 'secure', pack, 'not-a-ref'), 'x')
  const master = randomBytes(32)
  let keyReads = 0,
    decrypts = 0
  const key = () => (keyReads++, master)
  const counted: Protector = { decrypt: (b) => (decrypts++, protector.decrypt(b)) }
  const to = join(dir, 'sealed')
  assert.deepEqual(migrateLegacySecrets(join(dir, 'secure'), to, key, counted), { moved: 1, kept: 0, skipped: [pack + '/' + other] })
  assert.equal(keyReads, 1)
  assert.equal(secretStore(to, master).open({ pack, ref, member: record.member }, 'anthropic').value, 'sk-test')
  assert.equal(readFileSync(join(dir, 'secure', pack, ref)).length > 0, true, 'originals stay')
  keyReads = decrypts = 0
  assert.deepEqual(migrateLegacySecrets(join(dir, 'secure'), to, key, counted), { moved: 0, kept: 1, skipped: [pack + '/' + other] })
  assert.equal(keyReads, 0, 'the master key is not read when nothing moves')
  assert.equal(decrypts, 1, 'only the record that could not move is retried')
  rmSync(join(dir, 'secure', pack, other))
  decrypts = 0
  assert.deepEqual(migrateLegacySecrets(join(dir, 'secure'), to, key, counted), { moved: 0, kept: 1, skipped: [] })
  assert.equal(keyReads + decrypts, 0, 'a migrated profile never touches protected storage')
  assert.deepEqual(migrateLegacySecrets(join(dir, 'missing'), to, key, counted), { moved: 0, kept: 0, skipped: [] })
})

test('exports are written atomically outside the data folder with the expected extension', async (t) => {
  const dir = folder(t)
  mkdirSync(join(dir, 'data'))
  mkdirSync(join(dir, 'out'))
  const o = { extension: '.md', dataFolder: join(dir, 'data'), refusal: 'Choose elsewhere', content: async () => '# Report' }
  assert.equal(await writeExport(join(dir, 'out', 'r.md'), o), true)
  assert.equal(readFileSync(join(dir, 'out', 'r.md'), 'utf8'), '# Report')
  await assert.rejects(writeExport(join(dir, 'data', 'r.md'), o), /Choose elsewhere/)
  await assert.rejects(writeExport(join(dir, 'out', 'r.txt'), o), /Choose elsewhere/)
  let asked = false
  await assert.rejects(writeExport(join(dir, 'data', 'x.md'), { ...o, content: async () => ((asked = true), '') }))
  assert.equal(asked, false, 'content is not read for a refused path')
})
