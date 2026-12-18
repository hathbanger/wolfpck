import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { secretStore } from '../runtime/secrets.ts'

function setup(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-secrets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const key = randomBytes(32)
  const meta = { pack: randomUUID(), ref: randomUUID(), scope: 'openai', member: randomUUID() }
  return { root, key, meta, store: secretStore(root, key) }
}

test('a sealed secret opens only for its Pack, reference, scope and member', (t) => {
  const { store, meta } = setup(t)
  assert.equal(store.has(meta.pack, meta.ref), false)
  assert.equal(store.seal(meta, 'sk-value'), true)
  assert.equal(store.has(meta.pack, meta.ref), true)
  assert.deepEqual(store.open(meta, 'openai'), { ...meta, value: 'sk-value' })
  assert.throws(() => store.open(meta, 'anthropic'), /Credential scope mismatch/)
  assert.throws(() => store.open({ ...meta, member: randomUUID() }, 'openai'), /Credential scope mismatch/)
})

test('sealing never replaces an existing secret', (t) => {
  const { store, meta } = setup(t)
  store.seal(meta, 'first')
  assert.equal(store.seal(meta, 'second'), false)
  assert.equal(store.open(meta, 'openai').value, 'first')
})

test('the sealed file is private, holds no plaintext and leaves no temporary files', (t) => {
  const { store, meta, root } = setup(t)
  store.seal(meta, 'sk-plain-marker')
  const dir = join(root, meta.pack)
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.equal(statSync(join(dir, meta.ref)).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(dir), [meta.ref])
  const raw = readFileSync(join(dir, meta.ref)).toString('latin1')
  assert.ok(!raw.includes('sk-plain-marker') && !raw.includes('openai'))
})

test('a wrong master key, a tampered file and a relocated file all fail closed', (t) => {
  const { store, meta, root } = setup(t)
  store.seal(meta, 'sk-value')
  assert.throws(() => secretStore(root, randomBytes(32)).open(meta, 'openai'), /Protected storage unavailable/)

  const other = randomUUID()
  copyFileSync(join(root, meta.pack, meta.ref), join(root, meta.pack, other))
  assert.throws(() => store.open({ ...meta, ref: other }, 'openai'), /Protected storage unavailable/)

  const file = join(root, meta.pack, meta.ref)
  const bytes = readFileSync(file)
  bytes[bytes.length - 1] ^= 1
  writeFileSync(file, bytes)
  assert.throws(() => store.open(meta, 'openai'), /Protected storage unavailable/)

  mkdirSync(join(root, randomUUID()), { recursive: true })
  assert.throws(() => store.open({ ...meta, ref: randomUUID() }, 'openai'), /Protected storage unavailable/)
})

test('invalid references, values and keys are rejected', (t) => {
  const { store, meta, root } = setup(t)
  assert.throws(() => store.seal({ ...meta, pack: '../x' }, 'v'), /Invalid secret reference/)
  assert.throws(() => store.open({ ...meta, ref: 'nope' }, 'openai'), /Invalid secret reference/)
  assert.throws(() => store.seal(meta, ''), /64 KiB/)
  assert.throws(() => store.seal(meta, 'x'.repeat(65537)), /64 KiB/)
  assert.throws(() => secretStore(root, randomBytes(16)), /32 bytes/)
})
