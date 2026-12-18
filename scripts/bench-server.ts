import { fork, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const repo = join(import.meta.dirname, '..')
const before = process.env.BENCH_BEFORE ?? repo
const runs = Number(process.env.BENCH_RUNS ?? 5)
const calls = Number(process.env.BENCH_CALLS ?? 1000)
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * p)]
const ms = (n: number) => n.toFixed(n < 10 ? 2 : 0).padStart(7) + ' ms'
type Client = { call(action: string, args: unknown): Promise<any>; stop(): void }

async function forkRuntime(root: string): Promise<Client> {
  const child = fork(join(before, 'runtime/service.ts'), [root], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  const pending = new Map<string, (m: any) => void>()
  child.on('message', (m: any) => m.id && pending.get(m.id)?.(m))
  await new Promise<void>((r) => child.on('message', (m: any) => m.ready && r()))
  return {
    call: (action, args) =>
      new Promise((r) => {
        const id = crypto.randomUUID()
        pending.set(id, (m) => (pending.delete(id), r(m.result)))
        child.send({ id, action, args })
      }),
    stop: () => child.kill('SIGTERM'),
  }
}

async function server(root: string, cache?: string): Promise<Client> {
  const { NODE_COMPILE_CACHE: _, ...inherited } = process.env
  const env = { ...inherited, WOLFPACK_MASTER_KEY: 'a'.repeat(64), ...(cache ? { NODE_COMPILE_CACHE: cache } : {}) }
  const child = spawn(process.execPath, [join(repo, 'server/main.ts'), '--root', root, '--port', '0', '--public-port', '0'], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  const port = await new Promise<number>((r) =>
    child.stdout!.on('data', (d) => {
      for (const line of String(d).split('\n'))
        try {
          const e = JSON.parse(line)
          if (e.event === 'listening') r(e.port)
        } catch {}
    }),
  )
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const call = async (action: string, args: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/command`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ action, args }),
    })
    return (await res.json()).result
  }
  await call('packs', {})
  return { call, stop: () => child.kill('SIGTERM') }
}

async function measure(name: string, start: (root: string) => Promise<Client>) {
  const ready: number[] = []
  let client: Client | undefined
  let root = ''
  for (let i = 0; i < runs; i++) {
    root = mkdtempSync(join(tmpdir(), 'wolfpack-bench-'))
    const t = performance.now()
    client = await start(root)
    ready.push(performance.now() - t)
    if (i < runs - 1) client.stop(), rmSync(root, { recursive: true, force: true })
  }
  const pack = await client!.call('createPack', { name: 'Bench', starters: true })
  const latency: Record<string, number[]> = { packs: [], snapshot: [] }
  for (const [action, args] of [['packs', {}], ['snapshot', { pack: pack.id ?? pack }]] as const)
    for (let i = 0; i < calls; i++) {
      const t = performance.now()
      await client!.call(action, args)
      latency[action].push(performance.now() - t)
    }
  client!.stop()
  rmSync(root, { recursive: true, force: true })
  console.log(
    `${name.padEnd(30)} ready ${ms(median(ready))}   packs p50 ${ms(pct(latency.packs, 0.5))} p99 ${ms(pct(latency.packs, 0.99))}   snapshot p50 ${ms(pct(latency.snapshot, 0.5))} p99 ${ms(pct(latency.snapshot, 0.99))}`,
  )
}

const cache = mkdtempSync(join(tmpdir(), 'wolfpack-bench-cache-'))
await measure(before === repo ? 'runtime fork' : 'runtime fork at ' + before.split('/').pop(), forkRuntime)
await measure('wolfpackd, no compile cache', (root) => server(root))
await server(mkdtempSync(join(tmpdir(), 'wolfpack-bench-')), cache).then((c) => c.stop())
await measure('wolfpackd, warm compile cache', (root) => server(root, cache))
rmSync(cache, { recursive: true, force: true })
process.exit(0)
