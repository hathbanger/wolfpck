import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { masterKey, type KeychainRun } from '../runtime/master-key.ts'

function keychain(initial?: string) {
  let item = initial
  const calls: { args: string[]; input?: string }[] = []
  const run: KeychainRun = (args, input) => {
    calls.push({ args, input })
    if (args[0] === 'find-generic-password') return item === undefined ? { status: 44, stdout: '' } : { status: 0, stdout: item + '\n' }
    item ??= /-w (\S+)\n$/.exec(input ?? '')?.[1]
    return { status: 0, stdout: '' }
  }
  return { run, calls, item: () => item }
}

test('an environment key wins on every platform and must be 32 bytes', () => {
  const key = randomBytes(32)
  const never: KeychainRun = () => assert.fail('Keychain must not be used')
  for (const platform of ['darwin', 'linux']) {
    assert.deepEqual(masterKey({ env: { WOLFPACK_MASTER_KEY: key.toString('hex') }, platform, run: never }), key)
    assert.deepEqual(masterKey({ env: { WOLFPACK_MASTER_KEY: key.toString('base64') }, platform, run: never }), key)
  }
  for (const bad of ['', 'abc', randomBytes(16).toString('hex'), randomBytes(31).toString('base64')])
    assert.throws(() => masterKey({ env: { WOLFPACK_MASTER_KEY: bad }, platform: 'linux', run: never }), /must be 32 bytes/)
})

test('a host without a Keychain needs the environment key', () => {
  assert.throws(() => masterKey({ env: {}, platform: 'linux', run: () => assert.fail() }), /Set WOLFPACK_MASTER_KEY/)
})

test('the first run creates a Keychain key without exposing it in arguments and later runs read it', () => {
  const k = keychain()
  const first = masterKey({ env: {}, platform: 'darwin', run: k.run })
  assert.equal(first.length, 32)
  assert.equal(k.item(), first.toString('hex'))
  assert.ok(k.calls.every((c) => !c.args.join(' ').includes(first.toString('hex'))))
  assert.deepEqual(k.calls.map((c) => c.args[0]), ['find-generic-password', '-i', 'find-generic-password'])
  const before = k.calls.length
  assert.deepEqual(masterKey({ env: {}, platform: 'darwin', run: k.run }), first)
  assert.equal(k.calls.length, before + 1)
})

test('Keychain failures and malformed items fail closed', () => {
  assert.throws(() => masterKey({ env: {}, platform: 'darwin', run: () => ({ status: 51, stdout: '' }) }), /Keychain unavailable/)
  assert.throws(() => masterKey({ env: {}, platform: 'darwin', run: keychain('not-a-key').run }), /not a 32-byte key/)
  const lost: KeychainRun = (args) => ({ status: args[0] === '-i' ? 0 : 44, stdout: '' })
  assert.throws(() => masterKey({ env: {}, platform: 'darwin', run: lost }), /did not keep/)
  assert.throws(() => masterKey({ env: {}, platform: 'darwin', service: 'x; delete-keychain', run: keychain().run }), /Invalid Keychain item name/)
})

test('the real login Keychain creates and re-reads a key', { skip: process.platform !== 'darwin' || !process.env.WOLFPACK_KEYCHAIN_TEST }, (t) => {
  const service = 'wolfpack-test-' + randomUUID()
  t.after(() => void spawnSync('/usr/bin/security', ['delete-generic-password', '-s', service, '-a', 'master-key']))
  const first = masterKey({ env: {}, service })
  assert.equal(first.length, 32)
  assert.deepEqual(masterKey({ env: {}, service }), first)
})
