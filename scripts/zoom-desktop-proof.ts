// Changes zoom from Settings and the View menu in a disposable profile, then restarts to check it stays.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type ElectronApplication } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('wolfpack-zoom-')
const pack = new Pack(join(profile, 'packs'), randomUUID(), 'Test Pack')
pack.agent('Rowan', 'Coordinate delivery', 'R', { provider: 'ollama', model: 'fixture' })
pack.db.close()

const factor = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())
const near = async (app: ElectronApplication, want: number) =>
  expect.poll(async () => Math.abs((await factor(app)) - want) < 0.001, { timeout: 8000 }).toBe(true)
const menu = (app: ElectronApplication, id: string) =>
  app.evaluate(({ Menu }, item) => {
    Menu.getApplicationMenu()!.getMenuItemById(item)!.click()
  }, id)

// Playwright screenshots ignore page zoom, so capture the window itself.
async function shot(app: ElectronApplication, name: string) {
  if (!process.env.ZOOM_PROOF_SHOTS) return
  await new Promise((done) => setTimeout(done, 400))
  const png = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true }))
      .toPNG()
      .toString('base64'),
  )
  writeFileSync(join(process.env.ZOOM_PROOF_SHOTS, name), Buffer.from(png, 'base64'))
}

let app = await launchDesktop(profile)
try {
  let page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  const openSettings = async () => {
    await page.getByRole('button', { name: 'App Settings', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Zoom', exact: true })).toBeVisible({ timeout: 10000 })
  }
  const choice = (name: string) => page.getByRole('group', { name: 'Zoom' }).getByRole('button', { name, exact: true })
  const selected = (name: string) => expect(choice(name)).toHaveAttribute('aria-pressed', 'true', { timeout: 8000 })
  await page.getByRole('button', { name: 'Chat with Rowan', exact: true }).first().waitFor({ timeout: 30000 })
  await openSettings()
  await selected('Default')
  await near(app, 1)
  for (const [name, size] of [
    ['Small', 0.9],
    ['Large', 1.15],
    ['Extra large', 1.3],
  ] as const) {
    await choice(name).click()
    await selected(name)
    await near(app, size)
    const spill = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    assert.ok(spill <= 0, `${name} spills ${spill}px sideways`)
    await shot(app, `zoom-${size}.png`)
  }
  const smallest = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setSize(300, 300)
    return { size: win.getSize(), minimum: win.getMinimumSize() }
  })
  assert.deepEqual(smallest.minimum, [546, 572])
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  await shot(app, 'zoom-narrow.png')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1240, 820))
  await menu(app, 'zoom-larger')
  await near(app, 1.3)
  await menu(app, 'zoom-smaller')
  await near(app, 1.15)
  await selected('Large')
  await menu(app, 'zoom-default')
  await near(app, 1)
  await selected('Default')
  await choice('Extra large').click()
  await near(app, 1.3)
  await app.close()

  app = await launchDesktop(profile)
  page = await app.firstWindow()
  await page.getByRole('button', { name: 'Chat with Rowan', exact: true }).first().waitFor({ timeout: 30000 })
  await near(app, 1.3)
  await shot(app, 'zoom-restart.png')
  console.log('Verified four zoom sizes, the View menu, the smallest window, and restart.')
} finally {
  await app.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
