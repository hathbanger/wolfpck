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

const registry = 'https://registry.npmjs.org'
const downloadsApi = 'https://api.npmjs.org'
const maxPackages = 50
const staleDays = 730
const severityRank: Record<string, number> = { critical: 4, high: 3, moderate: 2, low: 1, info: 0 }

const advisory = z.object({
  id: z.number(),
  title: z.string(),
  severity: z.string(),
  url: z.string(),
  vulnerableVersions: z.string(),
})

const report = z.object({
  name: z.string(),
  source: z.enum(['input', 'dependencies', 'devDependencies', 'optionalDependencies']),
  declared: z.string().nullable(),
  current: z.string().nullable(),
  latest: z.string().nullable(),
  publishedAt: z.string().nullable(),
  daysSincePublish: z.number().nullable(),
  deprecated: z.string().nullable(),
  currentDeprecated: z.string().nullable(),
  weeklyDownloads: z.number().nullable(),
  behind: z.enum(['major', 'minor', 'patch', 'prerelease']).nullable(),
  outdated: z.boolean(),
  advisoriesFor: z.string().nullable(),
  advisories: z.array(advisory),
  attention: z.array(z.string()),
  error: z.string().nullable(),
})

type Report = z.infer<typeof report>
type Wanted = { name: string; declared: string | null; current: string | null; source: Report['source'] }
type Skipped = { name: string; declared: string; reason: string }

const namePattern = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i
const semverPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseVersion(v: string) {
  const m = semverPattern.exec(v.trim())
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] } : undefined
}

export function compareVersions(a: string, b: string) {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return 0
  for (const k of ['major', 'minor', 'patch'] as const) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    if (p === q) continue
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) return +p < +q ? -1 : 1
    if (pn !== qn) return pn ? -1 : 1
    return p < q ? -1 : 1
  }
  return 0
}

export function behind(current: string, latest: string): Report['behind'] {
  if (compareVersions(current, latest) >= 0) return null
  const x = parseVersion(current)!
  const y = parseVersion(latest)!
  return x.major !== y.major ? 'major' : x.minor !== y.minor ? 'minor' : x.patch !== y.patch ? 'patch' : 'prerelease'
}

export function minVersion(range: string) {
  const text = range.trim()
  if (!text || /^[a-z+]+:/i.test(text) || text.includes('/') || /^[*x]$|^latest$/i.test(text)) return null
  const first = text.split('||')[0].trim().split(/\s+/)[0]
  if (first.startsWith('<')) return null
  const m = /^(?:\^|~|>=|>|=|v)*\s*v?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(-[0-9A-Za-z.-]+)?$/.exec(first)
  if (!m) return null
  const part = (s: string | undefined) => (s === undefined || /[xX*]/.test(s) ? '0' : s)
  return `${m[1]}.${part(m[2])}.${part(m[3])}${m[4] ?? ''}`
}

export function parseSpec(spec: string): Wanted {
  const text = spec.trim()
  const at = text.indexOf('@', text.startsWith('@') ? 1 : 0)
  const name = at > 0 ? text.slice(0, at) : text
  const version = at > 0 ? text.slice(at + 1).trim() : ''
  if (!namePattern.test(name) || name.length > 214) throw new KitError('failed', `"${spec}" is not an npm package name. Use name or name@version, for example react@18.2.0 or @types/node@20.0.0.`)
  if (version && !minVersion(version)) throw new KitError('failed', `"${spec}" has no usable version. Use an exact version or a simple range such as ^1.2.3.`)
  return { name, declared: version || null, current: version ? minVersion(version) : null, source: 'input' }
}

export function fromPackageJson(json: Record<string, unknown>, includeDev: boolean) {
  const wanted: Wanted[] = []
  const skipped: Skipped[] = []
  const seen = new Set<string>()
  const sections: Wanted['source'][] = ['dependencies', ...(includeDev ? ['devDependencies' as const] : []), 'optionalDependencies']
  for (const section of sections) {
    const deps = json[section]
    if (!deps || typeof deps !== 'object') continue
    for (const [name, range] of Object.entries(deps as Record<string, unknown>)) {
      if (seen.has(name)) continue
      seen.add(name)
      const declared = String(range)
      const alias = /^npm:((?:@[^/@]+\/)?[^@]+)(?:@(.+))?$/.exec(declared)
      if (alias) {
        const current = alias[2] ? minVersion(alias[2]) : null
        wanted.push({ name: alias[1], declared, current, source: section })
        continue
      }
      const current = minVersion(declared)
      if (!current && !/^[*x]$|^latest$|^$/i.test(declared.trim())) { skipped.push({ name, declared, reason: 'not a registry version' }); continue }
      wanted.push({ name, declared, current, source: section })
    }
  }
  return { wanted, skipped }
}

const encodeName = (name: string) => name.replace('/', '%2f')

