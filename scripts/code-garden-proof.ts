import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const shots = process.argv[2]
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-garden-proof-'))
const home = join(profile, 'home')
const git = (...args: string[]) => execFileSync('git', args, { cwd: home, encoding: 'utf8' })
const packs = join(profile, 'packs')
const packId = randomUUID()
const pack = new Pack(packs, packId, 'Garden proof')
const baseline = '# Setup\n\n[Install](old-install.md) and [Run](old-run.md).'
const fixed = '# Setup\n\n[Install](install.md) and [Run](run.md).'
mkdirSync(home)
git('init', '-q')
writeFileSync(join(home, 'README.md'), baseline)
writeFileSync(join(home, 'install.md'), '# Install')
writeFileSync(join(home, 'run.md'), '# Run')
git('add', '.')
git('-c', 'user.name=Garden fixture', '-c', 'user.email=garden@example.test', 'commit', '-qm', 'Seed checkout')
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
  const scan = page.getByRole('button', { name: 'Find cleanup wins' })
  await scan.click()
  const recommendations = page.getByRole('region', { name: 'Cleanup recommendations' })
  const improved = page.getByRole('region', { name: 'What improved' })
  await expect(recommendations.getByText(/Estimated: 2 broken destinations → 0/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Serve this round' })).toBeHidden()
  await expect(recommendations.getByText('old-install.md', { exact: true })).toBeHidden()
  await recommendations.getByText('Why this?', { exact: true }).click()
  await expect(recommendations.getByText('old-install.md', { exact: true })).toBeVisible()
  await recommendations.getByRole('button', { name: 'Queue selected fixes' }).click()
  const preview = page.getByRole('region', { name: 'Batch preview' })
  await expect(preview.getByText(/Project: Garden proof/)).toBeVisible()
  await expect(preview.getByText('README.md', { exact: true })).toBeVisible()
  assert.equal(git('status', '--porcelain'), '')
  if (shots) await page.screenshot({ path: join(shots, 'garden-preview.png') })
  await preview.getByRole('button', { name: 'Confirm and queue fixes' }).click()
  await expect(improved.getByText('No verified gains yet.')).toBeVisible()
  await expect(improved.getByText(/In progress:/)).toBeVisible()
  const fixture = new Pack(packs, packId)
  try {
    const { task } = fixture.one('select task from library_garden_runs')
    // The paused fixture stands in for an agent completing the task. The UI runs the real filesystem check.
    fixture.run("update tasks set state='completed' where id=?", task)
    const check = improved.getByRole('button', { name: 'Check completed fixes' })
    await check.click()
    await expect(improved.getByText('No verified gains yet.')).toBeVisible()
    writeFileSync(join(home, 'README.md'), fixed)
    await check.click()
    await expect(improved.getByText(/Verified: README.md · 2 broken destinations → 0/)).toBeVisible()
    await improved.getByText('View verification evidence for README.md').click()
    await expect(improved.getByRole('button', { name: 'Open checked document' })).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'garden-verified.png') })
    await scan.click()
    await expect(recommendations.getByText(/No broken local Markdown links found/)).toBeVisible()
  } finally {
    fixture.db.close()
  }
  console.log('PASS seeded cleanup scan, read-only batch preview, independent verification, and empty rescan')
} finally {
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
}
