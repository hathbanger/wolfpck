import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-agent-tags-'))
const shot = process.env.WOLFPACK_PROOF_SCREENSHOT
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
const launch = async () => {
  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_FAST_CONVERSATION: '0',
    },
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  const pack = page.getByRole('button', { name: 'Tag Proof', exact: true }).first()
  await expect(composer.or(pack).first()).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(2500)
  if (!(await composer.isVisible())) {
    await pack.click()
    await page.getByRole('button', { name: 'Chat with Scout', exact: true }).first().click()
  }
  await expect(composer).toBeVisible()
  return page
}
try {
  const p = new Pack(join(profile, 'packs'), randomUUID(), 'Tag Proof')
  const binding = { provider: 'ollama', model: 'unused' } as const
  const thread = p.agent('Scout', 'Product investigator', 'S', binding)
  const owner = (name: string) => p.one('select id from agents where name=?', name).id
  p.agent('Robin', 'Reviewer', 'R', binding)
  p.agent('Robin Lee', 'Designer', 'L', binding)
  p.run('update pack set paused=1')
  const lee = owner('Robin Lee')

  let page = await launch()
  let composer = page.getByRole('textbox', { name: 'Message', exact: true })
  const list = page.getByRole('listbox', { name: 'Tag an agent in this Pack' })
  await composer.click()
  await composer.pressSequentially('mail a@Rob')
  await expect(list).toHaveCount(0)
  await composer.fill('')
  await composer.pressSequentially('Compare notes with @Ro')
  await expect(list.getByRole('option')).toHaveCount(2)
  if (shot) await page.screenshot({ path: shot + '-picker.png' })
  await composer.press('Escape')
  await expect(list).toHaveCount(0)
  await composer.pressSequentially('b')
  await expect(list).toHaveCount(0)
  await composer.fill('')
  await composer.pressSequentially('Compare notes with @Ro')
  await composer.press('ArrowDown')
  await composer.press('Enter')
  await expect(composer).toHaveValue('Compare notes with @Robin Lee ')
  await expect(composer).toBeFocused()
  await composer.pressSequentially('today')
  const text = 'Compare notes with @Robin Lee today'

  await page.waitForTimeout(1500)
  await app!.close()
  page = await launch()
  composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toHaveValue(text)
  await composer.press('Enter')
  const tag = page.locator('.agent-tag')
  await expect(tag).toHaveText('@Robin Lee')
  await expect(composer).toHaveValue('')
  const saved = () =>
    p.rows(
      "select json_extract(body,'$.mentions') m from events where thread=? and author='owner' and kind='text'",
      thread,
    )
  await expect.poll(() => saved().length).toBe(1)
  assert.deepEqual(JSON.parse(String(saved()[0].m)), [{ member: lee, name: 'Robin Lee', start: 19 }])
  assert.equal(p.one('select count(*) n from tasks where owner=?', lee).n, 0)

  await composer.pressSequentially('Typed by hand: @Robin Lee ')
  await composer.press('Escape')
  await composer.press('Enter')
  await expect.poll(() => saved().length).toBe(2)
  assert.equal(saved()[1].m, null)
  await expect(tag).toHaveCount(1)

  await composer.pressSequentially('Ask @Robin L')
  await composer.press('Enter')
  await expect(composer).toHaveValue('Ask @Robin Lee ')
  p.run("update agents set name='Robin Chen' where id=?", lee)
  await composer.press('Enter')
  await expect(page.getByText(/Robin Lee is now named Robin Chen/).first()).toBeVisible()
  assert.equal(saved().length, 2)
  await expect(composer).toHaveValue('Ask @Robin Lee ')

  await app!.close()
  page = await launch()
  await expect(page.locator('.agent-tag')).toHaveText('@Robin Lee')
  if (shot) await page.screenshot({ path: shot + '-sent.png' })
  p.db.close()
  console.log('PASS Desktop tag picker, draft reopen, send, hand-typed name, renamed agent and transcript reopen')
} finally {
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
