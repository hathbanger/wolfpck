// Drive the browser UI from a paired phone at 390 px: installability, chat send and read, Pack switch.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { exited, launch } from '../tests/fixtures/wolfpackd.ts'

const root = mkdtempSync(join(tmpdir(), 'wolfpack-phone-'))
const server = launch(root)
const browser = await chromium.launch()
try {
  const { port } = await server.listening
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const url = `http://127.0.0.1:${port}`
  const post = (path: string, body: unknown, auth = token) =>
    fetch(url + path, { method: 'POST', headers: { authorization: 'Bearer ' + auth, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json())
  for (const name of ['Harbor', 'Field Studio']) {
    const created = await post('/v1/command', { action: 'createPack', args: { name, starters: true } })
    assert.ok(!created.error, created.error)
  }
  const { code } = await post('/v1/pairing-codes', {})
  const phone = (await post('/v1/pair', { code, name: 'Phone proof' }, '')).token

  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(([key, value]) => sessionStorage.setItem(key, value), ['wolfpack.browser-device.v1', phone])
  await page.goto(url + '/')

  const cdp = await page.context().newCDPSession(page)
  await page.getByRole('button', { name: 'Send', exact: true }).waitFor({ timeout: 30_000 })
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, [], 'installable')
  assert.deepEqual((await cdp.send('Page.getAppManifest')).errors, [], 'manifest parses')

  const text = 'Phone proof: hello from 390 px'
  await page.getByRole('textbox').last().fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.locator('p', { hasText: text }).first().waitFor({ state: 'visible', timeout: 15_000 })
  console.log('chat: sent and shown')

  await page.getByRole('button', { name: 'Pack menu' }).click()
  await page.getByText('Harbor', { exact: true }).first().click()
  await page.getByText('Field Studio', { exact: true }).first().click()
  await page.getByRole('heading', { name: 'Field Studio' }).waitFor({ timeout: 15_000 })
  console.log('pack switch: Field Studio')

  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'no horizontal overflow')
  assert.deepEqual(errors, [])
  console.log('phone proof passed')
} finally {
  await browser.close()
  server.child.kill('SIGTERM')
  await exited(server.child)
  rmSync(root, { recursive: true, force: true })
}
