import { defineExtension, KitError, z } from 'wolfpack/extension'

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

export const providers = {
  openai: { name: 'OpenAI', host: 'status.openai.com' },
  anthropic: { name: 'Anthropic', host: 'status.claude.com' },
  github: { name: 'GitHub', host: 'www.githubstatus.com' },
  cloudflare: { name: 'Cloudflare', host: 'www.cloudflarestatus.com' },
  npm: { name: 'npm', host: 'status.npmjs.org' },
  fly: { name: 'Fly.io', host: 'status.flyio.net' },
} as const

export type ProviderKey = keyof typeof providers
export const providerKeys = Object.keys(providers) as ProviderKey[]

const day = 86_400_000
const perProviderMs = 15_000
const updateLimit = 280

const component = z.object({ name: z.string(), status: z.string() })

const incident = z.object({
  name: z.string(),
  impact: z.string(),
  status: z.string(),
  update: z.string().nullable(),
  updatedAt: z.string().nullable(),
  shortlink: z.string().nullable(),
  started: z.string().nullable(),
})

const maintenance = z.object({
  name: z.string(),
  impact: z.string(),
  status: z.string(),
  scheduledFor: z.string().nullable(),
  scheduledUntil: z.string().nullable(),
  shortlink: z.string().nullable(),
})

const report = z.object({
  key: z.enum(providerKeys as [ProviderKey, ...ProviderKey[]]),
  name: z.string(),
  page: z.string(),
  indicator: z.string().nullable(),
  description: z.string().nullable(),
  updatedAt: z.string().nullable(),
  components: z.array(component),
  incidentFeed: z.boolean(),
  incidents: z.array(incident),
  maintenances: z.array(maintenance),
  error: z.string().nullable(),
})

export type Report = z.infer<typeof report>

export function providersFrom(given: unknown, setting: unknown): ProviderKey[] {
  const raw = Array.isArray(given) && given.length ? given.map(String) : String(setting ?? '').split(/[\s,]+/)
  const keys = [...new Set(raw.map(s => s.trim().toLowerCase()).filter(Boolean))]
  if (!keys.length) return [...providerKeys]
  const unknown = keys.filter(k => !(k in providers))
  if (unknown.length) throw new KitError('failed', `Unknown provider ${unknown.join(', ')}. Use any of ${providerKeys.join(', ')}.`)
  return keys as ProviderKey[]
}

export function clip(text: string, max = updateLimit) {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  let out = ''
  for (const ch of flat) {
    if (out.length + ch.length > max - 1) break
    out += ch
  }
  return out.trimEnd() + '…'
}

const str = (v: unknown) => typeof v === 'string' && v ? v : null
const list = (v: unknown) => Array.isArray(v) ? v as Record<string, any>[] : []

function matches(filter: string | null, ...names: unknown[]) {
  if (!filter) return true
  const needle = filter.toLowerCase()
  return names.some(n => typeof n === 'string' && n.toLowerCase().includes(needle))
}

function latestUpdate(item: Record<string, any>) {
  const updates = list(item.incident_updates)
    .filter(u => typeof u.body === 'string')
    .sort((a, b) => Date.parse(b.created_at ?? b.updated_at ?? 0) - Date.parse(a.created_at ?? a.updated_at ?? 0))
  const top = updates[0]
  return { update: top ? clip(top.body) : null, updatedAt: str(top?.created_at) ?? str(item.updated_at) }
}

export function parseSummary(key: ProviderKey, body: Record<string, any>, now = Date.now(), filter: string | null = null): Report {
  const out = blank(key)
  out.indicator = str(body?.status?.indicator)
  out.description = str(body?.status?.description)
  out.updatedAt = str(body?.page?.updated_at)
  out.components = list(body?.components)
    .filter(c => c.group !== true && typeof c.name === 'string')
    .filter(c => filter ? matches(filter, c.name) : c.status !== 'operational')
    .map(c => ({ name: c.name as string, status: String(c.status ?? 'unknown') }))
  out.incidentFeed = Array.isArray(body?.incidents)
  out.incidents = list(body?.incidents)
    .filter(i => !['resolved', 'postmortem'].includes(i.status))
    .filter(i => !filter || !list(i.components).length || matches(filter, i.name, ...list(i.components).map(c => c.name)))
    .map(i => ({
      name: String(i.name ?? 'Untitled incident'),
      impact: String(i.impact ?? 'none'),
      status: String(i.status ?? 'unknown'),
      ...latestUpdate(i),
      shortlink: str(i.shortlink),
      started: str(i.started_at) ?? str(i.created_at),
    }))
  out.maintenances = list(body?.scheduled_maintenances)
    .filter(m => {
      if (m.status === 'in_progress' || m.status === 'verifying') return true
      if (m.status !== 'scheduled') return false
      const at = Date.parse(m.scheduled_for)
      return Number.isFinite(at) && at <= now + day
    })
    .filter(m => !filter || !list(m.components).length || matches(filter, m.name, ...list(m.components).map(c => c.name)))
    .map(m => ({
      name: String(m.name ?? 'Untitled maintenance'),
      impact: String(m.impact ?? 'maintenance'),
      status: String(m.status),
      scheduledFor: str(m.scheduled_for),
      scheduledUntil: str(m.scheduled_until),
      shortlink: str(m.shortlink),
    }))
  return out
}

function blank(key: ProviderKey): Report {
  const { name, host } = providers[key]
  return { key, name, page: `https://${host}`, indicator: null, description: null, updatedAt: null, components: [], incidentFeed: false, incidents: [], maintenances: [], error: null }
}

