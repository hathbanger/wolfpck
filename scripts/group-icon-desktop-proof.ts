import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { createGroupThread } from '../runtime/group-room.ts'
import { Pack } from '../runtime/store.ts'

// Run after a renderer build. Changes a group icon normally, then with the picker's file missing. Makes no provider calls.
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-group-icon-'))
const capture = process.env.WOLFPACK_GROUP_ICON_CAPTURE
const assets = resolve('dist/assets')
const chunk = join(
  assets,
  readdirSync(assets).find((name) => /^PackIconPicker-.*\.js$/.test(name))!,
)
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  const p = new Pack(join(profile, 'packs'), randomUUID(), 'Icon fixture')
  p.run('update pack set paused=1')
  const binding = { provider: 'ollama', model: 'fixture' } as const
  p.agent('Ada', 'Desktop fixture', 'A', binding)
  p.agent('Bo', 'Desktop fixture', 'B', binding)
  createGroupThread(
    p,
    p.rows('select id from active_agents').map((row) => String(row.id)),
    'Launch room',
  )
  p.db.close()
  const open = async () => {
    app = await _electron.launch({
      args: [resolve('.')],
      env: {
        HOME: profile,
        PATH: process.env.PATH!,
        WOLFPACK_PROFILE: profile,
        WOLFPACK_TEST_WINDOW: 'hidden',
        WOLFPACK_NODE: process.execPath,
      },
      timeout: 40_000,
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', (error) => console.log('page error:', error.message.slice(0, 160)))
    await page.locator('[data-pack-choice][aria-label="Icon fixture"]').click({ timeout: 40_000 })
    await page
      .getByRole('button', { name: /Launch room/ })
      .first()
      .click()
    await page
      .getByRole('button', { name: /group settings|Launch room/i })
      .last()
      .click()
    const choose = page.getByRole('button', { name: 'Choose group icon', exact: true })
    await expect(choose).toBeVisible()
    return { page, choose, shot: (name: string) => capture && page.screenshot({ path: join(capture, name + '.png') }) }
  }

  let { page, choose, shot } = await open()
  for (const [query, label] of [
    ['wolf howl', 'Wolf Howl'],
    ['anchor', 'Anchor'],
  ]) {
    await choose.click()
    const picker = page.getByRole('dialog', { name: 'Choose a group icon' })
    await picker.getByRole('searchbox').fill(query)
    await picker.getByRole('button', { name: label, exact: true }).first().click()
    await expect(picker).toBeHidden()
    await expect(choose).toContainText(label, { timeout: 15_000 })
  }
  await shot('1-changed')
  await app!.close()

  renameSync(chunk, chunk + '.gone')
  ;({ page, choose, shot } = await open())
  await expect(choose).toContainText('Anchor', { timeout: 15_000 })
  await choose.click()
  const notice = page.getByRole('alert').filter({ hasText: 'could not open' })
  await expect(notice).toBeVisible()
  await shot('2-missing')
  assert.ok(await choose.isVisible(), 'the window stays usable when the picker cannot load')
  await notice.getByRole('button', { name: 'Not now', exact: true }).click()
  await expect(notice).toBeHidden()
  console.log('group icon proof passed')
} finally {
  await app?.close().catch(() => {})
  try {
    renameSync(chunk + '.gone', chunk)
  } catch {}
  rmSync(profile, { recursive: true, force: true })
}
