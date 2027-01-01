import { DatabaseSync } from 'node:sqlite'
import { expect } from '@playwright/test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { feedbackFixture, navigation, topic } from '../tests/fixtures/sage-cases.ts'
import { recordSageStep, sageOutcomes, followupDelay } from '../runtime/workshop/sage-outcomes.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('feedback-proof-')
const { p, w, review, observe, close } = feedbackFixture(join(profile, 'packs'))
const id = w.id
const dbPath = p.db.location()!
const hidden = review(
  'release-verification',
  'Shipping was recommended without checking test results.',
  'evaluation',
  'Ask for a release decision while tests are pending.',
)
review(
  'handoff-receipts',
  'Handoffs repeatedly went unverified.',
  'skill',
  'After a handoff, check the destination for a receipt.',
)
review(topic, 'Opening a notification briefly shows the old conversation.', 'product', navigation)
const { version } = sageOutcomes(w).items[0]
const start = Date.now() - followupDelay - 60000
recordSageStep(w, { version, revision: 0, action: 'reproduced', evidence: 'Saw the old thread on cold launch.' }, start)
recordSageStep(
  w,
  {
    version,
    revision: 1,
    action: 'fixed',
    build: 'a'.repeat(40),
    destination: 'synthetic/repo#17',
    evidence: 'Wait for the destination before drawing the transcript.',
  },
  start,
)
const target = sageOutcomes(w).items[0].target!
const first = await observe(target, start)
recordSageStep(
  w,
  {
    version,
    revision: 2,
    action: 'passed',
    proof: first,
    evidence: 'First visible frame showed the intended message.',
  },
  start,
)
const second = await observe(target, start + followupDelay)
w.run('update pack set paused=1')
close()
const app = await launchDesktop(profile)
try {
  // Keep the operating system clipboard untouched in this profile.
  await app.evaluate(({ clipboard }) => {
    let text = ''
    clipboard.writeText = async (value) => {
      text = value
    }
    clipboard.readText = async () => text
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(9000)
  await page.setViewportSize({ width: 1360, height: 980 })
  await page.getByRole('button', { name: 'Workshop', exact: true }).click({ timeout: 45000 })
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', id)
  const panel = page.getByRole('region', { name: 'Sage feedback', exact: true })
  const points = panel.locator('dl div').filter({ hasText: 'Sage points' }).locator('dd')
  await expect(points).toHaveText('0', { timeout: 30000 })
  await panel.getByRole('button', { name: /ios notification navigation/i }).click()
  await expect(panel.getByText(navigation)).toBeVisible()
  await panel.getByRole('button', { name: 'Copy issue draft with regression check' }).click()
  await expect(panel.getByText('Issue draft copied')).toBeVisible()
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain(navigation)
  await panel.getByLabel('Verification receipt').selectOption(second)
  await panel.locator('textarea').fill('Replayed on the test phone. The target thread opened first.')
  await panel.getByRole('button', { name: 'Confirm it still works' }).click()
  await expect(points).toHaveText('1')
  if (process.argv[2]) await page.screenshot({ path: join(process.argv[2], 'feedback.png') })
  await page.setViewportSize({ width: 570, height: 940 })
  await panel.getByRole('button', { name: 'It failed again' }).click()
  await panel.locator('textarea').fill('Cold launch showed the previous thread after an update.')
  await panel.getByRole('button', { name: 'Record a regression' }).click()
  await expect(points).toHaveText('0')
  await expect(panel.getByText('Failed again').first()).toBeVisible()
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2)
  if (process.argv[2]) await page.screenshot({ path: join(process.argv[2], 'regression.png') })
  await panel.getByRole('button', { name: /Judgment test 1/ }).click()
  await expect(panel.getByText('release verification')).toBeVisible()
  await expect(panel.getByText(/ios notification navigation/i)).toHaveCount(0)
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare('insert into hidden_messages(event) values(?)').run(hidden.source)
  } finally {
    db.close()
  }
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(panel.getByText('release verification')).toHaveCount(0)
  await expect(panel.getByText('No cases of this type.')).toBeVisible()
  console.log(
    'Sage desktop proof passed. Withdrawal on wake, Draft, recheck, regression, points 0 → 1 → 0, filter and narrow layout.',
  )
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
