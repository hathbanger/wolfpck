import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineExtension, KitError, storedWorkspace, z, type ToolContext } from 'wolfpack/extension'

export const summaryLimit = 600

export function fitSummary(lines: string[], max = summaryLimit) {
  const cut = (text: string, room: number) => {
    let out = ''
    for (const ch of text) {
      if (out.length + ch.length > room - 1) return out.trimEnd() + '…'
      out += ch
    }
    return out
  }
  let out = ''
  for (let i = 0; i < lines.length; i++) {
    const rest = lines.length - i - 1
    const tail = rest ? `\n…${rest} more in data.` : ''
    const next = out ? out + '\n' + lines[i] : lines[i]
    if (next.length + tail.length <= max) { out = next; continue }
    const more = `\n…${lines.length - i} more in data.`
    if (out && out.length + more.length <= max) return out + more
    return cut(next, max)
  }
  return out
}

const api = 'https://api.osv.dev/v1'
const batchSize = 1000
const maxPackages = 5000
const maxDetails = 60
const concurrency = 6

export const ecosystems = ['npm', 'crates.io', 'Go', 'PyPI', 'RubyGems', 'Maven'] as const
export const severities = ['low', 'moderate', 'high', 'critical'] as const

type Ecosystem = typeof ecosystems[number]
type Severity = typeof severities[number] | 'unknown'
export type Dependency = { name: string; version: string; ecosystem: Ecosystem }

const severityRank: Record<string, number> = { critical: 4, high: 3, moderate: 2, low: 1, unknown: 0 }

const vulnerability = z.object({
  id: z.string(),
  aliases: z.array(z.string()),
  severity: z.enum(['low', 'moderate', 'high', 'critical', 'unknown']),
  cvss: z.object({ score: z.number().nullable(), vector: z.string() }).nullable(),
  summary: z.string().nullable(),
  fixed: z.string().nullable(),
  url: z.string(),
  references: z.array(z.string()),
  detailed: z.boolean(),
  error: z.string().nullable(),
})

const finding = z.object({
  package: z.string(),
  version: z.string(),
  ecosystem: z.enum(ecosystems),
  worst: z.enum(['low', 'moderate', 'high', 'critical', 'unknown']),
  vulnerabilities: z.array(vulnerability),
})

const source = z.object({
  file: z.string(),
  ecosystem: z.enum(ecosystems).nullable(),
  packages: z.number(),
  error: z.string().nullable(),
})

type Vulnerability = z.infer<typeof vulnerability>
type Finding = z.infer<typeof finding>
type Source = z.infer<typeof source>

const semverPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

function semver(v: string) {
  const m = semverPattern.exec(v)
  return m ? { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] } : undefined
}

function compareParts(a: string, b: string) {
  const an = /^\d+$/.test(a)
  const bn = /^\d+$/.test(b)
  if (an && bn) return Number(a) === Number(b) ? 0 : Number(a) < Number(b) ? -1 : 1
  if (an !== bn) return an ? -1 : 1
  return a === b ? 0 : a < b ? -1 : 1
}

export function compareVersions(a: string, b: string) {
  const x = a.trim().replace(/^v/, '')
  const y = b.trim().replace(/^v/, '')
  if (x === y) return 0
  if (x === '0') return -1
  if (y === '0') return 1
  const p = semver(x)
  const q = semver(y)
  if (p && q) {
    for (let i = 0; i < 3; i++) if (p.core[i] !== q.core[i]) return p.core[i] < q.core[i] ? -1 : 1
    if (!p.pre.length || !q.pre.length) return p.pre.length === q.pre.length ? 0 : p.pre.length ? -1 : 1
    for (let i = 0; i < Math.max(p.pre.length, q.pre.length); i++) {
      if (p.pre[i] === undefined) return -1
      if (q.pre[i] === undefined) return 1
      const c = compareParts(p.pre[i], q.pre[i])
      if (c) return c
    }
    return 0
  }
  const s = x.toLowerCase().match(/\d+|[a-z]+/g) ?? []
  const t = y.toLowerCase().match(/\d+|[a-z]+/g) ?? []
  for (let i = 0; i < Math.max(s.length, t.length); i++) {
    if (s[i] === undefined) return /^\d+$/.test(t[i]) ? -1 : 1
    if (t[i] === undefined) return /^\d+$/.test(s[i]) ? 1 : -1
    const c = compareParts(s[i], t[i])
    if (c) return c
  }
  return 0
}

