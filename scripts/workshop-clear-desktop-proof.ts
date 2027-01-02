import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect } from '@playwright/test'
import { settleOwnerActions, trackOwnerAction } from '../runtime/owner-actions.ts'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('workshop-clear-')
const capture = process.argv[2]
if (capture) mkdirSync(capture, { recursive: true })
const base = join(profile, 'packs')
const shop = new Pack(base, randomUUID(), 'Storefront')
const w = createWorkshop(base, new Set([shop]), developmentCheckout)
const dbPath = w.db.location()!
const { dexter, thread } = workshopIdentity(w)!
const history = new Map<string, string>()
function report(key: string, title: string, text: string) {
  const task = w.message(thread, title)
  trackOwnerAction(w, { key, kind: 'fix', label: 'Fix it', title, pack: w.id, thread, task, source: '' })
  const reply = 'Done: ' + text
  history.set(w.event(thread, task, dexter, 'text', { text: reply }), reply)
  w.run("update tasks set state='completed' where id=?", task)
}
const single = 'Check the receipt'
const group = 'Check the caption'
const other = 'Check the image'
report('auto:0123456789abcdef0123:0:0', single, 'Verified the receipt.')
report('auto:abcdef0123456789abcd:1:1770000000000', group, 'Verified the caption.')
report(randomUUID(), group, 'Verified the caption again.')
report(randomUUID(), other, 'Verified the image.')
settleOwnerActions(w, [w, shop])
for (const pack of [w, shop]) {
  pack.run('update pack set paused=1')
  pack.db.close()
}
const app = await launchDesktop(profile)
const db = new DatabaseSync(dbPath, { readOnly: true })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.setViewportSize({ width: 1600, height: 1100 })
  const fixes = page.getByRole('list', { name: 'Your fixes' })
  const row = (title: string) => fixes.getByRole('listitem').filter({ hasText: title })
  const open = async () => {
    await page.getByRole('button', { name: 'Workshop', exact: true }).click({ timeout: 45000 })
    await expect(row(other)).toBeVisible({ timeout: 15000 })
  }
  const shot = async (name: string) => {
    if (!capture) return
    await fixes.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(capture, name + '.png'), animations: 'disabled', scale: 'css' })
  }
  await open()
  await expect(row(single)).toContainText('1 report')
  await expect(row(group)).toContainText('2 reports')
  await shot('before')
  const dismissed: number[] = []
  for (const title of [single, group]) {
    const current = row(title)
    await expect(current).toContainText('Fixed')
    await current.getByRole('button', { name: 'Clear ' + title, exact: true }).click()
    await expect
      .poll(async () => (await current.count()) === 0 || (await current.getByText('Invalid request').isVisible()))
      .toBe(true)
    dismissed.push(Number(db.prepare('select count(*) n from howl_actions where dismissed=1').get()!.n))
    await shot(title === single ? 'single' : 'group')
    if (title === single) await expect(row(group)).toContainText('2 reports')
    await expect(row(other)).toBeVisible()
  }
  assert.deepEqual(dismissed, [1, 3], 'Clear dismisses one report then both reports in the group')
  await row(other).getByRole('button', { name: 'Open chat', exact: true }).click()
  await expect(page.locator('.transcript').getByText('Done: Verified the image.', { exact: true })).toBeVisible()
  await open()
  await expect(fixes.getByRole('listitem')).toHaveCount(1)
  await expect(row(other).getByRole('button', { name: 'Open chat' })).toBeEnabled()
  for (const [id, text] of history)
    assert.equal(db.prepare("select json_extract(body,'$.text') text from events where id=?").get(id)!.text, text)
  console.log(
    'PASS single automatic report, mixed group, unrelated Open chat, Workshop reopen, all four replies preserved',
  )
} finally {
  db.close()
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
