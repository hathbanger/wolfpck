import { mergeUsage } from './usage.ts'
import { z } from 'zod'
import { pricesView, pricing, readPrices, writePrices } from '../prices.ts'
import { spendWatch, totalSpend } from '../spend.ts'
import { costReport, costRevision, readCostFile, writeCostFile } from '../../runtime/cost-ledger.ts'
import { readCloudUsage } from '../../runtime/cloud-usage.ts'
import { buildInfo } from '../../runtime/version.ts'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { writeHeapSnapshot } from 'node:v8'
import { HttpError, json, log, logTaps, readJson, sse, type LogEntry, type Route } from '../http.ts'
import type { Devices } from '../devices.ts'
import type { InterviewStore } from '../interviews/store.ts'
import { folderBytes, type PackStats } from '../pack-stats.ts'
import type { Telemetry } from '../telemetry.ts'
import type { ConsoleAgent } from './agent.ts'

export type ConsoleDeps = {
  root: string
  version: string
  started: number
  info: () => { pid: number; port: number; publicPort: number; publicUrl?: string }
  health: () => string
  telemetry: Telemetry
  packs: PackStats
  devices: Devices
  interviews: InterviewStore
  eventClients: () => number
  command: (action: string, args: Record<string, unknown>) => Promise<any>
  resume: () => void
  agent: () => ConsoleAgent
}

export function logRing(limit = 5000) {
  const lines: LogEntry[] = []
  const listeners = new Set<(e: LogEntry) => void>()
  const tap = (e: LogEntry) => {
    lines.push(e)
    if (lines.length > limit) lines.splice(0, lines.length - limit)
    for (const l of listeners) l(e)
  }
  logTaps.add(tap)
  return {
    recent: (n = 200, contains?: string) => {
      const list = contains ? lines.filter((l) => JSON.stringify(l).toLowerCase().includes(contains.toLowerCase())) : lines
      return list.slice(-n)
    },
    listen: (fn: (e: LogEntry) => void) => (listeners.add(fn), () => listeners.delete(fn)),
    close: () => logTaps.delete(tap),
  }
}

export type LogRing = ReturnType<typeof logRing>

const maxHistory = 7 * 24 * 3600


