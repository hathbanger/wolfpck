import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-build-question-'))
const base = join(profile, 'packs')
const binding = { provider: 'ollama' as const, model: 'fixture' }
const buildPack = new Pack(base, randomUUID(), 'Build Questions')
const buildPackId = buildPack.id
const boltThread = buildPack.agent('Bolt', 'Builder', 'B', binding)
const workerThread = buildPack.agent('Bolt · build session 2', 'Worker', 'B', binding)
const bolt = buildPack.one('select owner from threads where id=?', boltThread).owner
const worker = buildPack.one('select owner from threads where id=?', workerThread).owner
buildPack.run('insert into issue_build_members(builder,slot,member) values(?,?,?)', bolt, 2, worker)
function buildQuestion(question: string, legacy = false) {
  const root = randomUUID()
  buildPack.run('insert into roots(id,objective) values(?,?)', root, 'Native proof')
  const task = buildPack.task(root, worker, workerThread, 'Native proof', 'waiting_for_input')
  buildPack.run('insert into issue_build_tasks(task) values(?)', task)
  const row = buildPack.one('select * from tasks where id=?', task)
  const choices = ['Run the canary for repository A', 'Wait for CI']
  const card = legacy ? buildPack.card(row, 'input', { question, answers: choices, answerLabels: ['Canary', 'Wait'],
    context: 'Repository A', askedBy: 'Bolt · build session 2', assignmentQuestion: true, originThread: workerThread })
    : buildPack.askOwner(row, question, choices, undefined, 'Repository A', ['Canary', 'Wait'])
  return { card, task }
}
const oldQuestion = buildQuestion('Where should the native check run?', true)
const directQuestion = buildQuestion('Which rollout should Bolt check?')
buildPack.run('update pack set paused=1')
buildPack.db.close()

const local = process.env.WOLFPACK_APP
const app = await _electron.launch({
  ...(local ? { executablePath: join(local, 'Contents/MacOS/Electron'), args: [] } : { args: ['.'] }),
  env: { HOME: homedir(), PATH: process.env.PATH!, WOLFPACK_PROFILE: profile, WOLFPACK_TEST_WINDOW: 'hidden',
    ...(local ? {} : { WOLFPACK_NODE: process.execPath }) },
})
try {
  const page = await app.firstWindow()
  const packs = page.getByRole('navigation', { name: 'Packs', exact: true })
  const workspace = page.locator('.app > main')
  const inbox = workspace.locator('.pack-notifications')
  const buildBadge = packs.getByRole('button', { name: 'Notifications for Build Questions', exact: true })
  await expect(buildBadge).toHaveText('2')
  await buildBadge.click()
  await expect(inbox.getByRole('heading', { name: 'Build Questions notifications', exact: true })).toBeVisible()
  const nativeQuestion = inbox.getByRole('listitem').filter({ hasText: 'Where should the native check run?' })
  await expect(nativeQuestion.getByText('Bolt · Question')).toBeVisible()
  await expect(nativeQuestion.getByRole('button', { name: 'Canary', exact: true })).toBeVisible()
  await nativeQuestion.getByRole('button', { name: 'View in chat' }).click()
  await expect(workspace.getByRole('heading', { name: 'Where should the native check run?' })).toBeVisible()
  await expect(workspace.getByRole('textbox', { name: 'Message', exact: true })).toHaveAttribute('data-thread', boltThread)
  await expect(workspace.getByRole('heading', { name: 'Add your first agent' })).toHaveCount(0)
  await buildBadge.click()
  const inline = inbox.getByRole('listitem').filter({ hasText: 'Which rollout should Bolt check?' })
  await inline.getByRole('button', { name: 'Canary', exact: true }).click()
  await expect(inbox.getByRole('status')).toHaveText('1 decision 0 unread')
  await expect(inline).toHaveCount(0)
  const readback: { cards: { id: string; state: string; answer?: { answer: string } }[]; tasks: { id: string; state: string }[] } =
    await page.evaluate(pack => window.wolfpack.command('snapshot', { pack, history: 'window' }), buildPackId)
  assert.equal(readback.cards.find(card => card.id === directQuestion.card)?.answer?.answer, 'Run the canary for repository A')
  assert.equal(readback.tasks.find(task => task.id === directQuestion.task)?.state, 'queued')
  assert.equal(readback.cards.find(card => card.id === oldQuestion.card)?.state, 'pending')
  console.log('PASS legacy and current build questions route to Bolt, inline answer retains original card/task, and the other decision stays pending.')
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
