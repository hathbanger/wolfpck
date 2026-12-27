import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect, type ElectronApplication } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const proof = resolve('.build/link-preview-proof')
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-link-preview-'))
const pack = randomUUID()
let app: ElectronApplication | undefined
mkdirSync(proof, { recursive: true })
try {
  const p = new Pack(join(profile, 'packs'), pack, 'Link fixture')
  p.run('update pack set paused=1')
  const thread = p.agent('Ada', 'Desktop fixture', 'A', { provider: 'codex-account', model: 'gpt-6.1-sol' })
  const member = p.one('select owner from threads where id=?', thread).owner
  p.event(thread, null, 'owner', 'text', { text: 'Read https://example.com/ first.' })
  p.event(thread, null, member, 'text', { text: 'Also https://example.org/ is related.' })
  p.db.close()
  app = await _electron.launch({
    args: ['.'],
    env: {
      HOME: profile,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_NODE: process.execPath,
    },
    timeout: 60000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.locator('[data-pack-choice][aria-label="Link fixture"]').click()
  await page.getByRole('button', { name: 'Chat with Ada', exact: true }).first().click()
  const cards = page.locator('.link-preview')
  await expect(cards.filter({ hasText: 'Example Domain' })).toBeVisible({ timeout: 30000 })
  await expect(cards).toHaveCount(1)
  await page.screenshot({ path: join(proof, 'sent.png') })
  await page
    .locator('.composer textarea, .composer [contenteditable="true"], textarea')
    .last()
    .fill('Try https://github.com/nodejs/node today')
  await expect(page.locator('a.link-preview').filter({ hasText: 'nodejs/node' })).toBeVisible({ timeout: 30000 })
  const typed = await page.locator('textarea').last().boundingBox()
  const card = await page.locator('a.link-preview').last().boundingBox()
  expect(typed!.y).toBeGreaterThanOrEqual(card!.y + card!.height)
  expect(typed!.width).toBeGreaterThan(card!.width / 2)
  await page.screenshot({ path: join(proof, 'composer.png') })
  console.log(
    'Link previews passed: owner links show a card, an agent reply does not, and the composer previews before sending',
  )
} catch (error) {
  await app
    ?.windows()[0]
    ?.screenshot({ path: join(proof, 'failed.png') })
    .catch(() => {})
  throw error
} finally {
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
