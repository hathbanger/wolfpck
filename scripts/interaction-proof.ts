// Exercises the real isolated renderer and supervised service with a disposable Pack.
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-gestures-')),
  bundle = process.env.WOLFPACK_APP
const pack = randomUUID(),
  p = new Pack(join(profile, 'packs'), pack, 'Field studio')
const binding = { provider: 'ollama' as const, model: 'test' }
const alice = p.agent('Alice', 'Research', 'A', binding),
  bob = p.agent('Bob', 'Editor', 'B', binding)
p.event(alice, null, 'owner', 'text', {
  text: 'Use the blue swatch at the waterfront.',
})
for (let i = 0; i < 30; i++) p.event(bob, null, 'owner', 'text', { text: `Fixture message ${i + 1}` })
const former = p.agent('Willow', 'Archive fixture', 'W', binding)
p.removeMember(p.one('select owner from threads where id=?', former).owner)
p.db.close()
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
    },
  })
let app = await launch()
try {
  let page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const input = () =>
    page.getByRole('textbox', { name: 'Message', exact: true })
  const choose = async (query: string) => {
    await page.keyboard.press('Meta+k')
    const field = page.getByRole('combobox', {
      name: 'Find an agent, message or command',
    })
    await expect(field).toBeFocused()
    await field.fill(query)
    await field.press('Enter')
  }
  await expect(input()).toHaveAttribute('data-thread', /.+/)
  const firstThread = (await input().getAttribute('data-thread'))!
  const dashboard = () => page.getByRole('heading', { name: 'Dashboard', exact: true })
  const back = () => page.keyboard.press('Meta+BracketLeft')
  const forward = () => page.keyboard.press('Meta+BracketRight')
  await back()
  await expect(input()).toHaveAttribute('data-thread', firstThread)
  await button('Pack menu').click()
  await expect(dashboard()).toBeVisible()
  await button('Chat with Alice').click()
  await page.keyboard.type('Alice draft')
  await expect(input()).toHaveAttribute('data-thread', alice)
  await expect(input()).toHaveValue('Alice draft')
  await button('Chat with Bob').click()
  await page.keyboard.type('Bob draft')
  await expect(input()).toHaveAttribute('data-thread', bob)
  await expect(input()).toHaveValue('Bob draft')
  const transcript = page.locator('.transcript')
  await transcript.evaluate(el => { el.scrollTop = 100 })
  await expect(button('Jump to latest message')).toBeVisible()
  const readingTop = await transcript.evaluate(el => el.scrollTop)
  assert.ok(readingTop > 0)
  await button('Agent details for Bob').focus()
  await expect(input()).not.toBeFocused()
  await button('Chat with Bob').click()
  await page.keyboard.type(' again')
  await expect(input()).toBeFocused()
  await expect(input()).toHaveValue('Bob draft again')
  assert.equal(await transcript.evaluate(el => el.scrollTop), readingTop)
  await input().fill('')
  await back()
  await expect(input()).toHaveAttribute('data-thread', alice)
  await expect(input()).toHaveValue('Alice draft')
  await input().fill('')
  const historyModal = page.getByRole('dialog', { name: 'Command palette' })
  for (const travel of [back, forward]) {
    await page.keyboard.press('Meta+k')
    await expect(historyModal).toBeVisible()
    await travel()
    await expect(historyModal).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(historyModal).not.toBeVisible()
    await expect(input()).toHaveAttribute('data-thread', alice)
  }
  for (const shortcut of ['Control+BracketLeft', 'Meta+Control+BracketLeft', 'Meta+Alt+BracketLeft', 'Meta+Shift+BracketLeft']) {
    await page.keyboard.press(shortcut)
    await expect(input()).toHaveAttribute('data-thread', alice)
  }
  for (const flag of ['repeat', 'isComposing'] as const) {
    await page.evaluate(flag => window.dispatchEvent(new KeyboardEvent('keydown', {
      key: '[', metaKey: true, [flag]: true, bubbles: true, cancelable: true,
    })), flag)
    await expect(input()).toHaveAttribute('data-thread', alice)
  }
  await back()
  await expect(dashboard()).toBeVisible()
  await forward()
  await expect(input()).toHaveAttribute('data-thread', alice)
  await forward()
  await expect(input()).toHaveAttribute('data-thread', bob)
  await forward()
  await expect(input()).toHaveAttribute('data-thread', bob)
  await back()
  await expect(input()).toHaveAttribute('data-thread', alice)
  await button('Pack menu').click()
  await expect(dashboard()).toBeVisible()
  await forward()
  await expect(dashboard()).toBeVisible()

  await button('Chat with Bob').click()
  await expect(input()).toBeFocused()
  await button('Agent details for Bob').click()
  await page.getByRole('tab', { name: 'Edit' }).click()
  await button('lagoon').click()
  await button('blaze').click()
  await expect(page.locator('.rail-agent.selected .face')).toHaveAttribute(
    'data-pattern',
    'blaze',
  )
  await expect(page.locator('.rail-agent.selected .face')).toHaveAttribute(
    'data-color',
    'lagoon',
  )
  await input().focus()
  await page.keyboard.press('Escape')
  await expect(page.locator('#right-sidebar')).toHaveCount(0)
  await choose('waterfront')
  await expect(input()).toHaveAttribute('data-thread', alice)
  await expect(input()).toBeFocused()
  await expect(
    page.getByText('Use the blue swatch at the waterfront.', { exact: true }),
  ).toBeInViewport()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.keyboard.press('Meta+k')
  const search = page.getByRole('combobox', {
    name: 'Find an agent, message or command',
  })
  await search.press('ArrowDown')
  await expect(search).toHaveAttribute(
    'aria-activedescendant',
    'command-option-1',
  )
  assert.equal(
    await page
      .locator('.command-surface')
      .evaluate((el) => getComputedStyle(el).animationName),
    'none',
  )
  await search.press('Escape')
  const workspace = button('Workspace tools')
  await workspace.click()
  const drawer = page.getByRole('navigation', { name: 'Workspace navigation' })
  await expect(drawer).toBeVisible()
  const railBox = await page.getByLabel('Pack sidebar').boundingBox()
  const drawerBox = await drawer.boundingBox()
  assert(
    railBox &&
      drawerBox &&
      Math.abs(railBox.x + railBox.width - drawerBox.x) < 2,
  )
  for (const title of ['Toolkit', 'Tasks', 'Knowledge', 'Secrets']) {
    await drawer.getByRole('button', { name: title, exact: true }).click()
    await expect(
      page.getByRole('heading', { name: title, exact: true }).first(),
    ).toBeVisible()
  }
  await page.keyboard.press('Escape')
  await expect(workspace).toBeFocused()
  await expect(drawer).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(800, 650),
  )
  await workspace.click()
  await drawer.getByRole('button', { name: 'Tasks', exact: true }).click()
  await expect(drawer).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1240, 820),
  )
  await choose('Settings')
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible()
  await page.emulateMedia({ reducedMotion: null, colorScheme: null })
  await button('Dark').click()
  await expect
    .poll(() =>
      page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches),
    )
    .toBe(true)
  await page.getByRole('tab', { name: 'Agents' }).click()
  await expect(button('Restore')).toBeHidden()
  await page.locator('.agent-archive summary').click()
  await page
    .getByRole('searchbox', { name: 'Find a removed agent' })
    .fill('missing')
  await expect(page.getByText('No matching agents.')).toBeVisible()
  await page.getByRole('searchbox').fill('Willow')
  await button('Restore').click()
  await expect(button('Chat with Willow')).toBeVisible()
  await page.getByRole('tab', { name: 'Assistants' }).click()
  await button('Register executable').click()
  await expect(
    page.getByRole('dialog', { name: 'Register executable' }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  async function drop(
    files: { name: string; content: string }[],
    target = 'body',
  ) {
    await page.evaluate(
      ({ files, target }) => {
        const dt = new DataTransfer()
        for (const f of files)
          dt.items.add(new File([f.content], f.name, { type: 'text/plain' }))
        for (const type of ['dragenter', 'dragover', 'drop'])
          document.querySelector(target)!.dispatchEvent(
            new DragEvent(type, {
              dataTransfer: dt,
              bubbles: true,
              cancelable: true,
            }),
          )
      },
      { files, target },
    )
  }
  await drop([
    { name: 'brief.md', content: 'Compare the two drafts.' },
    { name: 'inventory.csv', content: 'item,count\nkite,4' },
  ])
  const sheet = page.getByRole('dialog', { name: 'Attach files' })
  await sheet.getByLabel('Conversation').selectOption(bob)
  await sheet.getByRole('button', { name: 'Attach files', exact: true }).click()
  await expect(input()).toHaveAttribute('data-thread', bob)
  await page.getByRole('button', { name: /brief\.md/ }).click()
  await expect(
    page.getByText('Compare the two drafts.', { exact: true }),
  ).toBeVisible()
  await button('Add preview to message').click()
  await expect(input()).toHaveValue('Compare the two drafts.')
  await drop([{ name: '.env', content: 'dummy' }])
  await expect(sheet).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('Secrets card')
  const pending = page.getByRole('list', { name: 'Draft attachments' })
  await drop([{ name: 'scratch.txt', content: 'Remove this file' }])
  await expect(input()).toBeFocused()
  await button('Remove scratch.txt').click()
  await expect(pending).toHaveCount(0)
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(
      new File(
        [
          Uint8Array.from(
            atob(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbZV8AAAAASUVORK5CYII=',
            ),
            (c) => c.charCodeAt(0),
          ),
        ],
        'screen.png',
        { type: 'image/png' },
      ),
    )
    document.body.dispatchEvent(
      new DragEvent('drop', {
        dataTransfer: dt,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  await expect(pending.locator('img')).toBeVisible()
  await expect(sheet).toHaveCount(0)
  await button('Chat with Alice').click()
  await expect(pending).toHaveCount(0)
  await button('Chat with Bob').click()
  await expect(pending).toContainText('screen.png')
  await input().fill('')
  await button('Send').click()
  await expect(pending).toHaveCount(0)
  await expect(page.getByRole('button', { name: /screen\.png/ })).toBeVisible()
  await input().fill('Compare the two drafts.')
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await page.emulateMedia({ colorScheme: null })
  await button('Chat with Bob').click()
  await expect(
    page.getByRole('button', { name: /inventory\.csv/ }),
  ).toHaveCount(1)
  await expect(page.locator('.rail-agent.selected .face')).toHaveAttribute(
    'data-pattern',
    'blaze',
  )
  await expect(input()).toHaveValue('Compare the two drafts.')
  assert(
    await page.evaluate(
      () => matchMedia('(prefers-color-scheme: dark)').matches,
    ),
  )
  const state = () =>
    page.evaluate((pack) => window.wolfpack.command('snapshot', { pack }), pack)
  const s = await state()
  assert.equal(s.events.filter((e: any) => e.kind === 'upload').length, 2)
  assert.equal(s.tasks.length, 0)
  // Dropping on a pending credential form goes only to the form, and never submits it.
  await page.evaluate(
    ({ pack, bob }) =>
      window.wolfpack.command('form', {
        pack,
        thread: bob,
        kind: 'secret',
        scope: 'openai',
        purpose: 'Test credential',
      }),
    { pack, bob },
  )
  await page.locator('[data-secret-drop] input[type=file]').waitFor()
  await drop(
    [{ name: 'sample.key', content: 'synthetic-credential' }],
    '[data-secret-drop] form',
  )
  await expect
    .poll(() =>
      page
        .locator('[data-secret-drop] input[type=file]')
        .evaluate((el) => (el as HTMLInputElement).files?.[0]?.name),
    )
    .toBe('sample.key')
  await expect(page.getByRole('dialog', { name: 'Attach files' })).toHaveCount(
    0,
  )
  assert.equal(
    (await state()).events.filter((e: any) => e.kind === 'upload').length,
    2,
  )
  await page.evaluate(
    (pack) => window.wolfpack.command('pause', { pack, paused: true }),
    pack,
  )
  await drop([{ name: 'agenda.md', content: 'Planning notes' }])
  await input().fill('Take a look at the agenda.')
  await input().press('Enter')
  await expect(
    page.getByRole('list', { name: 'Draft attachments' }),
  ).toHaveCount(0)
  await expect(input()).toHaveValue('')
  await expect(
    page
      .locator('article.mine')
      .filter({ hasText: 'Take a look at the agenda.' })
      .getByRole('button', { name: /agenda\.md/ }),
  ).toBeVisible()
  const combined = await state()
  assert(
    combined.events.some(
      (e: any) =>
        e.thread === bob &&
        e.kind === 'upload' &&
        e.body.files[0].name === 'agenda.md',
    ),
  )
  assert(
    combined.tasks.some(
      (t: any) => t.thread === bob && t.input === 'Take a look at the agenda.',
    ),
  )
  console.log(
    'PASS command search and navigation, composer focus, Escape, reduced motion, coat persistence, mixed drop from Settings, preview, restart and isolated Secrets drop.',
  )
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
