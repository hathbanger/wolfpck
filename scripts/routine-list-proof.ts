import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { createOwnerRoutine, controlOwnerRoutine } from '../runtime/owner-routines.ts'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('routine-list-')
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Release team')
const member = (name: string) =>
  p.one(
    'select owner from threads where id=?',
    p.agent(name, 'Review work', name[0], { provider: 'ollama', model: 'fixture' }),
  ).owner
const patch = member('Patch'),
  triage = member('Triage'),
  hb = member('HB'),
  forge = member('Forge'),
  flint = member('Flint')
const now = Date.now(),
  minute = 60_000
function add(member: string, instruction: string, minutes: number, everyMinutes = 1440) {
  const firstAt = now + minutes * minute
  return createOwnerRoutine(p, { member, instruction, firstAt, everyMinutes }, Math.min(now, firstAt))
}
const pending = add(flint, 'Confirm the rollout window', -20)
const task = dispatchChatRoutine(p, now, pending.id)
assert.ok(task)
p.run("update tasks set state='waiting_for_input' where id=?", task)
add(hb, 'Did fixed CLI errors return?', -10, 10080)
add(triage, 'Flag newly unsupported CLI handoffs', -5, 10080)
add(patch, 'Retest updated fixes and related features', -1)
add(hb, 'Back up five PR watches', 14, 15)
add(forge, 'Did assessments on delivery estimates arrive?', 30, 10080)
add(flint, 'Verify the latest staging PR changes', 60)
add(forge, 'Which staged features should move forward?', 90)
add(triage, 'Flag payments with unclear outcomes', 105, 60)
add(hb, 'Did side sessions meet their goals?', 125)
add(triage, 'Sentry and open PRs', 160)
add(triage, 'GitHub issue triage', 180)
add(patch, 'Check release notes against the latest release candidate', 1440)
add(flint, 'Summarize staging gaps', 1500)
add(forge, 'Review weekly delivery estimates', 4320, 10080)
const paused = add(hb, 'Follow up on the handoff', 1540)
controlOwnerRoutine(p, paused.id, { action: 'pause', revision: 0 })
p.run('update pack set paused=1')
p.db.close()
const app = await launchDesktop(profile)
const page = await app.firstWindow()
try {
  page.setDefaultTimeout(15000)
  await page.setViewportSize({ width: 1350, height: 1000 })
  await page.locator('[data-pack-choice="' + p.id + '"]').click({ timeout: 30000 })
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', p.id)
  await page.getByRole('button', { name: 'Workspace tools', exact: true }).click()
  await page.getByRole('button', { name: 'Routines', exact: true }).click()
  const panel = page.getByRole('article', { name: 'Pack routines' })
  await panel.getByRole('button', { name: /^Routines 16$/ }).click()
  await expect(panel.getByText('This Pack is paused.', { exact: false })).toBeVisible()
  const list = panel.getByRole('list', { name: 'Current routines' })
  const rows = list.getByRole('listitem')
  await expect(rows).toHaveCount(12)
  const snap = async (name: string) => {
    assert.ok(
      await panel.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 && el.parentElement!.scrollWidth <= el.parentElement!.clientWidth + 1,
      ),
    )
    if (process.argv[2]) await page.screenshot({ path: join(process.argv[2], name + '.png'), animations: 'disabled' })
  }
  await snap('routines')
  await expect(rows.first()).toContainText('Needs input')
  await expect(list.getByText('Due now', { exact: true })).toHaveCount(3)
  await expect(list.locator('[data-wolf]')).toHaveCount(12)
  await panel.getByRole('button', { name: /Show more/ }).click()
  await expect(rows).toHaveCount(16)
  const wolf = panel.getByRole('combobox', { name: 'Filter by wolf' })
  const status = panel.getByRole('combobox', { name: 'Filter by status' })
  const search = panel.getByRole('searchbox', { name: 'Find a routine' })
  await wolf.selectOption({ label: 'HB' })
  await expect(status.locator('option[value="Due now"]')).toHaveText('Due now (1)')
  await status.selectOption('Due now')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Did fixed CLI errors return?')
  await search.fill('staging')
  await expect(panel.getByText('No matching routines')).toBeVisible()
  await panel.getByRole('button', { name: 'Clear filters' }).click()
  await expect(rows).toHaveCount(12)
  await page.getByRole('button', { name: 'Close workspace drawer' }).click()
  await page.setViewportSize({ width: 490, height: 925 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await snap('routines-narrow')
  await search.fill('follow up')
  await status.selectOption('Paused')
  const row = list.getByRole('button', { name: 'Follow up on the handoff', exact: true })
  await row.click()
  const detail = list.getByRole('region', { name: 'Follow up on the handoff details' })
  await expect(detail.getByRole('button', { name: 'Resume' })).toBeVisible()
  await detail.getByRole('button', { name: 'Edit schedule' }).click()
  await expect(detail.getByRole('form', { name: 'Edit task routine schedule' })).toBeVisible()
  await snap('routines-detail')
  await detail.getByRole('button', { name: 'Cancel edit' }).click()
  const instruction = detail.getByRole('textbox')
  await instruction.fill('Check the last handoff receipt')
  await detail.getByRole('button', { name: 'Resume' }).focus()
  await page.keyboard.press('Enter')
  await expect(panel.getByText('Routine resumed.')).toBeVisible()
  await expect(instruction).toHaveValue('Check the last handoff receipt')
  const outside = list.getByRole('heading', { name: 'Outside filters' })
  await expect(outside).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Pause' })).toBeFocused()
  await snap('routines-filtered')
  await status.selectOption('Scheduled')
  await expect(outside).toHaveCount(0)
  await detail.getByRole('button', { name: 'Pause' }).focus()
  await page.keyboard.press('Enter')
  await expect(detail.getByRole('button', { name: 'Resume' })).toBeFocused()
  await expect(outside).toBeVisible()
  await expect(instruction).toHaveValue('Check the last handoff receipt')
  await row.click()
  await expect(rows).toHaveCount(0)
  await expect(outside).toHaveCount(0)
  await panel.getByRole('button', { name: /^Past / }).click()
  await panel.getByRole('button', { name: /^Routines 16$/ }).click()
  await expect(search).toHaveValue('')
  await expect(rows).toHaveCount(12)
  console.log(
    'PASS grouped routines, due vs input, portraits, combined filtering, paging, editing, pause and resume, navigation and narrow layout',
  )
} catch (error) {
  if (process.argv[2]) await page.screenshot({ path: join(process.argv[2], 'problem.png') })
  throw error
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
