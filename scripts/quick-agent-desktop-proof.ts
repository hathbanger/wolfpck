import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-quick-agent-proof-'))
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  const p = new Pack(
    join(profile, 'packs'),
    randomUUID(),
    'Quick message proof',
  )
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const tester = p.agent('Scout', 'Tester', 'S', binding)
  const dibs = p.agent('Dibs', 'Product intake', 'D', binding)
  const author = p.one('select owner from threads where id=?', tester).owner
  const source = p.event(tester, null, author, 'text', {
    text: 'The New Issue button jumps on narrow windows.',
  })
  const recipient = p.one('select owner from threads where id=?', dibs).owner
  for (let i = 1; i <= 45; i++) {
    p.event(dibs, null, recipient, 'text', { text: `History message ${i}` })
  }
  p.event(dibs, null, recipient, 'text', { text: 'Older Dibs message' })
  p.event(dibs, null, recipient, 'text', { text: 'Latest Dibs message' })
  p.run('update pack set paused=1')
  const pack = p.id
  p.db.close()

  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: 'hidden',
    },
  })
  const page = await app.firstWindow()
  await page
    .getByRole('region', { name: 'Packs' })
    .getByRole('button', { name: 'Quick message proof' })
    .click({ timeout: 60_000 })
  const rail = (name: string) => page.locator('.rail-agent').and(page.getByRole('button', { name: 'Chat with ' + name, exact: true }))
  await rail('Scout').click()
  await expect(page.locator('[id="' + source + '"]')).toBeVisible()
  if (process.platform === 'darwin') {
    const dibsChat = rail('Dibs')
    await dibsChat.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Pin to sidebar' }).click()
    await page
      .getByRole('group', { name: 'Pinned chats' })
      .getByRole('button', { name: 'Open pinned chat with Dibs' })
      .click()
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    await expect(composer).toHaveAttribute('data-thread', dibs)
    const transcript = page.locator('.transcript')
    const nativeWindow = await app.browserWindow(page)
    for (const width of [620, 850, 1240]) {
      await nativeWindow.evaluate(
        (win, width) => win.setContentSize(width, 650),
        width,
      )
      await expect.poll(() => page.evaluate(() => outerWidth)).toBe(width)
      await expect(page.locator('.quick-agent')).toHaveCount(0)
      const layout = await transcript.evaluate((el) => ({
        rightGap: Math.abs(innerWidth - el.getBoundingClientRect().right),
        canScroll:
          el.scrollHeight > el.clientHeight &&
          getComputedStyle(el).overflowY === 'auto',
      }))
      assert(
        layout.rightGap <= 1,
        `Chat scroll area leaves ${layout.rightGap}px at ${width}px`,
      )
      assert(layout.canScroll, `Expected a long, scrollable chat at ${width}px`)
    }
    await expect
      .poll(() => transcript.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(300)
    await transcript.hover()
    const start = await transcript.evaluate((el) => el.scrollTop)
    await page.mouse.wheel(0, -300)
    await expect
      .poll(() => transcript.evaluate((el) => el.scrollTop))
      .toBeLessThan(start - 100)
    const text = 'Composer still sends from an edge-to-edge chat.'
    await composer.fill(text)
    await page
      .locator('.composer')
      .getByRole('button', { name: 'Send', exact: true })
      .click()
    await expect
      .poll(() =>
        page.evaluate(
          async ({ pack, dibs, text }) => {
            const snapshot = await window.wolfpack.command('snapshot', { pack })
            return snapshot.events.some(
              (event: { thread: string; author: string; body: { text?: string } }) =>
                event.thread === dibs &&
                event.author === 'owner' &&
                event.body.text === text,
            )
          },
          { pack, dibs, text },
        ),
      )
      .toBe(true)
    await rail('Scout').click()
    await expect(composer).toHaveAttribute('data-thread', tester)
  }
  await page.locator('[id="' + source + '"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Send to agent' }).click()
  const quick = page.getByRole('complementary', { name: 'Quick agent' })
  await expect(
    quick
      .getByRole('combobox', { name: 'Choose agent' })
      .locator('option:checked'),
  ).toHaveText('Dibs')
  await quick
    .getByRole('textbox', { name: 'Quick message' })
    .fill('Please triage this layout regression.')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jqbkAAAAASUVORK5CYII='
  await expect(quick.getByRole('button', { name: 'Add images' })).toBeEnabled()
  await quick.locator('input[type=file]').setInputFiles({
    name: 'picked.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  })
  const drafts = quick.getByRole('list', { name: 'Draft attachments' })
  await expect(drafts.getByText('picked.png')).toBeVisible()
  const transfer = await page.evaluateHandle((data) => {
    const transfer = new DataTransfer()
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }))
    return transfer
  }, png)
  const input = quick.getByRole('textbox', { name: 'Quick message' })
  const underlyingHints = page.locator('.composer-drop-hint, .drop-hint')
  await page.getByRole('textbox', { name: 'Message', exact: true }).dispatchEvent('dragover', { dataTransfer: transfer })
  await expect(underlyingHints).toHaveCount(1)
  await input.dispatchEvent('dragenter', { dataTransfer: transfer })
  await input.dispatchEvent('dragover', { dataTransfer: transfer })
  await expect(underlyingHints).toHaveCount(0)
  await input.dispatchEvent('drop', { dataTransfer: transfer })
  await transfer.dispose()
  await expect(drafts.getByText('dropped.png')).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Attach files' })).toHaveCount(0)
  await quick.getByRole('button', { name: 'Remove picked.png' }).click()
  await expect(drafts.getByText('picked.png')).toHaveCount(0)
  await quick.getByRole('button', { name: 'Capture screenshot' }).click()
  await expect(drafts.getByRole('listitem')).toHaveCount(2, { timeout: 12000 })
  await quick.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(quick.getByRole('status')).toHaveText('Sent Open chat')
  assert.equal(
    await page
      .getByRole('textbox', { name: 'Message', exact: true })
      .getAttribute('data-thread'),
    tester,
  )
  const snapshot = await page.evaluate(
    async (id) => (window as any).wolfpack.command('snapshot', { pack: id }),
    pack,
  )
  const caption = snapshot.events.find(
    (event: any) =>
      event.thread === dibs &&
      event.body.text === 'Please triage this layout regression.',
  )
  assert(caption)
  assert.equal(caption.body.quote.event, source)
  assert.equal(caption.body.quote.thread, tester)
  const upload = snapshot.events.find(
    (event: any) =>
      event.thread === dibs &&
      event.kind === 'upload' &&
      event.body.captionEvent === caption.id,
  )
  assert(upload)
  assert.equal(upload.body.files.length, 2)
  assert(upload.body.files.some((file: { name: string }) => file.name === 'dropped.png'))
  assert.equal(
    snapshot.tasks.find((task: any) => task.id === caption.task).state,
    'queued',
  )
  await quick.getByRole('button', { name: 'Open chat' }).click()
  await page.getByRole('button', { name: 'Open original message' }).click()
  await expect(page.locator('[id="' + source + '"]')).toBeVisible()
  console.log(
    'PASS floating Dibs intake captured the window, sent a queued task, and opened the linked original from Dibs’s chat',
  )
} finally {
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
}
