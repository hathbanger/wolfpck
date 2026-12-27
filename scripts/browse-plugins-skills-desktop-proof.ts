import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'

// Run after a renderer build. Reads the public plugin catalog and skill collections. Makes no provider calls.
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-browse-'))
const capture = process.env.WOLFPACK_BROWSE_CAPTURE
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
let db: DatabaseSync | undefined
const pack = randomUUID()
try {
  mkdirSync(join(profile, '.claude/skills/tidy-notes'), { recursive: true })
  writeFileSync(
    join(profile, '.claude/skills/tidy-notes/SKILL.md'),
    '---\nname: tidy-notes\ndescription: Tidy meeting notes into decisions and next steps.\n---\nList decisions first.\n',
  )
  const p = new Pack(join(profile, 'packs'), pack, 'Browse fixture')
  p.run('update pack set paused=1')
  p.agent('Ada', 'Desktop fixture', 'A', { provider: 'ollama', model: 'fixture' })
  createWorkshop(join(profile, 'packs'), new Set([p]), developmentCheckout).db.close()
  p.db.close()

  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: profile,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_NODE: process.execPath,
    },
    timeout: 40_000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  const shot = (name: string) => capture && page.screenshot({ path: join(capture, name + '.png') })
  await page.locator('[data-pack-choice][aria-label="Browse fixture"]').click({ timeout: 40_000 })
  await page.getByRole('button', { name: 'Chat with Ada', exact: true }).first().click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Browse plugins and skills' })
  const slow = { timeout: 45_000 }

  await composer.fill('/')
  await expect(page.getByRole('option').filter({ hasText: '/plugins' })).toBeVisible()
  await shot('1-slash')
  await page.getByRole('option').filter({ hasText: '/skills' }).click()
  await expect(composer).toHaveValue('')
  await expect(dialog.getByRole('region', { name: 'anthropics/skills' })).toBeVisible(slow)
  await shot('2-skills')
  await dialog.getByRole('button', { name: 'Install tidy-notes', exact: true }).click()
  await expect(dialog.getByLabel('SKILL.md')).toContainText('List decisions first.')
  await shot('3-skill-review')
  await dialog.getByRole('button', { name: 'Install', exact: true }).click()
  const toggle = dialog.getByRole('switch', { name: '/tidy-notes', exact: true })
  await expect(toggle).toBeChecked(slow)
  await shot('4-skill-installed')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await composer.fill('/tidy')
  await expect(page.getByRole('option').filter({ hasText: '/tidy-notes' })).toBeVisible()

  await composer.fill('/skills https://github.com/anthropics/skills/tree/main/skills/internal-comms')
  await composer.press('Enter')
  await dialog.getByRole('button', { name: 'Install internal-comms', exact: true }).click(slow)
  await dialog.getByRole('button', { name: 'Install', exact: true }).click(slow)
  await expect(dialog.getByRole('button', { name: 'View internal-comms', exact: true })).toBeVisible(slow)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()

  await composer.fill('/skills')
  await composer.press('Enter')
  await toggle.uncheck()
  await expect(toggle).not.toBeChecked()

  await dialog.getByRole('tab', { name: 'Plugins', exact: true }).click()
  await expect(dialog.getByRole('list', { name: 'Plugins' })).toBeVisible(slow)
  await shot('5-plugins')
  await dialog.getByRole('button', { name: 'Install Uptime', exact: false }).first().click()
  await expect(dialog.getByRole('button', { name: 'Install for Browse fixture', exact: true })).toBeVisible(slow)
  await shot('6-plugin-review')
  await dialog.getByRole('button', { name: 'Install for Browse fixture', exact: true }).click(slow)
  const plugin = dialog.getByRole('switch', { name: /^Uptime.* in Browse fixture$/ })
  await expect(plugin).toBeChecked(slow)
  await shot('7-plugin-installed')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()

  await composer.fill('/')
  await expect(page.getByRole('option').filter({ hasText: '/internal-comms' })).toBeVisible()
  await expect(page.getByRole('option').filter({ hasText: '/tidy-notes' })).toHaveCount(0)
  db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), { readOnly: true })
  assert.equal(db.prepare('select count(*) n from tasks').get()?.n, 0)
  console.log(
    JSON.stringify({ skillFromMac: true, skillFromGitHub: true, turnedOff: true, plugin: true, tasksStarted: 0 }),
  )
} catch (error) {
  const page = app?.windows()[0]
  if (capture) await page?.screenshot({ path: join(capture, 'failure.png') }).catch(() => {})
  console.error(
    await page
      ?.getByRole('dialog')
      .innerText()
      .catch(() => ''),
  )
  throw error
} finally {
  db?.close()
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
