import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { z } from 'zod'
import type { LogEntry } from '../http.ts'
import type { PackStats } from '../pack-stats.ts'
import type { Telemetry } from '../telemetry.ts'
import { plainGit } from '../../runtime/process-hygiene.ts'

export const repo = realpathSync(join(import.meta.dirname, '..', '..'))
let code = repo
export const codeRoot = () => code
export function useCodeRoot(path: string) {
  code = realpathSync(path)
}
const hidden = /(^|\/)(node_modules|\.git|dist|\.build|target|graphify-out)(\/|$)/
const secret = /(^|\/)(\.env[^/]*|.*\.(pem|key|p12|keystore)|seat\.env|control\.token|master-key[^/]*|secure|sealed)(\/|$)/i

export type ToolContext = {
  approve: (summary: string) => Promise<void>
  afterTurn: (fn: () => void) => void
  signal: AbortSignal
}

export type ToolDeps = {
  telemetry: Telemetry
  packs: PackStats
  overview: () => Promise<unknown>
  logs: (limit: number, contains?: string) => LogEntry[]
  packList: () => Promise<{ id: string; name: string; paused?: number | boolean }[]>
}

export function inside(path: string, allowMissing = false) {
  const full = resolve(code, path)
  if (allowMissing && !existsSync(full)) {
    const rel = relative(code, full)
    if (rel.startsWith('..') || hidden.test(rel) || secret.test(rel)) throw Error('Paths must stay inside the checkout, outside generated folders and secret files')
    return { real: full, rel }
  }
  if (!existsSync(full)) throw Error(`${path} does not exist`)
  const real = realpathSync(full)
  const rel = relative(code, real)
  if (rel.startsWith('..') || resolve(code, rel) !== real) throw Error('Paths must stay inside the Wolfpack checkout')
  if (hidden.test(rel)) throw Error('That folder is generated or vendored; read the source instead')
  if (secret.test(rel)) throw Error('That file can hold secrets and is not readable from the console')
  return { real, rel: rel || '.' }
}

export function run(cmd: string, args: string[], timeout: number, cap = 60_000, cwd = code, env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' }) {
  return new Promise<{ code: number | null; output: string; ms: number }>((done) => {
    const started = performance.now()
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const take = (d: Buffer) => {
      output += d.toString()
      if (output.length > cap * 4) output = output.slice(-cap * 2)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const timer = setTimeout(() => child.kill('SIGTERM'), timeout)
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ code, output: output.length > cap ? '…(earlier output cut)\n' + output.slice(-cap) : output, ms: Math.round(performance.now() - started) })
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      done({ code: -1, output: e.message, ms: 0 })
    })
  })
}

const gitCommands = {
  log: (a: string[]) => ['log', '--oneline', '--decorate', '-n', String(Math.min(Number(a[0]) || 20, 100))],
  status: () => ['status', '--short', '--branch'],
  diff: (a: string[]) => ['diff', '--stat', ...(a[0] && /^[\w./~^-]{1,80}$/.test(a[0]) ? [a[0]] : [])],
  diff_file: (a: string[]) => {
    if (!a[0]) throw Error('diff_file needs a path')
    return ['diff', ...(a[1] && /^[\w./~^-]{1,80}$/.test(a[1]) ? [a[1]] : []), '--', inside(a[0]).rel]
  },
  show: (a: string[]) => {
    if (!a[0] || !/^[\w./~^-]{1,80}$/.test(a[0])) throw Error('show needs a commit')
    return ['show', '--stat', '--format=%H%n%an %ad%n%n%B', a[0]]
  },
  branches: () => ['branch', '--sort=-committerdate', '--format=%(refname:short) %(committerdate:relative) %(subject)'],
  blame: (a: string[]) => {
    if (!a[0]) throw Error('blame needs a path')
    const lines = /^\d+,\d+$/.test(a[1] ?? '') ? ['-L', a[1]] : []
    return ['blame', '--date=short', ...lines, '--', inside(a[0]).rel]
  },
} as const

let checking: Promise<unknown> | undefined

export const def = <S extends z.ZodTypeAny>(name: string, description: string, schema: S, handler: (input: z.infer<S>, d: ToolDeps, ctx: ToolContext) => Promise<unknown> | unknown) => ({
  name,
  description,
  schema,
  handler,
})

