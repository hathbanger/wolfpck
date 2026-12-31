import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { lookup } from 'node:dns/promises'
import { createSocket } from 'node:dgram'
import { createServer as createSocketServer } from 'node:net'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { browserCache, commandPolicy } from '../runtime/sandbox/seatbelt.ts'
import { needBrowser, playwrightCore, withoutBrowser } from './fixtures/shared-browser.ts'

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

test('Agent commands that may write the workspace can launch Chromium from the shared browser cache', { skip: process.platform !== 'darwin' || withoutBrowser }, async () => {
  needBrowser()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chromium-root-')))
  mkdirSync(join(root, 'node_modules'))
  writeFileSync(join(root, 'package.json'), '{}')
  spawnSync('/bin/cp', ['-cR', realpathSync(playwrightCore), join(root, 'node_modules', 'playwright-core')])
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'chromium-scratch-')))
  const node = realpathSync(process.execPath)
  const script = `const { chromium } = require('playwright-core');chromium.launch().then(async b=>{const p=await b.newPage();await p.setContent('<h1>ok</h1>');console.log(await p.textContent('h1'));await b.close()}).catch(e=>{console.log(String(e).slice(0,200));process.exit(3)})`
  const launch = (network: boolean) => new Promise<string>(resolve =>
    execFile('/usr/bin/sandbox-exec', ['-p', commandPolicy(node, scratch, { root, excluded: [], gitDirs: [] }, network), node, '-e', script],
      { cwd: root, encoding: 'utf8', timeout: 60000, env: { HOME: scratch, TMPDIR: scratch, PATH: process.env.PATH!, PLAYWRIGHT_BROWSERS_PATH: browserCache } }, (error, stdout) => resolve(error ? 'failed' : stdout.trim())))
  try {
    assert.equal(await launch(true), 'ok')
    assert.equal(await launch(false), 'failed')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
  }
})

// Node says what each connection attempt met: 'open', or the error code.
const attempts = `const net=require('node:net');Promise.all(JSON.parse(process.argv[1]).map(path=>new Promise(ok=>net.connect(path)
  .on('data',()=>ok('open')).on('error',error=>ok(error.code))))).then(all=>{console.log(JSON.stringify(all));process.exit()})`

test('Agent commands with network reach socket files in their own folders only, also through links', { skip: process.platform !== 'darwin' }, async (t) => {
  // Socket paths are limited to 104 characters.
  const base = realpathSync(mkdtempSync('/tmp/wp-sock-'))
  const at = (path: string) => join(base, path)
  for (const dir of ['work/excluded', 'work/.ssh', 'git', 'scratch', 'outside']) mkdirSync(at(dir), { recursive: true })
  const inside = ['work/a.sock', 'git/a.sock', 'scratch/a.sock'].map(at)
  const outside = ['outside/a.sock', 'work/excluded/a.sock', 'work/.ssh/a.sock'].map(at)
  const reached: string[] = []
  const servers = await Promise.all([...inside, ...outside].map(async path => {
    const server = createSocketServer(connection => { reached.push(path); connection.end('hello') })
    await new Promise<void>(ok => server.listen(path, ok))
    return server
  }))
  t.after(() => { for (const server of servers) server.close(); rmSync(base, { recursive: true, force: true }) })
  symlinkSync(at('outside/a.sock'), at('work/link.sock'))
  symlinkSync(at('outside'), at('work/folder'))
  symlinkSync(at('work/a.sock'), at('outside/link.sock'))
  const node = realpathSync(process.execPath)
  const policy = (network: boolean, readOnly = false) => commandPolicy(node, at('scratch'), { root: at('work'), excluded: [at('work/excluded')], gitDirs: [at('git')], readOnly }, network)
  // The servers live in this process, so the commands may not block it.
  const run = (paths: string[], rules: string) => new Promise<string[]>((ok, fail) =>
    execFile('/usr/bin/sandbox-exec', ['-p', rules, node, '-e', attempts, JSON.stringify(paths)], { cwd: at('work'), encoding: 'utf8', timeout: 20000 },
      (error, stdout) => error ? fail(error) : ok(JSON.parse(stdout))))
  assert.deepEqual(await run([...inside, at('outside/link.sock')], policy(true)), ['open', 'open', 'open', 'open'])
  reached.length = 0
  const refused = [...outside, at('work/link.sock'), at('work/folder/a.sock'), at('work') + '/../outside/a.sock']
  assert.deepEqual(await run(refused, policy(true)), refused.map(() => 'EPERM'))
  assert.deepEqual(await run([...inside, ...refused], policy(false)), [...inside, ...refused].map(() => 'EPERM'))
  assert.deepEqual(await run([...inside, ...refused], policy(true, true)), [...inside, ...refused].map(() => 'EPERM'))
  assert.deepEqual(reached, [])
  // A hard link or a move would give the other socket a name inside.
  for (const change of ['linkSync', 'renameSync']) {
    const moved = spawnSync('/usr/bin/sandbox-exec', ['-p', policy(true), node, '-e', `require('node:fs').${change}(...process.argv.slice(1))`, at('outside/a.sock'), at('work/moved.sock')], { encoding: 'utf8' })
    assert.match(moved.stderr, /EPERM/, change)
  }
})

