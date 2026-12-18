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
  await page.getByRole('button', { name: 'Chat with Scout', exact: true }).click()
  await expect(page.locator('[id="' + source + '"]')).toBeVisible()
  await expect(page.locator('.quick-agent-launcher')).toHaveCount(0)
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
