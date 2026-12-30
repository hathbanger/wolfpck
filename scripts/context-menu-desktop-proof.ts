// Right-click menus in the real desktop app, against a disposable Pack. Its model does not exist, so no agent can answer.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { chiefMessage, setupCommandCenter } from '../runtime/command-center.ts'
import { commandCenterPack } from '../runtime/command-center-id.ts'
import { Pack } from '../runtime/store.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('wolfpack-context-menu-proof-')
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Menu proof')
const binding = { provider: 'ollama', model: 'fixture' } as const
const scout = p.agent('Scout', 'Tester', 'S', binding)
const dibs = p.agent('Dibs', 'Product intake', 'D', binding)
const author = p.one('select owner from threads where id=?', scout).owner
const source = p.event(scout, null, author, 'text', { text: 'The New Issue button jumps on narrow windows.' })
p.run('update pack set paused=1')
const pack = p.id
const center = setupCommandCenter(join(profile, 'packs'), new Set([p]))
center.run('update pack set paused=1')
const chief = center.one('select thread from chief_identity where id=1').thread
const chiefAgent = center.one('select owner from threads where id=?', chief).owner
center.run('update threads set binding=? where id=?', JSON.stringify(binding), chief)
center.run('update agents set binding=? where id=?', JSON.stringify(binding), chiefAgent)
const asked = center.tx(() => chiefMessage(center, chief, randomUUID(), 'Anything for intake?'))
center.event(chief, asked, chiefAgent, 'text', { text: 'Ask Dibs to check the New Issue button.' })
center.run("update tasks set state='completed' where id=?", asked)
center.db.close()
p.db.close()

