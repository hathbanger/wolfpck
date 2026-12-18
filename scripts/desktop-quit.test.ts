import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { wolfpackd } from '../tests/fixtures/wolfpackd.ts'

test('SIGTERM quits the desktop with a managed connection', { skip: process.platform !== 'darwin', timeout: 45_000 }, async t => {
  const { url, token, server } = await wolfpackd(t)
  const repo = join(import.meta.dirname, '..')
  const profile = mkdtempSync(join(tmpdir(), 'wolfpack-native-quit-'))
  const entry = join(profile, 'entry.cjs')
  const willQuit = join(profile, 'will-quit')
  const electron: string = createRequire(import.meta.url)('electron')

  writeFileSync(entry, `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('browser-window-created', (_, window) => {
  window.webContents.once('did-finish-load', async () => {
    await window.webContents.executeJavaScript("window.wolfpack.command('version')")
    console.log('desktop ready')
  })
})
app.on('will-quit', () => require('node:fs').writeFileSync(${JSON.stringify(willQuit)}, ''))
require(${JSON.stringify(join(repo, 'desktop/main.cjs'))})
`, { mode: 0o600 })
  const child = spawn(electron, [entry], {
    env: {
      ...process.env,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_DEV_RENDERER: join(repo, 'dist'),
      WOLFPACK_SERVER_URL: url,
      WOLFPACK_SERVER_TOKEN: token,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  const ready = Promise.withResolvers<boolean>()
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  createInterface({ input: child.stdout }).on('line', line => {
    if (line === 'desktop ready') ready.resolve(true)
  })

  try {
    assert.equal(await Promise.race([ready.promise, exit.then(() => false), delay(20_000, false, { ref: false })]), true, stderr)
    assert.equal(child.kill('SIGTERM'), true)
    const result = await Promise.race([exit, delay(8_000, undefined, { ref: false })])
    assert.deepEqual(result, { code: 0, signal: null }, 'Electron should quit cleanly after SIGTERM')
    assert.ok(existsSync(willQuit), 'Electron should reach will-quit')
    assert.equal(server.child.exitCode, null, 'the managed daemon should stay up')
    const health = await fetch(url + '/healthz', { signal: AbortSignal.timeout(3_000) })
    assert.equal((await health.json()).runtime, 'ready')
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exit.catch(() => {})
    rmSync(profile, { recursive: true, force: true })
  }
})
