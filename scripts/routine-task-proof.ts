import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const shot = process.argv[2]
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-routine-proof-'))
const pack = new Pack(join(profile, 'packs'), randomUUID(), 'Routine proof')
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
  await page.setViewportSize({ width: 1300, height: 900 })
  await page.locator(`[data-pack-choice="${pack.id}"]`).click({ timeout: 30000 })
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', pack.id)
  await page.keyboard.press('Meta+k')
  await page.getByRole('combobox').fill('Routines')
  await page.getByRole('option', { name: /Routines/ }).first().click()
  const routines = page.getByRole('article', { name: 'Pack routines' })
  await routines.getByRole('button', { name: /New routine/ }).click()
  const form = routines.getByRole('region', { name: 'New routine' })
  await form.getByRole('button', { name: /Code garden round/ }).click()
  await expect(form.getByRole('textbox', { name: /What should the agent do/ })).toHaveValue(/^Code garden round\./)
  if (shot) await page.screenshot({ path: join(shot, 'routine-form.png') })
  await form.getByRole('button', { name: /Schedule for Dibs/ }).click()
  const row = routines.getByRole('button', { name: /^Code garden round\./ })
  await expect(row).toBeVisible()
  await expect(routines.getByText('Dibs · Every week')).toBeVisible()
  if (shot) await page.screenshot({ path: join(shot, 'routine-list.png') })
  console.log('PASS the owner scheduled the weekly code garden round for Dibs from the Routines view')
} finally {
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
}
