import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { provisionPackResident } from '../runtime/pack-resident.ts'
import { firstRunChecklist, firstRunState } from '../runtime/first-run.ts'
import { executableDirs } from '../runtime/toolkit/integrations.ts'
import { shellCommands, runtimeCommands } from '../runtime/command-surface.ts'
import { codexPolicy } from '../runtime/sandbox/seatbelt.ts'

const requiredReady = (rows: Awaited<ReturnType<typeof firstRunChecklist>>) => rows.filter(row => row.required).every(row => row.ready)

test('first-run checklist reports signed-out and missing states, then unblocks on Codex and homebase alone', async () => {
  const missing = await firstRunChecklist(false, {
    codex: async () => 'sign-in', github: async () => 'missing', ollama: async () => false,
  })
  assert.deepEqual(missing.map(({ id, ready, action }) => ({ id, ready, action })), [
    { id: 'codex', ready: false, action: 'codexLogin' },
    { id: 'github', ready: false, action: 'githubInstall' },
    { id: 'ollama', ready: false, action: 'ollamaStart' },
    { id: 'homebase', ready: false, action: 'chooseHomebase' },
  ])
  assert.equal(requiredReady(missing), false)
  const ready = await firstRunChecklist(true, {
    codex: async () => 'ready', github: async () => 'sign-in', ollama: async () => false,
  })
  assert.equal(requiredReady(ready), true)
  assert.equal(ready.find(item => item.id === 'github')?.action, 'githubLogin')
  assert.equal(ready.find(item => item.id === 'codex')?.action, null)
})

test('first-run checks do not mistake an unavailable account check for sign-out', async () => {
  const rows = await firstRunChecklist(true, {
    codex: async () => 'unavailable', github: async () => 'ready', ollama: async () => true,
  })
  assert.equal(requiredReady(rows), false)
  assert.equal(rows[0].action, 'refresh')
  assert.equal(rows[1].status, 'Installed and signed in')
  assert.equal(rows[2].status, 'Reachable')
  assert.equal(shellCommands.has('firstRunChecklist'), true)
  assert.equal(runtimeCommands.has('firstRunChecklist'), false)
})

test('CLI discovery includes nvm versions in numeric order, even without an interactive shell', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'wolfpack-first-run-cli-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const nvm = join(home, '.nvm/versions/node')
  for (const version of ['v22.9.0', 'v22.15.0', 'v24.1.0', 'notes']) {
    const bin = join(nvm, version, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  }
  assert.deepEqual(executableDirs(home).filter(dir => dir.startsWith(nvm)),
    ['v24.1.0', 'v22.15.0', 'v22.9.0'].map(version => join(nvm, version, 'bin')))
})

test('Keeper is sufficient to provision a new Pack without an Ollama model', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-first-run-pack-'))
  const pack = new Pack(root, randomUUID(), 'First Pack')
  t.after(() => { pack.db.close(); rmSync(root, { recursive: true, force: true }) })
  provisionPackResident(pack)
  provisionPackResident(pack)
  assert.deepEqual(pack.rows('select name, binding from active_agents').map(row => [row.name, JSON.parse(row.binding)]),
    [['Keeper', { provider: 'codex-account', model: 'gpt-6.2-sol' }]])
})

test('Codex can read a signed-in account home inside the profile and nothing else there', { skip: process.platform !== 'darwin' }, () => {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-policy-')))
  try {
    const account = join(profile, 'server', 'codex-account')
    mkdirSync(account, { recursive: true })
    writeFileSync(join(account, 'auth.json'), 'account')
    writeFileSync(join(profile, 'state.sqlite'), 'pack')
    const read = (policy: string, file: string) => {
      try { return execFileSync('/usr/bin/sandbox-exec', ['-p', policy, '/bin/cat', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) }
      catch { return null }
    }
    assert.equal(read(codexPolicy(profile), join(account, 'auth.json')), null)
    assert.equal(read(codexPolicy(profile, account), join(account, 'auth.json')), 'account')
    assert.equal(read(codexPolicy(profile, account), join(profile, 'state.sqlite')), null)
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('first run connects a model, then hands off to the Workshop Alpha until the first Pack exists', async () => {
  assert.deepEqual(await firstRunState(['pack-1'], async () => 'sign-in'), { stage: 'done', pack: 'pack-1' })
  assert.deepEqual(await firstRunState(['pack-1', 'pack-2'], async () => 'sign-in'), { stage: 'done' })
  assert.deepEqual(await firstRunState(['pack-1'], async () => 'ready', () => 'build-chat'), { stage: 'done', pack: 'pack-1', thread: 'build-chat' })
  assert.deepEqual(await firstRunState([], async () => 'ready'), { stage: 'alpha' })
  const connect = await firstRunState([], async () => 'sign-in')
  assert.equal(connect.stage, 'connect')
  assert.equal(connect.stage === 'connect' && connect.model.action, 'codexLogin')
})
