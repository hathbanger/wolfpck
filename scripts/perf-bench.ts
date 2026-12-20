import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'

type Stats = { n: number; p50: number; p95: number; max: number }
type Snap = { pack: string; name: string; runs: { ms: number; bytes: number }[]; gzip: number }

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'live' },
    root: { type: 'string' },
    code: { type: 'string' },
    frozen: { type: 'string' },
    port: { type: 'string', default: '4418' },
    out: { type: 'string' },
    label: { type: 'string', default: 'run' },
    'health-samples': { type: 'string', default: '40' },
    'load-seconds': { type: 'string', default: '15' },
  },
})

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const stats = (xs: number[]): Stats => {
  const s = [...xs].sort((a, b) => a - b)
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0
  return { n: s.length, p50: round(at(0.5)), p95: round(at(0.95)), max: round(s[s.length - 1] ?? 0) }
}
const round = (x: number) => Math.round(x * 10) / 10

async function timed(url: string, init?: RequestInit) {
  const t = performance.now()
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) })
    const body = Buffer.from(await res.arrayBuffer())
    return { ms: performance.now() - t, ok: res.ok, body }
  } catch {
    return { ms: performance.now() - t, ok: false, body: Buffer.alloc(0) }
  }
}

function packsIn(root: string) {
  const dir = join(root, 'packs')
  return readdirSync(dir).filter(id => existsSync(join(dir, id, 'state.sqlite'))).map(id => {
    let name = id
    try {
      const db = new DatabaseSync(join(dir, id, 'state.sqlite'), { readOnly: true })
      name = (db.prepare('select name from pack').get() as { name?: string } | undefined)?.name ?? id
      db.close()
    } catch {}
    const size = (f: string) => existsSync(join(dir, id, f)) ? statSync(join(dir, id, f)).size : 0
    return { id, name, db: size('state.sqlite'), wal: size('state.sqlite-wal') }
  })
}

function processStats(pid: number) {
  const out = execFileSync('ps', ['-o', 'rss=,%cpu=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(/\s+/)
  return { rssMb: Math.round(Number(out[0]) / 1024), cpu: Number(out[1]) }
}

async function measure(base: string, token: string, pid: number, packs: ReturnType<typeof packsIn>, churn?: { pack: string; thread: string }) {
  const command = (action: string, args: object) => timed(base + '/v1/command', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ action, args }),
  })
  const health = async () => (await timed(base + '/healthz')).ms
  const idle: number[] = []
  for (let i = 0; i < Number(values['health-samples']); i++) { idle.push(await health()); await sleep(250) }
  const cpuIdle: number[] = []
  for (let i = 0; i < 5; i++) { cpuIdle.push(processStats(pid).cpu); await sleep(1000) }
  const snaps: Snap[] = []
  for (const p of packs) {
    const runs: { ms: number; bytes: number }[] = []
    let gzip = 0
    for (let i = 0; i < 3; i++) {
      const r = await command('snapshot', { pack: p.id })
      runs.push({ ms: round(r.ms), bytes: r.ok ? r.body.length : -1 })
      if (r.ok && !gzip) gzip = gzipSync(r.body).length
    }
    snaps.push({ pack: p.id, name: p.name, runs, gzip })
  }
  const biggest = [...packs].sort((a, b) => b.db - a.db).slice(0, 2)
  const loaded: number[] = []
  let stop = false, loadCalls = 0
  const loaders = biggest.flatMap(p => [0, 1].map(async () => {
    while (!stop) { await command('snapshot', { pack: p.id }); loadCalls++ }
  }))
  const until = Date.now() + Number(values['load-seconds']) * 1000
  while (Date.now() < until) { loaded.push(await health()); await sleep(200) }
  stop = true
  await Promise.all(loaders)
  const churned = churn ? await churnPhase(command, health, churn) : undefined
  return {
    ...(churned ? { churn: churned } : {}),
    healthIdle: stats(idle),
    healthUnderLoad: stats(loaded),
    loadSnapshotCalls: loadCalls,
    cpuIdle: round(cpuIdle.reduce((a, b) => a + b, 0) / cpuIdle.length),
    process: processStats(pid),
    snapshots: snaps.map(s => ({
      name: s.name, pack: s.pack, firstMs: s.runs[0].ms, warmMs: round(Math.min(s.runs[1].ms, s.runs[2].ms)),
      bytes: s.runs.at(-1)!.bytes, gzipBytes: s.gzip,
    })),
  }
}

async function churnPhase(command: (action: string, args: object) => ReturnType<typeof timed>, health: () => Promise<number>, churn: { pack: string; thread: string }) {
  const healthMs: number[] = [], snapMs: number[] = [], writeMs: number[] = []
  let stop = false, writes = 0
  const writer = (async () => {
    while (!stop) {
      const r = await command('message', { pack: churn.pack, thread: churn.thread, key: crypto.randomUUID(), text: 'perf churn ' + writes, connectedOwner: true })
      writeMs.push(r.ms); writes++
      await sleep(250)
    }
  })()
  const reader = (async () => {
    while (!stop) { snapMs.push((await command('snapshot', { pack: churn.pack })).ms); await sleep(500) }
  })()
  const until = Date.now() + Number(values['load-seconds']) * 1000
  while (Date.now() < until) { healthMs.push(await health()); await sleep(200) }
  stop = true
  await Promise.all([writer, reader])
  return { writes, health: stats(healthMs), snapshot: stats(snapMs), write: stats(writeMs) }
}

