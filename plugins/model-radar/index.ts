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

export const modelsUrl = 'https://openrouter.ai/api/v1/models'
const day = 86_400_000
const expiringDays = 30
const maxIds = 12
const topCount = 10
const needKinds = ['tools', 'reasoning', 'vision', 'structured_outputs'] as const
const sortKinds = ['price', 'context', 'newest'] as const

const model = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  created: z.string().nullable(),
  contextLength: z.number().nullable(),
  maxOutput: z.number().nullable(),
  inputPerM: z.number().nullable(),
  outputPerM: z.number().nullable(),
  input: z.array(z.string()),
  output: z.array(z.string()),
  tools: z.boolean(),
  reasoning: z.boolean(),
  structuredOutputs: z.boolean(),
  knowledgeCutoff: z.string().nullable(),
  expires: z.string().nullable(),
  expiresInDays: z.number().nullable(),
  url: z.string(),
})

export type Model = z.infer<typeof model>
export type Need = typeof needKinds[number]
export type Sort = typeof sortKinds[number]

export function perMillion(raw: unknown) {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 1e12) / 1e6
}

const strings = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null

export function normalizeModel(raw: any, now = Date.now()): Model | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  const params = strings(raw.supported_parameters)
  const created = typeof raw.created === 'number' && raw.created > 0 ? new Date(raw.created * 1000).toISOString() : null
  const expires = text(raw.expiration_date)
  const expiresAt = expires ? Date.parse(expires) : NaN
  return {
    id: raw.id,
    name: text(raw.name) ?? raw.id,
    provider: raw.id.split('/')[0].toLowerCase().replace(/^~/, ''),
    created,
    contextLength: count(raw.context_length) ?? count(raw.top_provider?.context_length),
    maxOutput: count(raw.top_provider?.max_completion_tokens),
    inputPerM: perMillion(raw.pricing?.prompt),
    outputPerM: perMillion(raw.pricing?.completion),
    input: strings(raw.architecture?.input_modalities),
    output: strings(raw.architecture?.output_modalities),
    tools: params.includes('tools'),
    reasoning: params.includes('reasoning') || params.includes('include_reasoning'),
    structuredOutputs: params.includes('structured_outputs'),
    knowledgeCutoff: text(raw.knowledge_cutoff),
    expires,
    expiresInDays: Number.isFinite(expiresAt) ? Math.ceil((expiresAt - now) / day) : null,
    url: `https://openrouter.ai/${raw.id}`,
  }
}

export function parseCatalog(body: unknown, now = Date.now()) {
  const list = (body as { data?: unknown })?.data
  if (!Array.isArray(list)) throw new KitError('failed', 'openrouter.ai returned a models list without a data array.')
  return list.map(m => normalizeModel(m, now)).filter((m): m is Model => m !== null)
}

export function providersFrom(given: unknown, setting: unknown) {
  const raw = Array.isArray(given) && given.length ? given.map(String) : String(setting ?? '').split(/[\s,]+/)
  const providers = [...new Set(raw.map(s => s.trim().toLowerCase().replace(/\/+$/, '')).filter(Boolean))]
  for (const p of providers) if (!/^[a-z0-9][a-z0-9._\/:-]*$/.test(p)) throw new KitError('failed', `"${p}" is not an OpenRouter provider prefix. Use ids like openai, anthropic or meta-llama.`)
  if (providers.length > 20) throw new KitError('failed', `model-radar filters on up to 20 providers at a time; got ${providers.length}.`)
  return providers
}

export function matchesProviders(m: Model, providers: string[]) {
  if (!providers.length) return true
  const id = m.id.toLowerCase().replace(/^~/, '')
  return providers.some(p => p.includes('/') ? id.startsWith(p) : m.provider === p)
}

