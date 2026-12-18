import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { serverEnv } from './fixtures/wolfpackd.ts'

const { wolfpackd } = createRequire(import.meta.url)('../desktop/wolfpackd.cjs')
const pidOf = (root: string) => JSON.parse(readFileSync(join(root, 'server/server.json'), 'utf8')).pid as number
const until = async (check: () => boolean | Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      if (await check()) return
    } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  throw Error('Timed out')
}

test('the desktop connection launches a fresh offline server, survives a crash and stops cleanly', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-desktop-'))
  const notices: unknown[] = []
  let exits = 0
  const conn = wolfpackd({
    root,
    execPath: process.execPath,
    env: () => ({ ...serverEnv, NODE_COMPILE_CACHE: join(root, 'server', 'compile-cache'), HOME: root, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' }),
    onNotice: (n: unknown) => notices.push(n),
    desktopOp: async (op: string) => ({ op }),
    onExit: () => exits++,
  })
  t.after(async () => {
    await conn.stop()
    rmSync(root, { recursive: true, force: true })
  })

  const started = Date.now()
  assert.deepEqual(await conn.command('packs', {}), [])
  assert.ok(Date.now() - started < 15_000, 'a fresh profile is ready without network access')
  await assert.rejects(conn.command('secretStored', {}), /Unavailable operation/)
  await assert.rejects(conn.command('snapshot', { pack: 'nope' }), /Invalid request/)

  const first = pidOf(root)
  process.kill(first, 'SIGKILL')
  await until(() => exits === 1)
  await until(async () => existsSync(join(root, 'server/server.json')) && pidOf(root) !== first && (await conn.command('packs', {})).length === 0)
  assert.equal(conn.connected, true)

  const second = pidOf(root)
  process.kill(second, 'SIGKILL')
  await conn.command('packs', {}).catch((e: Error) => assert.match(e.message, /^Runtime restarted\. Refresh the conversation\.$/, 'a call caught by the crash says so, as before'))
  await until(() => exits === 2)
  const exited = Date.now()
  assert.deepEqual(await conn.command('packs', {}), [], 'a call made during a restart waits for the new server')
  assert.ok(Date.now() - exited >= 450, 'the restart backs off before relaunching')

  const last = pidOf(root)
  await conn.stop()
  assert.throws(() => process.kill(last, 0), 'stop() resolves only after the server has exited')
  rmSync(root, { recursive: true })
  assert.equal(existsSync(root), false, 'nothing writes into the profile after stop() resolves')
  await conn.stop()
  assert.equal(notices.length, 0)
})

test('stopping during restart backoff leaves the daemon stopped', { timeout: 20_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-desktop-stop-'))
  const exited = Promise.withResolvers<void>()
  let launches = 0
  const conn = wolfpackd({
    root,
    execPath: process.execPath,
    env: () => {
      launches++
      return { ...serverEnv, HOME: root }
    },
    onNotice: () => {},
    desktopOp: async () => ({}),
    onExit: exited.resolve,
  })
  t.after(async () => {
    await conn.stop()
    rmSync(root, { recursive: true, force: true })
  })

  await conn.command('packs', {})
  process.kill(pidOf(root), 'SIGKILL')
  await exited.promise
  await conn.stop()

  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(launches, 1, 'the pending restart must not launch another daemon')
  assert.equal(conn.pid, undefined)
})

test('the desktop connection rejects an incomplete successful response', async (t) => {
  let calls = 0
  const server = createServer((req, res) => {
    if (req.url === '/v1/events?desktop=1') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"type":"hello"}\n\n')
    } else {
      req.resume()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(++calls === 1 ? '{"result":' : '{"result":[]}')
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const conn = wolfpackd({ remote: { url: 'http://127.0.0.1:' + port, token: 'fixture' } })
  t.after(async () => {
    await conn.stop()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  await assert.rejects(conn.command('packs', {}), /Runtime restarted\. Refresh the conversation\./)
  assert.deepEqual(await conn.command('packs', {}), [])
})

test('a command during graceful restart backoff waits for the replacement', { timeout: 40_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-desktop-'))
  const exited = Promise.withResolvers<void>()
  const conn = wolfpackd({
    root,
    execPath: process.execPath,
    env: () => ({ ...serverEnv, NODE_COMPILE_CACHE: join(root, 'server', 'compile-cache'), HOME: root }),
    onNotice: () => {},
    desktopOp: async (op: string) => ({ op }),
    onExit: exited.resolve,
  })
  t.after(async () => {
    await conn.stop()
    rmSync(root, { recursive: true, force: true })
  })
  assert.deepEqual(await conn.command('packs', {}), [])
  const first = pidOf(root)
  process.kill(first, 'SIGTERM')
  // A request accepted by the retiring server can fail ambiguously. Prove
  // a new call waits once the old server has exited and cannot accept it.
  await exited.promise
  assert.equal(conn.connected, false)
  assert.deepEqual(await conn.command('packs', {}), [])
  assert.notEqual(pidOf(root), first)
})

test('the desktop relays Pack revisions and resyncs on event stream reconnect', async (t) => {
  const changes: unknown[] = []
  let stream: ServerResponse | undefined
  const server = createServer((_req, res) => {
    stream = res
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"type":"hello"}\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const conn = wolfpackd({
    remote: { url: 'http://127.0.0.1:' + port, token: 'fixture' },
    onChanged: (change: unknown) => changes.push(change),
  })
  t.after(async () => {
    await conn.stop()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  await until(() => conn.connected)
  assert.deepEqual(changes, [])
  stream!.write('data: {"type":"changed","pack":"test-pack","rev":9}\n\n')
  await until(() => changes.length === 1)
  assert.deepEqual(changes, [{ pack: 'test-pack', rev: 9 }])

  stream!.end()
  await until(() => changes.length === 2)
  stream!.write('data: {"type":"changed","pack":"test-pack","rev":1}\n\n')
  await until(() => changes.length === 3)
  assert.deepEqual(changes, [{ pack: 'test-pack', rev: 9 }, { resync: true }, { pack: 'test-pack', rev: 1 }])
})

test('the desktop resumes the event stream from the last event it saw', async (t) => {
  const notices: unknown[] = []
  const resumedFrom: (string | undefined)[] = []
  let stream: ServerResponse | undefined
  const server = createServer((req, res) => {
    resumedFrom.push(req.headers['last-event-id'] as string | undefined)
    stream = res
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('id: b00t.4\ndata: {"type":"hello"}\n\n')
    if (resumedFrom.length === 2) res.write('id: b00t.6\ndata: {"type":"notice","notice":{"body":"missed"}}\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const conn = wolfpackd({
    remote: { url: 'http://127.0.0.1:' + port, token: 'fixture' },
    onNotice: (notice: unknown) => notices.push(notice),
  })
  t.after(async () => {
    await conn.stop()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  await until(() => conn.connected)
  stream!.write('id: b00t.5\ndata: {"type":"notice","notice":{"body":"live"}}\n\n')
  await until(() => notices.length === 1)
  stream!.end()
  await until(() => notices.length === 2)
  assert.deepEqual(resumedFrom, [undefined, 'b00t.5'])
  assert.deepEqual(notices, [{ body: 'live' }, { body: 'missed' }])
})

test('a scheduled LaunchAgent owns its root through the gap between daemons', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-local-managed-'))
  const dir = join(root, 'server')
  const metadata = join(dir, 'server.json')
  mkdirSync(dir)
  writeFileSync(join(dir, 'control.token'), 'fixture-local-control')
  const changes: unknown[] = []
  const daemons: ReturnType<typeof createServer>[] = []
  let embedded = 0
  const conn = wolfpackd({
    root,
    execPath: process.execPath,
    isManagedRoot: (candidate: string) => candidate === root,
    env() { embedded++; return serverEnv },
    onNotice() {},
    desktopOp: async () => ({}),
    onChanged: (change: unknown) => changes.push(change),
  })
  t.after(async () => {
    await conn.stop()
    for (const daemon of daemons) {
      daemon.closeAllConnections()
      if (daemon.listening) await new Promise<void>((resolve) => daemon.close(() => resolve()))
    }
    rmSync(root, { recursive: true, force: true })
  })

  async function launch(result: string) {
    const daemon = createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer fixture-local-control') {
        res.statusCode = 401
        res.end()
        return
      }
      if (req.url === '/v1/events?desktop=1') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('data: {"type":"hello"}\n\n')
      } else {
        req.resume()
        res.end(JSON.stringify({ result }))
      }
    })
    daemons.push(daemon)
    await new Promise<void>((resolve) => daemon.listen(0, '127.0.0.1', resolve))
    writeFileSync(metadata, JSON.stringify({ root, pid: process.pid, port: (daemon.address() as AddressInfo).port }))
    return daemon
  }

  const before = conn.command('packs', {})
  await until(() => conn.managed)
  assert.equal(embedded, 0, 'first launch waits for the scheduled daemon')
  assert.equal(conn.connected, false)
  const first = await launch('first daemon')
  assert.equal(await before, 'first daemon')

  rmSync(metadata)
  first.closeAllConnections()
  await new Promise<void>((resolve) => first.close(() => resolve()))
  await until(() => !conn.connected)
  const during = conn.command('packs', {})
  await new Promise(resolve => setTimeout(resolve, 750))
  assert.equal(embedded, 0, 'the restart gap does not spawn a fallback')
  await launch('replacement daemon')
  assert.equal(await during, 'replacement daemon')
  assert.deepEqual(changes, [{ resync: true }])
})
