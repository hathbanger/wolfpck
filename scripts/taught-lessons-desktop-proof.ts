import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { TaughtLessons } from '../runtime/taught-catch.ts'
import { checkLessons, correctCatch, teach } from '../runtime/taught-lessons.ts'

// Run against an Electron renderer built from this checkout. Only made-up data in a disposable Pack, and no model.
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-taught-'))
const capture = process.env.WOLFPACK_TAUGHT_CAPTURE
const offer = ['Share it', 'Don’t share it']
const ask = (what: string) => `May I share the synthetic ${what} test with Anvil?`
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  const p = new Pack(join(profile, 'packs'), randomUUID(), 'Lesson proof')
  const thread = p.agent('Ada', 'Desktop fixture', 'A', { provider: 'ollama', model: 'fixture' })
  p.run('update pack set paused=1')
  const job = (text: string) => {
    const id = p.tx(() => p.message(thread, text))
    p.run("update tasks set state='waiting_for_input' where id=?", id)
    return p.one('select * from tasks where id=?', id)
  }
  const open = (what: string) => {
    const task = job(`Finish the ${what} tests.`)
    return p.askOwner(task, ask(what), offer)
  }
  const answered = (what: string) => {
    const id = open(what)
    const card = p.one('select c.*,? thread from cards c where id=?', thread, id)
    p.answerAssignmentQuestion(card, 'Share it', false, { signedIn: true })
    return id
  }
  // One lesson with a good catch to judge, and one the owner corrected, which now proposes its answer.
  const caught = async (what: string, lesson: string) => {
    teach(p, answered(what), lesson)
    p.run('update pack set paused=0')
    checkLessons(true)
    const next = job(`Next, the ${what} checks.`)
    p.tx(() => p.askOwner(next, ask(what + ' retry'), offer))
    const number = p.rows('select 1 from taught_lessons').length
    await new TaughtLessons(async (_p, _task, _system, prompt) => {
      const at = JSON.parse(prompt).lessons.findIndex((one: { lesson: string }) => one.lesson === lesson) + 1
      assert.ok(at > 0 && at <= number)
      return JSON.stringify({ reason: 'Fits.', limit: '', lesson: at, answer: 1 })
    }).settle(p)
    return String(p.one('select id from taught_catches order by rowid desc limit 1').id)
  }
  await caught('login', 'I can share synthetic tests with Anvil.')
  const wrong = await caught('payout', 'I can share payout tests with Anvil.')
  await caught('refund', 'I can share refund tests with Anvil.')
  correctCatch(p, wrong, 'I can share synthetic payout tests with Anvil, never real ones.')
  const last = job('Last one.')
  p.tx(() => p.askOwner(last, ask('payout final'), offer))
  await new TaughtLessons(async (_p, _task, _system, prompt) => {
    const at = JSON.parse(prompt).lessons.findIndex((one: { lesson: string }) => one.lesson.includes('never real')) + 1
    return JSON.stringify({ reason: 'Fits.', limit: '', lesson: at, answer: 1 })
  }).settle(p)
  checkLessons(false)
  // Answered without the owner being there, so nobody can teach from it.
  const passedOn = p.one('select c.*,? thread from cards c where id=?', thread, open('passed on'))
  p.answerAssignmentQuestion(passedOn, 'Share it')
  open('search')
  p.run('update pack set paused=1')
  p.db.close()

  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_DEV_RENDERER: resolve('dist'),
      WOLFPACK_NODE: process.execPath,
    },
    timeout: 15_000,
  })
  app.process().stderr?.on('data', (data) => process.stderr.write(data))
  const page = await app.firstWindow()
  page.on('pageerror', (error) => console.error(error))
  page.setDefaultTimeout(15_000)
  await page
    .getByRole('button', { name: /Lesson proof/ })
    .first()
    .click()
  await page.getByRole('complementary', { name: 'Pack sidebar' }).getByRole('button', { name: 'Chat with Ada' }).click()
  const chat = page.locator('.transcript')
  const notes = chat.getByRole('region', { name: 'Ada used what you taught' })
  await expect(notes).toHaveCount(3)
  await expect(chat.getByText('Answered from what you taught Ada').first()).toBeVisible()

  // Judge a catch.
  const login = notes.filter({ hasText: 'login retry' })
  await login.getByRole('button', { name: 'That’s it' }).click()
  await expect(login.getByText('You said that’s it.')).toBeVisible()
  await expect(notes.filter({ hasText: 'payout retry' }).getByText(/^Corrected/)).toBeVisible()
  const refund = notes.filter({ hasText: 'refund retry' })
  await refund.getByRole('button', { name: 'Not quite' }).click()
  const fix = refund.getByRole('textbox', { name: 'What Ada should remember instead' })
  await expect(fix).toHaveValue('I can share refund tests with Anvil.')
  if (capture) await page.screenshot({ path: `${capture}-note.png` })
  await fix.fill('I can share refund tests with Anvil once they pass.')
  await refund.getByRole('button', { name: 'Save' }).click()
  await expect(refund.getByText(/^Corrected/)).toBeVisible()

  // The corrected lesson proposes its answer.
  const proposed = chat.getByRole('region', { name: /^Handoff from Ada/ }).filter({ hasText: 'payout final' })
  await expect(
    proposed.getByText(/You taught me: “I can share synthetic payout tests with Anvil, never real ones.”/),
  ).toBeVisible()
  await expect(proposed.getByRole('button', { name: 'Share it', exact: true })).toHaveClass(/primary/)
  if (capture) await proposed.screenshot({ path: `${capture}-proposed.png` })
  await proposed.getByRole('button', { name: 'Share it', exact: true }).click()

  // Answer a card in the app, then teach from it.
  const search = chat.getByRole('region', { name: /^Handoff from Ada/ }).filter({ hasText: 'synthetic search test' })
  await search.getByRole('button', { name: 'Share it', exact: true }).click()
  const other = chat.getByRole('region', { name: /^Handoff from Ada/ }).filter({ hasText: 'synthetic passed on test' })
  await search.getByRole('button', { name: 'Teach this' }).click()
  await expect(other.getByRole('button', { name: 'Teach this' })).toHaveCount(0)
  const line = search.getByRole('textbox', { name: 'What Ada should remember' })
  await expect(line).toHaveValue(/^When I ask “May I share the synthetic search test/)
  await line.fill('I can share search tests with Anvil.')
  if (capture) await search.screenshot({ path: `${capture}-teach.png` })
  await search.getByRole('button', { name: 'Save' }).click()
  await expect(search.getByText(/Ada will remember: “I can share search tests with Anvil\.”/)).toBeVisible()

  // The list, with edit and remove.
  await page.getByRole('button', { name: 'Agent details for Ada' }).click()
  await page.getByRole('tab', { name: 'Library' }).click()
  const list = page.getByRole('region', { name: 'What you taught Ada' })
  await expect(list.getByRole('button', { name: /^Edit:/ })).toHaveCount(4)
  await expect(list.getByText('Checks with you next time.')).toHaveCount(1)
  if (capture) await page.screenshot({ path: `${capture}-list.png` })
  await list.getByRole('button', { name: 'Edit: I can share search tests with Anvil.' }).click()
  await list.getByRole('textbox').fill('I can share synthetic search tests with Anvil.')
  await list.getByRole('button', { name: 'Save' }).click()
  await list.getByRole('button', { name: 'Remove: I can share synthetic search tests with Anvil.' }).click()
  await expect(list.getByRole('button', { name: /^Edit:/ })).toHaveCount(3)
  console.log(
    JSON.stringify({ taught: true, confirmed: true, corrected: true, proposed: true, edited: true, removed: true }),
  )
} catch (error) {
  const page = app?.windows()[0]
  if (capture && page) await page.screenshot({ path: `${capture}-failed.png` }).catch(() => {})
  throw error
} finally {
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
