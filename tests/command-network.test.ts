import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

const certificates = '/private/etc/ssl/cert.pem'
const git = '/Library/Developer/CommandLineTools/usr/bin/git'

test('curl and git load the public certificate list where commands have network, and only there', { skip: process.platform !== 'darwin' || !existsSync(certificates) || !existsSync(git) }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tls-root-')))
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tls-scratch-')))
  const made = spawnSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', join(scratch, 'server-key'), '-out', join(scratch, 'server-cert')])
  assert.equal(made.status, 0, String(made.stderr))
  let handshakes = 0
  const server = createSecureServer({ key: readFileSync(join(scratch, 'server-key')), cert: readFileSync(join(scratch, 'server-cert')) }, (_, res) => res.end('ok'))
  server.on('connection', () => { handshakes++ })
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
  const url = 'https://localhost:' + (server.address() as { port: number }).port + '/'
  const run = (file: string, args: string[], workspace?: { readOnly: boolean }) => new Promise<{ code: unknown; stderr: string }>(resolve =>
    execFile('/usr/bin/sandbox-exec', ['-p', commandPolicy(file, scratch, workspace && { root, excluded: [], ...workspace }, true), file, ...args],
      { cwd: workspace ? root : scratch, encoding: 'utf8', timeout: 20000, env: { HOME: scratch, TMPDIR: scratch, PATH: '/usr/bin:/bin', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' } },
      (error, _, stderr) => resolve({ code: error?.code ?? 0, stderr })))
  const curl = (workspace?: { readOnly: boolean }) => run('/usr/bin/curl', ['-sS', '--max-time', '8', url], workspace)
  const lsRemote = (workspace?: { readOnly: boolean }) => run(git, ['ls-remote', url + 'project.git'], workspace)
  try {
    // The server signed its own certificate. Refusing it as untrusted means the list was read and checked.
    assert.equal((await curl({ readOnly: false })).code, 60)
    assert.match((await lsRemote({ readOnly: false })).stderr, /SSL certificate problem/)
    assert.equal(handshakes, 2)
    for (const workspace of [{ readOnly: true }, undefined]) {
      assert.notEqual((await curl(workspace)).code, 60)
      assert.doesNotMatch((await lsRemote(workspace)).stderr, /SSL certificate problem/)
    }
    assert.equal(handshakes, 2)
  } finally {
    server.close()
    rmSync(root, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('the certificate exception opens no other .pem file, by name, link or copy', { skip: process.platform !== 'darwin' || !existsSync(certificates) }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pem-root-')))
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'pem-scratch-')))
  const policy = commandPolicy('/bin/cat', scratch, { root, excluded: [] }, true)
  const read = (path: string) => spawnSync('/usr/bin/sandbox-exec', ['-p', policy, '/bin/cat', path], { encoding: 'utf8' })
  const secret = (path: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'PRIVATE'); return path }
  try {
    assert.equal(read('/etc/ssl/cert.pem').status, 0)
    writeFileSync(join(root, 'plain.txt'), 'plain')
    assert.equal(read(join(root, 'plain.txt')).stdout, 'plain')
    const key = secret(join(root, 'server.pem'))
    const link = join(root, 'cert-link'), hard = join(root, 'etc', 'ssl', 'cert.pem'), copy = join(root, 'private', 'etc', 'ssl', 'cert.pem')
    symlinkSync(key, link)
    mkdirSync(dirname(hard), { recursive: true }); linkSync(key, hard)
    mkdirSync(dirname(copy), { recursive: true }); copyFileSync(certificates, copy)
    for (const path of [key, link, hard, copy, secret(join(root, 'cert.pem')), secret(join(root, '.ssh', 'id.pem')), secret(join(scratch, 'cert.pem'))]) {
      const { status, stdout, stderr } = read(path)
      assert.notEqual(status, 0, path)
      assert.equal(stdout, '')
      assert.match(stderr, /Operation not permitted/)
    }
    // Only root can add a file beside the real list, so the same rule is tried on a folder this test owns.
    const list = secret(join(root, 'ssl', 'cert.pem')), neighbour = secret(join(root, 'ssl', 'private.pem'))
    const moved = policy.replaceAll('/private/etc/ssl', join(root, 'ssl'))
    const beside = (path: string) => spawnSync('/usr/bin/sandbox-exec', ['-p', moved, '/bin/cat', path], { encoding: 'utf8' })
    assert.equal(beside(list).stdout, 'PRIVATE')
    assert.equal(beside(neighbour).stdout, '')
    rmSync(list); symlinkSync(neighbour, list)
    assert.equal(beside(list).stdout, '', 'the list swapped for a link')
    const write = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, '/bin/sh', '-c', 'true >> /etc/ssl/cert.pem'], { encoding: 'utf8' })
    assert.match(write.stderr, /Operation not permitted|Permission denied/)
  } finally {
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
