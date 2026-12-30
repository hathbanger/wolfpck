import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { sideAttachments } from '../runtime/chat-uploads.ts'
import { setSideSessions } from '../runtime/side-sessions.ts'
import { limits, Pack } from '../runtime/store.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

// Drives the strip above the chat box, /side and the record panel. The Pack is paused, so no model is called.
// Pass a folder to keep the screenshots.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })
const profile = tempRoot('wolfpack-side-desktop-')
let app: Awaited<ReturnType<typeof launchDesktop>> | undefined
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Side sessions proof')
try {
  const thread = p.agent('Bolt', 'Engineer', 'B', { provider: 'ollama', model: 'fixture' })
  p.run('update pack set paused=1')
  setSideSessions(p, true)
  p.tx(() => {
    for (let at = 0; at < 14; at++) {
      const task = p.message(thread, 'Question ' + at)
      p.event(thread, task, p.one('select owner from tasks where id=?', task).owner, 'text', { text: 'Answer ' + at })
      p.run("update tasks set state='completed' where id=?", task)
    }
  })
  app = await launchDesktop(profile)
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1200, height: 800 })
  const shot = async (name: string) => {
    if (!shots) return
    // Colours fade when the appearance changes.
    await page.waitForTimeout(700)
    await page.screenshot({ path: join(shots, name + '.png') })
  }
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  const strip = page.getByRole('region', { name: 'Side sessions' })
  const lines = strip.locator('.side-line')
  await page
    .getByRole('region', { name: 'Packs' })
    .getByRole('button', { name: 'Side sessions proof' })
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
  await expect(page.getByRole('option', { name: /\/side/ })).toBeVisible()
  await shot('picker')
  await composer.press('Enter')
  await expect(composer).toHaveValue('/side ')
  await composer.fill('/side')
  await composer.press('Enter')
  await expect(page.getByText('No open side sessions.', { exact: false })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(composer).toBeFocused()

  const parser = await start('The parser passes its nightly run and the fix is merged')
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
  await expect(strip.getByText('The checks on the parser fix')).toBeVisible({ timeout: 20_000 })
  await shot('strip-3')

  const stuck = await start('The staging database has the new index')
  set(stuck, 'waiting_for_event', { missing: 'Access to the staging database', stuck: true })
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
  const panel = page.getByRole('complementary', { name: 'Side session' })
  await expect(panel.getByRole('heading', { name: stuck.goal })).toBeVisible()
  await expect(panel.getByText('Access to the staging database')).toHaveCount(1)
  const box = panel.getByRole('textbox', { name: 'Message this side session' })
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
  const all = page.getByRole('complementary', { name: 'Side sessions' })
  await expect(all.locator('.side-line')).toHaveCount(5)
  await shot('list')
  await all.locator('.side-line').filter({ hasText: parser.goal }).click()
  await panel.getByRole('button', { name: 'Bring back' }).click()
  await expect(panel.locator('.side-now')).toHaveText('Brought back', { timeout: 20_000 })
  await expect(box).toHaveCount(0)
  await expect(strip.getByText(parser.goal)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page
    .locator('p', { hasText: 'Side session returned: ' + parser.goal })
    .getByRole('button', { name: 'Open record' })
    .click()
  await expect(panel.getByRole('heading', { name: parser.goal })).toBeVisible()
  await shot('returned')
  await page.keyboard.press('Escape')

  await lines.nth(0).click()
  await panel.getByRole('button', { name: 'Stop' }).click()
  await panel.getByRole('group').getByRole('button', { name: 'Stop' }).click()
  await expect(panel.locator('.side-now')).toHaveText('Stopped', { timeout: 20_000 })
  await page.keyboard.press('Escape')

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
  await expect(page.getByRole('alert').getByText(/already has 20 open side sessions/)).toBeVisible()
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
  await expect(page.getByRole('alert').getByText(/already has 20 open side sessions/)).toBeVisible()
  await expect(composer).toHaveValue('/side Fix what the notes describe')
  await expect(tray.getByText('notes.txt')).toBeVisible()
  await expect(tray.getByText('shot.png')).toBeVisible()
  await shot('files-refused')
  assert.equal(p.one("select count(*) n from events where kind='upload'").n, 0)
  await lines.nth(0).click()
  await panel.getByRole('button', { name: 'Bring back' }).click()
  await expect(panel.locator('.side-now')).toHaveText('Brought back', { timeout: 20_000 })
  await page.keyboard.press('Escape')
  await composer.press('Enter')
  await expect(composer).toHaveValue('', { timeout: 20_000 })
  await expect(tray.getByText('notes.txt')).toHaveCount(0)
  const [filed] = p.rows("select * from side_sessions where goal='Fix what the notes describe'") as any[]
  const given = sideAttachments(p, filed)
  assert.match(given.context, /The parser drops the last row/)
  assert.deepEqual(given.images, [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }])
  await shot('files-sent')
  console.log(
    'PASS strip, typing without movement, order, /side, record, message, bring back, stop, files and a refused start',
  )
} catch (error) {
  if (shots) await (await app?.firstWindow())?.screenshot({ path: join(shots, 'failed.png') })
  throw error
} finally {
  await app?.close()
  p.db.close()
  rmSync(profile, { recursive: true, force: true })
}