export function newModels(models: Model[], days: number, providers: string[], now = Date.now()) {
  const since = now - days * day
  return models
    .filter(m => m.created && Date.parse(m.created) >= since && matchesProviders(m, providers))
    .sort((a, b) => Date.parse(b.created!) - Date.parse(a.created!) || a.id.localeCompare(b.id))
}

export function expiringSoon(models: Model[], providers: string[], within = expiringDays) {
  return models
    .filter(m => m.expiresInDays !== null && m.expiresInDays <= within && matchesProviders(m, providers))
    .sort((a, b) => a.expiresInDays! - b.expiresInDays! || a.id.localeCompare(b.id))
}

export function meetsNeeds(m: Model, needs: readonly Need[]) {
  return needs.every(need =>
    need === 'tools' ? m.tools
      : need === 'reasoning' ? m.reasoning
        : need === 'vision' ? m.input.includes('image')
          : m.structuredOutputs)
}

export function blendedPrice(m: Model) {
  return m.inputPerM === null || m.outputPerM === null ? null : m.inputPerM + m.outputPerM
}

export function sortModels(models: Model[], sort: Sort) {
  const newest = (a: Model, b: Model) => (b.created ? Date.parse(b.created) : 0) - (a.created ? Date.parse(a.created) : 0)
  const key = (m: Model) => sort === 'price' ? blendedPrice(m) : sort === 'context' ? m.contextLength : null
  return [...models].sort((a, b) => {
    if (sort !== 'newest') {
      const x = key(a)
      const y = key(b)
      if (x === null && y !== null) return 1
      if (y === null && x !== null) return -1
      if (x !== null && y !== null && x !== y) return sort === 'price' ? x - y : y - x
    }
    return newest(a, b) || a.id.localeCompare(b.id)
  })
}