test('Agent commands with network can listen on socket files in their own folders, but not in a Git folder', { skip: process.platform !== 'darwin' }, async (t) => {
  const base = realpathSync(mkdtempSync('/tmp/wp-listen-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const at = (path: string) => join(base, path)
  for (const dir of ['work/excluded', 'work/.ssh', 'work/.git', 'work/nested/.git', 'work/separate', 'git', 'scratch', 'outside']) mkdirSync(at(dir), { recursive: true })
  symlinkSync(at('outside'), at('work/folder'))
  symlinkSync(at('work/.git'), at('work/repository'))
  const node = realpathSync(process.execPath)
  const policy = (network: boolean, readOnly = false) => commandPolicy(node, at('scratch'), { root: at('work'), excluded: [at('work/excluded')], gitDirs: [at('git'), at('work/separate')], readOnly }, network)
  // Listens at the first path, takes the step, then connects to the last path.
  const listen = (path: string, step = '', reach = path, rules = policy(true)) => {
    const r = spawnSync('/usr/bin/sandbox-exec', ['-p', rules, node, '-e', `
      const net=require('node:net'),[from,to]=process.argv.slice(1),end=said=>{console.log(said);process.exit()}
      net.createServer(c=>c.end('hello')).on('error',e=>end(e.code)).listen(from,()=>{
        try{${step}}catch(e){end(e.code)}
        net.connect(to).on('error',e=>end(e.code)).on('data',d=>end(String(d)))
      })`, path, reach], { cwd: at('work'), encoding: 'utf8', timeout: 20000 })
    return r.stdout.trim() || r.stderr
  }
  // Git trusts the file monitor that listens in its folder, so a command may not take that place.
  const monitor = at('work/.git/fsmonitor--daemon.ipc')
  assert.equal(listen(at('work/a.sock')), 'hello')
  assert.equal(listen(at('scratch/a.sock')), 'hello')
  for (const path of ['outside/a.sock', 'work/folder/a.sock', 'work/excluded/a.sock', 'work/.ssh/a.sock', 'git/a.sock', 'work/separate/a.sock', 'work/nested/.git/a.sock', 'work/repository/a.sock'].map(at).concat(monitor))
    assert.equal(listen(path), 'EPERM', path)
  let n = 0
  for (const change of ['linkSync', 'renameSync'])
    for (const path of [monitor, at('git/a.sock'), at('work/separate/a.sock'), at('outside/b.sock')])
      assert.equal(listen(at(`work/${n++}.sock`), `require('node:fs').${change}(from,to)`, path), 'EPERM', change + path)
  for (const rules of [policy(false), policy(true, true)])
    assert.equal(listen(at('scratch/b.sock'), '', undefined, rules), 'EPERM')
})

test('Agent commands with network still look names up and reach localhost over TCP and UDP', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'names-root-')))
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'names-scratch-')))
  const tcp = createServer((_, res) => res.end('tcp'))
  const udp = createSocket('udp4').on('message', (_, from) => udp.send('udp', from.port, from.address))
  await new Promise<void>(ok => tcp.listen(0, 'localhost', ok))
  await new Promise<void>(ok => udp.bind(0, '127.0.0.1', ok))
  t.after(() => { tcp.close(); udp.close(); for (const dir of [root, scratch]) rmSync(dir, { recursive: true, force: true }) })
  const node = realpathSync(process.execPath)
  const name = 'example.com'
  const online = await lookup(name).then(() => true, () => false)
  const script = `const {lookup}=require('node:dns/promises');(async()=>{
    const socket=require('node:dgram').createSocket('udp4'),reply=new Promise((ok,fail)=>socket.on('message',m=>{socket.close();ok(String(m))}).on('error',fail))
    socket.send('hello',${udp.address().port},'127.0.0.1',e=>e&&socket.emit('error',e))
    console.log(JSON.stringify([await (await fetch('http://localhost:${(tcp.address() as { port: number }).port}/')).text(),await reply,await lookup('${name}').then(()=>true,()=>false)]))
  })().catch(e=>{console.log(String(e.cause??e));process.exit(1)})`
  const found = await new Promise<string>(ok => execFile('/usr/bin/sandbox-exec', ['-p', commandPolicy(node, scratch, { root, excluded: [] }, true), node, '-e', script],
    { cwd: root, encoding: 'utf8', timeout: 30000 }, (_, stdout) => ok(stdout.trim())))
  assert.equal(found, JSON.stringify(['tcp', 'udp', online]))
})

