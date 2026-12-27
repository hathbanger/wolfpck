import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'

// Run after a renderer build. Uses a disposable Pack and no provider calls.
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-confirm-action-'))
const capture = process.env.WOLFPACK_CONFIRM_CAPTURE
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
let db: DatabaseSync | undefined
const pack = randomUUID()
try {
  const p = new Pack(join(profile, 'packs'), pack, 'Confirm action fixture')
  p.run('update pack set paused=1')
  const thread = p.agent('Ada', 'Desktop fixture', 'A', { provider: 'ollama', model: 'fixture' })
  const task = p.tx(() => p.message(thread, 'Remove the old branch'))
  trackConversationWork(p, thread, task, 'Remove the old branch')
  const { root, owner } = p.one('select root,owner from tasks where id=?', task)
  p.run("update tasks set state='interrupted' where id=?", task)
  p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
     values(?,'agent',?,'fixture',?,?,?,'computer.terminal','fixture',0,?,?,'unknown')`,
    randomUUID(),
    owner,
    thread,
    randomUUID(),
    root,
    Date.now(),
    Date.now(),
  )
  p.db.close()

  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: profile,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_NODE: process.execPath,
    },
    timeout: 15_000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  await page.locator('[data-pack-choice][aria-label="Confirm action fixture"]').click({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Chat with Ada', exact: true }).first().click({ timeout: 20_000 })
  const confirm = page.getByRole('button', { name: 'I checked, it’s done', exact: true })
  await expect(confirm).toBeVisible()
  await expect(page.locator('.conversation-task').getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
  if (capture) await page.screenshot({ path: join(capture, 'before.png') })
  await confirm.click()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByText('You checked this and marked it done.', { exact: true })).toBeVisible()
  if (capture) await page.screenshot({ path: join(capture, 'after.png') })
  db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), { readOnly: true })
  assert.equal(db.prepare('select state from tasks where id=?').get(task)?.state, 'cancelled')
  assert.equal(db.prepare('select outcome from kit_activity where root=?').get(root)?.outcome, 'unknown')
  console.log(JSON.stringify({ button: true, retryHidden: true, note: true, state: 'cancelled' }))
} finally {
  db?.close()
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
