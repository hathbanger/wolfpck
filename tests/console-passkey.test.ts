import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { wolfpackd } from './fixtures/wolfpackd.ts'

const built = existsSync(join(import.meta.dirname, '..', 'dist', 'console.html'))
const browser = built && await chromium.launch().then((b) => b.close().then(() => true), () => false)

test('the owner adds a passkey in the console, then signs a new tab in with it and refreshes its token', { skip: !built ? 'Build the console first' : !browser && 'Chromium is not installed' }, async (t) => {
  const s = await wolfpackd(t)
  const origin = s.url.replace('127.0.0.1', 'localhost')
  const b = await chromium.launch()
  t.after(() => b.close())
  const context = await b.newContext()
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })

  await page.goto(`${origin}/console/#token=${s.token}`)
  await page.getByRole('button', { name: 'Access & interviews' }).click()
  await page.getByLabel('Passkey name').fill('Test Mac')
  await page.getByLabel('Passkey role').selectOption('operator')
  await page.getByRole('button', { name: 'Add passkey' }).click()
  await page.getByRole('cell', { name: 'Test Mac' }).waitFor()

  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await page.getByRole('button', { name: 'Access & interviews' }).waitFor()
  const stored = await page.evaluate(() => JSON.parse(sessionStorage.getItem('wolfpackd.console.token')!))
  assert.match(stored.access, /^[\w-]{43}$/)
  assert.equal(typeof stored.refresh, 'string')
  const session = await page.evaluate(async (access) => (await fetch('/v1/session', { headers: { authorization: 'Bearer ' + access } })).json(), stored.access)
  assert.equal(session.device.role, 'operator')
  assert.equal(session.device.name, 'wolfpackd console')

  const refreshed = await page.evaluate(async (refresh) => (await fetch('/v1/devices/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refresh }) })).status, stored.refresh)
  assert.equal(refreshed, 200)

  const loopback = await context.newPage()
  await loopback.goto(`${s.url}/console/`)
  await loopback.getByRole('link', { name: 'this console on localhost' }).waitFor()
  assert.equal(await loopback.getByRole('button', { name: 'Sign in with a passkey' }).count(), 0)
})
