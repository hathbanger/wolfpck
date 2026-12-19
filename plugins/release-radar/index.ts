import { defineExtension, KitError, z, type ToolContext } from 'wolfpack/extension'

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

const api = 'https://api.github.com'
const day = 86_400_000
const maxRepos = 15
const perPage = 10
const maxPages = 3
const concurrency = 4
const bodyScan = 20_000
const highlightLength = 160
const highlightCount = 5
export const defaultRepos = 'openai/codex, electron/electron, nodejs/node'

const release = z.object({
  tag: z.string(),
  name: z.string(),
  published: z.string().nullable(),
  prerelease: z.boolean(),
  url: z.string(),
  highlights: z.array(z.string()),
  breaking: z.boolean(),
})

const repoReport = z.object({
  repo: z.string(),
  url: z.string(),
  releases: z.array(release),
  latest: release.nullable(),
  breaking: z.boolean(),
  truncated: z.boolean(),
  rateLimited: z.boolean(),
  error: z.string().nullable(),
})

export type Release = z.infer<typeof release>
export type RepoReport = z.infer<typeof repoReport>
type Raw = Record<string, any>

const repoPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/

export function normalizeRepo(raw: string) {
  const text = raw.trim().replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '')
  const [owner, name] = text.split('/')
  const repo = owner && name ? `${owner}/${name}` : text
  if (!repoPattern.test(repo) || repo.split('/')[1] === '.' || repo.split('/')[1] === '..') {
    throw new KitError('failed', `"${raw}" is not a GitHub repository. Use owner/repo, for example nodejs/node.`)
  }
  return repo
}

export function reposFrom(given: unknown, setting: unknown) {
  const raw = Array.isArray(given) && given.length ? given.map(String) : String(setting ?? defaultRepos).split(/[\s,]+/)
  const seen = new Set<string>()
  const repos = raw.map(s => s.trim()).filter(Boolean).map(normalizeRepo).filter(r => !seen.has(r.toLowerCase()) && seen.add(r.toLowerCase()))
  if (!repos.length) throw new KitError('setup_required', 'Pass one or more repositories as owner/repo, or set default repositories in the release-radar settings.')
  if (repos.length > maxRepos) throw new KitError('failed', `release-radar checks up to ${maxRepos} repositories at a time; got ${repos.length}.`)
  return repos
}

export function cleanLine(line: string, max = highlightLength) {
  const text = line
    .replace(/<[^>]+>/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/(^|\s)[*_](\S[^*_]*\S|\S)[*_](?=\s|$|[.,;:!?])/g, '$1$2')
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, '$1')
    .replace(/^\[[0-9a-f]{7,40}\]\s*[-–]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length <= max) return text
  return text.slice(0, max - 1).trimEnd() + '…'
}

export function highlights(body: string | null | undefined, count = highlightCount) {
  const lines = String(body ?? '').slice(0, bodyScan).replace(/\r/g, '').split('\n')
  const skip = /^(?:release notes for |full changelog|\*\*full changelog|new contributors|what's changed$|changelog$|commits$)/i
  const picked: string[] = []
  const plain: string[] = []
  let fenced = false
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) { fenced = !fenced; continue }
    if (fenced || !raw.trim() || /^\s*(?:[-*_]\s*){3,}$/.test(raw) || /^\s*\|/.test(raw)) continue
    const marked = /^\s{0,3}#{1,6}\s+\S/.test(raw) || /^\s*(?:[-*+•]|\d+[.)])\s+\S/.test(raw)
    const text = cleanLine(raw)
    if (!text || skip.test(text)) continue
    if (marked) { picked.push(text); if (picked.length >= count) break }
    else if (plain.length < count) plain.push(text)
  }
  return picked.length ? picked : plain
}

const breakingPattern = /\bbreaking\b|\bmigrat(?:e|es|ed|ing|ion|ions)\b|\bremoved\b|\bdeprecat(?:e|es|ed|ion|ions)\b/i

export function isBreaking(...texts: (string | null | undefined)[]) {
  return texts.some(t => breakingPattern.test(String(t ?? '').slice(0, bodyScan)))
}

