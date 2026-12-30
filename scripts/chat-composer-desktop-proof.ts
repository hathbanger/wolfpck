import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator } from '@playwright/test'
import { createCouncil } from '../runtime/council.ts'
import { setSideSessions } from '../runtime/side-sessions.ts'
import { Pack } from '../runtime/store.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

// Drives the chat's message box the way somebody uses it. The agents use a model that isn't installed, so nothing is answered.
// Pass a folder to keep the screenshots.
const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })
const profile = tempRoot('wolfpack-chat-composer-')
let app: Awaited<ReturnType<typeof launchDesktop>> | undefined
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Composer proof')
try {
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const bolt = p.agent('Bolt', 'Engineer', 'B', binding)
  const maya = p.agent('Maya', 'Designer', 'M', binding)
  p.agent('Marlo', 'Tester', 'R', binding)
  const owner = (thread: string) => p.one('select owner from threads where id=?', thread).owner as string
  const answer = p.event(bolt, null, owner(bolt), 'text', { text: 'The importer drops the last row.' })
  p.run('update pack set paused=1')
  setSideSessions(p, true)
  const council = createCouncil(p, {
    name: 'Payments review',
    chair: owner(bolt),
    members: [
      { agent: owner(bolt), lens: 'Chair' },
      { agent: owner(maya), lens: 'Design' },
    ],
  })
  app = await launchDesktop(profile)
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1200, height: 800 })
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' })
  }
  await page
    .getByRole('region', { name: 'Packs' })
    .getByRole('button', { name: 'Composer proof' })
    .click({ timeout: 60_000 })
  const chat = async (name: string) =>
    page
      .locator('.rail-agent')
      .and(page.getByRole('button', { name: 'Chat with ' + name, exact: true }))
      .click()
  const box = page.getByRole('textbox', { name: 'Message', exact: true })
  const dock = page.locator('.chat-composer-dock .composer')
  const send = dock.getByRole('button', { name: 'Send', exact: true })
  const reply = dock.getByRole('group', { name: 'Reply preview' })
  const sent = (thread = bolt) =>
    p
      .rows("select id,kind,body from events where thread=? and author='owner' order by rowid", thread)
      .map((row) => ({ id: row.id, kind: row.kind, ...JSON.parse(row.body) }))
  const accepted = async (count: number) => {
    await expect.poll(() => sent().length, { timeout: 20_000 }).toBe(count)
    await expect(box).toHaveValue('')
  }

  await chat('Bolt')
  await expect(box).toHaveAttribute('data-thread', bolt)
  await expect(box).toHaveAttribute('placeholder', 'Message Bolt…')
  await expect(send).toBeDisabled()
  await box.fill('Sent with the button')
  await send.click()
  await accepted(1)
  await box.focus()
  await page.keyboard.type('First line')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Second line')
  await expect(box).toHaveValue('First line\nSecond line')
  assert.equal(sent().length, 1)
  await shot('two-lines')
  await page.keyboard.press('Enter')
  await accepted(2)
  assert.deepEqual(
    sent().map(({ text }) => text),
    ['Sent with the button', 'First line\nSecond line'],
  )

  await page.keyboard.type('Ask @Ma')
  const options = dock.getByRole('option')
  await expect(options).toHaveCount(2)
  await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true')
  const second = (await options.nth(1).locator('strong').innerText()).trim()
  await page.keyboard.press('ArrowDown')
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true')
  await shot('mention')
  await page.keyboard.press('Enter')
  await expect(box).toHaveValue('Ask ' + second + ' ')
  assert.equal(sent().length, 2)
  await page.keyboard.type('about the row')
  await page.keyboard.press('Enter')
  await accepted(3)
  assert.equal('@' + sent()[2].mentions[0].name, second)

  const quoted = page.locator('[id="' + answer + '"]')
  const startReply = async () => {
    await quoted.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Reply', exact: true }).click()
    await expect(reply).toContainText('Reply to Bolt')
    await expect(box).toBeFocused()
  }
  await startReply()
  await page.keyboard.press('Escape')
  await expect(reply).toHaveCount(0)
  await startReply()
  await page.keyboard.type('Which file?')
  await shot('reply')
  await page.keyboard.press('Enter')
  await accepted(4)
  await expect(reply).toHaveCount(0)
  assert.equal(sent()[3].quote.id, answer)

  await page
    .getByLabel('Choose chat attachments')
    .setInputFiles([{ name: 'picked.txt', mimeType: 'text/plain', buffer: Buffer.from('Picked') }])
  await expect(dock.getByText('picked.txt')).toBeVisible()
  const drop = (target: Locator, types: string[]) =>
    target.evaluate((element, types) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['Dropped'], 'dropped.txt', { type: 'text/plain' }))
      for (const type of types)
        element.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }))
    }, types)
  await drop(page.locator('.transcript'), ['dragenter', 'dragover'])
  await expect(dock).toHaveClass(/drop-target/)
  await shot('dropping')
  await drop(page.locator('.transcript'), ['drop'])
  await expect(dock).not.toHaveClass(/drop-target/)
  await expect(dock.getByText('dropped.txt')).toBeVisible()

  await box.fill('Both files')
  p.db.exec("create trigger refuse before insert on events begin select raise(abort,'The disk is full'); end")
  await box.press('Enter')
  await expect(page.getByRole('alert').filter({ hasText: 'The disk is full' })).toBeVisible({ timeout: 20_000 })
  await expect(box).toHaveValue('Both files')
  await expect(dock.getByText('picked.txt')).toBeVisible()
  await expect(dock.getByText('dropped.txt')).toBeVisible()
  await shot('failed')
  p.db.exec('drop trigger refuse')
  assert.equal(sent().length, 4)
  await send.click()
  await accepted(6)
  await expect(dock.getByText('picked.txt')).toHaveCount(0)
  const [caption, upload] = sent().slice(4)
  assert.equal(caption.text, 'Both files')
  assert.equal(upload.captionEvent, caption.id)
  assert.deepEqual(
    upload.files.map(({ name }: { name: string }) => name),
    ['picked.txt', 'dropped.txt'],
  )

  await box.focus()
  await page.keyboard.type('/si')
  await expect(dock.getByRole('option', { name: /\/quest/ })).toBeVisible()
  await shot('side-picker')
  await page.keyboard.press('Enter')
  await expect(box).toHaveValue('/quest ')
  assert.equal(sent().length, 6)

  await box.fill('A draft for Bolt')
  await page
    .getByLabel('Choose chat attachments')
    .setInputFiles([{ name: 'later.txt', mimeType: 'text/plain', buffer: Buffer.from('Later') }])
  await expect(dock.getByText('later.txt')).toBeVisible()
  await chat('Maya')
  await expect(box).toHaveAttribute('placeholder', 'Message Maya…')
  await expect(box).toHaveValue('')
  await expect(dock.getByText('later.txt')).toHaveCount(0)
  await box.fill('A draft for Maya')
  await chat('Bolt')
  await expect(box).toHaveValue('A draft for Bolt')
  await expect(dock.getByText('later.txt')).toBeVisible()
  await chat('Maya')
  await expect(box).toHaveValue('A draft for Maya')
  assert.equal(sent(maya).length, 0)

  const group = await page.evaluate(
    ([pack, ...members]) =>
      (window as any).wolfpack.command('group', { pack, key: crypto.randomUUID(), title: 'Release room', members }),
    [p.id, owner(bolt), owner(maya)],
  )
  const open = async (name: RegExp) => page.getByRole('button', { name }).first().click()
  await open(/Release room/)
  await expect(box).toHaveAttribute('placeholder', 'Message Release room…', { timeout: 20_000 })
  await expect(box).toHaveValue('')
  await shot('group')
  await page.getByRole('button', { name: 'Councils', exact: true }).click()
  await open(/Payments review/)
  await expect(box).toHaveAttribute('data-thread', council)
  await expect(box).toHaveAttribute('placeholder', 'Message the council, @name a member, or paste a GitHub issue link…')
  await shot('council')
  assert.ok(group)
  console.log(
    'PASS send, Enter and Shift+Enter, a tag, a reply and Escape, picked and dropped files, a failed send and its retry, /side, drafts per chat, group and council',
  )
} catch (error) {
  if (shots) await (await app?.firstWindow())?.screenshot({ path: join(shots, 'failed-step.png') })
  throw error
} finally {
  await app?.close()
  p.db.close()
  rmSync(profile, { recursive: true, force: true })
}
