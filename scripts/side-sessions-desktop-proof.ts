import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { sideAttachments } from '../runtime/chat-uploads.ts'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { beginReturn, bringBack, returnSide } from '../runtime/side-returns.ts'
import { setSideSessions, sideById, startSide } from '../runtime/side-sessions.ts'
import { ownerToSide } from '../runtime/side-work.ts'
import { limits, Pack } from '../runtime/store.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

// Drives the strip above the chat box, /side and the record panel. The Pack is paused, so no model is called until the
// last part, where a local stand-in fails an idea's answer and gives it after Retry.
// Pass a folder to keep the screenshots.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })
const puzzle = 'Which two ideas belong together?'
const answer = 'The importer and the parser belong together.'
let failing = true
const asked = { failed: 0, answered: 0 }
const model = createServer(async (req, res) => {
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fixture' }] }))
  if (req.url === '/api/show')
    return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } }))
  let raw = ''
  for await (const part of req) raw += part
  const ours = raw.includes(puzzle)
  if (failing || !ours) {
    if (ours) asked.failed++
    return res.writeHead(400).end(JSON.stringify({ error: { message: 'The model stopped.' } }))
  }
  asked.answered++
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (delta: object, reason: string | null) =>
    'data: ' + JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n'
  res.end(chunk({ role: 'assistant', content: answer }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n')
})
await new Promise<void>((done) => model.listen(0, '127.0.0.1', done))
const profile = tempRoot('wolfpack-side-desktop-')
let app: Awaited<ReturnType<typeof launchDesktop>> | undefined
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Side quests proof')
try {
  const thread = p.agent('Bolt', 'Engineer', 'B', { provider: 'ollama', model: 'fixture' })
  const maya = p.agent('Maya', 'Designer', 'M', { provider: 'ollama', model: 'fixture' })
  // Prepare the scheduled task before launching the desktop. No model runs.
  const member = p.one('select owner from threads where id=?', thread).owner
  const firstAt = Date.now() + 60000
  const routine = createOwnerRoutine(p, {
    member,
    instruction: 'Run the daily inventory',
    everyMinutes: 1440,
    firstAt,
    occurrences: 1,
  })
  const scheduledTask = dispatchChatRoutine(p, firstAt, String(routine.id))!
  p.run("update tasks set state='completed' where id=?", scheduledTask)
  p.run('update pack set paused=1')
  setSideSessions(p, true)
  p.tx(() => {
    for (let at = 0; at < 14; at++) {
      const task = p.message(thread, 'Question ' + at)
      p.event(thread, task, p.one('select owner from tasks where id=?', task).owner, 'text', { text: 'Answer ' + at })
      p.run("update tasks set state='completed' where id=?", task)
    }
  })
  app = await launchDesktop(profile, {
    WOLFPACK_OLLAMA_URL: 'http://127.0.0.1:' + (model.address() as AddressInfo).port,
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1200, height: 800 })
  const shot = async (name: string) => {
    if (!shots) return
    // Colours fade when the appearance changes.
    await page.waitForTimeout(700)
    await page.screenshot({ path: join(shots, name + '.png') })
  }
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  const strip = page.getByRole('region', { name: 'Side quests' })
  const lines = strip.locator('.side-line')
  await page
    .getByRole('navigation', { name: 'Packs' })
    .getByRole('button', { name: 'Side quests proof' })
    .click({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Chat with Bolt' }).first().click()
  await expect(composer).toBeVisible()
  await expect(strip).toHaveCount(0)

  const start = async (goal: string) => {
    await composer.fill('/side ' + goal)
    await composer.press('Enter')
    await expect(composer).toHaveValue('')
    await expect
      .poll(() => p.rows('select id from side_sessions where goal=?', goal).length, { timeout: 15_000 })
      .toBe(1)
    return p.one('select * from side_sessions where goal=?', goal)
  }
  const set = (side: any, state: string, wait?: { missing: string; stuck?: boolean }) =>
    p.tx(() => {
      const task = p.one('select id from tasks where root=?', side.root).id
      if (wait)
        p.run(
          `insert into side_waits(side,task,epoch,conditions,missing,progress,stuck,at,slept) values(?,?,0,?,?,'',?,?,?)`,
          side.id,
          task,
          JSON.stringify([{ on: 'time', at: Date.now() + 86_400_000 }]),
          wait.missing,
          Number(!!wait.stuck),
          Date.now(),
          Date.now(),
        )
      p.run('update tasks set state=? where id=?', state, task)
    })

  await composer.fill('/si')
  await expect(page.getByRole('option', { name: /\/quest/ })).toBeVisible()
  await shot('picker')
  await composer.press('Enter')
  await expect(composer).toHaveValue('/quest ')
  await composer.fill('/side')
  await composer.press('Enter')
  await expect(page.getByText('No open side quests.', { exact: false })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(composer).toBeFocused()

  const stations = sideById(p, (await start('Get readings from all four stations')).id)!
  const statusRow = page.locator('.transcript .quest-status', { hasText: stations.goal })
  await expect(statusRow).toHaveText('Side quest · Started — ' + stations.goal)
  const startID = await statusRow.getAttribute('id')
  assert.ok(startID)
  const readings =
    'North **5 °C**, South **6 °C**, West **7 °C**, East **8 °C**. [Sources](https://example.com/stations).'
  await composer.fill('A new question on another topic')
  p.tx(() => {
    const task = p.one('select * from tasks where root=?', stations.root)
    returnSide(p, stations, { outcome: readings }, { met: true, missing: [] }, task)
    bringBack(p, stations)
  })
  const answerRow = page.locator('.transcript .quest-answer')
  await expect(answerRow).toHaveCount(1, { timeout: 20_000 })
  await expect(answerRow).toContainText('East 8 °C')
  await expect(answerRow.locator('strong', { hasText: '8 °C' })).toBeVisible()
  await expect(composer).toHaveValue('A new question on another topic')
  await shot('result')
  await expect(answerRow.getByRole('link', { name: 'Sources' })).toHaveAttribute('href', 'https://example.com/stations')
  await expect(statusRow).toHaveText('Side quest · Done — ' + stations.goal)
  await expect(statusRow).toHaveAttribute('id', startID)
  await expect(statusRow).toHaveCount(1)
  await expect(page.locator('.transcript').getByRole('button', { name: 'Open record' })).toHaveCount(0)
  await statusRow.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open record' }).click()
  await expect(page.getByRole('complementary', { name: 'Side quest' }).getByRole('log')).toContainText('East 8 °C')
  await page.keyboard.press('Escape')
  await composer.fill('')
  // One scheduled run, in this private chat, with a result longer than the summary preview.
  p.tx(() => {
    const { side } = startSide(p, { id: scheduledTask, owner: member, thread }, { goal: 'Daily inventory' })
    const outcome =
      Array.from({ length: 12 }, (_, i) => 'Station ' + (i + 1) + ' reported normal conditions.').join(' ') +
      ' **All twelve checked.**'
    const task = p.one('select * from tasks where root=?', side.root)
    returnSide(p, side, { outcome }, { met: true, missing: [] }, task)
    bringBack(p, side)
  })
  const daily = page.locator('.transcript .quest-answer', { hasText: 'All twelve checked.' })
  await expect(daily).toHaveCount(1, { timeout: 20000 })
  await expect(daily.locator('strong')).toBeVisible()
  await expect(daily).toContainText('Station 1 reported')
  await shot('scheduled-result')

  const blocked = sideById(p, (await start('Confirm the upstream correction')).id)!
  const dependency = 'Waiting for the maintainer to publish the correction.'
  {
    const task = p.one('select * from tasks where root=?', blocked.root)
    beginReturn(
      p,
      blocked,
      task,
      { outcome: 'Release pending.', open: [{ what: dependency, next: 'someone else' }] },
      randomUUID(),
    )
    set(blocked, 'waiting_for_event', { missing: dependency, stuck: true })
  }
  await expect(page.locator('.quest-status', { hasText: blocked.goal })).toContainText('Blocked', { timeout: 20000 })
  await expect(strip.getByText('Blocked', { exact: true })).toBeVisible({ timeout: 20000 })
  await lines.first().click()
  const details = page.getByRole('complementary', { name: 'Side quest' })
  await details.locator('.side-own-note summary').click()
  await expect(details.getByText(dependency, { exact: true })).toBeVisible()
  await shot('external-blocker')
  await page.keyboard.press('Escape')
  p.tx(() => bringBack(p, blocked))
  await expect(strip).toHaveCount(0, { timeout: 20000 })

  const questionSide = await start('Babysit PR #15202 through the staging merge')
  const lead = p.one('select * from tasks where root=?', questionSide.root)
  p.tx(() => {
    const owner = p.one('select owner from threads where id=?', maya).owner
    const id = p.task(lead.root, owner, maya, 'Private question', 'queued', lead.id)
    const request = p.event(questionSide.thread, lead.id, lead.owner, 'contact', {})
    p.run('update events set at=? where id=?', Date.now() - 143 * 60000, p.event(maya, id, lead.owner, 'contact', {}))
    p.run('insert into consultations(child,request,continuation) values(?,?,?)', id, request, lead.id)
    p.run("update tasks set state='waiting_for_teammate' where id=?", lead.id)
  })
  await expect(strip.getByText('Waiting on Maya · 2h 23m')).toBeVisible({ timeout: 20000 })
  await expect(strip.getByText('Question queued')).toBeVisible()
  await shot('waiting')
  await lines.first().click()
  const status = page.locator('.side-now')
  await expect(status).toContainText('Waiting on Maya · 2h 23m')
  await expect(status).toContainText('Question queued')
  await expect(page.getByText('Private question')).toHaveCount(0)
  await shot('waiting-panel')
  const questionPanel = page.getByRole('complementary', { name: 'Side quest' })
  await questionPanel.getByRole('button', { name: 'Stop' }).click()
  await expect(questionPanel.getByRole('button', { name: 'Keep it' })).toBeFocused()
  await questionPanel
    .getByRole('group', { name: 'Stop this side quest?' })
    .getByRole('button', { name: 'Stop' })
    .click()
  await expect(status).toHaveText('Ended before it was done', { timeout: 20000 })
  await page.keyboard.press('Escape')
  await expect(strip).toHaveCount(0, { timeout: 20000 })

  const reference = 'a123456789'.repeat(28)
  const parser = await start(
    'The parser passes its nightly run and the fix is merged. Confirm the full result without scrolling sideways. '.repeat(
      3,
    ) + reference,
  )
  for (let at = 0; at < 18; at++) {
    p.event(parser.thread, null, parser.member, 'text', { text: `Fixture progress ${at} ${reference}` })
  }
  await expect(lines).toHaveCount(1, { timeout: 20_000 })
  await shot('strip-1')

  // Lines may not move what somebody is reading while they type.
  await composer.fill('A thought I am still writing')
  const top = () => strip.evaluate((el) => el.getBoundingClientRect().top)
  const before = await top()
  await page.evaluate(
    ([pack, thread]) =>
      (window as any).wolfpack.command('message', {
        pack,
        thread,
        key: crypto.randomUUID(),
        text: '/side Release notes list every change',
      }),
    [p.id, thread],
  )
  await expect(strip.getByRole('button', { name: '1 more' })).toBeVisible({ timeout: 20_000 })
  assert.equal(await top(), before)
  await composer.fill('')
  await expect(lines).toHaveCount(2)

  await start('Flaky importer test has a known cause')
  await expect(lines).toHaveCount(3, { timeout: 20_000 })
  set(parser, 'waiting_for_event', { missing: 'The checks on the parser fix' })
  await expect(strip.getByText(/^waiting until /)).toBeVisible({ timeout: 20_000 })
  await expect(strip.getByText('The checks on the parser fix')).toHaveCount(0)
  await shot('strip-3')

  const stuck = await start('The staging database has the new index')
  set(stuck, 'waiting_for_event', {
    missing: 'Access to the staging database. ' + 'Head 5f3c9a1e, run 4417, lane b2. '.repeat(20),
    stuck: true,
  })
  const asks = await start('Ana has answered about the invoice')
  p.event(asks.thread, null, asks.member, 'text', { text: 'Which address should I use for Ana?' })
  set(asks, 'waiting_for_input')
  await expect(strip.getByRole('button', { name: '2 more' })).toBeVisible({ timeout: 20_000 })
  await expect(lines.nth(0)).toContainText('Needs you')
  await expect(lines.nth(1)).toContainText('Stuck')
  await shot('strip-5')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('strip-5-dark')

  await lines.nth(1).focus()
  await page.keyboard.press('Enter')
  const panel = page.getByRole('complementary', { name: 'Side quest' })
  await expect(panel.getByRole('heading', { name: stuck.goal })).toBeVisible()
  await expect(panel.getByText('It can go on once the Pack is resumed')).toBeVisible()
  const note = panel.getByText('Access to the staging database')
  await expect(note).toBeHidden()
  // With the Pack running, a message starts it. Everything else is put to sleep first, so no model is called.
  p.run("update tasks set state='waiting_for_event' where state='queued'")
  p.run('update pack set paused=0')
  await expect(panel.getByText('Send a message to start it again')).toBeVisible({ timeout: 20_000 })
  await shot('stuck-dark')
  p.run('update pack set paused=1')
  await panel.getByText('own note').focus()
  await page.keyboard.press('Enter')
  await expect(note).toBeVisible()
  await shot('stuck-note-dark')
  const box = panel.getByRole('textbox', { name: 'Message this side quest' })
  await box.fill('Use the read replica')
  await box.press('Enter')
  await expect(panel.getByRole('log').getByText('Use the read replica')).toBeVisible({ timeout: 20_000 })
  await expect(box).toHaveValue('')
  // A slow send takes only what was sent, and only once.
  await box.fill('Check the backup too')
  p.db.exec('BEGIN IMMEDIATE')
  try {
    await box.press('Enter')
    await expect(panel.getByRole('button', { name: 'Send' })).toBeDisabled()
    await box.fill('And tell me when')
    await box.press('Enter')
  } finally {
    p.db.exec('COMMIT')
  }
  await expect(panel.getByRole('log').getByText('Check the backup too')).toBeVisible({ timeout: 20_000 })
  const outgoing = panel.getByRole('log').locator('.entry.mine')
  await expect(outgoing.filter({ hasText: 'Use the read replica' }).locator('.by')).toBeVisible()
  await expect(outgoing.filter({ hasText: 'Check the backup too' }).locator('.by')).toBeHidden()
  await expect(panel.getByRole('button', { name: 'Send' })).toBeEnabled()
  await expect(box).toHaveValue('And tell me when')
  const arrived = p.rows(
    "select json_extract(body,'$.text') text from events where thread=? and author='owner' order by rowid",
    stuck.thread,
  )
  assert.deepEqual(
    arrived.map(({ text }) => text),
    ['Use the read replica', 'Check the backup too'],
  )
  await box.fill('')
  await shot('record-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await shot('record')
  await page.setViewportSize({ width: 620, height: 700 })
  await shot('record-narrow')
  await page.keyboard.press('Escape')
  await expect(composer).toBeFocused()
  await shot('strip-narrow')
  await page.setViewportSize({ width: 1200, height: 800 })

  await strip.getByRole('button', { name: '2 more' }).click()
  const all = page.getByRole('complementary', { name: 'Side quests' })
  await expect(all.locator('.side-line:visible')).toHaveCount(5)
  await expect(all.locator('details .side-line')).toHaveCount(4)
  const parserRow = all.locator('.side-line').filter({ has: page.getByTitle(parser.goal, { exact: true }) })
  const lastEvent = p.one('select max(at) at from events where thread=?', parser.thread).at
  const lastWait = p.one('select max(max(at,coalesce(slept,at))) at from side_waits where side=?', parser.id).at
  await expect(parserRow.locator('time').first()).toHaveAttribute(
    'datetime',
    new Date(Math.max(lastEvent, lastWait)).toISOString(),
  )
  await expect(parserRow.getByText('Elapsed:', { exact: false })).toBeVisible()
  const stuckRow = all.locator('.side-line').filter({ hasText: stuck.goal })
  await expect(stuckRow.getByText('Stuck', { exact: true })).toBeVisible()
  await all.getByText('Ended', { exact: true }).click()
  await expect(all.locator('details').getByText('Done', { exact: true })).toHaveCount(2)
  await expect(all.locator('details').getByText('Ended before it was done')).toHaveCount(2)
  await page.setViewportSize({ width: 620, height: 430 })
  const overflow = await all.locator('.side-list').evaluate((list) => {
    list.scrollTop = list.scrollHeight
    return { vertical: list.scrollTop > 0, horizontal: list.scrollWidth > list.clientWidth }
  })
  assert.deepEqual(overflow, { vertical: true, horizontal: false })
  await page.setViewportSize({ width: 1200, height: 800 })
  await shot('list')
  await parserRow.click()
  const objective = panel.getByRole('heading', { name: parser.goal })
  const more = panel.getByRole('button', { name: 'Show full objective' })
  await expect(more).toBeVisible()
  const folded = await objective.evaluate((el) => el.clientHeight)
  await more.press('Enter')
  assert.ok((await objective.evaluate((el) => el.clientHeight)) > folded)
  await panel.getByRole('button', { name: 'Show less', exact: true }).click()
  const separator = panel.getByRole('separator')
  await separator.press('Home')
  await expect(separator).toHaveAttribute('aria-valuenow', '240')
  await expect(panel.getByRole('button', { name: 'Bring back with report' })).toBeVisible()
  assert.equal(
    await panel.evaluate(
      (el) =>
        el.scrollWidth > el.clientWidth ||
        Array.from(el.querySelectorAll('.side-head, .side-tools, .side-actions')).some(
          (node) => node.scrollWidth > node.clientWidth,
        ),
    ),
    false,
  )
  await expect(panel.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
  const distanceToEnd = () => panel.getByRole('log').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  await expect.poll(distanceToEnd).toBeLessThan(2)
  await shot('objective-minimum')
  // An unvisited view starts at the latest message, even when both views have long histories.
  const history = panel.getByRole('log')
  await history.evaluate((el) => {
    el.scrollTop = 90
  })
  const jump = panel.getByRole('button', { name: 'Latest', exact: true })
  await expect(jump).toBeVisible()
  await panel.getByRole('button', { name: 'Messages', exact: true }).click()
  await expect.poll(distanceToEnd).toBeLessThan(2)
  await expect(history.getByText('Fixture progress 17', { exact: false })).toBeInViewport()
  await panel.getByRole('button', { name: 'All activity' }).click()
  await expect.poll(() => history.evaluate((el) => Math.abs(el.scrollTop - 90))).toBeLessThan(2)
  await jump.click()
  await expect.poll(distanceToEnd).toBeLessThan(2)
  await panel.getByRole('button', { name: 'Expand panel' }).click()
  await expect(separator).toBeHidden()
  await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBeGreaterThan(600)
  await expect.poll(distanceToEnd).toBeLessThan(2)
  await panel.getByRole('button', { name: 'Restore panel width' }).click()
  await expect(separator).toHaveAttribute('aria-valuenow', '240')
  for (let i = 0; i < 10; i++) await separator.press('ArrowLeft')
  await panel.getByRole('button', { name: 'Bring back' }).click()
  await expect(panel.locator('.side-now')).toHaveText('Ended before it was done', { timeout: 20_000 })
  await expect(panel.getByText('A message starts it again.')).toBeVisible()
  await expect(strip.getByText(parser.goal)).toHaveCount(0)
  await page.keyboard.press('Escape')
  const transcript = page.locator('.transcript')
  const returned = transcript.locator('.quest-status', { hasText: parser.goal })
  await expect(returned).toHaveText('Side quest · Ended before it was done — ' + parser.goal)
  await returned.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open record' }).click()
  await expect(panel.getByRole('heading', { name: parser.goal })).toBeVisible()
  const returnedRecord = panel.getByRole('log')
  // Brought back early, its last words are also its report.
  await expect(returnedRecord.getByText('Fixture progress 17', { exact: false }).last()).toBeVisible()
  for (const scroller of [transcript, returnedRecord]) {
    await expect
      .poll(() =>
        scroller.evaluate((el) => {
          const style = getComputedStyle(el)
          return style.overflowX === 'hidden' && style.overflowY === 'auto' && el.scrollWidth <= el.clientWidth + 1
        }),
      )
      .toBe(true)
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await scroller.hover()
    await page.mouse.wheel(0, -160)
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop < el.scrollHeight - el.clientHeight - 1)).toBe(true)
  }
  await panel.getByRole('button', { name: 'Latest', exact: true }).click()
  await expect
    .poll(() => returnedRecord.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThan(2)
  await shot('returned')
  await page.keyboard.press('Escape')

  await lines.nth(0).click()
  await panel.getByRole('button', { name: 'Stop' }).click()
  await panel.getByRole('group').getByRole('button', { name: 'Stop' }).click()
  await expect(panel.locator('.side-now')).toHaveText('Ended before it was done', { timeout: 20_000 })
  await page.keyboard.press('Escape')

  // Its record reads like the main chat: work in groups, the current step, and a question answered in place.
  const chat = await start('The release notes list every change since 0.9')
  const job = p.one('select * from tasks where root=?', chat.root)
  const segment = randomUUID()
  const call = (tool: string, outcome: string, summary = '') => {
    const id = randomUUID()
    p.run(
      "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,?,'core',1,?,?)",
      id,
      job.owner,
      chat.thread,
      segment,
      job.root,
      tool,
      Date.now(),
      outcome,
    )
    if (outcome !== 'running')
      p.run(
        "insert into side_calls(invocation,side,task,tool,input,result,outcome,summary,at) values(?,?,?,?,'','',?,?,?)",
        id,
        chat.id,
        job.id,
        tool,
        outcome,
        summary,
        Date.now(),
      )
  }
  const say = (text: string) => p.event(chat.thread, job.id, job.owner, 'text', { text })
  let question = ''
  // The record is in the order things happened.
  const later = () => page.waitForTimeout(5)
  p.run('insert into segments(id,thread,task) values(?,?,?)', segment, chat.thread, job.id)
  await later()
  call('source.read', 'ok', 'Read 40 lines')
  await later()
  call('computer.run', 'ok', 'Command exited with code 0')
  await later()
  call('github.pr', 'stale', 'Nothing was changed. There are new messages you had not read.')
  await later()
  p.event(chat.thread, job.id, 'system', 'task_continuation', {
    token: 'side-wait/1',
    text: 'The time you set has come.',
  })
  await later()
  call('team.consult', 'denied', 'This was not an access problem.')
  await later()
  call('computer.run', 'failed', 'Command exited with code 1')
  await later()
  say('Two changes were missing. I added both, with a link to each pull request.')
  await later()
  call('workspace.edit', 'ok', 'Edited 1 file')
  p.run("update tasks set state='running' where id=?", job.id)
  await later()
  call('source.read', 'running')
  await lines.filter({ hasText: chat.goal }).click()
  const record = panel.getByRole('log')
  await expect(record.locator('summary').filter({ hasText: '6 steps' })).toBeVisible({ timeout: 20_000 })
  const currentStep = panel.getByRole('region', { name: 'Current step' })
  await expect(currentStep).toContainText('Reading project files…', { timeout: 20_000 })
  await expect(record.getByText('1 failed')).toBeVisible()
  await expect(record.getByText('1 denied')).toBeVisible()
  await expect(record.locator('summary').getByText('Edited workspace files')).toBeVisible()
  await expect(panel.locator('.side-step-count')).toHaveText('7 steps')
  await expect(panel.locator('.side-elapsed time')).toHaveAttribute('datetime', /^PT\d+M$/)
  await box.fill('Keep this draft')
  await panel.getByRole('button', { name: 'Messages', exact: true }).click()
  await expect(record.locator('summary').filter({ hasText: '6 steps' })).toBeHidden()
  await expect(record.getByText('Two changes were missing')).toBeVisible()
  await expect(currentStep).toContainText('Reading project files…')
  await expect(box).toHaveValue('Keep this draft')
  await box.fill('')
  await panel.getByRole('button', { name: 'All activity' }).click()
  await expect(record.getByText('Command exited with code 1')).toBeHidden()
  await shot('chat-working')
  await record.locator('summary').filter({ hasText: '6 steps' }).focus()
  await page.keyboard.press('Enter')
  await expect(record.getByText('Command exited with code 1')).toBeVisible()
  await expect(record.getByText('Woke up to check again')).toBeVisible()
  for (const inner of ['Nothing was changed', 'The time you set', 'not an access problem', 'exited with code 0'])
    await expect(record.getByText(inner)).toHaveCount(0)
  await shot('chat-steps')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('chat-steps-dark')
  // While reading earlier work, a much shorter Messages view must not reset the activity view.
  await page.setViewportSize({ width: 1200, height: 450 })
  await expect.poll(() => record.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(70)
  const readingAt = await record.evaluate((el) => {
    el.scrollTop = 34
    return el.scrollTop
  })
  const latest = panel.getByRole('button', { name: 'Latest', exact: true })
  await expect(latest).toBeVisible()
  await panel.getByRole('button', { name: 'Messages', exact: true }).click()
  await expect.poll(distanceToEnd).toBeLessThan(2)
  await expect(latest).toBeHidden()
  await panel.getByRole('button', { name: 'All activity' }).click()
  await expect.poll(() => record.evaluate((el) => el.scrollTop)).toBeCloseTo(readingAt, 0)
  await expect(record.getByText('Command exited with code 1')).toBeVisible()
  await latest.click()
  await expect.poll(distanceToEnd).toBeLessThan(2)
  await page.setViewportSize({ width: 1200, height: 800 })
  p.tx(() => {
    p.run("update kit_activity set outcome='ok',finished=? where run=? and outcome='running'", Date.now(), segment)
    question = p.askOwner(job, 'Should I leave out [internal changes](https://example.com/list) like `ci`?', [
      'Leave them out',
      'Keep them',
    ])
    p.run("update tasks set state='waiting_for_input' where id=?", job.id)
  })
  const option = record.getByRole('button', { name: 'Leave them out' })
  await expect(option).toBeVisible({ timeout: 20_000 })
  await panel.getByRole('button', { name: 'Messages', exact: true }).click()
  await expect(option).toBeVisible()
  await expect(currentStep).toHaveCount(0)
  await panel.getByRole('button', { name: 'All activity' }).click()
  await shot('chat-question-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await shot('chat-question')
  await box.focus()
  await page.keyboard.type('First line')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Second line')
  await expect(box).toHaveValue('First line\nSecond line')
  await shot('chat-two-lines')
  await box.fill('')
  await page.setViewportSize({ width: 620, height: 700 })
  await shot('chat-question-narrow')
  await page.setViewportSize({ width: 1200, height: 800 })
  await option.focus()
  await page.keyboard.press('Enter')
  await expect
    .poll(() => p.one('select state from cards where id=?', question).state, { timeout: 15_000 })
    .toBe('submitted')
  await expect(record.getByText('Leave them out').first()).toBeVisible()
  await shot('chat-answered')

  // The panel writes with the chat's own composer: tags, replies and files, each kept apart from the chat's.
  const chatBox = page.locator('.chat-composer-dock .composer')
  const sideBox = panel.locator('.composer')
  const sent = () =>
    p
      .rows("select id,kind,body from events where thread=? and author='owner' order by rowid", chat.thread)
      .map((row) => ({ id: row.id, kind: row.kind, ...JSON.parse(row.body) }))
  await expect(panel.getByText('Start a new task')).toHaveCount(0)
  await box.pressSequentially('Ask @Ma')
  await expect(panel.getByRole('option', { name: /Maya/ })).toBeVisible()
  await shot('compose-mention')
  await box.press('Enter')
  await expect(box).toHaveValue('Ask @Maya ')
  await box.pressSequentially('for the colours')
  await box.press('Enter')
  await expect(record.getByText('for the colours')).toBeVisible({ timeout: 20_000 })
  await expect(box).toHaveValue('')
  assert.equal(sent().at(-1).mentions[0].name, 'Maya')

  await record.getByText('Two changes were missing').click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Message actions' })
  await expect(menu.getByRole('menuitem')).toHaveText(['Reply', 'Copy message'])
  await menu.getByRole('menuitem', { name: 'Copy message' }).click()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await record.getByText('Two changes were missing').click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Reply' }).click()
  await expect(sideBox.getByRole('group', { name: 'Reply preview' })).toContainText('Bolt')
  await expect(chatBox.getByRole('group', { name: 'Reply preview' })).toHaveCount(0)
  await expect(box).toBeFocused()
  await box.press('Escape')
  await expect(sideBox.getByRole('group', { name: 'Reply preview' })).toHaveCount(0)
  await expect(panel).toBeVisible()
  await record.getByText('Two changes were missing').click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Reply' }).click()
  await box.fill('Which two?')
  await shot('compose-reply')
  await box.press('Enter')
  await expect(record.getByRole('button', { name: /Jump to original message from Bolt/ })).toBeVisible({
    timeout: 20_000,
  })
  await expect(sideBox.getByRole('group', { name: 'Reply preview' })).toHaveCount(0)
  assert.match(sent().at(-1).quote.text, /Two changes were missing/)

  const drop = (target: typeof box, name: string) =>
    target.evaluate((element, name) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['Dropped ' + name], name, { type: 'text/plain' }))
      for (const type of ['dragenter', 'dragover', 'drop'])
        element.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }))
    }, name)
  await record.evaluate((element) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File(['x'], 'x.txt'))
    for (const type of ['dragenter', 'dragover'])
      element.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }))
  })
  await expect(page.getByText('Drop into this message')).toHaveCount(1)
  await expect(sideBox).toHaveClass(/drop-target/)
  await expect(page.getByText('Drop files here')).toHaveCount(0)
  await shot('compose-dropping')
  await drop(record, 'side.txt')
  await expect(sideBox.getByText('side.txt')).toBeVisible()
  await expect(chatBox.getByText('side.txt')).toHaveCount(0)
  await drop(composer, 'main.txt')
  await expect(chatBox.getByText('main.txt')).toBeVisible()
  await expect(sideBox.getByText('main.txt')).toHaveCount(0)
  await panel
    .getByLabel('Choose side quest files')
    .setInputFiles([{ name: 'shot.png', mimeType: 'image/png', buffer: png }])
  await expect(sideBox.getByText('shot.png')).toBeVisible()
  await expect(chatBox.getByText('shot.png')).toHaveCount(0)
  await box.fill('Both notes are in here')
  await composer.fill('Still my own draft')
  await shot('compose-files')

  // A send that fails keeps everything, also when the panel is closed, and goes out once.
  const before2 = sent().length
  p.db.exec("create trigger refuse before insert on events begin select raise(abort,'The disk is full.'); end")
  await box.press('Enter')
  await expect(panel.getByRole('alert')).toContainText('The disk is full. Check', { timeout: 20_000 })
  await expect(box).toHaveValue('Both notes are in here')
  await expect(sideBox.getByText('side.txt')).toBeVisible()
  await expect(sideBox.getByText('shot.png')).toBeVisible()
  await shot('compose-failed')
  await page.setViewportSize({ width: 620, height: 700 })
  await shot('compose-failed-narrow')
  await page.setViewportSize({ width: 1200, height: 800 })
  await panel.getByRole('button', { name: 'Close' }).click()
  await lines.filter({ hasText: chat.goal }).click()
  await expect(box).toHaveValue('Both notes are in here')
  await expect(sideBox.getByText('side.txt')).toBeVisible()
  p.db.exec('drop trigger refuse')
  await panel.getByRole('button', { name: 'Send' }).click()
  await expect(record.getByRole('button', { name: /side\.txt/ })).toBeVisible({ timeout: 20_000 })
  await expect(box).toHaveValue('')
  await expect(sideBox.getByText('side.txt')).toHaveCount(0)
  const [caption, upload, ...extra] = sent().slice(before2)
  assert.deepEqual(extra, [])
  assert.equal(caption.text, 'Both notes are in here')
  assert.equal(upload.captionEvent, caption.id)
  assert.deepEqual(
    upload.files.map(({ name }: { name: string }) => name),
    ['side.txt', 'shot.png'],
  )
  await expect(composer).toHaveValue('Still my own draft')
  await expect(chatBox.getByText('main.txt')).toBeVisible()
  // Hidden labels in either list may not make the window itself scroll.
  assert.deepEqual(
    await page.locator('.app').evaluate((app) => [app.scrollTop, app.scrollHeight - app.clientHeight]),
    [0, 0],
  )
  await shot('compose-sent')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('compose-sent-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await record.getByRole('button', { name: /side\.txt/ }).click()
  await expect(page.getByRole('dialog', { name: 'Attachment preview' }).getByText('Dropped side.txt')).toBeVisible()
  await page.keyboard.press('Escape')
  await chatBox.getByRole('button', { name: /Remove main\.txt/ }).click()
  await composer.fill('')
  await panel.getByRole('button', { name: 'Close' }).click()

  while (p.one('select count(*) n from side_sessions where closed is null').n < limits.openSideSessions)
    await page.evaluate(
      ([pack, thread]) =>
        (window as any).wolfpack.command('message', {
          pack,
          thread,
          key: crypto.randomUUID(),
          text: '/side Goal ' + crypto.randomUUID(),
        }),
      [p.id, thread],
    )
  await composer.fill('/side One too many')
  await composer.press('Enter')
  await expect(page.getByRole('alert').getByText(/already has 20 open side quests/)).toBeVisible()
  await expect(composer).toHaveValue('/side One too many')
  await shot('refused')

  // Files go with the goal, or stay in the chat box with it.
  await page.getByLabel('Choose chat attachments').setInputFiles([
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('The parser drops the last row.') },
    { name: 'shot.png', mimeType: 'image/png', buffer: png },
  ])
  const tray = page.locator('.composer')
  await expect(tray.getByText('notes.txt')).toBeVisible()
  await composer.fill('/side Fix what the notes describe')
  await composer.press('Enter')
  await expect(page.getByRole('alert').getByText(/already has 20 open side quests/)).toBeVisible()
  await expect(composer).toHaveValue('/side Fix what the notes describe')
  await expect(tray.getByText('notes.txt')).toBeVisible()
  await expect(tray.getByText('shot.png')).toBeVisible()
  await shot('files-refused')
  assert.equal(p.one("select count(*) n from events where kind='upload' and thread=?", thread).n, 0)
  await lines.nth(0).click()
  await panel.getByRole('button', { name: 'Bring back' }).click()
  await expect(panel.locator('.side-now')).toHaveText('Ended before it was done', { timeout: 20_000 })
  await page.keyboard.press('Escape')
  await composer.press('Enter')
  await expect(composer).toHaveValue('', { timeout: 20_000 })
  await expect(tray.getByText('notes.txt')).toHaveCount(0)
  const [filed] = p.rows("select * from side_sessions where goal='Fix what the notes describe'") as any[]
  const given = sideAttachments(p, filed)
  assert.match(given.context, /The parser drops the last row/)
  assert.deepEqual(given.images, [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }])
  await shot('files-sent')

  // An idea whose answer fails rests with the error. One press on Retry brings one answer, and the button goes away.
  p.run("update tasks set state='waiting_for_event' where state='queued'")
  const origin = p.one("select * from tasks where thread=? and state='completed' order by rowid limit 1", thread)
  const idea = p.tx(() => {
    const { side } = startSide(p, origin as never, { goal: 'A map of every idea', kind: 'idea' })
    ownerToSide(p, side, randomUUID(), puzzle, { peopleOwner: true })
    return side
  })
  p.run('update pack set paused=0')
  await page
    .locator('article', { has: page.locator('p', { hasText: 'Started an idea: ' + idea.goal }) })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open record' }).click()
  await expect(panel.getByRole('heading', { name: idea.goal })).toBeVisible()
  const retry = panel.getByRole('button', { name: 'Retry', exact: true })
  await expect(retry).toBeVisible({ timeout: 60_000 })
  await expect(panel.locator('.side-now')).toHaveText('Resting')
  assert.ok(asked.failed > 0)
  assert.equal(asked.answered, 0)
  await shot('idea-retry')
  failing = false
  await retry.click()
  await expect(record.getByText(answer)).toBeVisible({ timeout: 60_000 })
  await expect(panel.locator('.side-now')).toHaveText('Resting', { timeout: 20_000 })
  await expect(retry).toHaveCount(0)
  await page.waitForTimeout(3_000)
  assert.equal(asked.answered, 1)
  await expect(record.getByText(answer)).toHaveCount(1)
  await expect(retry).toHaveCount(0)
  await shot('idea-answered')
  console.log(
    'PASS strip, typing without movement, order, /side, record, steps, live step, question, message, tags, reply, dropped files, a failed send, bring back, stop, files, a refused start and Retry on an idea',
  )
} catch (error) {
  if (shots) await (await app?.firstWindow())?.screenshot({ path: join(shots, 'failed.png') })
  throw error
} finally {
  await app?.close()
  model.close()
  p.db.close()
  rmSync(profile, { recursive: true, force: true })
}
