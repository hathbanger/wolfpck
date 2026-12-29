import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect } from '@playwright/test'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { recordChoice, recordScreened } from '../runtime/open-questions.ts'
import { Pack } from '../runtime/store.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

// Run after a renderer build. Uses a disposable Pack and no provider calls.
const profile = tempRoot('wolfpack-settled-question-')
const capture = process.env.WOLFPACK_SETTLED_CAPTURE
const pack = randomUUID()
let app: Awaited<ReturnType<typeof launchDesktop>> | undefined
let db: DatabaseSync | undefined
try {
  const p = new Pack(join(profile, 'packs'), pack, 'Settled question fixture')
  p.run('update pack set paused=1')
  const thread = p.agent('Ada', 'Desktop fixture', 'A', { provider: 'ollama', model: 'fixture' })
  const request = 'Tidy the chart page. Use the blue palette.'
  const id = p.tx(() => trackConversationWork(p, thread, p.message(thread, request), request))
  p.run("update tasks set state='running' where id=?", id)
  const task = p.one('select * from tasks where id=?', id)
  const settle = (
    question: string,
    decision: 'already_answered' | 'agent_can_settle',
    quote: string,
    answers?: string[],
  ) =>
    recordScreened(p, task, p.questionScope(task, { question, answers }), {
      decision,
      quote,
      reason: 'A font is easy to change later.',
    })
  settle('Which palette should I use?', 'already_answered', 'Use the blue palette.')
  const font = settle('Which font should the labels use?', 'agent_can_settle', '', ['Sans', 'Serif'])
  recordChoice(p, id, font, 'Sans, to match the rest of the page')
  const open = p.askOwner(task, 'Which chart goes first?', ['Sales', 'Visits'])
  p.db.close()

  app = await launchDesktop(profile, { HOME: profile })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  await page.locator('[data-pack-choice][aria-label="Settled question fixture"]').click({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Chat with Ada', exact: true }).first().click({ timeout: 20_000 })
  const settled = page.locator('.settled-question')
  await expect(settled).toHaveCount(2)
  await expect(settled.first()).toContainText('You already said: “Use the blue palette.”')
  await expect(settled.nth(1)).toContainText('Ada chose: Sans, to match the rest of the page')
  if (capture) await page.screenshot({ path: join(capture, 'settled.png') })
  await settled.nth(1).getByRole('button', { name: 'Change this' }).click()
  await expect(settled.nth(1).getByRole('button', { name: 'Serif' })).toBeVisible()
  if (capture) await page.screenshot({ path: join(capture, 'change.png') })
  await settled.nth(1).getByRole('button', { name: 'Serif' }).click()
  await expect(settled).toHaveCount(1)
  // The agent is still working, and its open question can be answered anyway.
  await page.locator('.owner-handoff').getByRole('button', { name: 'Visits' }).click()
  await expect(page.locator('.owner-handoff .handoff-answer')).toHaveCount(2)
  if (capture) await page.screenshot({ path: join(capture, 'answered.png') })
  db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), { readOnly: true })
  const answered = (card: string) =>
    db!.prepare("select state,json_extract(answer,'$.answer') answer from cards where id=?").get(card)
  assert.deepEqual({ ...answered(font) }, { state: 'submitted', answer: 'Serif' })
  assert.deepEqual({ ...answered(open) }, { state: 'submitted', answer: 'Visits' })
  console.log(JSON.stringify({ settled: 2, overruled: 'Serif', answeredWhileWorking: 'Visits' }))
} finally {
  db?.close()
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