const exactVersion = /^\d+(?:\.\d+)*(?:[-+.]?[0-9A-Za-z.+-]+)?$/

function dedupe(deps: Dependency[]) {
  const seen = new Set<string>()
  return deps.filter(d => {
    const key = `${d.ecosystem}:${d.name}@${d.version}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function parseNpmLock(text: string): Dependency[] {
  const lock = JSON.parse(text) as Record<string, any>
  const out: Dependency[] = []
  const add = (name: unknown, version: unknown) => {
    if (typeof name !== 'string' || typeof version !== 'string' || !name || !semverPattern.test(version)) return
    out.push({ name, version, ecosystem: 'npm' })
  }
  if (lock.packages && typeof lock.packages === 'object') {
    for (const [path, entry] of Object.entries(lock.packages as Record<string, any>)) {
      if (!path || !entry || typeof entry !== 'object' || entry.link) continue
      const at = path.lastIndexOf('node_modules/')
      if (at < 0) continue
      add(entry.name ?? path.slice(at + 'node_modules/'.length), entry.version)
    }
  } else if (lock.dependencies && typeof lock.dependencies === 'object') {
    const walk = (deps: Record<string, any>) => {
      for (const [name, entry] of Object.entries(deps)) {
        if (!entry || typeof entry !== 'object') continue
        add(name, entry.version)
        if (entry.dependencies && typeof entry.dependencies === 'object') walk(entry.dependencies)
      }
    }
    walk(lock.dependencies)
  }
  return dedupe(out)
}

export function parseCargoLock(text: string): Dependency[] {
  const out: Dependency[] = []
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const body = block.split(/^\[/m)[0]
    const field = (key: string) => new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm').exec(body)?.[1]
    const name = field('name')
    const version = field('version')
    const from = field('source') ?? ''
    if (name && version && /^(?:registry|sparse)\+/.test(from)) out.push({ name, version, ecosystem: 'crates.io' })
  }
  return dedupe(out)
}

export function parseGoSum(text: string): Dependency[] {
  const out: Dependency[] = []
  for (const line of text.split(/\r?\n/)) {
    const [name, raw] = line.trim().split(/\s+/)
    if (!name || !raw || raw.endsWith('/go.mod')) continue
    const version = raw.replace(/\+incompatible$/, '')
    if (/^v\d/.test(version)) out.push({ name, version, ecosystem: 'Go' })
  }
  return dedupe(out)
}

export function parseRequirements(text: string): Dependency[] {
  const out: Dependency[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').split(';')[0].trim()
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*==\s*([^\s\\,]+)/.exec(line)
    if (m && !m[2].includes('*') && exactVersion.test(m[2])) out.push({ name: m[1], version: m[2], ecosystem: 'PyPI' })
  }
  return dedupe(out)
}

const lockfiles: { file: string; ecosystem: Ecosystem; parse: (text: string) => Dependency[] }[] = [
  { file: 'package-lock.json', ecosystem: 'npm', parse: parseNpmLock },
  { file: 'Cargo.lock', ecosystem: 'crates.io', parse: parseCargoLock },
  { file: 'go.sum', ecosystem: 'Go', parse: parseGoSum },
  { file: 'requirements.txt', ecosystem: 'PyPI', parse: parseRequirements },
]

export async function readLockfiles(homebase: string) {
  const sources: Source[] = []
  const deps: Dependency[] = []
  for (const lock of lockfiles) {
    const file = join(homebase, lock.file)
    let text: string
    try { text = await readFile(file, 'utf8') } catch { continue }
    try {
      const found = lock.parse(text)
      deps.push(...found)
      sources.push({ file, ecosystem: lock.ecosystem, packages: found.length, error: null })
    } catch (error) {
      sources.push({ file, ecosystem: lock.ecosystem, packages: 0, error: `could not parse: ${(error as Error).message}` })
    }
  }
  return { sources, deps }
}

const weights = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  UI: { N: 0.85, R: 0.62 },
  CIA: { H: 0.56, L: 0.22, N: 0 },
} as Record<string, Record<string, number>>

function roundUp(value: number) {
  const n = Math.round(value * 100_000)
  return n % 10_000 === 0 ? n / 100_000 : (Math.floor(n / 10_000) + 1) / 10
}

export function cvss3Score(vector: string) {
  if (!/^CVSS:3\.[01]\//.test(vector)) return null
  const m = Object.fromEntries(vector.split('/').slice(1).map(part => part.split(':')))
  const changed = m.S === 'C'
  const pr = ({ N: 0.85, L: changed ? 0.68 : 0.62, H: changed ? 0.5 : 0.27 } as Record<string, number>)[m.PR]
  const av = weights.AV[m.AV]
  const ac = weights.AC[m.AC]
  const ui = weights.UI[m.UI]
  const [c, i, a] = [weights.CIA[m.C], weights.CIA[m.I], weights.CIA[m.A]]
  if ([pr, av, ac, ui, c, i, a].some(v => v === undefined) || !['U', 'C'].includes(m.S)) return null
  const iss = 1 - (1 - c) * (1 - i) * (1 - a)
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15) : 6.42 * iss
  if (impact <= 0) return 0
  const exploitability = 8.22 * av * ac * pr * ui
  return roundUp(Math.min((changed ? 1.08 : 1) * (impact + exploitability), 10))
}

export function bucket(score: number): Severity {
  return score >= 9 ? 'critical' : score >= 7 ? 'high' : score >= 4 ? 'moderate' : 'low'
}

export function normalizeSeverity(value: unknown): Severity | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.trim().toLowerCase()
  if (v === 'medium' || v === 'moderate') return 'moderate'
  if (v === 'low' || v === 'high' || v === 'critical') return v
  return undefined
}

const pypiName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-')

function samePackage(affected: any, dep: Dependency) {
  const pkg = affected?.package
  if (!pkg || pkg.ecosystem !== dep.ecosystem) return false
  return dep.ecosystem === 'PyPI' ? pypiName(String(pkg.name)) === pypiName(dep.name) : pkg.name === dep.name
}

export function severityOf(vuln: any, dep: Dependency): { severity: Severity; cvss: Vulnerability['cvss'] } {
  const vectors = (Array.isArray(vuln?.severity) ? vuln.severity : []).filter((s: any) => typeof s?.score === 'string')
  const v3 = vectors.find((s: any) => /^CVSS_V3/.test(s.type)) ?? vectors.find((s: any) => /^CVSS:3/.test(s.score))
  const shown = v3 ?? vectors[0]
  const score = v3 ? cvss3Score(v3.score) : null
  const cvss = shown ? { score, vector: shown.score as string } : null
  const affected = (Array.isArray(vuln?.affected) ? vuln.affected : []).filter((a: any) => samePackage(a, dep))
  const named = normalizeSeverity(vuln?.database_specific?.severity)
    ?? affected.map((a: any) => normalizeSeverity(a?.database_specific?.severity) ?? normalizeSeverity(a?.ecosystem_specific?.severity)).find(Boolean)
  return { severity: named ?? (score !== null ? bucket(score) : 'unknown'), cvss }
}

export function fixedVersion(vuln: any, dep: Dependency) {
  const inRange: (string | null)[] = []
  const later: string[] = []
  for (const affected of Array.isArray(vuln?.affected) ? vuln.affected : []) {
    if (!samePackage(affected, dep)) continue
    for (const range of Array.isArray(affected.ranges) ? affected.ranges : []) {
      if (range?.type === 'GIT' || !Array.isArray(range?.events)) continue
      let introduced: string | null = null
      const close = (fixed: string | null, last: string | null) => {
        if (introduced === null) return
        const after = compareVersions(dep.version, introduced) >= 0
        const before = fixed !== null ? compareVersions(dep.version, fixed) < 0 : last !== null ? compareVersions(dep.version, last) <= 0 : true
        if (after && before) inRange.push(fixed)
        introduced = null
      }
      for (const event of range.events) {
        if (typeof event?.introduced === 'string') { close(null, null); introduced = event.introduced }
        else if (typeof event?.fixed === 'string') {
          if (compareVersions(event.fixed, dep.version) > 0) later.push(event.fixed)
          close(event.fixed, null)
        } else if (typeof event?.last_affected === 'string') close(null, event.last_affected)
      }
      close(null, null)
    }
  }
  const pick = (list: string[]) => list.length ? list.reduce((a, b) => compareVersions(a, b) <= 0 ? a : b) : null
  if (inRange.length) return inRange.includes(null) ? null : pick(inRange as string[])
  return pick(later)
}

const vulnUrl = (id: string) => `https://osv.dev/vulnerability/${encodeURIComponent(id)}`

export function describe(id: string, vuln: any, dep: Dependency): Vulnerability {
  const { severity, cvss } = severityOf(vuln, dep)
  return {
    id,
    aliases: (Array.isArray(vuln?.aliases) ? vuln.aliases : []).filter((a: unknown): a is string => typeof a === 'string'),
    severity,
    cvss,
    summary: typeof vuln?.summary === 'string' && vuln.summary.trim() ? vuln.summary.trim() : typeof vuln?.details === 'string' && vuln.details.trim() ? vuln.details.trim().split(/\n/)[0].slice(0, 200) : null,
    fixed: fixedVersion(vuln, dep),
    url: vulnUrl(id),
    references: (Array.isArray(vuln?.references) ? vuln.references : []).map((r: any) => r?.url).filter((u: unknown): u is string => typeof u === 'string').slice(0, 5),
    detailed: true,
    error: null,
  }
}

export function collapse(list: Vulnerability[]) {
  const groups: Vulnerability[][] = []
  for (const v of list) {
    const ids = new Set([v.id, ...v.aliases])
    const hits = groups.filter(g => g.some(w => ids.has(w.id) || w.aliases.some(a => ids.has(a))))
    const merged = [...hits.flat(), v]
    for (const h of hits) groups.splice(groups.indexOf(h), 1)
    groups.push(merged)
  }
  return groups.map(group => {
    const primary = group.find(v => v.id.startsWith('GHSA-')) ?? group[0]
    const best = group.reduce((a, b) => severityRank[b.severity] > severityRank[a.severity] ? b : a)
    const ids = new Set(group.flatMap(v => [v.id, ...v.aliases]))
    ids.delete(primary.id)
    const detailed = group.filter(v => v.detailed)
    const fixes = detailed.map(v => v.fixed)
    return {
      ...primary,
      aliases: [...ids].sort(),
      severity: best.severity,
      cvss: primary.cvss ?? group.find(v => v.cvss)?.cvss ?? null,
      summary: primary.summary ?? group.find(v => v.summary)?.summary ?? null,
      fixed: fixes.length && !fixes.includes(null) ? (fixes as string[]).reduce((a, b) => compareVersions(a, b) >= 0 ? a : b) : primary.fixed,
      references: [...new Set(group.flatMap(v => v.references))].slice(0, 5),
      detailed: detailed.length > 0,
      error: detailed.length ? null : primary.error,
    }
  }).sort((a, b) => severityRank[b.severity] - severityRank[a.severity] || a.id.localeCompare(b.id))
}

async function request(ctx: ToolContext, url: string, init: RequestInit = {}) {
  try {
    return await ctx.fetch(url, { ...init, signal: ctx.signal, headers: { accept: 'application/json', ...(init.headers ?? {}) } })
  } catch (error) {
    if (ctx.signal?.aborted) throw new KitError('failed', 'osv-scan timed out talking to api.osv.dev.')
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause
    throw new Error(`could not reach api.osv.dev: ${cause?.code ?? cause?.message ?? (error as Error).message}`)
  }
}

async function json(ctx: ToolContext, url: string, init?: RequestInit) {
  const res = await request(ctx, url, init)
  if (res.status === 404) return undefined
  if (res.status === 429) throw new Error('api.osv.dev is rate limiting requests')
  if (!res.ok) throw new Error(`api.osv.dev answered HTTP ${res.status}`)
  try { return await res.json() as Record<string, any> } catch { throw new Error('api.osv.dev returned a response that is not JSON') }
}

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i]) }
  }))
  return out
}