function churnTarget(root: string, packs: ReturnType<typeof packsIn>) {
  const pack = [...packs].sort((a, b) => b.db - a.db).find(p => p.name === 'Wolfpack') ?? packs[0]
  const db = new DatabaseSync(join(root, 'packs', pack.id, 'state.sqlite'), { readOnly: true })
  const thread = (db.prepare("select t.id from threads t join agents a on a.id=t.owner order by t.rowid limit 1").get() as { id: string }).id
  db.close()
  return { pack: pack.id, thread }
}

function restartsPerDay(root: string) {
  const days = new Map<string, number>()
  for (const f of ['wolfpackd.stdout.log', 'wolfpackd.stderr.log']) {
    const file = join(root, 'server', f)
    if (!existsSync(file)) continue
    for (const m of readFileSync(file, 'utf8').matchAll(/"at":"(\d{4}-\d{2}-\d{2})T[^"]*","event":"listening"/g))
      days.set(m[1], (days.get(m[1]) ?? 0) + 1)
  }
  return Object.fromEntries([...days].sort().slice(-7))
}

async function live() {
  const root = values.root ?? join(process.env.HOME!, 'Library/Application Support/wolfpack-dev-fresh')
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const pid = Number(execFileSync('lsof', ['-nP', '-iTCP:4318', '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim().split('\n')[0])
  const packs = packsIn(root)
  const health = JSON.parse((await timed('http://127.0.0.1:4318/healthz')).body.toString() || '{}')
  return { mode: 'live', commit: health.commit, packs, restartsPerDay: restartsPerDay(root), ...await measure('http://127.0.0.1:4318', token, pid, packs) }
}

function prepare(frozen: string) {
  const root = values.root ?? join(process.env.HOME!, 'Library/Application Support/wolfpack-dev-fresh')
  for (const p of packsIn(root)) {
    const dir = join(frozen, 'packs', p.id)
    mkdirSync(dir, { recursive: true })
    execFileSync('sqlite3', [join(root, 'packs', p.id, 'state.sqlite'), `.backup '${join(dir, 'state.sqlite')}'`])
    execFileSync('sqlite3', [join(dir, 'state.sqlite'), 'update pack set paused=1'])
  }
  return { mode: 'prepare', frozen, packs: packsIn(frozen) }
}

function sandboxProfile(run: string) {
  return `(version 1)(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix-socket))
(deny file-write* (subpath "${process.env.HOME}"))
(allow file-write* (subpath "${run}"))`
}

async function frozen() {
  const code = resolve(values.code!), pristine = resolve(values.frozen!)
  const run = pristine + '-run-' + values.label
  rmSync(run, { recursive: true, force: true })
  execFileSync('cp', ['-cR', pristine, run])
  mkdirSync(join(run, 'home'), { recursive: true })
  const port = Number(values.port)
  const started = performance.now()
  const child: ChildProcess = spawn('sandbox-exec', ['-p', sandboxProfile(run), process.execPath, join(code, 'server/main.ts'),
    '--root', run, '--port', String(port), '--public-port', String(port + 1)], {
    cwd: code, env: { PATH: process.env.PATH, HOME: join(run, 'home'), TMPDIR: join(run, 'home') }, stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr!.on('data', d => { stderr = (stderr + d).slice(-4000) })
  const base = `http://127.0.0.1:${port}`
  let readyMs = -1
  for (let i = 0; i < 600; i++) {
    const r = await timed(base + '/healthz')
    if (r.ok && JSON.parse(r.body.toString()).runtime === 'ready') { readyMs = round(performance.now() - started); break }
    if (child.exitCode !== null) throw Error('server exited: ' + stderr)
    await sleep(500)
  }
  if (readyMs < 0) throw Error('server never became ready: ' + stderr)
  const pid = Number(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim().split('\n')[0])
  try {
    const token = readFileSync(join(run, 'server/control.token'), 'utf8').trim()
    return { mode: 'frozen', label: values.label, code, readyMs, packs: packsIn(run), ...await measure(base, token, pid, packsIn(run), churnTarget(run, packsIn(run))) }
  } finally {
    child.kill('SIGTERM')
    await sleep(2000)
    if (child.exitCode === null) child.kill('SIGKILL')
  }
}

const result = values.mode === 'prepare' ? prepare(resolve(values.frozen!)) : values.mode === 'frozen' ? await frozen() : await live()
const text = JSON.stringify(result, null, 2)
if (values.out) writeFileSync(values.out, text + '\n')
console.log(text)