const failures: string[] = []
let delivered = ''
let app: Awaited<ReturnType<typeof launchDesktop>> | undefined
try {
  app = await launchDesktop(profile)
  const page: Page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  const menu = (name: string) => page.getByRole('menu', { name, exact: true })
  const item = (name: string) => page.getByRole('menuitem', { name, exact: true })
  const rail = (name: string) =>
    page.locator('.rail-roster').getByRole('button', { name: 'Chat with ' + name, exact: true })
  const quick = page.getByRole('complementary', { name: 'Quick agent' })
  const message = page.locator('[id="' + source + '"]')
  const snapshot = (from = pack) => page.evaluate((id) => window.wolfpack.command('snapshot', { pack: id }), from)
  const sendToAgent = async () => {
    await message.click({ button: 'right' })
    await item('Send to agent').click()
    await expect(quick).toBeVisible()
  }
  async function reset() {
    for (let i = 0; i < 4 && (await page.locator('dialog[open], [role=menu]').count()); i++)
      await page.keyboard.press('Escape')
    const close = page.getByRole('button', { name: 'Close quick agent' })
    if (await close.count()) await close.click()
    await rail('Scout').click()
    await expect(message).toBeVisible()
  }
  // Run every check, so one broken menu does not hide the next.
  async function check(name: string, run: () => Promise<void>) {
    try {
      await reset()
      await run()
      console.log('PASS ' + name)
    } catch (error) {
      failures.push(name)
      console.log('FAIL ' + name + '\n  ' + (error as Error).message.split('\n').slice(0, 6).join('\n  '))
    }
  }

  const packs = page.getByRole('navigation', { name: 'Packs' })
  const openPack = () => packs.getByRole('button', { name: 'Menu proof' }).click({ timeout: 60_000 })
  await openPack()
  await expect(rail('Scout')).toBeVisible({ timeout: 30_000 })

  await check('right-clicking inside an open agent menu keeps that menu', async () => {
    await rail('Dibs').click({ button: 'right' })
    await item('Agent details').click({ button: 'right' })
    await expect(menu('Dibs')).toBeVisible()
    await expect(menu('Sidebar actions')).toHaveCount(0)
  })

  await check('right-clicking in the Add Den dialog does not open the sidebar menu', async () => {
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await page.getByRole('button', { name: 'Add Den', exact: true }).click()
    await page.getByRole('textbox', { name: 'Den name' }).click({ button: 'right' })
    await expect(menu('Sidebar actions')).toHaveCount(0)
    await page.getByRole('textbox', { name: 'Den name' }).fill('Reviewers')
    await page.getByRole('dialog', { name: 'Add Den' }).getByRole('button', { name: 'Add Den' }).click()
    await expect(page.locator('.rail-den', { hasText: 'Reviewers' })).toBeVisible()
  })

  await check('Move to Den and Take out of Den place the agent', async () => {
    const den = page.locator('.rail-den-group', { has: page.locator('.rail-den', { hasText: 'Reviewers' }) })
    await rail('Dibs').click({ button: 'right' })
    await item('Move to Den').click()
    await menu('Move to Den').getByRole('menuitem', { name: 'Reviewers' }).click()
    await expect(den.getByRole('button', { name: 'Chat with Dibs' })).toBeVisible()
    await rail('Dibs').click({ button: 'right' })
    await item('Take out of Den').click()
    await expect(den.getByRole('button', { name: 'Chat with Dibs' })).toHaveCount(0)
  })

  await check('Change color and Change pattern save to the agent', async () => {
    await rail('Dibs').click({ button: 'right' })
    await item('Change color').click()
    await page.getByRole('menuitemradio', { name: 'Violet' }).click()
    await expect(rail('Dibs').locator('.face')).toHaveAttribute('data-color', 'violet')
    await rail('Dibs').click({ button: 'right' })
    await item('Change pattern').click()
    const choice = menu('Agent pattern').getByRole('menuitemradio', { checked: false }).first()
    const pattern = (await choice.innerText()).trim().toLowerCase()
    await choice.click()
    await expect(rail('Dibs').locator('.face')).toHaveAttribute('data-pattern', pattern)
    const saved = (await snapshot()).agents.find((a: { name: string }) => a.name === 'Dibs')
    assert.equal(saved.color, 'violet')
    assert.equal(saved.pattern, pattern)
  })

  await check('Agent details opens that agent', async () => {
    await rail('Dibs').click({ button: 'right' })
    await item('Agent details').click()
    await expect(
      page.getByRole('complementary', { name: 'Agent details' }).getByRole('heading', { name: 'Dibs', exact: true }),
    ).toBeVisible()
  })

  await check('Delete… asks first and Escape keeps the agent', async () => {
    await rail('Dibs').click({ button: 'right' })
    await item('Delete…').click()
    await expect(page.locator('dialog[open]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(rail('Dibs')).toBeVisible()
  })

  if (process.platform === 'darwin')
    await check('a pinned chat opens its own agent menu and can be unpinned there', async () => {
      await rail('Dibs').click({ button: 'right' })
      await item('Pin to sidebar').click()
      const pin = page.getByRole('button', { name: 'Open pinned chat with Dibs' })
      await pin.click({ button: 'right' })
      await expect(menu('Dibs')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(pin).toBeFocused()
      await page.keyboard.press('Shift+F10')
      await menu('Dibs').getByRole('menuitem', { name: /Unpin/ }).click()
      await expect(pin).toHaveCount(0)
    })

  for (const name of ['Add agent', 'Create group', 'Create council', 'Settings'])
    await check('Sidebar actions → ' + name + ' opens', async () => {
      await page.getByRole('button', { name: 'Runbooks', exact: true }).click({ button: 'right' })
      await expect(menu('Sidebar actions')).toBeVisible()
      await item(name).click()
      if (name === 'Settings' || name === 'Add agent')
        await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
      else await expect(page.locator('dialog[open]')).toBeVisible()
    })

  await check('React, Reply, Copy, Delete and Undo act on the clicked message', async () => {
    // Capture only this fixture's write. The owner's clipboard stays untouched.
    await app!.evaluate(({ clipboard }) => {
      ;(clipboard as any).write = (value: { text: string }) => {
        ;(globalThis as any).fixtureCopiedText = value.text
      }
    })
    await message.click({ button: 'right' })
    await item('React with 👍').click()
    await expect(page.getByRole('img', { name: 'Reaction: 👍' })).toBeVisible()
    await message.click({ button: 'right' })
    await item('Copy message').click()
    await expect
      .poll(() => app!.evaluate(() => (globalThis as any).fixtureCopiedText))
      .toBe('The New Issue button jumps on narrow windows.')
    await message.click({ button: 'right' })
    await item('Reply').click()
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused()
    await expect(page.locator('.composer').getByText('The New Issue button jumps on narrow windows.')).toBeVisible()
    await message.click({ button: 'right' })
    await item('Delete from chat').click()
    await expect(message).toHaveCount(0)
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(message).toBeVisible()
  })

  await check('Escape in a message menu leaves the open Send to agent panel alone', async () => {
    await sendToAgent()
    await quick.getByRole('textbox', { name: 'Quick message' }).fill('Half-written note')
    await message.click({ button: 'right' })
    await expect(menu('Message actions')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu('Message actions')).toHaveCount(0)
    await expect(quick.getByRole('textbox', { name: 'Quick message' })).toHaveValue('Half-written note')
    await quick.getByRole('textbox', { name: 'Quick message' }).fill('')
  })

  await check('Send to agent puts the cursor in the note, so Backspace cannot remove the message', async () => {
    await sendToAgent()
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(500)
    await expect(page.getByText('Removed from your chat')).toHaveCount(0)
    await expect(message).toBeVisible()
    await expect(quick.getByRole('textbox', { name: 'Quick message' })).toBeFocused()
  })
  if (await page.getByRole('button', { name: 'Undo' }).count()) await page.getByRole('button', { name: 'Undo' }).click()

  await check('Send to agent for another message drops the last attempt’s error', async () => {
    await sendToAgent()
    await quick
      .locator('input[type=file]')
      .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
    const error = quick.getByText('Choose PNG, JPEG, WebP, or GIF images.')
    await expect(error).toBeVisible()
    await sendToAgent()
    await expect(error).toHaveCount(0)
  })

  await check('Send to agent delivers the note and linked message to the chosen agent once', async () => {
    await sendToAgent()
    await quick.getByRole('combobox', { name: 'Choose agent' }).selectOption({ label: 'Dibs' })
    await quick.getByRole('textbox', { name: 'Quick message' }).fill('Please triage this.')
    await quick.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(quick.getByRole('status')).toHaveText('Sent Open chat')
    const state = await snapshot()
    const sent = state.events.filter((e: { body: { text?: string } }) => e.body.text === 'Please triage this.')
    assert.equal(sent.length, 1)
    delivered = sent[0].id
    assert.equal(sent[0].thread, dibs)
    assert.equal(sent[0].body.quote.event, source)
    assert.equal(sent[0].body.quote.thread, scout)
    await quick.getByRole('button', { name: 'Open chat' }).click()
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveAttribute('data-thread', dibs)
    await expect(page.locator('[id="' + sent[0].id + '"]')).toContainText('Please triage this.')
    await page.getByRole('button', { name: 'Open original message' }).click()
    await expect(message).toBeVisible()
  })

  await check('Send to agent can hand a Pack message to Chief once', async () => {
    await sendToAgent()
    await quick.getByRole('combobox', { name: 'Choose agent' }).selectOption({ label: 'Chief' })
    await quick.getByRole('textbox', { name: 'Quick message' }).fill('Chief, please route this.')
    await quick.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByPlaceholder('Message Chief…')).toBeVisible()
    const sent = (await snapshot(commandCenterPack)).events.filter((e: { body: { text?: string } }) =>
      e.body.text?.includes('Chief, please route this.'),
    )
    assert.equal(sent.length, 1)
    assert.equal(sent[0].thread, chief)
    assert.equal(sent[0].body.quote.event, source)
    await expect(page.locator('[id="' + sent[0].id + '"]')).toContainText('The New Issue button jumps')
  })
  await openPack()

  await check('Arrow keys and Shift+F10 reach the menu of a reply that finished a task', async () => {
    await packs.getByRole('button', { name: 'Command Center' }).click()
    await page.getByRole('button', { name: 'Chat with Chief' }).click()
    const entry = (text: string) => page.locator('article.entry', { hasText: text })
    await page.getByRole('textbox', { name: 'Message', exact: true }).press('ArrowUp')
    await expect(entry('Chief, please route this.').first()).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(entry('Ask Dibs to check the New Issue button.')).toBeFocused()
    await page.keyboard.press('Shift+F10')
    await expect(item('Send to agent')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(entry('Ask Dibs to check the New Issue button.')).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(entry('Anything for intake?').first()).toBeFocused()
  })
  await openPack()

  await check('Chief’s Send to agent delivers its reply to the chosen Pack and agent once', async () => {
    await packs.getByRole('button', { name: 'Command Center' }).click()
    await page.getByRole('button', { name: 'Chat with Chief' }).click()
    const reply = page.getByRole('main').getByText('Ask Dibs to check the New Issue button.')
    const dialog = page.getByRole('dialog', { name: 'Send to agent' })
    await reply.click({ button: 'right' })
    await item('Send to agent').click()
    await expect(dialog.getByText('Ask Dibs to check the New Issue button.')).toBeVisible()
    await dialog.getByRole('combobox', { name: 'Project Pack' }).selectOption({ label: 'Menu proof' })
    await dialog.getByRole('combobox', { name: 'Choose agent' }).selectOption({ label: 'Dibs' })
    await dialog.getByRole('textbox').click({ button: 'right' })
    await expect(page.getByRole('menu')).toHaveCount(0)
    await dialog.getByRole('textbox').fill('Forwarded by Chief.')
    await dialog.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(dialog.getByRole('status')).toHaveText('Sent to Dibs in Menu proof.')
    const sent = (await snapshot()).events.filter((e: { body: { text?: string } }) =>
      e.body.text?.includes('Forwarded by Chief.'),
    )
    assert.equal(sent.length, 1)
    assert.equal(sent[0].thread, dibs)
    await dialog.getByRole('button', { name: 'Open chat' }).click()
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveAttribute('data-thread', dibs)
    await expect(page.locator('[id="' + sent[0].id + '"]')).toContainText('Ask Dibs to check the New Issue button.')
  })
  await openPack()

  if (process.env.WOLFPACK_PROOF_SCREENSHOT) {
    await reset()
    await sendToAgent()
    await page.screenshot({ path: process.env.WOLFPACK_PROOF_SCREENSHOT, scale: 'css' })
  }
  await app.close()
  app = undefined
  const saved = new Pack(join(profile, 'packs'), pack)
  const turns = saved.db.prepare('select id,thread,options from conversation_turns').all()
  saved.db.close()
  // The recipient's own turn received the note with its link, once.
  assert.deepEqual(
    turns.map((turn) => [turn.id, turn.thread, JSON.parse(String(turn.options)).copiedQuote.event]),
    [[delivered, dibs, source]],
  )
} finally {
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
}
assert.deepEqual(failures, [], 'Broken menus: ' + failures.join('; '))
console.log('PASS desktop right-click menus')
