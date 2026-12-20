import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import test from 'node:test'
import { supervising } from '../server/main.ts'
import { handoffClient } from '../server/supervisor.ts'

const repo = join(import.meta.dirname, '..')

test('only a standalone primary under the LaunchAgent or WOLFPACK_SUPERVISE=1 supervises', () => {
  assert.equal(supervising({}, true, false), false)
  assert.equal(supervising({ WOLFPACK_SUPERVISE: '1' }, true, false), true)
  assert.equal(supervising({ XPC_SERVICE_NAME: 'com.wolfpack.wolfpackd' }, true, false), true)
  assert.equal(supervising({ XPC_SERVICE_NAME: 'com.wolfpack.wolfpackd', WOLFPACK_SUPERVISE: '0' }, true, false), false)
  assert.equal(supervising({ WOLFPACK_SUPERVISE: '1' }, false, false), false, 'a worker never supervises')
  assert.equal(supervising({ WOLFPACK_SUPERVISE: '1' }, true, true), false, 'a desktop child never supervises')
})

test('a replacement takes the runtime lock only after the old process releases it', async () => {
  const listeners = new Set<(message: unknown) => void>()
  const sent: unknown[] = []
  const port = {
    on: (_: string, f: (message: unknown) => void) => { listeners.add(f); return port },
    off: (_: string, f: (message: unknown) => void) => { listeners.delete(f); return port },
    send: (message: unknown) => { sent.push(message); return true },
  } as unknown as Parameters<typeof handoffClient>[0]
  const client = handoffClient(port, 10_000)
  const warm = client.warm()
  assert.deepEqual(sent, [{ wolfpack: 'warm' }])
  for (const f of listeners) f({ wolfpack: 'listen' })
  await warm
  let owner = 'old', attempts = 0
  const taken = client.lock(() => {
    attempts++
    if (owner !== 'free') throw Error('wolfpackd is already running')
    return 'new'
  })
  await delay(20)
  assert.equal(attempts, 1)
  owner = 'free'
  for (const f of listeners) f({ wolfpack: 'released' })
  assert.equal(await taken, 'new')
  assert.equal(attempts, 2)
  assert.equal(listeners.size, 0)
})

type Logged = { at: string; event: string; pid?: number; reason?: string }

