import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const { vaultWindows } = createRequire(import.meta.url)('../desktop/vault.cjs')

test('vault launch rejects invalid scope identifiers before starting a process', async () => {
  const windows = vaultWindows('/unused/profile', '/unused/helper')
  for (const scope of ['../another-pack', 'global/child', '', null]) {
    await assert.rejects(windows.open(scope, 'Fixture'), /Select a Pack/)
  }
})

test('native vault enforces biometric access and private, revision-checked encrypted records', {skip: process.platform !== 'darwin'}, t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-vault-test-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const binary = join(root, 'test-vault')
  execFileSync('xcrun', ['swiftc', 'native/vault/Store.swift', 'tests/fixtures/vault/main.swift', '-o', binary])
  execFileSync(binary, [root])
})
