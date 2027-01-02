import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

assert.equal(process.platform, 'darwin', 'Run this proof in the Mac desktop app')
const profile = tempRoot('wolfpack-global-search-shortcut-')
const pack = new Pack(join(profile, 'packs'), randomUUID(), 'Search shortcut proof')
let app: Awaited<ReturnType<typeof launchDesktop>> | undefined
try {
  const thread = pack.agent('Bolt', 'Engineer', 'B', { provider: 'ollama', model: 'fixture' })
  pack.run('update pack set paused=1')
  app = await launchDesktop(profile)
  const page = await app.firstWindow()
  await expect(page.getByRole('navigation', { name: 'Packs', exact: true })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Search shortcut proof', exact: true }).click()
  await page.getByRole('button', { name: 'Chat with Bolt', exact: true }).first().click()
  const draft = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(draft).toHaveAttribute('data-thread', thread)
  const text = 'Keep this draft unsent.'
  await draft.fill(text)
  await expect(draft).toBeFocused()
  const ownerEvents = () => pack.rows("select id from events where thread=? and author='owner'", thread)
  const before = ownerEvents()
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true })
  const query = palette.getByRole('combobox', { name: 'Find an agent, message or command', exact: true })
  const find = page.getByRole('dialog', { name: 'Find in Bolt’s chat', exact: true })
  const shortcut = 'Meta+Shift+F'

  await page.keyboard.press(shortcut)
  await expect(query).toBeFocused()
  await expect(find).toHaveCount(0)
  await page.keyboard.type('Bolt')
  await expect(query).toHaveValue('Bolt')
  await page.keyboard.press(shortcut)
  await expect(palette).toHaveCount(1)
  await expect(query).toBeFocused()
  await expect(query).toHaveValue('Bolt')
  await page.keyboard.press('Escape')
  await expect(palette).toHaveCount(0)
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue(text)
  assert.deepEqual(ownerEvents(), before)
  console.log(
    'Chat: shortcut focused the existing search; repeat retained the query; the draft stayed unchanged and unsent.',
  )

  await page.keyboard.press('Meta+f')
  await expect(find).toBeVisible()
  await expect(palette).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(find).toHaveCount(0)
  console.log('Chat: Command+F still opened only conversation Find.')

  const settings = page.getByRole('button', { name: 'App Settings', exact: true })
  await settings.click()
  await expect(settings).toHaveAttribute('aria-current', 'page')
  await expect(draft).toHaveCount(0)
  await page.keyboard.press(shortcut)
  await expect(query).toBeFocused()
  await page.keyboard.type('settings')
  await expect(query).toHaveValue('settings')
  console.log('App Settings: the same search opened and accepted typing immediately.')
} finally {
  await app?.close()
  pack.db.close()
  rmSync(profile, { recursive: true, force: true })
}
