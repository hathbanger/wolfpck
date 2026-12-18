// Native Chromium and embedded Electron acceptance. Build first; only disposable roots are used.
import { _electron as electron, chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { scriptedOllama } from './fixtures/scripted-ollama.ts'

const question = 'What is the browser verification marker?'
const answer = 'The browser verification marker is Harbor Cedar.'
const model = await scriptedOllama(({ text }, json) => text.includes(question)
  ? json ? JSON.stringify({ action: 'reply', text: answer }) : answer
  : undefined)

const fixture = mkdtempSync(join(tmpdir(), 'wolfpack-browser-'))
const profile = join(fixture, 'desktop'), root = join(fixture, 'daemon')
mkdirSync(root)
let daemon: ChildProcess | undefined, app: Awaited<ReturnType<typeof electron.launch>> | undefined
let port = 0
const serverFile = join(root, 'server/server.json')
async function waitFor<T>(check: () => T | Promise<T>, label: string) {
  for (let i = 0; i < 200; i++) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  throw Error('Timed out: ' + label)
}
function cli(...args: string[]) {
  return execFileSync(process.execPath, ['server/ctl.ts', '--root', root, ...args], { encoding: 'utf8' })
}
const address = () => `http://127.0.0.1:${port}`
async function command(action: string, args: Record<string, unknown>) {
  const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const response = await fetch(address() + '/v1/command', {
    method: 'POST', headers: { authorization: 'Bearer ' + control, 'content-type': 'application/json' },
    body: JSON.stringify({ action, args }),
  })
  const data = await response.json()
  assert.equal(response.status, 200, data.error)
  return data.result
}
async function startDaemon() {
  daemon = spawn(process.execPath, ['server/main.ts', '--root', root, '--host', '127.0.0.1', '--port', String(port), '--public-port', '0'],
    { env: { PATH: process.env.PATH, HOME: fixture, WOLFPACK_OLLAMA_URL: model.url }, stdio: ['ignore', 'ignore', 'inherit'] })
  await waitFor(() => {
    if (daemon?.exitCode != null) throw Error(`Disposable daemon exited (${daemon.exitCode})`)
    return existsSync(serverFile)
  }, 'daemon server.json')
  port = JSON.parse(readFileSync(serverFile, 'utf8')).port
  await waitFor(async () => {
    try { return (await fetch(address() + '/healthz', { signal: AbortSignal.timeout(500) })).ok } catch { return false }
  }, 'daemon health')
}
async function stopDaemon() {
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
    const child = daemon
    const done = once(child, 'exit')
    const force = setTimeout(() => child.kill('SIGKILL'), 5000)
    child.kill('SIGTERM')
    try { await done } finally { clearTimeout(force) }
  }
  daemon = undefined
}
async function launch() {
  app = await electron.launch({ args: [resolve('.')], env: {
    PATH: process.env.PATH!, HOME: process.env.HOME!, WOLFPACK_NODE: process.execPath,
    WOLFPACK_TEST_WINDOW: 'hidden', WOLFPACK_PROFILE: profile,
  } })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  return page
}
try {
  await startDaemon()
  const origin = address()
  const other = 'http://127.0.0.1:' + JSON.parse(readFileSync(serverFile, 'utf8')).publicPort
  const pack = await command('createPack', { name: 'Native browser proof', starters: true })
  await command('pause', { pack, paused: true })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const protectedRequests: string[] = []
    page.on('request', r => { if (/\/v1\/(command|events|secrets)/.test(r.url())) protectedRequests.push(r.url()) })
    const html = await page.goto(origin)
    assert.equal(html?.status(), 200)
    assert.equal(html.headers()['cache-control'], 'no-cache')
    assert.match(html.headers()['content-security-policy'], /connect-src 'self'; frame-src 127\.0\.0\.1:\d+\/v1\/apps\//)
    const asset = await page.locator('script[type=module]').first().getAttribute('src')
    assert.ok(asset)
    const assetResponse = await fetch(new URL(asset, origin), { method: 'HEAD' })
    assert.equal(assetResponse.status, 200)
    assert.match(assetResponse.headers.get('cache-control') ?? '', /max-age=31536000, immutable/)
    await expect(page.getByRole('heading', { name: 'Server connection' })).toBeVisible()
    await expect(page.getByLabel('Pairing code')).toBeVisible()
    await expect(page.getByLabel('Server URL')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Use embedded server' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Chat with DATBOI', exact: true })).toHaveCount(0)
    assert.deepEqual(protectedRequests, [])
    assert.equal(await page.evaluate(async () => (await fetch('/v1/command', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'packs' }),
    })).status), 401)
    assert.equal((await fetch(other + '/')).status, 404, 'the public interview listener has no renderer')
    console.log('PASS #120: production document, asset cache policy, pairing-only UI, protected data denied')

    const code = cli('pair').match(/Pairing code: ([A-Z0-9-]+)/)?.[1]
    assert.ok(code)
    await page.getByLabel('Pairing code').fill(code)
    const paired = page.waitForResponse(r => r.url() === origin + '/v1/pair' && r.ok())
    const stream = page.waitForResponse(r => r.url() === origin + '/v1/events' && r.ok())
    await page.getByRole('button', { name: 'Pair server', exact: true }).click()
    const deviceId = (await (await paired).json()).id as string
    await stream
    const chat = page.getByRole('button', { name: 'Chat with DATBOI', exact: true })
    await expect(chat).toBeVisible()
    await chat.click()
    await expect(page.getByPlaceholder('Message DATBOI…', { exact: true })).toBeVisible()
    await page.reload()
    await expect(chat).toBeVisible()
    await expect(page.getByLabel('Pairing code')).toHaveCount(0)
    await chat.click()
    assert.equal(new URL(page.url()).origin, origin)
    const commandUrl = origin + '/v1/command'
    let restarting = false
    await page.route(commandUrl, route => {
      if (route.request().postDataJSON()?.action !== 'snapshot') return route.continue()
      if (!restarting) return route.abort('connectionrefused')
      return route.fulfill({
        status: 503,
        headers: { 'x-wolfpack-restarting':'1' },
        json: { error:'The daemon is stopping.' },
      })
    })
    const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const alert = page.locator('.error[role="alert"]')
    await focus()
    await expect(alert).toContainText('The server did not respond. Check the connection before retrying the action.')
    restarting = true
    await focus()
    await expect(alert).toContainText('Runtime restarted. Refresh the conversation.')
    await page.unroute(commandUrl)
    await focus()
    await expect(alert).toHaveCount(0)
    console.log('PASS #125: Chromium distinguishes an unreachable server from a runtime restart and clears the error on recovery')
    const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
    const browserState = await page.evaluate(() => ({
      session: sessionStorage.getItem('wolfpack.browser-device.v1'),
      bridge: typeof window.wolfpack,
      cookies: document.cookie,
    }))
    assert.ok(browserState.session && browserState.session !== control, 'ordinary credential only')
    assert.equal(browserState.bridge, 'undefined')
    assert.equal(browserState.cookies, '')
    const denied = await page.evaluate(async () => {
      const headers = {
        Authorization: 'Bearer ' + sessionStorage.getItem('wolfpack.browser-device.v1'),
        'content-type': 'application/json',
      }
      return await Promise.all([
        ['/v1/desktop/command', { action: 'appsList' }],
        ['/v1/command', { action: 'appsList' }],
        ['/v1/pairing-codes', {}],
        ['/v1/secrets/env', { action: 'list' }],
        ['/v1/broker/00000000-0000-0000-0000-000000000000', {}],
      ].map(async ([url, body]) => (await fetch(url as string, { method: 'POST', headers, body: JSON.stringify(body) })).status))
    })
    assert.deepEqual(denied, [403, 403, 403, 403, 403])
    console.log('PASS #120 / #124: real pairing, authenticated events, Pack navigation, refresh, and control-only denials')

    const snapshot = await command('snapshot', { pack })
    const agent = snapshot.agents.find((row: { name: string }) => row.name === 'DATBOI')
    assert.ok(agent)
    const personal = snapshot.threads.find((row: { owner: string; peer?: string }) => row.owner === agent.id && !row.peer)
    assert.ok(personal)
    await command('bind', { pack, thread: personal.id, binding: { provider: 'ollama', model: 'fixture' } })
    await command('pause', { pack, paused: false })
    const input = page.getByRole('textbox', { name: 'Message', exact: true })
    await input.fill(question)
    await input.press('Enter')
    await expect(page.locator('.entry-text:not(.mine) p').filter({ hasText: answer })).toBeVisible({ timeout: 15000 })
    assert.ok(model.requests.some(request => request.text.includes(question)))
    console.log('PASS #93: paired Chromium sent a message to standalone wolfpackd and rendered the model reply')


    const violations = await page.evaluate(async other => {
      const directives = new Set<string>()
      const listener = (event: SecurityPolicyViolationEvent) => directives.add(event.effectiveDirective)
      document.addEventListener('securitypolicyviolation', listener)
      const frame = document.createElement('iframe')
      frame.src = other + '/'
      document.body.append(frame)
      try {
        await fetch(other + '/').catch(() => {})
        for (let i = 0; i < 50 && directives.size < 2; i++) await new Promise(r => setTimeout(r, 20))
        return [...directives]
      } finally { frame.remove(); document.removeEventListener('securitypolicyviolation', listener) }
    }, other)
    assert.deepEqual(violations.sort(), ['connect-src', 'frame-src'])
    const cors = await fetch(origin + '/v1/command', { method: 'OPTIONS', headers: { Origin: other, 'Access-Control-Request-Method': 'POST' } })
    assert.equal(cors.headers.get('access-control-allow-origin'), null)
    console.log('PASS #126 origin checks: Chromium blocked cross-origin fetch and frame; no CORS grant (#118 frame serving not tested)')
    cli('revoke', deviceId)
    await expect(page.getByLabel('Pairing code')).toBeVisible()
    assert.equal(await page.evaluate(() => sessionStorage.getItem('wolfpack.browser-device.v1')), null)
    console.log('PASS #120: revoked device returns to pairing')
  } finally { await browser.close() }

  const desktop = await launch()
  await expect(desktop.getByRole('heading', { name: 'Start your first Pack' })).toBeVisible()
  assert.ok(desktop.url().startsWith('file:'))
  assert.ok(await desktop.evaluate(async () => {
    const b = window.wolfpack
    return (await b.connectionStatus!()).state === 'embedded' && (await b.command('appearance')).length > 0
  }))
  console.log('PASS embedded Electron: local file renderer and shell-only IPC')
} finally {
  await app?.close()
  await stopDaemon()
  await model.close()
  rmSync(fixture, { recursive: true, force: true })
}