export function age(iso: string | null, now = Date.now()) {
  if (!iso) return 'date unknown'
  const ms = now - Date.parse(iso)
  if (!Number.isFinite(ms)) return 'date unknown'
  if (ms < 3_600_000) return 'just now'
  if (ms < day) return `${Math.floor(ms / 3_600_000)}h ago`
  if (ms < 60 * day) return `${Math.floor(ms / day)}d ago`
  if (ms < 730 * day) return `${Math.floor(ms / (30 * day))}mo ago`
  return `${Math.floor(ms / (365 * day))}y ago`
}

export function rateLimitMessage(headers: Headers, now = Date.now()) {
  const retry = Number(headers.get('retry-after'))
  const reset = Number(headers.get('x-ratelimit-reset'))
  let at: number | undefined
  if (Number.isFinite(retry) && retry > 0) at = now + retry * 1000
  else if (Number.isFinite(reset) && reset > 0) at = reset * 1000
  if (at === undefined) return 'GitHub rate limit reached; try again later or set GITHUB_TOKEN'
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000))
  const clock = new Date(at).toISOString().slice(11, 16)
  return `GitHub rate limit reached; resets in ${minutes} min (${clock} UTC)`
}

export function isRateLimited(res: Response) {
  if (res.status === 429) return true
  if (res.status !== 403) return false
  return res.headers.get('x-ratelimit-remaining') === '0' || res.headers.has('retry-after')
}

const prereleaseTag = /[-.](?:alpha|beta|rc|canary|nightly|next|preview|pre|dev)(?:[.\d-]|$)/i

export function isPrereleaseTag(tag: string) {
  return prereleaseTag.test(tag)
}

export function toRelease(raw: Raw): Release {
  const tag = String(raw.tag_name ?? '')
  const name = String(raw.name ?? '').trim() || tag
  return {
    tag,
    name,
    published: typeof raw.published_at === 'string' ? raw.published_at : typeof raw.created_at === 'string' ? raw.created_at : null,
    prerelease: raw.prerelease === true || isPrereleaseTag(tag),
    url: String(raw.html_url ?? ''),
    highlights: highlights(raw.body),
    breaking: isBreaking(name, raw.body),
  }
}

class Failure extends Error {
  rateLimited: boolean
  constructor(message: string, rateLimited = false) { super(message); this.rateLimited = rateLimited }
}

function headersFor(ctx: ToolContext) {
  const token = ctx.secret('GITHUB_TOKEN')?.trim()
  return {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'wolfpack-release-radar/0.1',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  }
}

async function get(ctx: ToolContext, path: string) {
  let res: Response
  try {
    res = await ctx.fetch(`${api}${path}`, { signal: ctx.signal, headers: headersFor(ctx) })
  } catch (error) {
    if (ctx.signal?.aborted) throw new KitError('failed', 'release-radar timed out talking to the GitHub API.')
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause
    throw new Failure(`could not reach api.github.com: ${cause?.code ?? cause?.message ?? (error as Error).message}`)
  }
  if (isRateLimited(res)) { await res.body?.cancel().catch(() => {}); throw new Failure(rateLimitMessage(res.headers), true) }
  if (res.status === 404) { await res.body?.cancel().catch(() => {}); return undefined }
  if (res.status === 401) { await res.body?.cancel().catch(() => {}); throw new Failure('GitHub rejected GITHUB_TOKEN (HTTP 401)') }
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Failure(`GitHub answered HTTP ${res.status}`) }
  try { return await res.json() as unknown } catch { throw new Failure('GitHub returned a response that is not JSON') }
}

const byDate = (a: Release, b: Release) => Date.parse(b.published ?? '') - Date.parse(a.published ?? '') || 0

export function selectReleases(raw: Raw[], days: number, includePrereleases: boolean, now = Date.now(), full = raw.length >= perPage) {
  const all = raw.filter(r => r && r.draft !== true).map(toRelease).sort(byDate)
  const wanted = all.filter(r => includePrereleases || !r.prerelease)
  const since = now - days * day
  const releases = wanted.filter(r => r.published !== null && Date.parse(r.published) >= since)
  const oldest = all.at(-1)
  const truncated = full && !!oldest?.published && Date.parse(oldest.published) >= since
  return { releases, latest: wanted[0] ?? null, truncated }
}

