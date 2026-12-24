// Synthetic Pack; all owner gestures use the packaged desktop renderer.
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-agent-actions-'))
const bundle = process.env.WOLFPACK_APP
const launch = () =>
  _electron.launch({
    ...(bundle
      ? { executablePath: join(bundle, 'Contents/MacOS/Electron'), args: [] }
      : { args: [resolve('.')] }),
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: 'hidden',
      ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
    },
  })
const pack = randomUUID()
const p = new Pack(join(profile, 'packs'), pack, 'Field notes')
const binding = { provider: 'codex-account', model: 'gpt-6.2-sol' } as const
const a = p.agent('Alice', 'Studio lead', 'A', binding)
const b = p.agent('Bob', 'Naming', 'B', binding, 'Use short names.')
const bob = p.one('select owner from threads where id=?', b).owner
for (let i = 0; i < 40; i++) {
  p.event(a, null, 'owner', 'text', {
    text: `Earlier note ${i}: ${'A long line that wraps as the transcript narrows. '.repeat(4)}`,
  })
}
p.event(a, null, 'owner', 'text', { text: 'First note' })
p.event(
  a,
  null,
  p.one('select owner from threads where id=?', a).owner,
  'text',
  { text: 'Second note' },
)
p.db.close()
let app = await launch()
async function verify() {
  let page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const details = () =>
    page.getByRole('complementary', { name: 'Agent details' })
  const menu = (name: string) => page.getByRole('menu', { name, exact: true })
  const item = (name: string) =>
    page.getByRole('menuitem', { name, exact: true })
  const snapshot = () =>
    page.evaluate((pack) => window.wolfpack.command('snapshot', { pack }), pack)
  const textBubble = (name: string) =>
    page.locator('.entry-text > .markdown').filter({ hasText: name })
  const composer = () =>
    page.getByRole('textbox', { name: 'Message', exact: true })
  await button('Chat with Alice').click()
  await expect(composer()).toHaveAttribute('data-thread', a)
  const latest = textBubble('Second note')
  const transcript = page.locator('.transcript')
  await transcript.evaluate(el => { el.scrollTop = 0 })
  await expect(latest).not.toBeInViewport()
  await button('Chat with Alice').click()
  await expect(latest).not.toBeInViewport()
  await expect(details()).toHaveCount(0)
  await button('Chat with Alice').dblclick()
  await expect(latest).toBeInViewport({ ratio: 1 })
  await expect(details()).toHaveCount(0)
  const latestBox = await latest.boundingBox(), composerBox = await composer().boundingBox()
  assert(latestBox && composerBox && latestBox.y + latestBox.height <= composerBox.y)
  await button('Chat with Alice').dblclick()
  await expect(latest).toBeInViewport({ ratio: 1 })
  await expect(details()).toHaveCount(0)
  const reading = textBubble('Earlier note 10:')
  await reading.evaluate(el => el.closest('article')!.scrollIntoView({ block: 'start' }))
  const offset = () => reading.evaluate(el =>
    el.closest('article')!.getBoundingClientRect().top - el.closest('.transcript')!.getBoundingClientRect().top)
  const before = await offset()
  await button('Agent details for Alice').click()
  await expect(details().getByRole('heading', { name: 'Alice', exact: true })).toBeVisible()
  await expect(composer()).toHaveAttribute('data-thread', a)
  await expect(reading).toBeInViewport()
  await expect.poll(async () => Math.abs(await offset() - before)).toBeLessThan(2)
  if (process.env.WOLFPACK_PROOF_SCREENSHOT)
    await page.screenshot({
      path: process.env.WOLFPACK_PROOF_SCREENSHOT,
      scale: 'css',
    })
  const divider = () =>
    page.getByRole('separator', { name: 'Resize right sidebar' })
  const measured = () =>
    details().evaluate((el) => el.getBoundingClientRect().width)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const initial = await measured()
  await divider().press('ArrowLeft')
  await expect.poll(measured).toBe(initial + 16)
  await divider().press('ArrowRight')
  await expect.poll(measured).toBe(initial)
  const grip = await divider().boundingBox()
  assert(grip)
  const x = grip.x + grip.width / 2,
    y = grip.y + 90
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 223, y, { steps: 8 })
  await page.mouse.up()
  const chosenWidth = initial + 223
  await expect.poll(measured).toBe(chosenWidth)
  const width = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    const size = w.getContentSize()
    w.setContentSize(780, 550)
    return size
  })
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(780)
  await expect(details()).toBeInViewport()
  await expect.poll(measured).toBeLessThan(chosenWidth)
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  )
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) =>
      BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    width,
  )
  await expect.poll(measured).toBe(chosenWidth)
  await button('Agent details for Alice').click()
  await expect(details()).toHaveCount(0)
  await expect(button('Agent details for Alice')).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await expect(composer()).toHaveAttribute('placeholder', 'Message Alice…')
  if (process.argv.includes('--sidebar-only')) {
    await button('Chat with Bob').click()
    await button('Agent details for Bob').click()
    await expect(composer()).toHaveAttribute('data-thread', b)
    await expect(details().getByRole('heading', { name: 'Bob', exact: true })).toBeVisible()
    await expect.poll(measured).toBe(chosenWidth)
    await button('Agent details for Bob').press('Enter')
    await expect(details()).toHaveCount(0)
    await button('Pack menu').click()
    await page.getByRole('button', { name: /^Switch Pack, current Pack/ }).click()
    await button('New Pack').click()
    await page.getByRole('button', { name: /^Set it up manually/ }).click()
    const create = page.getByRole('dialog')
    await create.getByLabel('Name', { exact: true }).fill('Another Pack')
    await create.getByRole('button', { name: 'Create Pack' }).click()
    await page.getByRole('heading', { name: 'Chat with DATBOI' }).waitFor()
    await button('Agent details for DATBOI').click()
    await expect.poll(measured).toBe(chosenWidth)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await page.getByRole('heading', { name: 'Chat with DATBOI' }).waitFor()
    await button('Agent details for DATBOI').click()
    await expect.poll(measured).toBe(chosenWidth)
    await divider().press('Home')
    await expect
      .poll(measured)
      .toBe(Number(await divider().getAttribute('aria-valuemin')))
    await divider().press('End')
    await expect
      .poll(measured)
      .toBe(Number(await divider().getAttribute('aria-valuemax')))
    const state = await snapshot()
    assert.equal(state.tasks.length, 0)
    assert.equal(state.outbox.length, 0)
    console.log(
      'PASS drag and keyboard resizing, icon toggle, double-click, narrow-window clamp and restoration, shared width across agents and Packs, and packaged restart. Chosen width:',
      chosenWidth,
    )
    return
  }
  await page.locator('.rail-rule').first().click({ button: 'right' })
  await menu('Sidebar actions').waitFor()
  await expect(item('Add agent')).toBeVisible()
  await page.keyboard.press('Escape')
  await button('Chat with Bob').click({ button: 'right' })
  await item('Change color').click()
  await page.getByRole('menuitemradio', { name: 'Violet' }).click()
  await expect(button('Chat with Bob').locator('.face')).toHaveAttribute(
    'data-color',
    'violet',
  )
  await expect(composer()).toHaveAttribute('placeholder', 'Message Alice…')
  await button('Chat with Bob').click()
  await button('Agent details for Bob').click()
  await details().getByRole('tab', { name: 'Edit' }).click()
  const name = details().getByLabel('Name', { exact: true })
  await expect(name).toHaveValue('Bob')
  await name.fill('alice')
  await button('Save changes').click()
  await expect(page.getByRole('alert')).toContainText('already uses')
  await name.fill('Ember')
  await button('Save changes').click()
  await expect(button('Chat with Ember')).toBeVisible()
  await expect(details().getByLabel('Avatar initials or emoji')).toHaveValue(
    'E',
  )
  await details().getByRole('button', { name: 'ice', exact: true }).click()
  await expect(button('Chat with Ember').locator('.face')).toHaveAttribute(
    'data-color',
    'ice',
  )
  await button('Chat with Alice').click()
  await expect(details()).toHaveCount(0)
  await composer().fill('unsent draft')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Backspace')
  await expect(textBubble('Second note')).toBeVisible()
  await expect(page.locator('[data-highlighted]')).toHaveCount(0)
  await composer().fill('')
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('[data-highlighted]')).toContainText('Second note')
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('[data-highlighted]')).toContainText('First note')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Backspace')
  await expect(textBubble('Second note')).toHaveCount(0)
  await button('Undo').click()
  await expect(textBubble('Second note')).toBeVisible()
  await composer().focus()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Delete')
  await expect(textBubble('Second note')).toHaveCount(0)
  await button('Undo').click()
  await expect(textBubble('Second note')).toBeVisible()
  await composer().focus()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Escape')
  await expect(composer()).toBeFocused()
  // Capture only this fixture's write. The owner's system pasteboard stays private.
  await app.evaluate(({ clipboard }) => {
    ;(clipboard as any).write = (value: { text: string }) => {
      ;(globalThis as any).fixtureCopiedText = value.text
    }
  })
  await textBubble('First note').click({ button: 'right' })
  await item('Copy message').click()
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).fixtureCopiedText))
    .toBe('First note')
  await textBubble('First note').click({ button: 'right' })
  await item('Delete from chat').click()
  await expect(textBubble('First note')).toHaveCount(0)
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await textBubble('Second note').waitFor()
  await expect(textBubble('First note')).toHaveCount(0)
  await expect(button('Chat with Ember').locator('.face')).toHaveAttribute(
    'data-color',
    'ice',
  )
  const s = await snapshot()
  assert.equal(s.agents.find((m: any) => m.name === 'Ember').id, bob)
  assert.equal(s.threads.find((t: any) => t.owner === bob && !t.peer).id, b)
  assert.equal(
    s.events.find((e: any) => e.body.text === 'First note').hidden,
    1,
  )
  assert.equal(s.tasks.length, 0)
  assert.equal(s.outbox.length, 0)
  await composer().fill('ask Bob for a name')
  await composer().press('Enter')
  await expect(page.getByRole('alert')).toContainText('from this Pack')
  assert.equal((await snapshot()).outbox.length, 0)
  await composer().fill(
    'We are making a pocket telescope. Ask Ember for a name for the new product.',
  )
  await composer().press('Enter')
  await page
    .getByRole('button', {
      name: /Contacting Ember about it|Asked Ember|Heard back from Ember/,
    })
    .click()
  await page.getByRole('heading', { name: 'Alice & Ember' }).waitFor()
  await expect
    .poll(
      async () => {
        const data = await snapshot()
        const c = data.consultations[0]
        return Boolean(
          c?.answer &&
          data.tasks.some(
            (t: any) => t.id === c.continuation && t.state === 'completed',
          ),
        )
      },
      { timeout: 220000 },
    )
    .toBe(true)
  const end = await snapshot(),
    c = end.consultations[0]
  const peer = end.events.find((e: any) => e.id === c.answer)
  assert.equal(peer.author, bob)
  assert(end.outbox.every((e: any) => e.state === 'persisted'))
  await button('Close chat').click()
  const ownerReply = end.events.find(
    (e: any) =>
      e.task === c.continuation &&
      e.thread === a &&
      e.author === s.threads.find((t: any) => t.id === a).owner &&
      e.kind === 'text',
  )
  assert(ownerReply.body.text.length > 0)
  console.log(
    'PASS sidebar and message menus, name conflict, both inspector gestures, both color controls, keyboard navigation, copy, delete, undo, persistence and zero cosmetic wakes.',
  )
  console.log(
    'PASS real renamed-agent exchange. Ember:',
    peer.body.text,
    'Alice:',
    ownerReply.body.text,
  )
}
try {
  await verify()
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(profile + '.codex-work', { recursive: true, force: true })
}