async function request(ctx: ToolContext, url: string, init: RequestInit = {}) {
  try {
    return await ctx.fetch(url, { ...init, signal: ctx.signal, headers: { accept: 'application/json', ...(init.headers ?? {}) } })
  } catch (error) {
    if (ctx.signal?.aborted) throw new KitError('failed', 'npm-watch timed out talking to the npm registry.')
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause
    throw new Error(`could not reach ${new URL(url).host}: ${cause?.code ?? cause?.message ?? (error as Error).message}`)
  }
}

async function json(ctx: ToolContext, url: string, init?: RequestInit) {
  const res = await request(ctx, url, init)
  if (res.status === 404) return undefined
  if (res.status === 429) throw new Error(`${new URL(url).host} is rate limiting requests`)
  if (!res.ok) throw new Error(`${new URL(url).host} answered HTTP ${res.status}`)
  try { return await res.json() as Record<string, any> } catch { throw new Error(`${new URL(url).host} returned a response that is not JSON`) }
}

async function publishDate(ctx: ToolContext, name: string, version: string) {
  const page = await json(ctx, `${registry}/-/v1/search?${new URLSearchParams({ text: name, size: '5' })}`).catch(() => undefined)
  const hit = (page?.objects ?? []).find((o: any) => o?.package?.name === name && o?.package?.version === version)
  return typeof hit?.package?.date === 'string' ? hit.package.date as string : null
}

async function weeklyDownloads(ctx: ToolContext, name: string) {
  const body = await json(ctx, `${downloadsApi}/downloads/point/last-week/${name}`).catch(() => undefined)
  return typeof body?.downloads === 'number' ? body.downloads as number : null
}

function deprecation(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : value === true ? 'deprecated' : null
}

async function inspect(ctx: ToolContext, want: Wanted, now: number): Promise<Report> {
  const out: Report = {
    name: want.name, source: want.source, declared: want.declared, current: want.current, latest: null, publishedAt: null, daysSincePublish: null,
    deprecated: null, currentDeprecated: null, weeklyDownloads: null, behind: null, outdated: false, advisoriesFor: null, advisories: [], attention: [], error: null,
  }
  try {
    const latest = await json(ctx, `${registry}/${encodeName(want.name)}/latest`)
    if (!latest) { out.error = 'not found on the npm registry'; out.attention.push('not found on the npm registry'); return out }
    out.latest = String(latest.version)
    out.deprecated = deprecation(latest.deprecated)
    const [publishedAt, downloads, currentDoc] = await Promise.all([
      publishDate(ctx, want.name, out.latest),
      weeklyDownloads(ctx, want.name),
      want.current && want.current !== out.latest ? json(ctx, `${registry}/${encodeName(want.name)}/${encodeURIComponent(want.current)}`).catch(() => null) : null,
    ])
    out.publishedAt = publishedAt
    out.daysSincePublish = publishedAt ? Math.floor((now - Date.parse(publishedAt)) / 86_400_000) : null
    out.weeklyDownloads = downloads
    if (want.current) {
      out.behind = behind(want.current, out.latest)
      out.outdated = out.behind !== null
      if (currentDoc) out.currentDeprecated = deprecation(currentDoc.deprecated)
      else if (currentDoc === undefined) out.attention.push(`version ${want.current} is not published`)
    }
    out.advisoriesFor = want.current ?? out.latest
  } catch (error) {
    if (error instanceof KitError) throw error
    out.error = (error as Error).message
  }
  return out
}

function attentionFor(r: Report) {
  const notes = [...r.attention]
  if (r.advisories.length) {
    const worst = r.advisories.reduce((a, b) => (severityRank[b.severity] ?? 0) > (severityRank[a.severity] ?? 0) ? b : a)
    notes.push(`${r.advisories.length} ${r.advisories.length === 1 ? 'advisory' : 'advisories'} for ${r.advisoriesFor}, worst ${worst.severity}: ${worst.title}`)
  }
  if (r.deprecated) notes.push(`deprecated: ${r.deprecated}`)
  else if (r.currentDeprecated) notes.push(`${r.current} is deprecated: ${r.currentDeprecated}`)
  if (r.behind) notes.push(`${r.behind} behind: ${r.current} → ${r.latest}`)
  if (r.daysSincePublish !== null && r.daysSincePublish > staleDays) notes.push(`no release in ${Math.floor(r.daysSincePublish / 365)} years`)
  if (r.error && !notes.includes(r.error)) notes.push(r.error)
  return notes
}

export function compactCount(n: number | null) {
  if (n === null) return 'n/a'
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  return String(n)
}

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i]) }
  }))
  return out
}

async function homebasePackages(ctx: ToolContext, includeDev: boolean) {
  let homebase = ''
  try {
    const ws = storedWorkspace(ctx.p)
    if (ws && ws.location !== 'none') homebase = ws.homebase
  } catch {}
  if (!homebase) throw new KitError('setup_required', 'Name the packages to check, for example ["react@18.2.0", "zod"], or give this Pack a homebase with a package.json.')
  const file = join(homebase, 'package.json')
  let text: string
  try { text = await readFile(file, 'utf8') } catch { throw new KitError('setup_required', `The homebase has no readable package.json (${file}). Name the packages to check instead.`) }
  let parsed: Record<string, unknown>
  try { parsed = JSON.parse(text) } catch { throw new KitError('failed', `${file} is not valid JSON.`) }
  return { file, ...fromPackageJson(parsed, includeDev) }
}