test('Agent commands can run a Vite dev server and load a page from it', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'vite-root-')))
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vite-scratch-')))
  t.after(() => { for (const dir of [root, scratch]) rmSync(dir, { recursive: true, force: true }) })
  const installed = realpathSync('node_modules')
  const copied = new Set<string>()
  const copy = (name: string) => {
    if (copied.has(name) || !existsSync(join(installed, name))) return
    copied.add(name)
    mkdirSync(dirname(join(root, 'node_modules', name)), { recursive: true })
    spawnSync('/bin/cp', ['-cR', join(installed, name), join(root, 'node_modules', name)])
    const { dependencies = {}, optionalDependencies = {} } = JSON.parse(readFileSync(join(installed, name, 'package.json'), 'utf8'))
    for (const next of Object.keys({ ...dependencies, ...optionalDependencies })) copy(next)
  }
  copy('vite')
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  writeFileSync(join(root, 'index.html'), '<script type="module" src="/main.ts"></script>')
  writeFileSync(join(root, 'main.ts'), 'export const answer: number = 42')
  writeFileSync(join(root, 'serve.js'), `import { createServer } from 'vite'
const server = await createServer({ configFile: false, server: { port: 0, host: 'localhost' } })
await server.listen()
const page = async (path) => (await fetch(new URL(path, server.resolvedUrls.local[0]))).text()
console.log(JSON.stringify([(await page('/')).includes('/@vite/client'), (await page('/main.ts')).includes('answer = 42')]))
await server.close()
process.exit()`)
  const node = realpathSync(process.execPath)
  const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>(ok => execFile('/usr/bin/sandbox-exec', ['-p', commandPolicy(node, scratch, { root, excluded: [] }, true), node, 'serve.js'],
    { cwd: root, encoding: 'utf8', timeout: 60000, env: { HOME: scratch, TMPDIR: scratch, PATH: '/usr/bin:/bin' } }, (_, stdout, stderr) => ok({ stdout, stderr })))
  assert.equal(stdout.trim(), '[true,true]', stderr)
})