export function consoleRoutes(d: ConsoleDeps, logs: LogRing) {
  let disk: { at: number; value: Record<string, number> } | undefined
  const diskUse = () => {
    if (disk && Date.now() - disk.at < 30_000) return disk.value
    const value: Record<string, number> = {}
    for (const e of readdirSync(d.root, { withFileTypes: true })) {
      const p = join(d.root, e.name)
      try {
        value[e.name] = e.isDirectory() ? folderBytes(p) : lstatSync(p).size
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      }
    }
    disk = { at: Date.now(), value }
    return value
  }

  const packList = async () => (await d.command('packs', {})) as { id: string; name: string; paused?: number }[]
  const costPackList = async () => (await d.command('modelCostPacks', {})) as { id: string; name: string; paused?: number }[]
  const spend = spendWatch({ root: d.root, command: d.command, packList: costPackList, telemetry: d.telemetry })

  async function overview() {
    const t = d.telemetry
    let packs: unknown[] = []
    try {
      const list = await packList()
      packs = list.map((p) => {
        try {
          const s = d.packs.stat(p.id)
          const pick = (name: string) => s.tables.find((x) => x.name === name)
          return {
            id: p.id,
            name: s.name,
            icon: s.icon,
            paused: s.paused,
            rows: s.rows,
            tables: s.tables.length,
            bytes: s.bytes,
            scannedMs: s.scannedMs,
            agents: pick('agents')?.rows ?? 0,
            threads: pick('threads')?.rows ?? 0,
            segments: pick('segments')?.rows ?? 0,
            routines: pick('routines')?.rows ?? 0,
            tasks: pick('tasks')?.breakdown ?? {},
            watches: pick('github_watches')?.breakdown ?? {},
          }
        } catch (e) {
          return { id: p.id, name: p.name, paused: !!p.paused, error: e instanceof Error ? e.message : String(e) }
        }
      })
    } catch {}
    return {
      server: {
        version: d.version,
        commit: buildInfo().commit,
        dirty: buildInfo().dirty,
        node: process.version,
        platform: `${process.platform} ${process.arch}`,
        root: d.root,
        ...d.info(),
        started: d.started,
        uptime: Math.round((Date.now() - d.started) / 1000),
        runtime: d.health(),
        otel: t.endpoint ?? null,
        telemetry: t.stored(),
        model: d.agent().model,
        agentReady: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
        eventClients: d.eventClients(),
      },
      gauges: t.gauges(),
      http: t.series('http.server.duration'),
      commands: t.series('wolfpack.command.duration'),
      broker: t.series('wolfpack.broker.duration'),
      gc: t.series('process.gc.duration'),
      agent: {
        turns: t.series('wolfpack.agent.turn.duration'),
        tools: t.series('wolfpack.agent.tool.duration'),
        tokens: t.series('wolfpack.agent.tokens'),
      },
      devices: d.devices.list(),
      interviews: d.interviews.list().map((i) => ({
        id: i.id,
        name: i.name,
        created: i.created,
        turns: i.transcript.length,
        seat: !!i.seat,
        usage: i.usage,
      })),
      packs,
      disk: diskUse(),
      logs: { total: logs.recent(5000).length, errors: logs.recent(5000).filter((l) => /error|failed/.test(l.event)).length },
    }
  }

  const tick = () => {
    const t = d.telemetry
    const now = Date.now()
    const last = (name: string) => t.timeline(name, undefined, 2, now)[0]
    return {
      type: 'tick',
      at: now,
      runtime: d.health(),
      gauges: Object.fromEntries(t.gauges().map((g) => [g.name, g.value ?? null])),
      rates: {
        http: last('http.server.duration'),
        commands: last('wolfpack.command.duration'),
        broker: last('wolfpack.broker.duration'),
      },
    }
  }

  const profiles = join(d.root, 'server', 'profiles')
  let profiling = false

  const routes: Route[] = [
    ['GET', /^\/v1\/console\/overview$/, async (_req, res) => json(res, 200, await overview())],
    ['GET', /^\/v1\/console\/stream$/, (req, res) => {
      const send = sse(res)
      send(tick())
      const timer = setInterval(() => send(tick()), 1000)
      const stop = logs.listen((line) => send({ type: 'log', line }))
      req.on('close', () => {
        clearInterval(timer)
        stop()
      })
    }],
    ['GET', /^\/v1\/console\/history$/, (_req, res, _p, url) => {
      const seconds = Math.min(maxHistory, Math.max(30, Number(url.searchParams.get('seconds')) || 300))
      const t = d.telemetry
      const step = seconds > 900 ? 60 : 1
      const timelines = { http: 'http.server.duration', commands: 'wolfpack.command.duration', broker: 'wolfpack.broker.duration', agent: 'wolfpack.agent.tool.duration' }
      json(res, 200, {
        seconds,
        step,
        gauges: Object.fromEntries(t.gauges().map((g) => [g.name, step === 1 ? t.gaugeHistory(g.name, seconds) : t.gaugeMinutes(g.name, seconds)])),
        timelines: Object.fromEntries(
          Object.entries(timelines).map(([k, name]) => [
            k,
            step === 1 ? t.timeline(name, undefined, seconds).filter((b) => b.t * 1000 >= d.started - 1000) : t.minuteTimeline(name, undefined, seconds),
          ]),
        ),
      })
    }],
    ['GET', /^\/v1\/console\/gauges\/([\w.]+)$/, (_req, res, [name], url) => {
      const seconds = Math.min(maxHistory, Math.max(1, Number(url.searchParams.get('seconds')) || 300))
      json(res, 200, seconds > 900 ? d.telemetry.gaugeMinutes(name, seconds) : d.telemetry.gaugeHistory(name, seconds))
    }],
    ['GET', /^\/v1\/console\/series$/, (_req, res, _p, url) => json(res, 200, d.telemetry.series(url.searchParams.get('name') ?? undefined))],
    ['GET', /^\/v1\/console\/traces$/, (_req, res, _p, url) =>
      json(res, 200, d.telemetry.spans(Math.min(1000, Number(url.searchParams.get('limit')) || 200), url.searchParams.get('name') ?? undefined))],
    ['GET', /^\/v1\/console\/logs$/, (_req, res, _p, url) =>
      json(res, 200, logs.recent(Math.min(5000, Number(url.searchParams.get('limit')) || 500), url.searchParams.get('contains') ?? undefined))],
    ['GET', /^\/v1\/console\/packs\/([0-9a-f-]{36})$/, (_req, res, [id], url) => json(res, 200, d.packs.stat(id, url.searchParams.get('fresh') === '1'))],
    ['GET', /^\/v1\/console\/packs\/([0-9a-f-]{36})\/tables\/([\w]+)$/, (_req, res, [id, table]) => json(res, 200, d.packs.columns(id, table))],
    ['POST', /^\/v1\/console\/packs\/([0-9a-f-]{36})\/query$/, async (req, res, [id]) => {
      const a = await readJson(req, 64_000)
      const out = await d.telemetry.timed('wolfpack.console.query.duration', {}, () => d.packs.query(id, String(a.sql ?? ''), Math.min(2000, Number(a.limit) || 500)), 'console query')
      json(res, 200, out)
    }],
    ['POST', /^\/v1\/console\/packs\/([0-9a-f-]{36})\/pause$/, async (req, res, [id]) => {
      const a = await readJson(req, 1024)
      await d.command('pause', { pack: id, paused: a.paused === true })
      log('console.pack.paused', { paused: a.paused === true })
      json(res, 200, { paused: a.paused === true })
    }],
    ['GET', /^\/v1\/console\/usage$/, async (req, res) => {
      const hours = Math.min(24 * 30, Math.max(1, Number(new URL(req.url ?? '/', 'http://x').searchParams.get('hours')) || 24))
      const until = Date.now(), since = until - hours * 3_600_000
      const packs = await costPackList()
      const { file, error } = readPrices(d.root)
      const prices = pricing(file)
      const [reports, totals] = await Promise.all([
        Promise.all(packs.map(async (pack) => ({ pack, report: (await d.command('modelUsage', { pack: pack.id, since, until, pricing: prices })) as Record<string, any> }))),
        totalSpend(d.command, packs, prices, new Date(until)),
      ])
      const budget = spend.observe(totals, file.monthlyBudgetUsd)
      json(res, 200, { hours, packs: packs.map((p) => ({ id: p.id, name: p.name })), ...mergeUsage(reports, since, until), spend: totals, budget, ...(error ? { pricesError: error } : {}) })
    }],
    ['GET', /^\/v1\/console\/costs$/, (_req, res) => {
      const { file, error } = readCostFile(d.root)
      json(res, 200, { file, revision:costRevision(file), report: costReport(file), cloudUsage:readCloudUsage(d.root), ...(error ? { error } : {}) })
    }],
    ['POST', /^\/v1\/console\/costs$/, async (req, res) => {
      const body = await readJson(req, 2_000_000)
      try {
        const update=z.object({file:z.unknown(),revision:z.string().optional()}).strict().safeParse(body)
        if(update.success&&update.data.revision!==undefined&&update.data.revision!==costRevision(readCostFile(d.root).file))
          throw new HttpError(409,'The cost ledger changed. Reload it before saving.')
        const file = writeCostFile(d.root, update.success?update.data.file:body)
        json(res, 200, { file, revision:costRevision(file), report: costReport(file), cloudUsage:readCloudUsage(d.root) })
      } catch (e) {
        if (e instanceof z.ZodError) throw new HttpError(400, z.prettifyError(e))
        throw e
      }
    }],
    ['GET', /^\/v1\/console\/prices$/, (_req, res) => json(res, 200, pricesView(d.root))],
    ['POST', /^\/v1\/console\/prices$/, async (req, res) => {
      const body = await readJson(req, 256_000)
      try {
        writePrices(d.root, body)
      } catch (e) {
        if (e instanceof z.ZodError) throw new HttpError(400, z.prettifyError(e))
        throw e
      }
      log('console.prices')
      void spend.refresh()
      json(res, 200, pricesView(d.root))
    }],
    ['GET', /^\/v1\/console\/packs\/([0-9a-f-]{36})\/models$/, async (req, res, [pack]) => {
      const provider = new URL(req.url ?? '/', 'http://x').searchParams.get('provider') ?? 'codex-account'
      json(res, 200, await d.command('modelOptions', { pack, provider }))
    }],
    ['POST', /^\/v1\/console\/packs\/([0-9a-f-]{36})\/light-model$/, async (req, res, [pack]) => {
      const a = await readJson(req, 1024)
      await d.command('setLightModel', { pack, provider: a.provider, model: typeof a.model === 'string' ? a.model : null })
      log('console.light_model')
      json(res, 200, { ok: true })
    }],
    ['GET', /^\/v1\/console\/pages$/, async (_req, res) => {
      const packs = await packList()
      const pages = (await Promise.all(packs.map(async (pack) =>
        ((await d.command('pages', { pack: pack.id })) as { published: string }[]).map((page) => ({ ...page, pack: pack.id, packName: pack.name })))))
        .flat().sort((a, b) => String(b.published).localeCompare(String(a.published)))
      json(res, 200, { pages, publicUrl: d.info().publicUrl })
    }],
    ['POST', /^\/v1\/console\/packs\/([0-9a-f-]{36})\/pages\/([a-f0-9]{48})\/revoke$/, async (_req, res, [pack, token]) => {
      const revoked = await d.command('revokePage', { pack, token })
      log('console.page.revoked')
      json(res, 200, { revoked })
    }],
    ['POST', /^\/v1\/console\/resume$/, (_req, res) => {
      d.resume()
      log('console.resume')
      json(res, 200, { ok: true })
    }],
    ['POST', /^\/v1\/console\/profile$/, async (req, res) => {
      const a = await readJson(req, 1024)
      if (profiling) throw new HttpError(409, 'A profile is already running')
      const seconds = Math.min(60, Math.max(1, Number(a.seconds) || 10))
      profiling = true
      try {
        const { Session } = await import('node:inspector/promises')
        const session = new Session()
        session.connect()
        await session.post('Profiler.enable')
        await session.post('Profiler.start')
        await new Promise((r) => setTimeout(r, seconds * 1000))
        const { profile } = (await session.post('Profiler.stop')) as { profile: CpuProfile }
        session.disconnect()
        mkdirSync(profiles, { recursive: true, mode: 0o700 })
        const file = join(profiles, `cpu-${new Date().toISOString().replace(/[:.]/g, '-')}.cpuprofile`)
        const { writeFileSync } = await import('node:fs')
        writeFileSync(file, JSON.stringify(profile), { mode: 0o600 })
        log('console.profile', { seconds })
        json(res, 200, { file, seconds, top: topFunctions(profile) })
      } finally {
        profiling = false
      }
    }],
    ['POST', /^\/v1\/console\/heap-snapshot$/, (_req, res) => {
      mkdirSync(profiles, { recursive: true, mode: 0o700 })
      const started = performance.now()
      const file = writeHeapSnapshot(join(profiles, `heap-${new Date().toISOString().replace(/[:.]/g, '-')}.heapsnapshot`))
      log('console.heap_snapshot')
      json(res, 200, { file, bytes: statSync(file).size, ms: Math.round(performance.now() - started) })
    }],
    ['GET', /^\/v1\/console\/agent\/chats$/, (_req, res) => json(res, 200, d.agent().list())],
    ['GET', /^\/v1\/console\/agent\/chats\/([0-9a-f-]{36})$/, (_req, res, [id]) => {
      const chat = d.agent().get(id)
      if (!chat) throw new HttpError(404, 'No such chat')
      json(res, 200, { ...chat, busy: d.agent().busy(id) })
    }],
    ['GET', /^\/v1\/console\/agent\/approvals$/, (_req, res) => json(res, 200, d.agent().approvals())],
    ['POST', /^\/v1\/console\/agent\/approvals\/([0-9a-f-]{36})$/, async (req, res, [id]) => {
      const a = await readJson(req, 8_000)
      if (typeof a.approved !== 'boolean') throw new HttpError(400, 'Send approved: true or false')
      if (!d.agent().decide(id, a.approved, typeof a.note === 'string' ? a.note.slice(0, 500) : undefined)) throw new HttpError(404, 'That approval is no longer waiting')
      log('console.agent.approval', { approved: a.approved })
      json(res, 200, { ok: true })
    }],
    ['POST', /^\/v1\/console\/agent$/, async (req, res) => {
      const a = await readJson(req, 64_000)
      const text = String(a.message ?? '').trim()
      if (!text || text.length > 20_000) throw new HttpError(400, 'Send a message up to 20,000 characters')
      const controller = new AbortController()
      res.on('close', () => {
        if (!res.writableFinished) controller.abort()
      })
      const send = sse(res)
      try {
        await d.agent().turn(typeof a.chat === 'string' ? a.chat : undefined, text, send, controller.signal)
      } catch (e) {
        log('console.agent.failed')
      }
      res.end()
    }],
  ]
  return { routes, overview, packList }
}