export default defineExtension({
  tools: {
    'npm-watch.check': {
      group: 'Engineering', label: 'npm dependency check', verb: 'read',
      description: 'Dependency intelligence for npm packages. For each package (name or name@version, or every dependency in the homebase package.json when none are given) returns the latest version, its publish date, deprecation notices, weekly downloads and known security advisories, and highlights packages that are behind the given or declared version.',
      search: ['npm', 'outdated dependencies', 'package versions', 'security advisories', 'npm audit', 'deprecated packages', 'weekly downloads'],
      timeoutMs: 60_000,
      input: {
        packages: z.array(z.string().trim().min(1).max(250)).max(maxPackages).optional(),
        includeDev: z.boolean().default(true),
      },
      output: z.object({
        source: z.string(),
        checked: z.number(),
        needAttention: z.number(),
        truncated: z.number(),
        advisoriesError: z.string().nullable(),
        packages: z.array(report),
        skipped: z.array(z.object({ name: z.string(), declared: z.string(), reason: z.string() })),
      }),
      run: async (args, ctx) => {
        const given = Array.isArray(args.packages) ? (args.packages as string[]) : []
        let wanted: Wanted[]
        let skipped: Skipped[] = []
        let source = 'input'
        if (given.length) {
          const seen = new Set<string>()
          wanted = given.map(parseSpec).filter(w => !seen.has(w.name) && seen.add(w.name))
        } else {
          const home = await homebasePackages(ctx, args.includeDev !== false)
          wanted = home.wanted
          skipped = home.skipped
          source = home.file
        }
        if (!wanted.length) throw new KitError('setup_required', 'There are no registry packages to check. Name some, for example ["react@18.2.0"].')
        const truncated = Math.max(0, wanted.length - maxPackages)
        wanted = wanted.slice(0, maxPackages)
        const now = Date.now()
        const reports = await pool(wanted, 6, w => inspect(ctx, w, now))
        if (reports.every(r => r.error && r.latest === null && !r.error.startsWith('not found'))) {
          throw new KitError('failed', `npm-watch could not check any package: ${reports[0].error}.`)
        }
        let advisoriesError: string | null = null
        const query = Object.fromEntries(reports.filter(r => r.advisoriesFor).map(r => [r.name, [r.advisoriesFor!]]))
        if (Object.keys(query).length) {
          try {
            const found = await json(ctx, `${registry}/-/npm/v1/security/advisories/bulk`, {
              method: 'POST', body: JSON.stringify(query), headers: { 'content-type': 'application/json' },
            }) ?? {}
            for (const r of reports) {
              r.advisories = ((found[r.name] ?? []) as any[]).map(a => ({
                id: Number(a.id), title: String(a.title ?? ''), severity: String(a.severity ?? 'unknown'), url: String(a.url ?? ''), vulnerableVersions: String(a.vulnerable_versions ?? ''),
              })).sort((a, b) => (severityRank[b.severity] ?? 0) - (severityRank[a.severity] ?? 0))
            }
          } catch (error) {
            if (error instanceof KitError) throw error
            advisoriesError = (error as Error).message
          }
        }
        for (const r of reports) r.attention = attentionFor(r)
        ctx.access()
        const flagged = reports.filter(r => r.attention.length)
        const fine = reports.filter(r => !r.attention.length)
        const lines = [
          `Checked ${reports.length} ${reports.length === 1 ? 'package' : 'packages'}${source === 'input' ? '' : ` from ${source}`}: ${flagged.length} need${flagged.length === 1 ? 's' : ''} attention.`,
          ...flagged.map(r => `⚠ ${r.name}${r.current ? ` ${r.current}` : ''}: ${r.attention.join('; ')}`),
          ...(fine.length ? [`OK: ${fine.map(r => `${r.name} ${r.latest} (${compactCount(r.weeklyDownloads)}/wk)`).join(', ')}`] : []),
          ...(advisoriesError ? [`Advisories unavailable: ${advisoriesError}.`] : []),
          ...(truncated ? [`${truncated} more not checked; npm-watch checks ${maxPackages} at a time.`] : []),
          ...(skipped.length ? [`Skipped ${skipped.length} non-registry ${skipped.length === 1 ? 'dependency' : 'dependencies'}: ${skipped.map(s => s.name).join(', ')}.`] : []),
        ]
        return {
          summary: fitSummary(lines),
          data: { source, checked: reports.length, needAttention: flagged.length, truncated, advisoriesError, packages: reports, skipped },
          provenance: reports.filter(r => r.latest).slice(0, 10).map(r => `https://www.npmjs.com/package/${r.name}`),
        }
      },
    },
  },
})