export function findModels(models: Model[], queries: string[]) {
  const picked = new Map<string, Model>()
  const matches: { query: string; ids: string[] }[] = []
  const missing: string[] = []
  const groups: Model[][] = []
  for (const raw of queries) {
    const q = raw.trim().toLowerCase()
    const exact = models.filter(m => m.id.toLowerCase() === q)
    const hits = exact.length ? exact : models.filter(m => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
    if (!hits.length) { missing.push(raw); continue }
    matches.push({ query: raw, ids: hits.map(m => m.id) })
    groups.push(hits)
    for (const m of hits) picked.set(m.id, m)
  }
  return { models: [...picked.values()], groups, matches, missing }
}

export function pickFair(groups: Model[][], cap: number) {
  const picked = new Map<string, Model>()
  const cursors = groups.map(() => 0)
  let progress = true
  while (picked.size < cap && progress) {
    progress = false
    for (let g = 0; g < groups.length && picked.size < cap; g++) {
      while (cursors[g] < groups[g].length && picked.has(groups[g][cursors[g]].id)) cursors[g]++
      if (cursors[g] < groups[g].length) { const m = groups[g][cursors[g]++]; picked.set(m.id, m); progress = true }
    }
  }
  return [...picked.values()]
}

export function formatTokens(n: number | null) {
  if (n === null) return '?'
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`
  return String(n)
}

const dollars = (n: number) => `$${+n.toPrecision(3)}`

export function formatPrice(m: Model) {
  if (m.inputPerM === 0 && m.outputPerM === 0) return 'free'
  if (m.inputPerM === null && m.outputPerM === null) return 'price unknown'
  return `${m.inputPerM === null ? '?' : dollars(m.inputPerM)}/${m.outputPerM === null ? '?' : dollars(m.outputPerM)} per 1M`
}

export function line(m: Model) {
  const extras = [
    m.tools ? 'tools' : '',
    m.reasoning ? 'reasoning' : '',
    m.input.includes('image') ? 'vision' : '',
    m.expiresInDays !== null && m.expiresInDays <= expiringDays ? `expires ${m.expires}` : '',
  ].filter(Boolean)
  return `${m.id} ${formatTokens(m.contextLength)} ctx ${formatPrice(m)}${extras.length ? ', ' + extras.join(', ') : ''}`
}

export async function loadModels(ctx: Pick<ToolContext, 'fetch' | 'signal'>, now = Date.now()) {
  let res: Response
  try {
    res = await ctx.fetch(modelsUrl, { signal: ctx.signal, headers: { accept: 'application/json', 'user-agent': 'wolfpack-model-radar/0.1' } })
  } catch (error) {
    if (ctx.signal?.aborted) throw new KitError('failed', 'model-radar timed out fetching the OpenRouter models list.')
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause
    throw new KitError('failed', `could not reach openrouter.ai: ${cause?.code ?? cause?.message ?? (error as Error).message}`)
  }
  if (res.status === 429) throw new KitError('failed', 'openrouter.ai is rate limiting requests; try again shortly.')
  if (!res.ok) throw new KitError('failed', `openrouter.ai answered HTTP ${res.status} for the models list.`)
  let body: unknown
  try { body = await res.json() } catch { throw new KitError('failed', 'openrouter.ai returned a models list that is not JSON.') }
  return parseCatalog(body, now)
}

const scope = (providers: string[]) => providers.length ? providers.join(', ') : 'all providers'

function expiringLine(expiring: Model[]) {
  const shown = expiring.slice(0, 3).map(m => `${m.id} (${m.expires})`).join(', ')
  return `Expiring within ${expiringDays} days: ${shown}${expiring.length > 3 ? `, +${expiring.length - 3} more` : ''}.`
}

const providersInput = z.array(z.string().trim().min(1).max(80)).max(20).optional()

export default defineExtension({
  tools: {
    'model-radar.new': {
      group: 'Research', label: 'New AI models', verb: 'read',
      description: 'New LLMs on OpenRouter. Lists models added in the last `days` (default 14, up to 90), newest first, optionally only from some providers (id prefixes such as openai, anthropic, google, x-ai, deepseek, qwen, mistralai, meta-llama). Each model has its id, name, created date, context length, max output tokens, USD price per 1M input and output tokens, input and output modalities, and tool, reasoning and structured output support. Also lists models from those providers that OpenRouter will retire within 30 days.',
      search: ['new models', 'new llms', 'model releases', 'openrouter', 'model pricing', 'latest ai models', 'deprecated models'],
      timeoutMs: 60_000,
      input: {
        days: z.number().int().min(1).max(90).default(14),
        providers: providersInput,
      },
      output: z.object({
        checkedAt: z.string(),
        days: z.number(),
        providers: z.array(z.string()),
        catalogSize: z.number(),
        count: z.number(),
        models: z.array(model),
        expiring: z.array(model),
      }),
      run: async (args, ctx) => {
        const providers = providersFrom(args.providers, ctx.settings.providers)
        const days = Number(args.days ?? 14)
        const now = Date.now()
        const all = await loadModels(ctx, now)
        ctx.access()
        const models = newModels(all, days, providers, now)
        const expiring = expiringSoon(all, providers)
        const head = models.length
          ? `${models.length} new ${models.length === 1 ? 'model' : 'models'} in ${days} days (${scope(providers)}):`
          : `No new models in ${days} days (${scope(providers)}).`
        return {
          summary: fitSummary([head, ...(expiring.length ? [expiringLine(expiring)] : []), ...models.map(line)]),
          data: { checkedAt: new Date(now).toISOString(), days, providers, catalogSize: all.length, count: models.length, models, expiring },
          provenance: models.slice(0, 10).map(m => m.url),
        }
      },
    },
    'model-radar.compare': {
      group: 'Research', label: 'Compare AI models', verb: 'read',
      description: 'Compare LLMs on OpenRouter side by side: context length, max output, USD price per 1M input and output tokens, modalities, and tool, reasoning and structured output support. Give `ids` (exact ids such as anthropic/claude-sonnet-4.5, or substrings of an id or name, up to 12) to compare those models, or omit them to get the 10 cheapest models meeting `needs` (tools, reasoning, vision for image input, structured_outputs), optionally from some `providers`. `sort` orders by price (input plus output per 1M, cheapest first), context (largest first) or newest. Free variants (ids ending :free, usually rate-limited) are included unless `paidOnly` is true.',
      search: ['compare models', 'cheapest model', 'model pricing', 'llm price per token', 'context window', 'which model supports tools', 'openrouter'],
      timeoutMs: 60_000,
      input: {
        ids: z.array(z.string().trim().min(1).max(120)).max(maxIds).optional(),
        sort: z.enum(sortKinds).default('price'),
        needs: z.array(z.enum(needKinds)).max(needKinds.length).optional(),
        providers: providersInput,
        paidOnly: z.boolean().default(false),
      },
      output: z.object({
        checkedAt: z.string(),
        sort: z.enum(sortKinds),
        needs: z.array(z.enum(needKinds)),
        providers: z.array(z.string()),
        catalogSize: z.number(),
        eligible: z.number(),
        truncated: z.number(),
        matches: z.array(z.object({ query: z.string(), ids: z.array(z.string()) })),
        missing: z.array(z.string()),
        models: z.array(model),
      }),
      run: async (args, ctx) => {
        const ids = Array.isArray(args.ids) ? [...new Set(args.ids as string[])] : []
        const needs = [...new Set(Array.isArray(args.needs) ? args.needs as Need[] : [])]
        const sort = (args.sort ?? 'price') as Sort
        const providers = ids.length ? providersFrom(args.providers, '') : providersFrom(args.providers, ctx.settings.providers)
        const now = Date.now()
        const all = await loadModels(ctx, now)
        ctx.access()
        let matches: { query: string; ids: string[] }[] = []
        let missing: string[] = []
        let pool: Model[]
        let groups: Model[][] = []
        if (ids.length) {
          const found = findModels(all, ids)
          matches = found.matches
          missing = found.missing
          pool = found.models
          groups = found.groups
        } else {
          pool = all.filter(m => !(m.expiresInDays !== null && m.expiresInDays < 0))
          if (sort === 'price') pool = pool.filter(m => blendedPrice(m) !== null)
        }
        if (args.paidOnly === true) pool = pool.filter(m => blendedPrice(m) !== 0)
        const fits = (m: Model) => meetsNeeds(m, needs) && matchesProviders(m, providers)
        const eligible = sortModels(pool.filter(fits), sort)
        const models = ids.length
          ? sortModels(pickFair(groups.map(g => sortModels(g.filter(fits), sort)), maxIds), sort)
          : eligible.slice(0, topCount)
        const truncated = eligible.length - models.length
        const by = sort === 'price' ? 'price' : sort === 'context' ? 'context length' : 'newest first'
        const needText = needs.length ? ` with ${needs.join(', ')}` : ''
        const head = ids.length
          ? `Compared ${models.length} ${models.length === 1 ? 'model' : 'models'}${needText} by ${by}${truncated ? ` (${truncated} more matches not shown; use exact ids)` : ''}:`
          : `${models.length} ${sort === 'price' ? 'cheapest' : sort === 'context' ? 'largest-context' : 'newest'} ${models.length === 1 ? 'model' : 'models'}${needText} (${scope(providers)}; ${eligible.length} qualify):`
        const lines = [
          models.length ? head : ids.length ? `No models matched${needText}.` : `No models${needText} (${scope(providers)}).`,
          ...(missing.length ? [`No match for: ${missing.join(', ')}.`] : []),
          ...models.map(line),
        ]
        return {
          summary: fitSummary(lines),
          data: { checkedAt: new Date(now).toISOString(), sort, needs, providers, catalogSize: all.length, eligible: eligible.length, truncated, matches, missing, models },
          provenance: models.slice(0, 10).map(m => m.url),
        }
      },
    },
  },
})
