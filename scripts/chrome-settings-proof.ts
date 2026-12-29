// Follows Settings > General > Chrome in a disposable profile, then restarts to check the connection still works.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('wolfpack-chrome-')
const pack = new Pack(join(profile, 'packs'), randomUUID(), 'Test Pack')
pack.agent('Rowan', 'Coordinate delivery', 'R', { provider: 'ollama', model: 'fixture' })
pack.db.close()

let app = await launchDesktop(profile)
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  await page.getByRole('button', { name: 'App Settings', exact: true }).waitFor({ timeout: 30_000 })
  // Keep the owner's real clipboard out of it. Fail once at the native clipboard boundary.
  await app.evaluate(({ shell, clipboard }) => {
    shell.showItemInFolder = (path) => void Object.assign(globalThis, { shownPath: path })
    let fail = true
    clipboard.writeText = async (text) => {
      if (fail) {
        fail = false
        throw Error('Clipboard unavailable')
      }
      Object.assign(globalThis, { copied: text })
    }
  })
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw Error('Renderer clipboard unavailable')
    }
  })
  await page.getByRole('button', { name: 'App Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Show in Finder', exact: true }).click()
  await expect(page.getByText('in the Finder window that just opened')).toBeVisible()
  const folder = await app.evaluate(() => (globalThis as any).shownPath as string)
  assert.equal(folder, join(profile, 'Wolfpack for Chrome'))
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
  for (const file of [manifest.background.service_worker, manifest.side_panel.default_path, manifest.icons['128']])
    assert.ok(existsSync(join(folder, file)), file)
  const copy = page.getByRole('button', { name: 'Copy connection', exact: true })
  const error = page.getByRole('alert').filter({ hasText: 'Wolfpack couldn’t write to the system clipboard' })
  await copy.click()
  await expect(error).toBeVisible()
  await expect(page.getByText(/Copied\. Click the Wolfpack icon/)).toHaveCount(0)
  await copy.click()
  await expect(page.getByText(/Copied\. Click the Wolfpack icon/)).toBeVisible()
  await expect(error).toHaveCount(0)
  const link = await app.evaluate(() => (globalThis as any).copied as string)
  const [, url, code] = /^(http:\/\/127\.0\.0\.1:\d+)\/#([A-Z0-9]{4}-[A-Z0-9]{4})$/.exec(link) ?? []
  assert.ok(url && code, 'one link with the address and code')
  const post = async (path: string, body: object, access?: string) => {
    const response = await fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(access && { authorization: 'Bearer ' + access }) },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  const paired = await post('/v1/pair', { code, name: 'Wolfpack for Chrome' })
  assert.equal(paired.body.role, 'member')
  assert.notEqual((await post('/v1/pair', { code, name: 'Again' })).status, 200, 'the link works once')
  if (process.env.PROOF_DIR) {
    await page.getByRole('heading', { name: 'Chrome', exact: true }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(process.env.PROOF_DIR, 'chrome-settings.png') })
  }
  await app.close()

  manifest.version = '0.0.1'
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest))
  app = await launchDesktop(profile)
  await (
    await app.firstWindow()
  )
    .getByRole('button', { name: 'Chat with Rowan', exact: true })
    .first()
    .waitFor({ timeout: 30_000 })
  assert.equal((await post('/v1/command', { action: 'packs', args: {} }, paired.body.access)).status, 200)
  assert.notEqual(JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')).version, '0.0.1')
  console.log(
    'PASS: Settings gives the extension and a one-time member link; both survive an app restart, and an old copy is updated',
  )
} finally {
  await app.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
