import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    code: { type: 'string', default: resolve(import.meta.dirname, '..') },
    frozen: { type: 'string' },
    label: { type: 'string', default: 'run' },
    port: { type: 'string', default: '4618' },
    restarts: { type: 'string', default: '3' },
    concurrency: { type: 'string', default: '4' },
    settle: { type: 'string', default: '4' },
    out: { type: 'string' },
  },
})

type Sample = { kind: 'health' | 'command'; at: number; ms: number; ok: boolean; error?: string }

const code = resolve(values.code)
const port = Number(values.port)
const base = `http://127.0.0.1:${port}`
const handoff = existsSync(join(code, 'server', 'supervisor.ts'))
const root = values.frozen ? resolve(values.frozen) + '-handoff-' + values.label : mkdtempSync(join(tmpdir(), 'wolfpack-handoff-'))
if (values.frozen) {
  rmSync(root, { recursive: true, force: true })
  execFileSync('cp', ['-cR', resolve(values.frozen), root])
}
mkdirSync(join(root, 'home'), { recursive: true })

const profile = `(version 1)(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix-socket))
(deny file-write* (subpath "${process.env.HOME}"))
(allow file-write* (subpath "${root}"))`
const env = {
  PATH: process.env.PATH, HOME: join(root, 'home'), TMPDIR: join(root, 'home'),
  WOLFPACK_MASTER_KEY: randomBytes(32).toString('hex'), WOLFPACK_SUPERVISE: '1',
}
const log: string[] = []
function start() {
  const child = spawn('sandbox-exec', ['-p', profile, process.execPath, join(code, 'server/main.ts'), '--root', root, '--port', String(port), '--public-port', String(port + 1)],
    { cwd: code, env, stdio: ['ignore', 'pipe', 'ignore'] })
  child.stdout!.on('data', (d) => log.push(...String(d).split('\n').filter((l) => l.startsWith('{"at"'))))
  return child
}

const info = () => JSON.parse(readFileSync(join(root, 'server', 'server.json'), 'utf8')) as { pid: number; primary?: number }
async function ready(previous?: number) {
  for (const end = Date.now() + 300_000; Date.now() < end; await sleep(100)) {
    try {
      if (previous !== undefined && info().pid === previous) continue
      const r = await fetch(base + '/healthz', { signal: AbortSignal.timeout(30_000) })
      if (r.ok && (await r.json()).runtime === 'ready') return
    } catch {}
  }
  throw Error('wolfpackd did not become ready')
}

let child: ChildProcess = start()
let stopping = false
const respawn = () => child.once('exit', () => { if (!stopping) { child = start(); respawn() } })
if (!handoff) respawn()
const coldStart = performance.now()
await ready()
const coldMs = Math.round(performance.now() - coldStart)
const token = readFileSync(join(root, 'server', 'control.token'), 'utf8').trim()

const samples: Sample[] = []
let load = true
async function hit(kind: Sample['kind']) {
  const at = performance.now()
  try {
    const res = kind === 'health'
      ? await fetch(base + '/healthz', { signal: AbortSignal.timeout(60_000) })
      : await fetch(base + '/v1/command', {
          method: 'POST', signal: AbortSignal.timeout(60_000),
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'packs', args: {} }),
        })
    await res.arrayBuffer()
    samples.push({ kind, at, ms: performance.now() - at, ok: res.ok, ...(!res.ok && { error: 'HTTP ' + res.status }) })
  } catch (e) {
    const error = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).name
    samples.push({ kind, at, ms: performance.now() - at, ok: false, error })
  }
}
const loops = Array.from({ length: Number(values.concurrency) }, (_, i) => (async () => {
  while (load) {
    await hit(i % 2 ? 'command' : 'health')
    await sleep(10)
  }
})())

const windows: { start: number; end: number; ms: number }[] = []
await sleep(Number(values.settle) * 1000)
for (let i = 0; i < Number(values.restarts); i++) {
  const { pid, primary } = info()
  const t = performance.now()
  if (handoff && primary) process.kill(primary, 'SIGHUP')
  else process.kill(pid, 'SIGTERM')
  await ready(pid)
  windows.push({ start: t, end: performance.now(), ms: Math.round(performance.now() - t) })
  await sleep(Number(values.settle) * 1000)
}
load = false
await Promise.all(loops)
stopping = true
const exited = new Promise((r) => child.once('exit', r))
const { primary, pid } = info()
process.kill(primary ?? pid, 'SIGTERM')
await Promise.race([exited, sleep(15_000)])
if (values.frozen) rmSync(root, { recursive: true, force: true })

const round = (x: number) => Math.round(x * 10) / 10
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const at = (q: number) => round(s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0)
  return { n: s.length, p50: at(0.5), p99: at(0.99), max: round(s.at(-1) ?? 0) }
}
const during = (s: Sample) => windows.some((w) => s.at >= w.start && s.at <= w.end)
const summary = (kind: Sample['kind']) => {
  const all = samples.filter((s) => s.kind === kind)
  const failed = all.filter((s) => !s.ok)
  return {
    requests: all.length,
    failed: failed.length,
    errors: Object.fromEntries([...new Set(failed.map((s) => s.error!))].map((e) => [e, failed.filter((s) => s.error === e).length])),
    latency: stats(all.map((s) => s.ms)),
    duringRestart: stats(all.filter(during).map((s) => s.ms)),
    unavailableMs: Math.round(windows.reduce((sum, w) => {
      const lost = failed.filter((s) => s.at >= w.start - 1000 && s.at <= w.end + 1000)
      return sum + (lost.length ? Math.max(...lost.map((s) => s.at + s.ms)) - Math.min(...lost.map((s) => s.at)) : 0)
    }, 0)),
  }
}
const events = log.map((l) => JSON.parse(l) as { at: string; event: string; pid?: number })
const epoch = Date.now() - performance.now()
const origin = windows[0]?.start ?? 0
const result = {
  label: values.label,
  mode: handoff ? 'handoff' : 'restart',
  root: values.frozen ? 'frozen copy' : 'empty',
  coldStartMs: coldMs,
  restarts: windows.map((w) => {
    const inside = samples.filter((s) => s.at >= w.start && s.at <= w.end + 2000)
    return { ms: w.ms, requests: inside.length, failed: inside.filter((s) => !s.ok).length, maxLatencyMs: Math.round(Math.max(0, ...inside.map((s) => s.ms))) }
  }),
  health: summary('health'),
  command: summary('command'),
  runtimeStarts: events.filter((e) => e.event === 'runtime.start').length,
  handoffFailures: events.filter((e) => e.event === 'handoff.failed').length,
  failures: samples.filter((s) => !s.ok).slice(0, 20).map((s) => ({ kind: s.kind, error: s.error, at: Math.round(s.at - origin), ms: Math.round(s.ms) })),
  timeline: events.filter((e) => e.event !== 'auth.failed').map((e) => ({ ms: Date.parse(e.at) - epoch - Math.round(origin), event: e.event, ...(e.pid && { pid: e.pid }) })),
}
const text = JSON.stringify(result, null, 2)
if (values.out) writeFileSync(values.out, text + '\n')
console.log(text)
