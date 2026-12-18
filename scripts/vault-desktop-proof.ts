import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-vault-ui-'))
const pack = randomUUID()
const p = new Pack(join(profile, 'packs'), pack, 'Field studio')
p.agent('Scout', 'Test the app', 'S', {provider: 'ollama', model: 'fixture'})
p.db.close()
const inspect = join(profile, 'inspect')
execFileSync('xcrun', ['swiftc', 'tests/fixtures/vault/inspect.swift', '-o', inspect])
const bundle = process.env.WOLFPACK_APP
const app = await _electron.launch({
  ...(bundle ? {executablePath: join(bundle, 'Contents/MacOS/Electron'), args: []} : {args: [resolve('.')]}),
  env: {HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile,
    WOLFPACK_NODE: process.execPath, WOLFPACK_TEST_WINDOW: 'hidden'},
})
try {
  const page = await app.firstWindow()
  await page.getByRole('button', {name: 'Chat with Scout'}).waitFor()
  await page.getByRole('button', {name: 'Workspace tools'}).click()
  await page.getByRole('button', {name: 'Secrets', exact: true}).click()
  for (const scope of ['global', 'Field studio']) {
    await page.getByRole('button', {name: 'Open ' + scope + ' secrets'}).click()
    const title = scope === 'global' ? 'Global secrets' : scope + ' secrets'
    await expect.poll(() => {
      try {
        const pid = execFileSync('pgrep', ['-P', String(app.process().pid), '-x', 'WolfpackSecrets'], {encoding: 'utf8'}).trim().split('\n').at(-1)!
        return execFileSync(inspect, [pid], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']})
      } catch { return '' }
    }, {timeout: 10000}).toContain(title + '\n')
    await expect.poll(() => {
      const pid = execFileSync('pgrep', ['-P', String(app.process().pid), '-x', 'WolfpackSecrets'], {encoding: 'utf8'}).trim().split('\n').at(-1)!
      return execFileSync(inspect, [pid], {encoding: 'utf8'})
    }).toContain('Unlock with biometrics')
    assert.equal(existsSync(join(profile, ...(scope === 'global' ? [] : ['packs', pack]), 'vault', 'vault.sqlite')), false)
  }
  await assert.rejects(page.evaluate(() => window.wolfpack.openVault!('pack', '00000000-0000-4000-8000-000000000000')), /Pack is unavailable/)
  console.log('Both Secrets controls opened the correct locked native window. No vault records were created before authentication.')
} finally {
  await app.close()
  rmSync(profile, {recursive: true, force: true})
}
