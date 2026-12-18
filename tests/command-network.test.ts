import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { browserCache, commandPolicy } from '../runtime/sandbox/seatbelt.ts'

const require = createRequire(import.meta.url)
const headlessShell = (JSON.parse(readFileSync(join(dirname(require.resolve('playwright-core/package.json')), 'browsers.json'), 'utf8')) as { browsers: { name: string; revision: string }[] }).browsers.find(b => b.name === 'chromium-headless-shell')
const installedShell = !!headlessShell && existsSync(join(browserCache, `chromium_headless_shell-${headlessShell.revision}`))

test('Agent commands that may write the workspace can reach the network; read-only and default commands cannot', { skip: process.platform !== 'darwin' }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'net-root-')))
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'net-scratch-')))
  const server = createServer((_, res) => res.end('reachable'))
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/'
  const fetch = (readOnly: boolean) => new Promise<string | null>(resolve =>
    execFile('/usr/bin/sandbox-exec', ['-p', commandPolicy('/usr/bin/curl', scratch, { root, excluded: [], gitDirs: [], readOnly }, true), '/usr/bin/curl', '-s', '--max-time', '5', url],
      { encoding: 'utf8' }, (error, stdout) => resolve(error ? null : stdout)))
  try {
    assert.equal(await fetch(false), 'reachable')
    assert.equal(await fetch(true), null)
    assert.equal(await new Promise<string | null>(resolve =>
      execFile('/usr/bin/sandbox-exec', ['-p', commandPolicy('/usr/bin/curl', scratch, { root, excluded: [], gitDirs: [] }), '/usr/bin/curl', '-s', '--max-time', '5', url],
        { encoding: 'utf8' }, (error, stdout) => resolve(error ? null : stdout))), null)
  } finally {
    server.close()
    rmSync(root, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('Workspace-writing commands may serve a local preview; read-only commands may not', { skip: process.platform !== 'darwin' }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bind-root-')))
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'bind-scratch-')))
  const node = realpathSync(process.execPath)
  const serve = (host: string, readOnly: boolean) => new Promise<boolean>(resolve =>
    execFile('/usr/bin/sandbox-exec', ['-p', commandPolicy(node, scratch, { root, excluded: [], gitDirs: [], readOnly }, true), node, '-e',
      `require('node:http').createServer().listen(0,${JSON.stringify(host)},function(){this.close();process.exit(0)}).on('error',()=>process.exit(3))`],
      (error) => resolve(!error)))
  try {
    assert.equal(await serve('127.0.0.1', false), true)
    assert.equal(await serve('127.0.0.1', true), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('Agent commands that may write the workspace can launch Chromium from the shared browser cache', { skip: process.platform !== 'darwin' || !installedShell }, async () => {
  const root = dirname(dirname(realpathSync(require.resolve('playwright/package.json'))))
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'chromium-scratch-')))
  const node = realpathSync(process.execPath)
  const script = `const { chromium } = require(${JSON.stringify(require.resolve('playwright'))});chromium.launch().then(async b=>{const p=await b.newPage();await p.setContent('<h1>ok</h1>');console.log(await p.textContent('h1'));await b.close()}).catch(e=>{console.log(String(e).slice(0,200));process.exit(3)})`
  const launch = (network: boolean) => new Promise<string>(resolve =>
    execFile('/usr/bin/sandbox-exec', ['-p', commandPolicy(node, scratch, { root, excluded: [], gitDirs: [] }, network), node, '-e', script],
      { encoding: 'utf8', timeout: 60000, env: { HOME: scratch, TMPDIR: scratch, PATH: process.env.PATH!, PLAYWRIGHT_BROWSERS_PATH: browserCache } }, (error, stdout) => resolve(error ? 'failed' : stdout.trim())))
  try {
    assert.equal(await launch(true), 'ok')
    assert.equal(await launch(false), 'failed')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
