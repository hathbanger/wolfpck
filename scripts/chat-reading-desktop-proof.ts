import { publishPage } from '../runtime/pages.ts'
import { routineLeadershipReports, syncRoutineLeadershipReports } from '../runtime/routine-page-reports.ts'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect } from '@playwright/test'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { SideQuestTitles } from '../runtime/side-titles.ts'
import { setSideSessions } from '../runtime/side-sessions.ts'
import { saveTeammateProfile } from '../runtime/teammate-profile.ts'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { Pack } from '../runtime/store.ts'
import { defaultPackColor } from '../runtime/pack-colors.ts'
import { finishConversationWork, trackConversationWork } from '../runtime/conversation-work.ts'
import { recordPublicTaskUpdate } from '../runtime/task-trace.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('wolfpack-chat-reading-')
const capture = process.argv[2]
if (capture) mkdirSync(capture, { recursive: true })
let app: Awaited<ReturnType<typeof launchDesktop>> | undefined
const id = Array.from({ length: 200 }, () => randomUUID()).find((id) => defaultPackColor(id) === 'sky')!
const p = new Pack(join(profile, 'packs'), id, 'Launch crew')
try {
  p.run('update pack set paused=1')
  const thread = p.agent('HathBot', 'Release lead', 'HB', { provider: 'ollama', model: 'fixture' })
  const other = p.agent('Flint', 'Engineer', 'F', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  setPackAlpha(p, p.one('select owner from threads where id=?', other).owner)
  saveTeammateProfile(p, member, 'Checkout, Rollbacks', 'Staging')
  setSideSessions(p, true)
  const next = Date.now() + 3600000
  const routine = createOwnerRoutine(p, {
    member,
    instruction: 'Summarize checkout results for the release.',
    everyMinutes: 60,
    firstAt: next,
    occurrences: null,
  }).id
  function exchange(question: string, reply: string, inThread = thread) {
    return p.tx(() => {
      const task = p.message(inThread, question)
      trackConversationWork(p, inThread, task, question)
      const row = p.one('select * from tasks where id=?', task)
      recordPublicTaskUpdate(p, task, 'Checked the release branch.', Date.now())
      const entry = p.event(inThread, task, row.owner, 'text', { text: reply })
      p.run("update tasks set state='completed' where id=?", task)
      finishConversationWork(p, row, 'completed')
      return entry
    })
  }
  exchange('Which branch is next?', 'The dashboard patch goes first.', other)
  exchange('Any unusual changes?', 'The original canary ran on the blue cluster.')
  for (let i = 1; i <= 76; i++)
    exchange('Check build ' + i, 'Build ' + i + ' passed its smoke test. The changes are ready for a review.')
  function report(text: string, slot: number) {
    const task = p.message(thread, 'Run checkout check')
    p.run("update tasks set state='completed' where id=?", task)
    p.run('insert into chat_routine_ticks values(?,?,?)', task, routine, slot)
    return p.event(thread, task, member, 'text', { text, routineId: routine, routine: 'Routine · ' + slot })
  }
  report('Previous check found four open reviews.', 1)
  const source = report(
    '**Two reviews are still open.** Flint is checking the checkout flow. Sage is reviewing the updated copy.',
    2,
  )
  const reportedTask = p.one('select task from events where id=?', source).task
  publishPage(p, member, reportedTask, {
    title: 'Release status',
    summary: 'Two reviews are still open.',
    sections: [{ heading: 'Review', body: 'Checkout review.' }],
  })
  routineLeadershipReports(p, routine, true)
  p.run('update pack set paused=0')
  syncRoutineLeadershipReports([p])
  p.run('update pack set paused=1')
  exchange(
    'What changed since the last run?',
    '**The checkout fix passed all 32 tests.** Flint approved it and closed the last technical blocker.\n\n- **Ready** · Checkout, receipts and the dashboard\n- **Waiting** · Sage’s final copy review',
  )
  const lastReply = exchange(
    'What would you do next?',
    'I’d keep the release on staging until Sage signs off. Then run one final smoke test against `main`.\n\n' +
      'Keep the receipts under review and note any unexpected results from the smoke test. '.repeat(6) +
      '\n\nThe five PRs are still being watched. No handoff is needed.',
  )
  const lastTask = p.one('select task from events where id=?', lastReply).task
  p.event(thread, lastTask, 'system', 'status', { inputBudgetCheckpoint: { input: 1521000, budget: 1500000 } })
  app = await launchDesktop(profile, process.env.WOLFPACK_APP ? {} : { WOLFPACK_DEV_RENDERER: resolve('dist') })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const shot = async (name: string) => {
    if (!capture) return
    await page.mouse.move(20, 300)
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(capture, name + '.png') })
  }
  await page.setViewportSize({ width: 1380, height: 940 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator(`[data-pack-choice="${id}"]`).click({ timeout: 20_000 })
  const open = (name: string) =>
    page
      .getByRole('button', { name: 'Chat with ' + name, exact: true })
      .first()
      .click()
  await open('HathBot')
  const chat = page.locator('.chat-stage .transcript')
  await expect(chat.getByText('The five PRs', { exact: false })).toBeVisible()
  await expect(chat.getByRole('button', { name: /Work record|Read full reply|Show less/ })).toHaveCount(0)
  const questions = page.getByRole('group', { name: 'Ask HathBot' })
  await expect(questions.getByRole('button')).toHaveCount(4)
  const finder = page.getByRole('button', { name: 'Find in chat', exact: true })
  await expect(finder).toHaveCount(1)
  await shot('regular')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('dark')
  await page.setViewportSize({ width: 620, height: 680 })
  expect(await questions.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await shot('narrow')
  await page.setViewportSize({ width: 1380, height: 940 })
  await page.emulateMedia({ colorScheme: 'light' })
  const dock = page.locator('.chat-composer-dock')
  const composer = dock.locator('.composer > textarea')
  await open('Flint')
  await expect(page.getByRole('group', { name: 'Ask Flint' })).toHaveCount(0)
  const copy = chat.getByRole('button', { name: 'Follow up on report' })
  await copy.click()
  const modal = page.getByRole('dialog', { name: 'Follow up on a report' })
  await expect(modal).toContainText('HathBot')
  await expect(modal).toContainText('Release status')
  await modal.getByRole('button', { name: 'Cancel' }).click()
  await expect(finder).toHaveCount(1)
  await open('HathBot')
  await expect(questions).toBeVisible()
  await composer.fill('Draft stays here.')
  await questions.getByRole('button').first().click()
  await expect(composer).toHaveValue(/^Draft stays here\.\n\nThinking about “Checkout”/)
  await expect(composer).toBeFocused()
  const draft = await composer.inputValue()
  await questions.getByRole('button').first().click()
  await expect(composer).toHaveValue(draft)
  await page
    .getByLabel('Choose chat attachments')
    .setInputFiles([{ name: 'checklist.txt', mimeType: 'text/plain', buffer: Buffer.from('draft') }])
  await expect(dock.getByText('checklist.txt')).toBeVisible()
  const details = chat.getByRole('button', { name: 'Work details' }).last()
  const checkpoint = chat.getByText(/1521K input tokens/)
  await expect(checkpoint).toHaveCount(0)
  await details.press('Enter')
  await expect(details).toHaveAttribute('aria-expanded', 'true')
  await expect(chat.getByText('Checked the release branch.').last()).toBeVisible()
  await expect(checkpoint).toBeVisible()
  await shot('details')
  await page.keyboard.press('Escape')
  await expect(details).toBeFocused()
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await expect(checkpoint).toHaveCount(0)
  await page.keyboard.press('Control+f')
  const find = page.getByRole('dialog', { name: 'Find in HathBot’s chat' })
  await expect(find).toBeVisible()
  await find.getByRole('combobox').fill('dashboard')
  await expect(find.getByRole('option')).toHaveCount(1)
  await find.getByRole('button', { name: 'You', exact: true }).click()
  await expect(find.getByText('No matching messages.', { exact: false })).toBeVisible()
  await find.getByRole('button', { name: 'HathBot', exact: true }).click()
  await find.getByRole('combobox').fill('release')
  await expect(find.getByRole('option').first()).toBeVisible()
  await shot('find')
  await find.getByRole('combobox').fill('original canary')
  await expect(find.getByRole('option')).toHaveCount(1)
  await find.getByRole('combobox').press('Enter')
  const landed = chat.locator('article[data-chat-landing]').filter({ hasText: 'original canary' })
  await expect(landed).toBeInViewport({ timeout: 15000 })
  await expect(landed.getByRole('button', { name: 'Work details' })).toBeVisible()
  await expect(landed).toBeFocused()
  await page.getByRole('button', { name: 'Jump to latest' }).click()
  await expect(composer).toHaveValue(draft)
  await expect(dock.getByText('checklist.txt')).toBeVisible()
  const button = chat
    .locator('article')
    .filter({ hasText: 'Two reviews are still open' })
    .getByRole('button', { name: 'Start side quest' })
  await button.click()
  const dialog = page.getByRole('dialog', { name: 'Follow up on a report' })
  await expect(dialog).toContainText('Two reviews')
  await dialog
    .getByRole('textbox')
    .fill('Verify checkout readiness and report the last blocker. Keep this in our chat.')
  await shot('report')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(p.rows('select * from side_sessions')).toHaveLength(0)
  await button.click()
  await dialog.getByRole('button', { name: 'Start side quest' }).click()
  await expect(dialog).not.toBeVisible({ timeout: 10000 })
  const side = p.one('select * from side_sessions')
  expect(side.parent).toBe(thread)
  expect(side.member).toBe(member)
  expect(JSON.parse(side.brief).event).toBe(source)
  expect(side.goal).toMatch(/^Verify checkout/)
  expect(p.one('select next_at from chat_routines where id=?', routine).next_at).toBe(next)
  expect(p.rows('select * from chat_routine_ticks')).toHaveLength(2)
  await expect(page.getByRole('heading', { name: side.goal })).toBeVisible()
  await expect(dock.locator('.side-line')).toHaveCount(1)
  await expect(composer).toHaveValue(draft)
  await expect(dock.getByText('checklist.txt')).toBeVisible()
  const line = dock.locator('.side-line')
  await expect(line.locator('.side-goal')).toHaveText('Verify checkout readiness and report the last blocker')
  await expect(line).toHaveAttribute('title', /Keep this in our chat/)
  await expect(chat.getByRole('button', { name: 'Open side quest' })).toHaveCount(1)
  await shot('quest')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: side.goal })).not.toBeVisible()
  // Feed the same validated title that an account reader would save. No live model or real schedule.
  expect(new SideQuestTitles().save(p, side.id, 'Verify checkout readiness')).toBe(true)
  await open('Flint')
  await expect(line).toHaveCount(0)
  await open('HathBot')
  await expect(line.locator('.side-goal')).toHaveText('Verify checkout readiness')
  await expect(line).toHaveAttribute('title', /Keep this in our chat/)
  await shot('title')
  await page.setViewportSize({ width: 540, height: 700 })
  await expect(line.locator('.side-goal')).toBeInViewport()
  await shot('title-narrow')
  await page.setViewportSize({ width: 1380, height: 940 })
  await chat.getByRole('button', { name: 'Open side quest' }).click()
  await expect(page.getByRole('heading', { name: side.goal })).toBeVisible()
  expect(p.rows('select * from side_sessions')).toHaveLength(1)
  await page.keyboard.press('Escape')
  await open('Flint')
  await copy.click()
  await expect(page.getByRole('heading', { name: side.goal })).toBeVisible()
  await expect(questions).toBeVisible()
  expect(p.rows('select * from side_sessions')).toHaveLength(1)
  console.log(
    'PASS personal chat, specialist questions, drafts, attachments, activity, search, report follow-up and schedule',
  )
} catch (error) {
  if (capture) await (await app?.firstWindow())?.screenshot({ path: join(capture, 'failed.png') })
  throw error
} finally {
  await app?.close()
  p.db.close()
  rmSync(profile, { recursive: true, force: true })
}
