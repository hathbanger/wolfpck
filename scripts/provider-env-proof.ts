// Build first. Exercise disposable paired clients with synthetic provider keys.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, chromium, expect, type Page } from '@playwright/test'
import { secretStore } from '../runtime/secrets.ts'
import { startServer } from '../server/daemon.ts'

const temp = mkdtempSync(join(tmpdir(), 'wolfpack-provider-env-'))
const root = join(temp, 'daemon')
const path = join(temp, '.env.local')
const masterKey = randomBytes(32)
const values = {
  OPENAI_API_KEY: 'fixture-openai', ANTHROPIC_API_KEY: 'fixture-anthropic', OPENROUTER_API_KEY: 'fixture-openrouter',
}
const dotenv = `OTHER_PASSWORD="canary only\nOPENAI_API_KEY=canary-inside-other-value\nend"\n` +
  Object.entries(values).map(([name, value]) => `export ${name}='${value}'`).join('\n') + '\n'
const fetchNetwork = globalThis.fetch
const checks: string[] = []
const providers = {
  'api.openai.com': ['authorization', 'Bearer ' + values.OPENAI_API_KEY, 200],
  'api.anthropic.com': ['x-api-key', values.ANTHROPIC_API_KEY, 401],
  'openrouter.ai': ['authorization', 'Bearer ' + values.OPENROUTER_API_KEY, 429],
} as const
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const provider = providers[url.hostname as keyof typeof providers]
  if (!provider) return fetchNetwork(input, init)
  const [header, value, status] = provider
  assert.equal(new Headers(init?.headers).get(header), value)
  assert.equal(init?.redirect, 'error')
  checks.push(url.hostname)
  return new Response(null, { status })
}

let server: Awaited<ReturnType<typeof startServer>> | undefined
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
let desktop: Awaited<ReturnType<typeof electron.launch>> | undefined
try {
  server = await startServer({ root, host: '127.0.0.1', port: 0, publicPort: 0, masterKey: () => masterKey })
  await server.started
  const origin = `http://127.0.0.1:${server.port}`
  const pack = await server.command('createPack', { name: 'Credential fixture', starters: true }) as string
  await server.command('pause', { pack, paused: true })
  const snapshot = await server.command('snapshot', { pack }) as { threads: { id: string; owner: string }[]; agents: { id: string; name: string }[] }
  const member = snapshot.agents.find(agent => agent.name === 'DATBOI')!.id
  const thread = snapshot.threads.find(chat => chat.owner === member)!.id
  const request = () => server!.command('form', { pack, thread, kind: 'secret', scope: 'openai' }) as Promise<string>
  const sealed = secretStore(join(root, 'sealed'), masterKey)
  const pair = async (page: Page, native: boolean) => {
    const response = await fetch(origin + '/v1/pairing-codes', { method: 'POST', headers: { authorization: 'Bearer ' + server!.token } })
    assert.equal(response.status, 200)
    if (native) await page.getByLabel('Server URL').fill(origin)
    await page.getByLabel('Pairing code').fill((await response.json()).code)
    await page.getByRole('button', { name: 'Pair server', exact: true }).click()
    await page.getByRole('button', { name: 'Chat with DATBOI', exact: true }).click()
    return page.locator('.env-keys')
  }
  const card = await request()
  browser = await chromium.launch()
  const tab = await browser.newPage()
  await tab.goto(origin)
  const importInBrowser = await pair(tab, false)
  const chooser = tab.waitForEvent('filechooser')
  await importInBrowser.getByRole('button', { name: 'Choose .env…', exact: true }).click()
  const sent = tab.waitForRequest(req => req.url() === origin + '/v1/secrets/env' && req.postDataJSON()?.action === 'import')
  await (await chooser).setFiles({ name: '.env.local', mimeType: 'text/plain', buffer: Buffer.from(dotenv) })
  assert.deepEqual((await sent).postDataJSON().values, values)
  await expect(importInBrowser.getByText('Unchecked', { exact: true })).toHaveCount(3)
  assert.deepEqual(checks, [], 'choosing the file does not contact providers')
  await importInBrowser.getByRole('button', { name: 'Check keys', exact: true }).click()
  for (const status of ['Accepted', 'Rejected', 'Rate limited']) {
    await expect(importInBrowser.getByText(status, { exact: true })).toBeVisible()
  }
  await importInBrowser.getByRole('button', { name: 'Save OPENAI_API_KEY securely' }).click()
  await expect(importInBrowser).toHaveCount(0)
  assert.equal(sealed.open({ pack, ref: card, member }, 'openai').value, values.OPENAI_API_KEY)
  assert.equal(checks.length, 3)
  console.log('PASS paired Chromium sent only the three selected provider keys and sealed only the checked OpenAI key')

  const nativeCard = await request()
  writeFileSync(path, dotenv, { mode: 0o600 })
  desktop = await electron.launch({ args: [resolve('.')], env: {
    PATH: process.env.PATH!, HOME: temp, WOLFPACK_NODE: process.execPath,
    WOLFPACK_TEST_WINDOW: 'hidden', WOLFPACK_PROFILE: join(temp, 'desktop'),
  } })
  await desktop.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, path)
  const native = await pair(await desktop.firstWindow(), true)
  await native.getByRole('button', { name: 'Choose .env…', exact: true }).click()
  await expect(native.getByText('Unchecked', { exact: true })).toHaveCount(3)
  await native.getByRole('button', { name: 'Check keys', exact: true }).click()
  const save = native.getByRole('button', { name: 'Save OPENAI_API_KEY securely' })
  await expect(save).toBeVisible()
  writeFileSync(path, dotenv.replace(values.OPENAI_API_KEY, 'fixture-replaced'))
  await save.click()
  await expect(native.getByRole('status')).toHaveText('The key changed. Choose the file and check it again.')
  assert.equal(sealed.has(pack, nativeCard), false)
  writeFileSync(path, dotenv)
  await native.getByRole('button', { name: 'Choose .env…', exact: true }).click()
  await expect(native.getByText('Unchecked', { exact: true })).toHaveCount(3)
  await native.getByRole('button', { name: 'Check keys', exact: true }).click()
  await save.click()
  await expect(native).toHaveCount(0)
  assert.equal(sealed.open({ pack, ref: nativeCard, member }, 'openai').value, values.OPENAI_API_KEY)
  assert.equal(checks.length, 9)
  console.log('PASS ordinary paired Electron read the local file and refused to save a key changed after verification')
} finally {
  globalThis.fetch = fetchNetwork
  try { await desktop?.close() } finally {
    try { await browser?.close() } finally {
      await server?.close()
      rmSync(temp, { recursive: true, force: true })
    }
  }
}
