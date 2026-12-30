import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { EventEmitter, once } from 'node:events'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { codexGuardProofPolicy, run } from '../runtime/sandbox.ts'
import { CodexRpcTimeout, codexServer } from '../runtime/codex.ts'
import {
  guardedCodexVersion,
  resetInstalledBinaryCacheForTest,
  verifyInstalledBinaryPath,
} from '../runtime/codex-account.ts'

// Wolfpack refuses to start any other version, so a bump of the package alone stops every agent on ChatGPT.
test('the Codex that npm installs is the version Wolfpack accepts', () => {
  const read = (file: string) => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'))
  const { packages } = read('package-lock.json')
  const next = `Try ChatGPT agents with the new version first, then change guardedCodexVersion with the package.`
  assert.equal(read('package.json').dependencies['@openai/codex'], guardedCodexVersion, next)
  assert.equal(packages['node_modules/@openai/codex'].version, guardedCodexVersion, next)
  for (const chip of ['arm64', 'x64'])
    assert.equal(packages['node_modules/@openai/codex-darwin-' + chip].version, `${guardedCodexVersion}-darwin-${chip}`, next)
})

test('native guard preserves membership contention and releases after exit, disconnect or timeout', {
  skip: process.env.WOLFPACK_CODEX_GUARD_PROOF !== '1', timeout: 15000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-guard-'))
  const workspace = join(dir, 'stage')
  mkdirSync(workspace)
  const file = resolve('.build/native/codex-guard'), lock = join(dir, 'lock')
  const policy = process.platform === 'darwin' ? codexGuardProofPolicy : {
    backend: 'bubblewrap', workspace, access: 'read-only', network: 'offline',
  } as const
  const start = (timeoutMs: number, argv: string[]) => run(policy, {
    argv, guard: { file, lock, timeoutMs },
    launch: (command, args) => spawn(command, args, {
      cwd: workspace, stdio: ['ignore', 'pipe', 'inherit', 'pipe'],
    }),
  })
  const code = async (child: ReturnType<typeof start>) => (await once(child, 'exit'))[0]
  const check = () => spawnSync(file, ['check', lock], { timeout: 1500 }).status
  const awaitRelease = async () => {
    const deadline = performance.now() + 2000
    let status = check()
    while (status === 75 && performance.now() < deadline) {
      await delay(20)
      status = check()
    }
    assert.equal(status, 0, 'sandbox must release its inherited lock after shutdown')
  }
  try {
    // Reject a missing supervisor pipe (opening the lock must not create fd 3).
    assert.equal(spawnSync(file, ['run', lock, '500', 'unused', '--']).status, 64)
    assert.equal(await code(start(3000, ['/usr/bin/true'])), 0)
    assert.equal(check(), 0)
    const sleeper = start(8000, ['/bin/sh', '-c', 'printf ready; exec /bin/sleep 20'])
    const exited = code(sleeper)
    try {
      const readable = sleeper.stdout![Symbol.asyncIterator]()
      const first = await readable.next()
      assert.equal(first.value?.toString(), 'ready', 'wait for the confined payload, not just flock')
      assert.equal(check(), 75)
      assert.equal(await code(start(3000, ['/usr/bin/true'])), 75)
    } finally {
      sleeper.stdio[3]!.destroy()
      assert.equal(await exited, 70)
    }
    await awaitRelease()
    assert.equal(await code(start(1500, ['/bin/sleep', '20'])), 124)
    await awaitRelease()
    assert.equal(await code(start(3000, ['/usr/bin/true'])), 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a slow Codex thread opens from the original RPC and a timed-out turn is sent once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stdin = new PassThrough(), stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout }) as unknown as ChildProcess
  const requests: {id: number; method: string}[] = []
  stdin.on('data', chunk => requests.push(JSON.parse(chunk.toString())))
  const app = codexServer('unused', '.', '.', [], undefined, '.', undefined, () => ({
    child,
    stop: () => { stdout.end(); child.emit('exit', 0); child.emit('close', 0) },
  }))
  try {
    const opened = app.rpc('thread/start', {})
    t.mock.timers.tick(16_000)
    assert.deepEqual(requests.map(r => r.method), ['thread/start'])
    stdout.write(JSON.stringify({id: requests[0].id, result: {thread: {id: 'original'}}}) + '\n')
    assert.deepEqual(await opened, {thread: {id: 'original'}})

    const resume = app.rpc('thread/resume', {threadId: 'original'})
    const missed = assert.rejects(resume, err => err instanceof CodexRpcTimeout && err.method === 'thread/resume')
    t.mock.timers.tick(30_000)
    await missed

    const turn = app.rpc('turn/start', {threadId: 'original'})
    const timedOut = assert.rejects(turn, err => err instanceof CodexRpcTimeout && err.method === 'turn/start')
    t.mock.timers.tick(15_000)
    await timedOut
    assert.deepEqual(requests.map(r => r.method), ['thread/start', 'thread/resume', 'turn/start'])
  } finally { await app.close() }
})

test('codex binary verification stays off the event loop, deduplicates concurrent probes, and invalidates on binary change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-codex-bin-'))
  const bin = join(dir, 'codex')
  // Mach-O 64-bit little-endian magic (0xfeedfacf -> bytes cffaedfe).
  writeFileSync(bin, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00, 0x00, 0x00]))
  resetInstalledBinaryCacheForTest()
  try {
    let probes = 0
    let timerTicks = 0
    const interval = setInterval(() => { timerTicks += 1 }, 10)
    try {
      const slowProbe = async () => {
        probes += 1
        await delay(60)
        return `codex-cli ${guardedCodexVersion}\n`
      }
      // Concurrent callers share one async probe and never stall the event loop.
      const [a, b] = await Promise.all([
        verifyInstalledBinaryPath(bin, slowProbe),
        verifyInstalledBinaryPath(bin, slowProbe),
      ])
      assert.equal(a, bin)
      assert.equal(b, bin)
      assert.equal(probes, 1)
      assert.ok(timerTicks >= 2, `expected event loop to keep ticking during probe, saw ${timerTicks} ticks`)
    } finally {
      clearInterval(interval)
    }

    // Subsequent calls against the unchanged binary hit the stat-keyed cache.
    assert.equal(await verifyInstalledBinaryPath(bin, async () => {
      probes += 1
      return `codex-cli ${guardedCodexVersion}`
    }), bin)
    assert.equal(probes, 1)

    // Updating the binary invalidates the cache and triggers a fresh verification.
    writeFileSync(bin, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x01, 0x02, 0x03, 0x04, 0x05]))
    utimesSync(bin, new Date(Date.now() + 2000), new Date(Date.now() + 2000))
    assert.equal(await verifyInstalledBinaryPath(bin, async () => {
      probes += 1
      return `codex-cli ${guardedCodexVersion}`
    }), bin)
    assert.equal(probes, 2)

    // Failed probes are never cached so recovery succeeds immediately.
    writeFileSync(bin, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x09]))
    await assert.rejects(
      verifyInstalledBinaryPath(bin, async () => 'codex-cli 0.0.0'),
      /requires the tested native Codex/,
    )
    assert.equal(await verifyInstalledBinaryPath(bin, async () => `codex-cli ${guardedCodexVersion}`), bin)
  } finally {
    resetInstalledBinaryCacheForTest()
    rmSync(dir, { recursive: true, force: true })
  }
})
