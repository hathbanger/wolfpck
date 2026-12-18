import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const shots = process.argv[2]
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-garden-proof-'))
const home = join(profile, 'home')
execFileSync('git', ['clone', '-q', '--local', resolve('.'), home])
const pack = new Pack(join(profile, 'packs'), randomUUID(), 'Garden proof')
pack.run('update pack_workspace set homebase=?', home)
pack.agent('Dibs', 'Tend the code', 'D', { provider: 'ollama', model: 'fixture' })
pack.run('update pack set paused=1')
pack.db.close()
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  app = await _electron.launch({ args: [resolve('.')], env: {
    HOME: homedir(), PATH: process.env.PATH!, WOLFPACK_NODE: process.execPath,
    WOLFPACK_PROFILE: profile, WOLFPACK_TEST_WINDOW: 'hidden',
  } })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1400, height: 1500 })
  await page.getByRole('button', { name: /Project library/ }).first().click()
  await page.getByRole('button', { name: /Library garden/ }).click()
  const buffet = page.getByRole('region', { name: 'On the buffet' })
  await expect(buffet.locator('.garden-plate')).toHaveCount(5, { timeout: 30000 })
  const counts = await buffet.locator('.garden-plate strong').allInnerTexts()
  assert.ok(counts.slice(0, 4).every((n) => /^\d+$/.test(n)), counts.join(','))
  if (shots) await page.screenshot({ path: join(shots, 'garden-buffet.png') })
  await buffet.getByRole('button', { name: /Serve this round/ }).click()
  await expect(page.getByText(/Code garden round/).first()).toBeAttached({ timeout: 30000 })
  const cards = page.locator('.garden-finding')
  await expect(cards.first()).toBeVisible()
  await expect(cards.first().getByText(/Proof:/)).toBeVisible()
  await expect(cards.first().getByRole('button', { name: /Hand to Dibs/ })).toBeVisible()
  await cards.first().getByRole('button', { name: /Leave it/ }).click()
  await expect(page.locator('.garden-tally div').filter({ hasText: 'Composted' }).locator('strong')).toHaveText('1')
  if (shots) await page.screenshot({ path: join(shots, 'garden-round.png'), fullPage: true })
  await page.getByRole('tab', { name: /^Seeds/ }).click()
  await expect(cards).toHaveCount(1)
  console.log('PASS buffet plates with live counts, a served round with proofs and quick actions, composting updates the tally, and filters by kind')
} finally {
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
}