export async function inspect(ctx: ToolContext, repo: string, days: number, includePrereleases: boolean, now = Date.now()): Promise<RepoReport> {
  const out: RepoReport = {
    repo, url: `https://github.com/${repo}/releases`, releases: [], latest: null, breaking: false, truncated: false, rateLimited: false, error: null,
  }
  try {
    const page: Raw[] = []
    let picked: ReturnType<typeof selectReleases> | undefined
    for (let n = 1; n <= (includePrereleases ? 1 : maxPages); n++) {
      const next = await get(ctx, `/repos/${repo}/releases?per_page=${perPage}${n > 1 ? `&page=${n}` : ''}`)
      if (next === undefined) {
        if (n > 1) break
        out.error = 'not found on GitHub (unknown or private repository)'
        return out
      }
      if (!Array.isArray(next)) throw new Failure('GitHub returned an unexpected response')
      page.push(...next)
      picked = selectReleases(page, days, includePrereleases, now, next.length >= perPage)
      if (!picked.truncated) break
    }
    out.releases = picked!.releases
    out.latest = picked!.latest
    out.truncated = picked!.truncated
    if (!out.latest && !includePrereleases && page.length >= perPage) {
      const latest = await get(ctx, `/repos/${repo}/releases/latest`)
      if (latest && typeof latest === 'object' && !Array.isArray(latest)) out.latest = toRelease(latest as Raw)
    }
    out.breaking = out.releases.some(r => r.breaking)
  } catch (error) {
    if (error instanceof KitError) throw error
    out.error = (error as Error).message
    out.rateLimited = error instanceof Failure && error.rateLimited
  }
  return out
}

export function line(r: RepoReport, days: number, now = Date.now()) {
  if (r.error) return `✗ ${r.repo}: ${r.error}`
  const window = `${days} ${days === 1 ? 'day' : 'days'}`
  if (r.releases.length) {
    const head = r.releases[0]
    const count = `${r.releases.length}${r.truncated ? '+' : ''} ${r.releases.length === 1 && !r.truncated ? 'release' : 'releases'}`
    return `${r.repo}: ${count} in ${window}, latest ${head.tag} (${age(head.published, now)})${r.breaking ? ' ⚠ breaking' : ''}`
  }
  if (r.latest) return `${r.repo}: nothing new in ${window} (latest ${r.latest.tag}, ${age(r.latest.published, now)})`
  return `${r.repo}: no releases published`
}

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i]) }
  }))
  return out
}

export default defineExtension({
  tools: {
    'release-radar.check': {
      group: 'Engineering', label: 'Release radar', verb: 'read',
      description: 'What upstream projects shipped recently. For each GitHub repository (owner/repo, or the default list in settings) returns the releases published in the last N days (tag, name, date, prerelease, URL, the first few highlight lines of the notes and a breaking flag when the notes mention breaking changes, migration, removals or deprecations) and the latest release overall. Uses the public GitHub REST API; per-repository failures such as unknown repositories or rate limits are reported in data.',
      search: ['release notes', 'what shipped', 'new release', 'changelog', 'github releases', 'upstream updates', 'breaking changes', 'latest version'],
      timeoutMs: 60_000,
      input: {
        repos: z.array(z.string().trim().min(1).max(200)).max(maxRepos).optional(),
        days: z.number().int().min(1).max(90).default(14),
        includePrereleases: z.boolean().default(false),
      },
      output: z.object({
        checkedAt: z.string(),
        days: z.number(),
        includePrereleases: z.boolean(),
        authenticated: z.boolean(),
        failed: z.number(),
        repos: z.array(repoReport),
      }),
      run: async (args, ctx) => {
        const repos = reposFrom(args.repos, ctx.settings.repos)
        const days = Number(args.days ?? 14)
        const includePrereleases = args.includePrereleases === true
        const now = Date.now()
        const reports = await pool(repos, concurrency, repo => inspect(ctx, repo, days, includePrereleases, now))
        ctx.access()
        const failed = reports.filter(r => r.error).length
        return {
          summary: fitSummary(reports.map(r => line(r, days, now))),
          data: {
            checkedAt: new Date(now).toISOString(), days, includePrereleases,
            authenticated: !!ctx.secret('GITHUB_TOKEN')?.trim(), failed, repos: reports,
          },
          provenance: reports.flatMap(r => r.releases.length ? r.releases.map(x => x.url) : r.latest ? [r.latest.url] : []).filter(Boolean).slice(0, 20),
          outcome: failed === reports.length ? 'failed' : 'ok',
        }
      },
    },
  },
})