export function hasIssues(r: Report) {
  return !!r.error || (r.indicator !== null && r.indicator !== 'none') || r.incidents.length > 0 || r.maintenances.length > 0
    || r.components.some(c => c.status !== 'operational')
}

const statusWords: Record<string, string> = {
  degraded_performance: 'degraded',
  partial_outage: 'partial outage',
  major_outage: 'major outage',
  under_maintenance: 'under maintenance',
  operational: 'operational',
}

export function componentText(c: { name: string; status: string }) {
  return `${c.name} ${statusWords[c.status] ?? c.status.replace(/_/g, ' ')}`
}

export function line(r: Report, filter: string | null = null) {
  if (r.error) return `✗ ${r.name}: unavailable (${r.error})`
  const icon = hasIssues(r) ? '⚠' : '✓'
  const head = `${icon} ${r.name}: ${r.description ?? r.indicator ?? 'status unknown'}`
  const shown = filter ? r.components : r.components.filter(c => c.status !== 'operational')
  const notes: string[] = []
  if (shown.length) notes.push(shown.slice(0, 3).map(componentText).join(', ') + (shown.length > 3 ? ` +${shown.length - 3}` : ''))
  else if (filter) notes.push(`no component matches "${filter}"`)
  for (const i of r.incidents.slice(0, 2)) notes.push(`incident: ${i.name} (${i.impact}, ${i.status})`)
  if (r.incidents.length > 2) notes.push(`+${r.incidents.length - 2} incidents`)
  for (const m of r.maintenances.slice(0, 1)) notes.push(`maintenance: ${m.name} (${m.status === 'scheduled' && m.scheduledFor ? `starts ${m.scheduledFor.slice(0, 16).replace('T', ' ')} UTC` : m.status.replace(/_/g, ' ')})`)
  if (r.maintenances.length > 1) notes.push(`+${r.maintenances.length - 1} maintenances`)
  return notes.length ? `${head} — ${notes.join('; ')}` : head
}

function failureText(error: unknown, timedOut: boolean) {
  if (timedOut) return `no response within ${perProviderMs / 1000} s`
  const e = error as Error & { cause?: { code?: string; message?: string } }
  return e.cause?.code ?? e.cause?.message ?? e.message
}

export async function fetchProvider(key: ProviderKey, doFetch: typeof fetch, signal: AbortSignal | undefined, filter: string | null, now = Date.now()): Promise<Report> {
  const timeout = AbortSignal.timeout(perProviderMs)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  const url = `https://${providers[key].host}/api/v2/summary.json`
  try {
    const res = await doFetch(url, { signal: deadline, headers: { accept: 'application/json', 'user-agent': 'wolfpack-provider-status/0.1' } })
    if (!res.ok) { await res.body?.cancel().catch(() => {}); return { ...blank(key), error: `HTTP ${res.status}` } }
    let body: Record<string, any>
    try { body = await res.json() as Record<string, any> } catch { return { ...blank(key), error: 'response is not JSON' } }
    if (!body?.status || !Array.isArray(body?.components)) return { ...blank(key), error: 'response is not a Statuspage summary' }
    return parseSummary(key, body, now, filter)
  } catch (error) {
    return { ...blank(key), error: failureText(error, timeout.aborted && !signal?.aborted) }
  }
}

export default defineExtension({
  tools: {
    'provider-status.check': {
      group: 'Operations', label: 'Provider status', verb: 'read',
      description: 'Current status of the services agents depend on (OpenAI, Anthropic, GitHub, Cloudflare, npm, Fly.io) from their public status pages. Per provider: the overall indicator and description, degraded components (or every component matching `component`), active incidents with the latest update and link, and maintenance in progress or starting within 24 hours. OpenAI and Fly.io publish component status only, so incidentFeed is false for them. One unreachable status page is reported in data and never fails the call.',
      search: ['status page', 'is openai down', 'is anthropic down', 'is claude down', 'github outage', 'cloudflare outage', 'npm registry down', 'fly.io status', 'provider incident', 'service outage'],
      timeoutMs: 30_000,
      input: {
        providers: z.array(z.enum(providerKeys as [ProviderKey, ...ProviderKey[]])).max(providerKeys.length).optional(),
        component: z.string().trim().min(1).max(100).optional(),
      },
      output: z.object({ checkedAt: z.string(), component: z.string().nullable(), withIssues: z.number(), providers: z.array(report) }),
      run: async (args, ctx) => {
        const keys = providersFrom(args.providers, ctx.settings.providers)
        const filter = typeof args.component === 'string' && args.component ? args.component : null
        const checkedAt = new Date().toISOString()
        const now = Date.now()
        const reports = await Promise.all(keys.map(k => fetchProvider(k, ctx.fetch, ctx.signal, filter, now)))
        if (ctx.signal?.aborted) throw new KitError('failed', 'provider-status timed out reading status pages.')
        if (reports.every(r => r.error)) throw new KitError('failed', `provider-status could not read any status page: ${reports.map(r => `${r.name} ${r.error}`).join('; ')}.`)
        ctx.access()
        const flagged = reports.filter(hasIssues)
        return {
          summary: fitSummary(reports.map(r => line(r, filter))),
          data: { checkedAt, component: filter, withIssues: flagged.length, providers: reports },
          provenance: flagged.map(r => r.page),
        }
      },
    },
  },
})
