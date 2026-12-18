import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { stageLocalPackage } from '../runtime/toolkit/pr-package-tests.ts'

test('frozen PR installs can stage a tracked directory dependency from the selected revision', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wp-file-package-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'checkout'),
    installer = join(dir, 'install')
  const vendor = join(root, 'vendor', 'signer')
  await mkdir(vendor, { recursive: true })
  await writeFile(
    join(vendor, 'package.json'),
    JSON.stringify({ name: '@acme/signer', main: 'index.mjs' }),
  )
  await writeFile(join(vendor, 'index.mjs'), 'export const revision = 5')
  const stage = (specifier: string) =>
    stageLocalPackage(
      root,
      installer,
      'packages/app',
      '@acme/signer',
      specifier,
      ['.', 'packages/app'],
    )
  await stage('file:../../vendor/signer')
  assert.equal(
    await readFile(join(installer, 'vendor/signer/index.mjs'), 'utf8'),
    'export const revision = 5',
  )
  await symlink(join(root, '../outside'), join(vendor, 'escape'))
  await assert.rejects(stage('file:../../vendor/signer'), /link/)
  await assert.rejects(
    stage('file:../../../outside'),
    /inside the staged revision/,
  )
})
