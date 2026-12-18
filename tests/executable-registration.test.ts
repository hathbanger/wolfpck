import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { wolfpackd } from './fixtures/wolfpackd.ts'

test('executable registration gives path-free recovery guidance and only saves valid files in the selected Pack', { timeout: 15000 }, async t => {
  const { root, command } = await wolfpackd(t)
  const pack = await command<string>('createPack', { name: 'Registration fixture' })
  const other = await command<string>('createPack', { name: 'Other fixture' })
  const folder = join(root, 'private-fixture')
  mkdirSync(folder)
  const invoked = join(folder, 'invoked')
  const executable = join(folder, 'ready')
  const disabled = join(folder, 'disabled')
  for (const [file, mode] of [[executable, 0o700], [disabled, 0o600]] as const)
    writeFileSync(file, `#!/bin/sh\ntouch "${invoked}"\n`, { mode })
  function registrations(id: string) {
    const db = new DatabaseSync(join(root, 'packs', id, 'state.sqlite'), { readOnly: true })
    try {
      return db.prepare('select name, path from registrations').all().map(row => ({ ...row }))
    } finally { db.close() }
  }
  for (const [path, message] of [
    ['private-relative', /full absolute path/],
    [join(folder, 'missing'), /No file exists.*Check the spelling/],
    [folder, /not a regular file.*not its folder/],
    [disabled, /cannot execute.*check its execute permissions/],
    [join(disabled, 'missing'), /No file exists/],
    [folder + '\0', /could not check that path/],
  ] as const) {
    await assert.rejects(command('register', { pack, name: 'Rejected', path }), (error: Error) => {
      assert.match(error.message, message)
      assert.doesNotMatch(error.message, /private-fixture|private-relative|EACCES|ENOENT|ENOTDIR|ERR_INVALID/)
      return true
    })
    assert.deepEqual(registrations(pack), [])
  }
  await command('register', { pack, name: 'First', path: executable })
  assert.deepEqual(registrations(pack), [{ name: 'First', path: executable }])
  await command('register', { pack, name: 'Replacement', path: executable })
  assert.deepEqual(registrations(pack), [{ name: 'Replacement', path: executable }])
  assert.deepEqual(registrations(other), [])
  assert.equal(existsSync(invoked), false)
})