test('handoffs keep serving every request and never run two runtimes', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpackd-handoff-'))
  const fail = join(root, 'fail-next')
  const told = join(root, 'told-failed')
  const block = join(root, 'block-retire')
  const preload = join(root, 'preload.mjs')
  writeFileSync(preload, `
    import cluster from 'node:cluster'
    import { existsSync, writeFileSync } from 'node:fs'
    if (cluster.isWorker && process.env.WOLFPACK_HANDOFF === '1' && existsSync(${JSON.stringify(fail)})) process.exit(3)
    if (cluster.isWorker) process.on('SIGUSR2', () => process.send({ wolfpack: 'handoff' }))
    if (cluster.isWorker) process.on('message', (m) => { if (m?.wolfpack === 'handoff-failed') writeFileSync(${JSON.stringify(told)}, String(process.pid)) })
    if (cluster.isWorker) process.on('message', (m) => {
      if (m?.wolfpack !== 'retire' || !existsSync(${JSON.stringify(block)})) return
      for (const end = Date.now() + 1000; Date.now() < end;);
    })
  `)
  const child = spawn(process.execPath, [join(repo, 'server/main.ts'), '--root', root, '--port', '0', '--public-port', '0'], {
    env: { ...process.env, HOME: root, WOLFPACK_MASTER_KEY: randomBytes(32).toString('hex'), WOLFPACK_SUPERVISE: '1', NODE_OPTIONS: `--import=${preload}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const logged: Logged[] = []
  let stderr = '', buffer = ''
  child.stderr!.on('data', (c) => (stderr += c))
  child.stdout!.on('data', (c) => {
    buffer += c
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) try { logged.push(JSON.parse(line)) } catch {}
  })
  const exit = new Promise<number | null>((r) => child.once('exit', r))
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGKILL')
      await exit
    }
    rmSync(root, { recursive: true, force: true })
  })
  const until = async (done: () => boolean, what: string, ms = 30_000) => {
    for (const end = Date.now() + ms; !done(); await delay(25))
      if (Date.now() > end || child.exitCode !== null) throw Error(`${what}\n${stderr}\n${JSON.stringify(logged)}`)
  }
  const info = () => JSON.parse(readFileSync(join(root, 'server/server.json'), 'utf8')) as { pid: number; primary: number; port: number }
  await until(() => logged.some((e) => e.event === 'ready'), 'first worker ready')
  const first = info()
  assert.equal(first.primary, child.pid)
  const url = `http://127.0.0.1:${first.port}`
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()

  const failures: string[] = []
  let requests = 0, load = true
  const hit = async (path: string, init?: RequestInit) => {
    try {
      const res = await fetch(url + path, { ...init, signal: AbortSignal.timeout(30_000) })
      const body = await res.json()
      if (!res.ok) failures.push(`${path} ${res.status} ${JSON.stringify(body)}`)
      requests++
    } catch (e) {
      failures.push(`${path} ${(e as { cause?: { code?: string } }).cause?.code ?? e}`)
    }
  }
  const command = { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'packs', args: {} }) }
  const loops = [0, 1, 2, 3].map((i) => (async () => {
    while (load) {
      await (i % 2 ? hit('/v1/command', command) : hit('/healthz'))
      await delay(2)
    }
  })())

  const stream: string[] = []
  const events = new AbortController()
  const listen = (async () => {
    while (!events.signal.aborted) {
      try {
        const res = await fetch(url + '/v1/events', { headers: { authorization: 'Bearer ' + token }, signal: events.signal })
        for await (const chunk of res.body!) stream.push(...Buffer.from(chunk).toString().split('\n\n').filter(Boolean))
      } catch {}
    }
  })()
  await until(() => stream.some((s) => s.includes('"hello"')), 'event stream hello')

  const handoff = async (trigger: () => unknown) => {
    const before = info().pid
    const done = logged.filter((e) => e.event === 'handoff.done').length
    trigger()
    await until(() => logged.filter((e) => e.event === 'handoff.done').length > done, 'handoff done')
    await until(() => existsSync(join(root, 'server/server.json')) && info().pid !== before, 'server.json names the new worker')
    return info().pid
  }

  await delay(300)
  const second = await handoff(() => promisify(execFile)(process.execPath, [join(repo, 'server/ctl.ts'), '--root', root, 'restart', '--json']))
  await delay(300)
  const third = await handoff(() => process.kill(second, 'SIGUSR2'))
  await delay(300)

  writeFileSync(fail, '')
  const failed = logged.filter((e) => e.event === 'handoff.failed').length
  process.kill(child.pid!, 'SIGHUP')
  await until(() => logged.filter((e) => e.event === 'handoff.failed').length > failed, 'failed handoff reported')
  assert.equal(info().pid, third, 'the old worker keeps serving after a failed handoff')
  await until(() => existsSync(told), 'the old worker hears the handoff failed')
  assert.equal(readFileSync(told, 'utf8'), String(third))
  await delay(300)
  rmSync(fail)
  writeFileSync(block, '')
  const fourth = await handoff(() => process.kill(child.pid!, 'SIGHUP'))
  rmSync(block)
  await delay(300)

  load = false
  await Promise.all(loops)
  assert.deepEqual(failures, [])
  assert.ok(requests > 200, `only ${requests} requests completed`)
  assert.equal(readFileSync(join(root, 'server/wolfpackd.lock'), 'utf8'), String(fourth))

  const starts = logged.filter((e) => e.event === 'runtime.start').map((e) => e.pid)
  assert.deepEqual(starts, [first.pid, second, third, fourth])
  let owner: number | undefined
  for (const e of logged) {
    if (e.event === 'runtime.start') {
      assert.equal(owner, undefined, `runtime ${e.pid} started while ${owner} still owned the runtime`)
      owner = e.pid
    } else if (e.event === 'handoff.released') {
      assert.equal(e.pid, owner)
      owner = undefined
    }
  }
  assert.equal(owner, fourth)

  await until(() => stream.filter((s) => s.includes('"hello"')).length >= 4, 'event stream reconnected after each handoff')
  assert.ok(stream.some((s) => s.startsWith('retry: 250') && s.includes('"restarting"')), 'the stream closes with a reconnect hint')
  events.abort()
  await listen

  child.kill('SIGTERM')
  assert.equal(await exit, 0)
  assert.equal(existsSync(join(root, 'server/server.json')), false)
  assert.equal(existsSync(join(root, 'server/wolfpackd.lock')), false)
})