export async function queryBatches(ctx: ToolContext, deps: Dependency[]) {
  const ids: string[][] = []
  for (let i = 0; i < deps.length; i += batchSize) {
    const chunk = deps.slice(i, i + batchSize)
    let body: Record<string, any> | undefined
    try {
      body = await json(ctx, `${api}/querybatch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ queries: chunk.map(d => ({ package: { name: d.name, ecosystem: d.ecosystem }, version: d.version })) }),
      })
    } catch (error) {
      if (error instanceof KitError) throw error
      throw new KitError('failed', `osv-scan could not query OSV: ${(error as Error).message}.`)
    }
    const results = Array.isArray(body?.results) ? body!.results : []
    if (results.length !== chunk.length) throw new KitError('failed', `OSV answered ${results.length} results for ${chunk.length} queries.`)
    for (const r of results) ids.push((Array.isArray(r?.vulns) ? r.vulns : []).map((v: any) => String(v?.id ?? '')).filter(Boolean))
  }
  return ids
}

async function homebase(ctx: ToolContext) {
  let root = ''
  try {
    const ws = storedWorkspace(ctx.p)
    if (ws && ws.location !== 'none') root = ws.homebase
  } catch {}
  if (!root) throw new KitError('setup_required', 'Name the packages to scan, for example [{"name":"lodash","version":"4.17.15","ecosystem":"npm"}], or give this Pack a homebase with a lockfile.')
  const found = await readLockfiles(root)
  if (!found.sources.length) throw new KitError('setup_required', `The homebase (${root}) has no package-lock.json, Cargo.lock, go.sum or requirements.txt. Name the packages to scan instead.`)
  return found
}

export function countBy(deps: Dependency[]) {
  const counts: Record<string, number> = {}
  for (const d of deps) counts[d.ecosystem] = (counts[d.ecosystem] ?? 0) + 1
  return counts
}

export function summaryLines(scanned: number, counts: Record<string, number>, findings: Finding[], notes: string[]) {
  const per = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([e, n]) => `${e} ${n}`).join(', ')
  const rows = findings.flatMap(f => f.vulnerabilities.map(v => ({ f, v })))
    .sort((a, b) => severityRank[b.v.severity] - severityRank[a.v.severity] || a.f.package.localeCompare(b.f.package))
  return [
    `Scanned ${scanned} ${scanned === 1 ? 'package' : 'packages'}${per ? ` (${per})` : ''}: ${findings.length} vulnerable.`,
    ...rows.map(({ f, v }) => `⚠ ${v.severity}: ${f.package} ${f.version} — ${v.id} ${v.fixed ? `fixed in ${v.fixed}` : v.detailed ? 'no fix yet' : 'details not fetched'}`),
    ...notes,
  ]
}

export default defineExtension({
  tools: {
    'osv-scan.scan': {
      group: 'Engineering', label: 'OSV vulnerability scan', verb: 'read',
      description: 'Known vulnerabilities for exact dependency versions across npm, crates.io, Go, PyPI, RubyGems and Maven, from the free OSV.dev database. Scans the given packages, or the homebase lockfiles (package-lock.json, Cargo.lock, go.sum, requirements.txt) when none are given, and returns each vulnerable package@version with advisory ids, CVE/GHSA aliases, severity, summary and the first fixed version to upgrade to.',
      search: ['osv', 'vulnerabilities', 'cve', 'ghsa', 'security audit', 'dependency scan', 'lockfile audit', 'cargo audit', 'npm audit', 'govulncheck', 'pip audit'],
      timeoutMs: 90_000,
      input: {
        packages: z.array(z.object({
          name: z.string().trim().min(1).max(214),
          version: z.string().trim().min(1).max(128),
          ecosystem: z.enum(ecosystems),
        }).strict()).min(1).max(batchSize).optional(),
        ecosystems: z.array(z.enum(ecosystems)).min(1).optional(),
        minSeverity: z.enum(severities).optional(),
      },
      output: z.object({
        sources: z.array(source),
        scanned: z.number(),
        byEcosystem: z.record(z.string(), z.number()),
        vulnerable: z.number(),
        vulnerabilities: z.number(),
        filtered: z.number(),
        truncated: z.number(),
        notScanned: z.number(),
        findings: z.array(finding),
      }),
      run: async (args, ctx) => {
        const given = Array.isArray(args.packages) ? (args.packages as Dependency[]) : []
        let deps: Dependency[]
        let sources: Source[]
        if (given.length) {
          deps = dedupe(given.map(d => ({ name: d.name, version: d.version, ecosystem: d.ecosystem })))
          sources = [{ file: 'input', ecosystem: null, packages: deps.length, error: null }]
        } else {
          const found = await homebase(ctx)
          deps = dedupe(found.deps)
          sources = found.sources
        }
        const only = Array.isArray(args.ecosystems) ? new Set(args.ecosystems as string[]) : null
        if (only) deps = deps.filter(d => only.has(d.ecosystem))
        if (!deps.length) {
          const broken = sources.filter(s => s.error)
          if (broken.length && broken.length === sources.length) throw new KitError('failed', `osv-scan could not read any lockfile: ${broken.map(s => `${s.file} ${s.error}`).join('; ')}.`)
          throw new KitError('setup_required', `There are no exact package versions to scan${only ? ` in ${[...only].join(', ')}` : ''}. Name some, for example [{"name":"lodash","version":"4.17.15","ecosystem":"npm"}].`)
        }
        const notScanned = Math.max(0, deps.length - maxPackages)
        deps = deps.slice(0, maxPackages)
        const ids = await queryBatches(ctx, deps)
        const unique = [...new Set(ids.flat())]
        const fetchIds = unique.slice(0, maxDetails)
        const details = new Map<string, any>()
        const failures = new Map<string, string>()
        await pool(fetchIds, concurrency, async id => {
          try {
            const body = await json(ctx, `${api}/vulns/${encodeURIComponent(id)}`)
            if (body) details.set(id, body)
            else failures.set(id, 'not found on OSV')
          } catch (error) {
            if (error instanceof KitError) throw error
            failures.set(id, (error as Error).message)
          }
        })
        const truncated = unique.length - fetchIds.length
        const floor = args.minSeverity ? severityRank[String(args.minSeverity)] : 0
        let filtered = 0
        const findings: Finding[] = []
        deps.forEach((dep, i) => {
          if (!ids[i].length) return
          const listed = collapse(ids[i].map(id => details.has(id) ? describe(id, details.get(id), dep) : {
            id, aliases: [], severity: 'unknown' as const, cvss: null, summary: null, fixed: null, url: vulnUrl(id), references: [], detailed: false,
            error: failures.get(id) ?? (fetchIds.includes(id) ? null : `not fetched; osv-scan fetches details for ${maxDetails} vulnerabilities per call`),
          }))
          const kept = listed.filter(v => v.severity === 'unknown' || severityRank[v.severity] >= floor)
          filtered += listed.length - kept.length
          if (!kept.length) return
          findings.push({ package: dep.name, version: dep.version, ecosystem: dep.ecosystem, worst: kept[0].severity, vulnerabilities: kept })
        })
        findings.sort((a, b) => severityRank[b.worst] - severityRank[a.worst] || a.package.localeCompare(b.package))
        ctx.access()
        const counts = countBy(deps)
        const vulnerabilities = findings.reduce((n, f) => n + f.vulnerabilities.length, 0)
        const notes = [
          ...(filtered ? [`${filtered} below ${args.minSeverity} hidden.`] : []),
          ...(truncated ? [`${truncated} more vulnerabilities without details; osv-scan fetches ${maxDetails} per call.`] : []),
          ...(failures.size ? [`${failures.size} vulnerability ${failures.size === 1 ? 'lookup' : 'lookups'} failed.`] : []),
          ...(notScanned ? [`${notScanned} more packages not scanned; osv-scan scans ${maxPackages} at a time.`] : []),
          ...sources.filter(s => s.error).map(s => `${s.file}: ${s.error}.`),
        ]
        return {
          summary: fitSummary(summaryLines(deps.length, counts, findings, notes)),
          data: { sources, scanned: deps.length, byEcosystem: counts, vulnerable: findings.length, vulnerabilities, filtered, truncated, notScanned, findings },
          provenance: [...new Set(findings.flatMap(f => f.vulnerabilities.map(v => v.url)))].slice(0, 20),
        }
      },
    },
  },
})
