import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { recordPublicTaskUpdate, recordThought } from '../runtime/task-trace.ts'

// Run after a renderer build. Uses a disposable Pack and no provider calls.
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-activity-history-'))
const capture = process.env.WOLFPACK_ACTIVITY_CAPTURE
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
let db: DatabaseSync | undefined
const pack = randomUUID()
try {
  const p = new Pack(join(profile, 'packs'), pack, 'Activity history fixture')
  p.run('update pack set paused=1')
  const thread = p.agent('Ada', 'Desktop fixture', 'A', { provider: 'ollama', model: 'fixture' })
  const task = p.tx(() => p.message(thread, 'Review the sample desktop activity'))
  const other = p.tx(() => p.message(thread, 'Other task, not the link target'))
  trackConversationWork(p, thread, task, 'Review the sample desktop activity')
  trackConversationWork(p, thread, other, 'Other task, not the link target')
  const { root, owner } = p.one('select root,owner from tasks where id=?', task)
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, task)
  p.run("update tasks set state='completed' where id=?", other)
  const started = Date.now()
  const lines = Array.from({ length: 10 }, (_, n) => `Public activity sentence ${n + 1}.`)
  const tools = ['computer.run', 'browser.verify', 'source.read', 'team.consult', 'github.pull_request',
    'knowledge.search', 'desktop.verify', 'work.proof', 'computer.run', 'browser.verify']
  const old = randomUUID()
  for (const [i, text] of lines.entries()) {
    recordPublicTaskUpdate(p, task, text, started + i * 2)
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,'fixture',?,?,?,?,'fixture',0,?,?,?)`, i === 0 ? old : randomUUID(), owner, thread, run, root,
      tools[i], started + i * 2 + 1, i === 0 ? null : started + i * 2 + 1, i === 0 ? 'running' : 'ok')
  }
  recordThought(p, task, run, 'Private fixture thought. Never in chat history.', started)
  p.db.close()

  app = await _electron.launch({ args: [resolve('.')], env: {
    HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile,
    WOLFPACK_TEST_WINDOW: 'hidden', WOLFPACK_DEV_RENDERER: resolve('dist'), WOLFPACK_NODE: process.execPath,
  }, timeout: 15_000 })
  const page = await app.firstWindow()
  page.on('pageerror', error => console.error(error))
  page.setDefaultTimeout(10_000)
  const chat = page.getByRole('button', { name: 'Chat with Ada', exact: true })
  await chat.click()
  db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'))
  db.exec('pragma busy_timeout=1000')
  db.prepare("update tasks set state='running' where id=?").run(task)
  db.prepare("update kit_activity set outcome='running',finished=null where id=?").run(old)
  await page.evaluate(pack => window.wolfpack.command('pause', {pack, paused:false}), pack)
  await page.reload()
  await chat.click()

  const feed = page.locator('.conversation-task')
  const composer = page.locator('.chat-composer-dock textarea, .chat-composer-dock [contenteditable=true]').first()
  const current = feed.getByRole('button', { name: lines[9], exact: true })
  const previous = feed.getByRole('button', { name: lines[7], exact: true })
  const history = feed.getByRole('list', { name: 'Activity history' })
  const links = feed.getByRole('link', { name: 'View task' })
  await expect(current).toBeVisible()
  await expect(feed.getByRole('button', { name: lines[8], exact: true })).toBeVisible()
  await expect(feed.getByText(lines[9], { exact: true })).toHaveCount(1)
  await expect(links).toHaveCount(0)
  await expect(feed.getByText('Show activity')).toHaveCount(0)
  await expect(history).toHaveCount(0)
  await expect(composer).toBeEditable()
  if (capture) await page.screenshot({ path: join(capture, 'collapsed.png') })
  const dots = current.locator('.task-dots')
  await expect(dots).toHaveCSS('animation-name', 'task-dots-pulse')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(dots).toHaveCSS('animation-name', 'none')

  await previous.focus()
  await previous.press('Enter')
  await expect(current).toBeFocused()
  await expect(current).toHaveAttribute('aria-expanded', 'true')
  const rows = history.getByRole('listitem')
  await expect(rows).toHaveCount(20)
  assert.deepEqual((await rows.allTextContents()).filter((_, i) => i % 2 === 0), lines)
  await expect(rows.nth(1)).toHaveAttribute('data-outcome', 'running')
  assert.equal(await rows.nth(1).locator('svg').count(), 2)
  await expect(history.getByText('Private fixture thought.', { exact: false })).toHaveCount(0)
  await expect(links).toHaveCount(2)
  for (const link of await links.all()) await expect(link).toHaveAttribute('href', '#task-' + task)
  await current.press('Escape')
  await expect(previous).toBeFocused()
  await previous.press('Enter')
  await expect(rows).toHaveCount(20)

  // Settle the first tool after ten calls, outside the seven-tool preview.
  db.prepare("update kit_activity set outcome='failed',finished=? where id=?").run(Date.now(), old)
  db.prepare('insert into task_public_updates(task,at,text) values(?,?,?)').run(task, started + 19, 'Public update at the last tool timestamp.')
  await expect(rows.nth(1)).toHaveAttribute('data-outcome', 'failed')
  await expect(rows).toHaveCount(21)
  await expect(rows.nth(19)).toHaveText('Public update at the last tool timestamp.')
  if (capture) await page.screenshot({ path: join(capture, 'expanded.png') })
  await composer.fill('Draft stays editable while expanded.')
  await expect(composer).toBeEditable()
  // The earlier opener can leave the small preview as new work arrives.
  const currentControl = feed.getByRole('button', {name:'Public update at the last tool timestamp.', exact:true})
  await currentControl.focus()
  await currentControl.press('Escape')
  await expect(currentControl).toBeFocused()
  await expect(history).toHaveCount(0)

  // A new tail sentence changed the label; the stable control still opens it.
  await currentControl.click()
  const exact = page.locator(`#task-${task}[data-opened]`)
  const unrelated = page.locator(`#task-${other}[data-opened]`)
  await links.first().click()
  await expect(exact).toContainText('Review the sample desktop activity')
  await expect(unrelated).toHaveCount(0)
  const firstDestination = await exact.getAttribute('data-opened')
  await exact.getByRole('button', { name: 'Open chat', exact: true }).click()
  await currentControl.click()
  await links.last().click()
  await expect(exact).not.toHaveAttribute('data-opened', firstDestination!)
  await expect(unrelated).toHaveCount(0)
  await exact.getByRole('button', { name: 'Open chat', exact: true }).click()
  await currentControl.click()
  await expect(rows).toHaveCount(21)
  // Simulate the fixture's actual final result while the inline history is open.
  db.prepare("update tasks set state='completed' where id=?").run(task)
  db.prepare('insert into events values(?,?,?,?,?,?,?)').run(randomUUID(), thread, task, owner, 'text', JSON.stringify({text:'The fixture review is complete.'}), Date.now())
  await page.evaluate(pack => window.wolfpack.command('pause', {pack, paused:false}), pack)
  await expect(page.getByText('The fixture review is complete.', {exact:true})).toBeVisible({timeout:15000})
  await expect(rows).toHaveCount(21)
  await expect(links).toHaveCount(2)
  await expect(feed.filter({has:page.getByRole('list', {name:'Activity history'})}).locator('.task-activity-current')).toBeFocused()
  console.log(JSON.stringify({ pack, task, initialUpdates: 10, tools: 10, lateSameTimeUpdate: true,
    oldToolFinalOutcome: 'failed', exactLinks: 2, keyboardFocusRestored: true, completionKeepsHistory: true, reducedMotion: true, composer: true }))
} finally {
  db?.close()
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