export const tools: { name: string; description: string; schema: z.ZodTypeAny; handler: (input: any, d: ToolDeps, ctx: ToolContext) => unknown }[] = [
  def('server_overview', 'Live wolfpackd health: runtime state, process metrics, HTTP, command and broker latencies, devices, interviews and disk use.', z.object({}), (_i, d) => d.overview()),
  def(
    'metric_series',
    'Summaries of one recorded metric across its labels (count, errors, per-minute rate, p50/p95/p99/max). Names include http.server.duration, wolfpack.command.duration, wolfpack.broker.duration, wolfpack.agent.turn.duration, process.gc.duration. Omit name to list every series.',
    z.object({ name: z.string().max(120).optional() }),
    (i, d) => d.telemetry.series(i.name),
  ),
  def('gauge_history', 'History of a process or system gauge: per second up to 15 minutes, per-minute averages beyond that, up to 7 days and across restarts. Call with no name to list gauges and their current values.', z.object({ name: z.string().max(120).optional(), seconds: z.number().int().min(10).max(604800).optional() }), (i, d) =>
    !i.name ? d.telemetry.gauges() : (i.seconds ?? 300) > 900 ? d.telemetry.gaugeMinutes(i.name, i.seconds!) : d.telemetry.gaugeHistory(i.name, i.seconds ?? 300),
  ),
  def('list_packs', 'Every Pack with its id, name, paused state, total rows and bytes on disk.', z.object({}), async (_i, d) =>
    (await d.packList()).map((p) => {
      try {
        const s = d.packs.stat(p.id)
        return { id: p.id, name: p.name, paused: s.paused, rows: s.rows, bytes: s.bytes, tables: s.tables.length }
      } catch {
        return { id: p.id, name: p.name, paused: !!p.paused }
      }
    }),
  ),
  def('pack_schema', "A Pack's tables with row counts and status breakdowns, or one table's columns when table is given.", z.object({ pack: z.string().uuid(), table: z.string().max(120).optional() }), (i, d) =>
    i.table ? d.packs.columns(i.pack, i.table) : d.packs.stat(i.pack).tables,
  ),
  def(
    'query_pack',
    "Run one read-only SQL SELECT against a Pack's SQLite database. At most 200 rows come back. Prefer counts and aggregates; select only the columns you need.",
    z.object({ pack: z.string().uuid(), sql: z.string().min(6).max(8000) }),
    (i, d) => d.packs.query(i.pack, i.sql, 200),
  ),
  def('server_logs', 'Recent wolfpackd log lines (JSON), newest last. Filter with contains.', z.object({ limit: z.number().int().min(1).max(500).optional(), contains: z.string().max(200).optional() }), (i, d) =>
    d.logs(i.limit ?? 100, i.contains),
  ),
  def('recent_traces', 'Recent OpenTelemetry spans recorded by wolfpackd (HTTP, commands, broker calls, agent turns), newest first.', z.object({ limit: z.number().int().min(1).max(300).optional(), name: z.string().max(120).optional() }), (i, d) =>
    d.telemetry.spans(i.limit ?? 50, i.name),
  ),
  def('list_files', 'List a folder in the Wolfpack checkout you work in. Generated and vendored folders are hidden.', z.object({ path: z.string().max(400).default('.') }), (i) => {
    const { real, rel } = inside(i.path)
    if (!statSync(real).isDirectory()) throw Error(`${rel} is a file`)
    return readdirSync(real, { withFileTypes: true })
      .filter((e) => !hidden.test(join(rel, e.name)) && !secret.test(join(rel, e.name)))
      .map((e) => (e.isDirectory() ? e.name + '/' : e.name))
      .sort()
  }),
  def('read_file', 'Read a source or doc file in the Wolfpack checkout with line numbers. Use offset and limit for long files.', z.object({ path: z.string().max(400), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(800).optional() }), (i) => {
    const { real, rel } = inside(i.path)
    if (statSync(real).size > 4_000_000) throw Error(`${rel} is too large to read`)
    const lines = readFileSync(real, 'utf8').split('\n')
    const from = (i.offset ?? 1) - 1
    const slice = lines.slice(from, from + (i.limit ?? 400))
    return { path: rel, totalLines: lines.length, text: slice.map((l, n) => `${from + n + 1}\t${l}`).join('\n') }
  }),
  def('search_code', 'Search tracked files with git grep (extended regex). Returns file:line:text matches.', z.object({ pattern: z.string().min(2).max(300), path: z.string().max(400).optional(), ignore_case: z.boolean().optional() }), async (i) => {
    const where = i.path ? [inside(i.path).rel] : []
    const r = await run('git', [...plainGit, 'grep', '-n', '-I', '-E', ...(i.ignore_case ? ['-i'] : []), '--max-count=40', '-e', i.pattern, '--', ...where, ':!*.lock', ':!package-lock.json'], 20_000, 40_000)
    return r.code === 1 ? 'No matches' : r.output.split('\n').filter((l) => !secret.test(l.split(':')[0])).join('\n')
  }),
  def(
    'git',
    'Read-only git: log [n], status, diff [rev] (stat), diff_file <path> [rev], show <commit> (stat and message), branches, blame <path> [start,end].',
    z.object({ command: z.enum(Object.keys(gitCommands) as [keyof typeof gitCommands]), args: z.array(z.string().max(400)).max(3).optional() }),
    async (i) => (await run('git', [...plainGit, ...gitCommands[i.command](i.args ?? [])], 30_000)).output,
  ),
  def(
    'run_check',
    'Run a project check in this checkout and return its exit code and output: typecheck (tsc --noEmit) or server_tests (npm run test:server). One check runs at a time.',
    z.object({ check: z.enum(['typecheck', 'server_tests']) }),
    async (i) => {
      if (checking) throw Error('Another check is already running')
      const job = i.check === 'typecheck' ? run(process.execPath, [join(code, 'node_modules/typescript/bin/tsc'), '--noEmit'], 300_000) : run('npm', ['run', 'test:server'], 300_000)
      checking = job
      try {
        return await job
      } finally {
        checking = undefined
      }
    },
  ),
]

export const toolSchemas = () => tools.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: z.toJSONSchema(t.schema, { target: 'draft-2020-12' }) as { type: 'object'; [k: string]: unknown },
  eager_input_streaming: true as const,
}))

export async function callTool(name: string, input: unknown, d: ToolDeps, ctx: ToolContext) {
  const tool = tools.find((t) => t.name === name)
  if (!tool) throw Error(`Unknown tool ${name}`)
  const parsed = tool.schema.safeParse(input ?? {})
  if (!parsed.success) throw Error('Invalid input: ' + parsed.error.issues.map((i) => `${i.path.join('.') || 'input'} ${i.message}`).join('; '))
  return tool.handler(parsed.data, d, ctx)
}
