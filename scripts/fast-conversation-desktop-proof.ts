import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'

const model = process.env.WOLFPACK_PROOF_MODEL || 'llama3.2:3b'
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-fast-desktop-'))
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  const p = new Pack(join(profile, 'packs'), randomUUID(), 'Conversation Proof')
  const id = p.id
  const binding = { provider: 'ollama', model } as const
  const thread = p.agent('Scout', 'Product investigator', 'S', binding)
  p.run('update pack set paused=1')
  const request = 'Investigate why the onboarding wizard resets.'
  const completedRequest = 'Confirm the previous fix.'
  const result = 'The previous fix passed its checks.'
  const retryRequest = 'What is 3 plus 4?'
  const timeoutMessage = 'The conversation model timed out.'
  let retryId = ''
  p.tx(() => {
    const finished=p.message(thread,completedRequest)
    trackConversationWork(p,thread,finished,completedRequest)
    const record=p.one('select * from tasks where id=?',finished)
    p.event(thread,finished,record.owner,'text',{text:result})
    p.run("update tasks set state='completed' where id=?",finished)
    const task = p.message(thread, request)
    trackConversationWork(p, thread, task, request)
    retryId = acceptConversationMessage(p, thread, randomUUID(), retryRequest, {}).id
    p.run("update conversation_turns set state='failed' where id=?", retryId)
    for (let attempt = 0; attempt < 2; attempt++) {
      p.event(thread, null, 'system', 'error', { text: timeoutMessage, conversationTurn: retryId })
    }
  })
  p.db.close()

  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_FAST_CONVERSATION: '1',
      WOLFPACK_CONVERSATION_MODEL: model,
    },
  })
  const page = await app.firstWindow()
  const card = page.getByRole('region', { name: 'Task: ' + request })
  await expect(card.getByText('Queued', { exact: true })).toBeVisible({
    timeout: 18000,
  })
  await expect(card.getByRole('button', { name: 'Send instruction' })).toHaveCount(0)
  await expect(card.getByRole('textbox')).toHaveCount(0)
  await expect(card.locator('details')).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Cancel task' })).toHaveCount(0)
  await expect(card.getByText(request, { exact: true })).toBeHidden()
  await expect(page.getByText(result, { exact: true })).toBeVisible()
  await expect(page.getByRole('region',{name:'Task: '+completedRequest})).toHaveCount(0)
  const retry = page.getByRole('button', { name: 'Retry conversation', exact: true })
  await expect(retry).toHaveCount(1)
  await expect(page.getByText(timeoutMessage, { exact: true })).toHaveCount(1)
  await retry.click()
  await expect(page.locator('.entry-text:not(.mine)').filter({ hasText: /\b(?:7|seven)\b/i }).last())
    .toBeVisible({ timeout: 60_000 })
  await expect(retry).toHaveCount(0)
  await expect(page.getByText(timeoutMessage, { exact: true })).toHaveCount(0)
  await expect(page.getByText(retryRequest, { exact: true })).toHaveCount(1)
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  const review = 'Could you review PR #214 and report your findings?'
  await composer.fill(review)
  await composer.press('Enter')
  const reviewCard = page.getByRole('region', { name: 'Task: ' + review })
  await expect(reviewCard.getByText('Queued', { exact: true })).toBeVisible()
  const before = performance.now()
  await composer.fill('What is 2 plus 3?')
  await composer.press('Enter')
  await expect(
    page
      .locator('.entry-text:not(.mine)')
      .filter({ hasText: /\b(?:5|five)\b/i })
      .last(),
  ).toBeVisible({ timeout: 45000 })
  const elapsed = Math.round(performance.now() - before)
  await expect(card.getByText('Queued', { exact: true })).toBeVisible()
  await card.locator('.task-activity-current').click()
  await card.getByRole('link', { name: 'View task' }).first().click()
  const taskDetail = page.locator('.card').filter({ has: page.getByRole('heading', { name: request, exact: true }) })
  await taskDetail.getByRole('button', { name: 'Cancel task' }).click()
  await taskDetail.getByRole('button', { name: 'Open chat' }).click()
  await expect(card.getByText('Stopped', { exact: true })).toBeVisible()
  const snapshot = await page.evaluate(
    async (pack) => (window as any).wolfpack.command('snapshot', { pack }),
    id,
  )
  assert.equal(snapshot.conversationWork.length, 3)
  assert.equal(snapshot.conversationWork.find((work: any) => work.title === review)?.state, 'queued')
  assert.equal(snapshot.conversationTurns.find((turn: any) => turn.id === retryId)?.state, 'completed')
  assert.equal(
    snapshot.conversationTurns.at(-1).diagnostics.binding.model,
    model,
  )
  console.log(
    'PASS Desktop chat, a plain-language review task, timeout recovery, task controls, and no worker for a simple question; ' +
      model +
      ' useful reply in ' +
      elapsed +
      ' ms',
  )
} finally {
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
}
