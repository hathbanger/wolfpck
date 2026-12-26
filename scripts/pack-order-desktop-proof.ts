import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect, type Page } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-order-'))
for (const name of ['Alder', 'Birch', 'Cedar']) {
  const p = new Pack(join(profile, 'packs'), randomUUID(), name)
  p.agent('Rowan', 'Coordinate delivery', 'R', { provider: 'ollama', model: 'fixture' })
  p.db.close()
}
const launch = () =>
  _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: profile,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: process.argv.includes('--visible') ? '' : 'hidden',
    },
  })
const names = (page: Page) =>
  page.locator('[data-pack-choice]').evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')!))
const shows = (page: Page, order: string[]) => expect.poll(() => names(page), { timeout: 15000 }).toEqual(order)
async function drag(page: Page, from: string, to: string, edge: 'before' | 'after') {
  const source = (await page.locator(`[data-pack-choice][aria-label="${from}"]`).boundingBox())!
  const target = (await page.locator(`[data-pack-choice][aria-label="${to}"]`).boundingBox())!
  const y = target.y + (edge === 'before' ? 5 : target.height - 5)
  const x = source.x + source.width / 2,
    startY = source.y + source.height / 2
  const input = await page.context().newCDPSession(page)
  await input.send('Input.setInterceptDrags', { enabled: true })
  const started = new Promise<any>((done, fail) => {
    const timer = setTimeout(() => fail(new Error('The Pack did not start dragging.')), 8000)
    input.once('Input.dragIntercepted', (event) => {
      clearTimeout(timer)
      done(event.data)
    })
  })
  const mouse = (type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', y: number) =>
    input.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: type === 'mouseMoved' && y === startY ? 'none' : 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
    })
  await mouse('mousePressed', startY)
  await mouse('mouseMoved', startY + 6)
  await mouse('mouseMoved', startY + 12)
  const data = await started
  const over = { x: target.x + target.width / 2, y, data }
  await input.send('Input.dispatchDragEvent', { type: 'dragEnter', ...over })
  await input.send('Input.dispatchDragEvent', { type: 'dragOver', ...over })
  await expect(page.locator(`[data-drop-edge="${edge}"]`)).toHaveCount(1)
  if (process.env.PACK_ORDER_SHOT) await page.screenshot({ path: process.env.PACK_ORDER_SHOT })
  await input.send('Input.dispatchDragEvent', { type: 'drop', ...over })
  await mouse('mouseReleased', y)
  await input.detach()
  await expect(page.locator('[data-drop-edge]')).toHaveCount(0)
}

async function railOrder(page: Page) {
  const labels = await page
    .locator('#packs-rail button')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')!))
  assert.deepEqual(labels.slice(1, 3), ['Command Center', 'Workshop'])
  assert.deepEqual(labels.slice(3, 6), await names(page))
  assert.equal(labels.at(-1), 'App Settings')
}

let app = await launch()
try {
  let page = await app.firstWindow()
  await expect(page.locator('[data-pack-choice]')).toHaveCount(3, { timeout: 30000 })
  const [a, b, c] = await names(page)
  await railOrder(page)
  if (process.env.PACK_RAIL_SHOTS) await page.screenshot({ path: process.env.PACK_RAIL_SHOTS + '-narrow.png' })
  const current = () =>
    page
      .locator('[data-pack-choice][aria-current="true"]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')))
  const open = await current()
  await drag(page, c, a, 'before')
  await shows(page, [c, a, b])
  assert.deepEqual(await current(), open)
  await page.getByRole('button', { name: 'Expand Packs rail', exact: true }).click()
  await railOrder(page)
  if (process.env.PACK_RAIL_SHOTS) await page.screenshot({ path: process.env.PACK_RAIL_SHOTS + '-wide.png' })
  await drag(page, c, b, 'after')
  await shows(page, [a, b, c])
  for (const [key, order] of [
    ['Alt+ArrowUp', [a, c, b]],
    ['Alt+ArrowUp', [c, a, b]],
    ['Alt+ArrowDown', [a, c, b]],
  ] as const) {
    if (key === 'Alt+ArrowUp') await page.locator(`[data-pack-choice][aria-label="${c}"]`).focus()
    await page.keyboard.press(key)
    await shows(page, [...order])
    await expect(page.locator(`[data-pack-choice][aria-label="${c}"]`)).toBeFocused()
  }
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await shows(page, [a, c, b])
  await page.locator(`[data-pack-choice][aria-label="${b}"]`).click()
  await expect(page.locator(`[data-pack-choice][aria-label="${b}"]`)).toHaveAttribute('aria-current', 'true')
  await page.getByRole('button', { name: 'Command Center', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Command Center', exact: true })).toBeVisible({ timeout: 15000 })
  if (process.env.PACK_RAIL_SHOTS) await page.screenshot({ path: process.env.PACK_RAIL_SHOTS + '-center.png' })
  if (process.env.PACK_RAIL_SHOTS) {
    await page.locator(`[data-pack-choice][aria-label="${b}"]`).click()
    await page.locator('#workspace-toggle').click()
    await expect(page.locator('.workspace-link').filter({ hasText: 'Command Center' })).toBeVisible()
    await page.screenshot({ path: process.env.PACK_RAIL_SHOTS + '-tools.png' })
  }
  console.log(
    'Verified Command Center and Workshop above the Packs, Pack drag in both rail widths, keyboard moves, and order after restart.',
  )
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