type CpuProfile = {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount?: number }[]
  startTime: number
  endTime: number
  samples?: number[]
}

function topFunctions(p: CpuProfile, limit = 30) {
  const total = p.nodes.reduce((n, x) => n + (x.hitCount ?? 0), 0) || 1
  const ms = (p.endTime - p.startTime) / 1000
  const by = new Map<string, { name: string; where: string; hits: number }>()
  for (const n of p.nodes) {
    if (!n.hitCount) continue
    const where = n.callFrame.url ? `${n.callFrame.url.replace(/^file:\/\//, '')}:${n.callFrame.lineNumber + 1}` : ''
    const name = n.callFrame.functionName || '(anonymous)'
    const k = name + '|' + where
    const e = by.get(k) ?? { name, where, hits: 0 }
    e.hits += n.hitCount
    by.set(k, e)
  }
  return [...by.values()]
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit)
    .map((e) => ({ name: e.name, where: e.where, percent: (e.hits / total) * 100, ms: (e.hits / total) * ms }))
}

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}

export function consoleAssets(dist: string): Route[] {
  const csp =
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  const send = (res: Parameters<Route[2]>[1], file: string, cache: string) => {
    if (!existsSync(file)) throw new HttpError(404, 'Build the console with npm run build')
    res.writeHead(200, {
      'content-type': types[extname(file)] ?? 'application/octet-stream',
      'cache-control': cache,
      'content-security-policy': csp,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
    })
    res.end(readFileSync(file))
  }
  return [
    ['GET', /^\/favicon\.ico$/, (_req, res) => {
      res.writeHead(204)
      res.end()
    }],
    ['GET', /^\/console$/, (_req, res) => {
      res.writeHead(308, { location: '/console/' })
      res.end()
    }],
    ['GET', /^\/console\/$/, (_req, res) => send(res, join(dist, 'console.html'), 'no-store')],
    ['GET', /^\/console\/assets\/([\w.-]+)$/, (_req, res, [name]) => {
      const file = normalize(join(dist, 'assets', name))
      if (!file.startsWith(join(dist, 'assets'))) throw new HttpError(404, 'Not found')
      send(res, file, 'public, max-age=31536000, immutable')
    }],
  ]
}
