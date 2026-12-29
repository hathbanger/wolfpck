import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Pack } from './store.ts'

export const modelUsageSchema = `
CREATE TABLE IF NOT EXISTS model_usage(
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, member TEXT, task TEXT, root TEXT,
  surface TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT,
  tier TEXT NOT NULL DEFAULT 'standard',
  input INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  reasoning INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
  ms INTEGER, outcome TEXT NOT NULL, measured INTEGER NOT NULL DEFAULT 1, cost REAL);
CREATE INDEX IF NOT EXISTS model_usage_at ON model_usage(at);
CREATE INDEX IF NOT EXISTS model_usage_task ON model_usage(task);
CREATE TABLE IF NOT EXISTS model_evaluation_workers(task TEXT PRIMARY KEY REFERENCES tasks ON DELETE CASCADE,binding TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS model_rate_limits(provider TEXT PRIMARY KEY, body TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS subscription_recovery_policies(member TEXT PRIMARY KEY REFERENCES agents ON DELETE CASCADE, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS subscription_quota_cooldowns(member TEXT NOT NULL REFERENCES agents ON DELETE CASCADE,provider TEXT NOT NULL,until INTEGER NOT NULL,PRIMARY KEY(member,provider));
CREATE TABLE IF NOT EXISTS subscription_recovery_tasks(task TEXT PRIMARY KEY REFERENCES tasks ON DELETE CASCADE,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS model_placement_policies(member TEXT PRIMARY KEY REFERENCES agents ON DELETE CASCADE,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS model_placement_routes(task TEXT PRIMARY KEY REFERENCES tasks ON DELETE CASCADE,member TEXT NOT NULL REFERENCES agents ON DELETE CASCADE,body TEXT NOT NULL,updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS model_placement_routes_member ON model_placement_routes(member,updated);
CREATE INDEX IF NOT EXISTS model_placement_routes_updated ON model_placement_routes(updated);
CREATE TABLE IF NOT EXISTS task_tiers(task TEXT PRIMARY KEY, tier TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS native_contexts(native TEXT PRIMARY KEY, tokens INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS native_surfaces(native TEXT PRIMARY KEY, surface TEXT NOT NULL, at INTEGER NOT NULL);`

export type Tokens = { input: number; cached: number; output: number; reasoning: number; total: number; cost?: number }
export type Tier = 'light' | 'standard'

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0)

export function normalizeUsage(raw: unknown): Tokens | undefined {
  if (!raw || typeof raw !== 'object') return
  const u = raw as Record<string, any>
  const cached = n(u.cachedInputTokens ?? u.cached_input_tokens ?? u.input_tokens_details?.cached_tokens ??
    u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? u.cacheRead ?? u.cached)
  const separate = 'cache_read_input_tokens' in u || 'cache_creation_input_tokens' in u || 'cacheRead' in u || 'cacheWrite' in u
  const written = separate ? n(u.cache_creation_input_tokens ?? u.cacheWrite) : 0
  const input = n(u.inputTokens ?? u.input_tokens ?? u.prompt_tokens ?? u.prompt_eval_count ?? u.input) + (separate ? cached + written : 0)
  const output = n(u.outputTokens ?? u.output_tokens ?? u.completion_tokens ?? u.eval_count ?? u.output)
  const reasoning = n(u.reasoningOutputTokens ?? u.reasoning_output_tokens ?? u.output_tokens_details?.reasoning_tokens ??
    u.completion_tokens_details?.reasoning_tokens ?? u.reasoning)
  const total = n(u.totalTokens ?? u.total_tokens ?? (typeof u.total === 'number' ? u.total : undefined)) || input + output
  if (!input && !output && !total) return
  const cost = reportedCost(u)
  return { input, cached, output, reasoning, total, ...(cost === undefined ? {} : { cost }) }
}

const usd = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

export function reportedCost(u: Record<string, any>): number | undefined {
  const cost = usd(u.cost)
  if (cost === undefined) return
  if (u.is_byok !== true) return cost
  const d = u.cost_details
  const upstream = usd(d?.upstream_inference_cost) ?? (usd(d?.upstream_inference_prompt_cost) !== undefined && usd(d?.upstream_inference_completions_cost) !== undefined
    ? d.upstream_inference_prompt_cost + d.upstream_inference_completions_cost : undefined)
  return upstream === undefined ? undefined : cost + upstream
}

export function streamedCost(content: string): number | undefined {
  let total: number | undefined
  for (const line of content.trimStart().startsWith('{') ? [content] : content.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5))) {
    try {
      const usage = JSON.parse(line)?.usage
      const cost = usage && typeof usage === 'object' ? reportedCost(usage) : undefined
      if (cost !== undefined) total = (total ?? 0) + cost
    } catch {}
  }
  return total
}

export function addTokens(a: Tokens | undefined, b: Tokens | undefined): Tokens | undefined {
  if (!a) return b
  if (!b) return a
  const cost = a.cost === undefined && b.cost === undefined ? undefined : (a.cost ?? 0) + (b.cost ?? 0)
  return { input: a.input + b.input, cached: a.cached + b.cached, output: a.output + b.output, reasoning: a.reasoning + b.reasoning, total: a.total + b.total, ...(cost === undefined ? {} : { cost }) }
}

// Codex app-server reports cumulative thread usage and the latest call's usage.
// The turn's own usage is the final total minus the total before the turn's first call.
export function turnUsageTracker() {
  let baseline: Tokens | undefined
  let latest: Tokens | undefined
  let context = 0
  return {
    observe(tokenUsage: unknown) {
      const t = tokenUsage as { total?: unknown; last?: unknown } | undefined
      const total = normalizeUsage(t?.total)
      if (!total) return
      const current = normalizeUsage(t?.last)
      if (current) context = current.input + current.output
      if (!baseline) {
        const last = normalizeUsage(t?.last)
        baseline = last
          ? { input: total.input - last.input, cached: total.cached - last.cached, output: total.output - last.output, reasoning: total.reasoning - last.reasoning, total: total.total - last.total }
          : { input: 0, cached: 0, output: 0, reasoning: 0, total: 0 }
      }
      latest = total
    },
    usage(): Tokens | undefined {
      if (!latest || !baseline) return
      const d = { input: latest.input - baseline.input, cached: latest.cached - baseline.cached, output: latest.output - baseline.output, reasoning: latest.reasoning - baseline.reasoning, total: latest.total - baseline.total }
      return d.total > 0 ? d : undefined
    },
    context(): number | undefined {
      return context || undefined
    },
  }
}

export const threadRolloverTokens = 48_000

/** Cumulative input a single Codex turn may read before Wolfpack compacts its thread and continues. */
export const turnInputBudget = 1_500_000
/** Checkpoints per Wolfpack turn. Past the last one the turn stops instead of compacting again. */
export const turnCheckpointLimit = 2
export type TurnCheckpoint = { thread: string; checkpoint: number; input: number; budget: number; operations: number }

export function recordThreadContext(p: Pack, native: string, tokens: number | undefined) {
  if (tokens) p.run('insert or replace into native_contexts values(?,?,?)', native, Math.round(tokens), Date.now())
}

export function recordThreadSurface(p: Pack, native: string, surface: string) {
  p.run('insert or replace into native_surfaces values(?,?,?)', native, surface, Date.now())
}

export function threadSurface(p: Pack, native: string | undefined) {
  return native ? p.rows('select surface from native_surfaces where native=?', native)[0]?.surface as string | undefined : undefined
}

export function threadOutgrown(p: Pack, native: string | undefined, limit = threadRolloverTokens) {
  return !!native && (p.rows('select tokens from native_contexts where native=?', native)[0]?.tokens ?? 0) > limit
}

export type RateLimits = { limitName?: string; planType?: string; windows: { name: string; usedPercent: number; windowMinutes?: number; resetsAt?: number }[] }

export function rateLimitSummary(raw: unknown): RateLimits | undefined {
  if (!raw || typeof raw !== 'object') return
  const r = raw as Record<string, any>
  const windows = (['primary', 'secondary'] as const).flatMap((name) => {
    const w = r[name]
    return w && typeof w.usedPercent === 'number'
      ? [{ name, usedPercent: Math.max(0, Math.min(100, w.usedPercent)), ...(n(w.windowDurationMins) ? { windowMinutes: n(w.windowDurationMins) } : {}), ...(n(w.resetsAt) ? { resetsAt: n(w.resetsAt) } : {}) }]
      : []
  })
  if (!windows.length) return
  return {
    ...(typeof r.limitName === 'string' ? { limitName: r.limitName.slice(0, 80) } : {}),
    ...(typeof r.planType === 'string' ? { planType: r.planType.slice(0, 40) } : {}),
    windows,
  }
}

export function recordRateLimits(p: Pack, provider: string, limits: RateLimits | undefined) {
  if (limits) p.run('insert or replace into model_rate_limits values(?,?,?)', provider, JSON.stringify(limits), Date.now())
}

// A stopped or suspended provider turn has still spent tokens. Carry the usage
// observed so far on the error so metered() records it with that outcome.
export function carryUsage(error: unknown, usage: Tokens | undefined) {
  if (usage && error && typeof error === 'object' && Object.isExtensible(error)) {
    Object.defineProperty(error, 'usage', { value: usage, configurable: true, writable: true })
  }
  return error
}

const carried = (error: unknown) => normalizeUsage((error as { usage?: unknown } | undefined)?.usage)
export const withCarried = (error: unknown, usage: Tokens | undefined) => carryUsage(error, addTokens(usage, carried(error)))

/** How a model call spent its time, in milliseconds from its start. It never holds what was asked or answered.
 * `status` is read from the provider's message, so it is for people to look at. Nothing may be decided from it. */
export type CallTrace = { launched?: number; connected?: number; answered?: number; reconnects?: number; reconnectedAt?: number; status?: number }

export type UsageEvent = { provider: string; model: string; surface: string; tier: Tier; outcome: string; ms?: number; tokens?: Tokens }
export const usageTaps = new Set<(e: UsageEvent) => void>()

export function recordModelUsage(p: Pack, row: {
  member?: string | null; task?: string | null; root?: string | null; surface: string; provider: string; model: string
  effort?: string | null; tier?: Tier; tokens?: Tokens; ms?: number; outcome: string; trace?: CallTrace
}) {
  const t = row.tokens
  p.run(`insert into model_usage(id,at,member,task,root,surface,provider,model,effort,tier,input,cached,output,reasoning,total,ms,outcome,measured,cost,trace)
    values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    randomUUID(), Date.now(), row.member ?? null, row.task ?? null, row.root ?? null, row.surface, row.provider, row.model,
    row.effort ?? null, row.tier ?? 'standard', t?.input ?? 0, t?.cached ?? 0, t?.output ?? 0, t?.reasoning ?? 0, t?.total ?? 0,
    row.ms === undefined ? null : Math.round(row.ms), row.outcome, t ? 1 : 0, t?.cost ?? null,
    row.trace && Object.keys(row.trace).length ? JSON.stringify(row.trace) : null)
  for (const tap of usageTaps) {
    try { tap({ provider: row.provider, model: row.model, surface: row.surface, tier: row.tier ?? 'standard', outcome: row.outcome, ms: row.ms, tokens: t }) } catch {}
  }
}

export type TierRequest = Tier | 'auto'

export function requestedTier(p: Pack, task: string): TierRequest | undefined {
  const tier = p.rows('select tier from task_tiers where task=?', task)[0]?.tier
  return tier === 'light' || tier === 'standard' || tier === 'auto' ? tier : undefined
}

export function taskTier(p: Pack, task: string, provider?: string): Tier {
  const tier = requestedTier(p, task)
  return tier === 'light' || (tier === 'auto' && !!provider && hasLightModel(p, provider)) ? 'light' : 'standard'
}

export function setTaskTier(p: Pack, task: string, tier: TierRequest | undefined) {
  if (tier) p.run('insert or replace into task_tiers values(?,?)', task, tier)
}

export function relayTurn(turn: { followup: boolean; workFollowup: boolean; handoff: boolean; requested?: TierRequest }) {
  return turn.followup && !turn.workFollowup && !turn.handoff && turn.requested !== 'standard'
}

const lightFocus = new Set(['fact', 'constraint', 'closeout'])
const workFocus = new Set(['implement', 'review'])

// Work that was handed on once already is a step in a longer job. A light model there loses the job for everyone after it.
export function handoffTier(spec: { tier?: Tier; focus?: string; mode?: string; issueTarget?: string; reviewTarget?: string }, mode?: string, handedOn = false): TierRequest | undefined {
  if (handedOn) return 'standard'
  if (spec.tier) return spec.tier
  if ((spec.mode ?? mode) === 'assign' || (spec.issueTarget && spec.focus !== 'recommendation') || spec.reviewTarget || (spec.focus && workFocus.has(spec.focus))) return 'standard'
  return spec.focus && lightFocus.has(spec.focus) ? 'auto' : undefined
}

export async function metered<R>(
  p: Pack,
  call: { member?: string | null; task?: string | null; root?: string | null; surface: string; provider: string; model: string; effort?: string | null; tier?: Tier; trace?: CallTrace },
  run: () => Promise<R>,
  suspended?: () => boolean,
): Promise<R> {
  const started = performance.now()
  const save = (outcome: string, result?: unknown) => {
    try {
      const r = result as { usage?: unknown; rateLimits?: RateLimits } | undefined
      recordModelUsage(p, { ...call, tokens: normalizeUsage(r?.usage), ms: performance.now() - started, outcome })
      if (r?.rateLimits) recordRateLimits(p, call.provider, r.rateLimits)
    } catch {}
  }
  try {
    const result = await run()
    save('ok', result)
    return result
  } catch (e) {
    const aborted = (e as Error)?.name === 'AbortError'
    save(aborted && suspended?.() ? 'suspended' : aborted ? 'stopped' : 'failed', e)
    throw e
  }
}

const lightKey = (provider: string) => 'light-model:' + provider
const defaultLight: Record<string, string> = { ollama: 'llama3.2:3b', 'codex-account': 'gpt-6-luna' }
const routineModels: Record<string, string> = { 'gpt-6.2-sol': 'gpt-6.2-astra' }

export function defaultChatModel(provider: string): string | undefined {
  if (provider === 'codex-account') return 'gpt-6.2-sol'
  return provider === 'ollama' || provider === 'codex-local' ? 'llama3.2:3b' : undefined
}

/** Every model a wolf on this binding can pick by itself in a new Pack, its own model first. */
export function newPackModels({ provider, model }: { provider: string; model: string }): string[] {
  const chat = process.env.WOLFPACK_CONVERSATION_MODEL || defaultChatModel(provider)
  const models = [model, chat, defaultLight[provider]].flatMap((m) =>
    m ? [m, ...(routineModels[m] ? [routineModels[m]] : [])] : [],
  )
  return [...new Set(models)]
}

export function lightModelSetting(p: Pack, provider: string): string | undefined {
  return p.rows('select value from owner_inputs where key=?', lightKey(provider))[0]?.value
}

export function lightModel(p: Pack, provider: string): string | undefined {
  return lightModelSetting(p, provider) ?? defaultLight[provider]
}

export function hasLightModel(p: Pack, provider: string) {
  return !!lightModel(p, provider)
}

export function setLightModel(p: Pack, provider: string, model: string | null) {
  if (model) p.run('insert or replace into owner_inputs(key,value) values(?,?)', lightKey(provider), model)
  else p.run('delete from owner_inputs where key=?', lightKey(provider))
}

// A light task keeps the provider and runs on the owner's chosen light model at low effort.
// Without a choice it uses the provider's built-in light model, or stays on the same model.
export function lightBinding<B extends { provider: string; model: string; effort?: string }>(p: Pack, binding: B): B {
  const model = lightModel(p, binding.provider)
  return model && model !== binding.model ? { ...binding, model, effort: undefined } : binding
}

export function routineTask(p: Pack, t: Record<string, any>) {
  if (!t.parent || t.executionBinding || t.issueBuild || t.scopedReview || t.buildConsultation || requestedTier(p, t.id) === 'standard') return false
  return !p.rows(`select 1 from durable_goals where root=?
    union all select 1 from events where thread=? and kind='switch' and author='owner'
    union all select 1 from switches where thread=?
    union all select 1 from background_assignments where child=?
    union all select 1 from app_build_assignments where task=?
    union all select 1 from issue_build_tasks where task=?
    union all select 1 from issue_batch_items where worker=?
    union all select 1 from consultation_pr_targets where task=?
    union all select 1 from consultation_pr_reviews where child=?
    union all select 1 from issue_batch_reviews where task=? limit 1`,
    t.root, t.thread, t.thread, t.id, t.id, t.id, t.id, t.id, t.id, t.id).length
}

export function routineBinding<B extends { model: string }>(binding: B): B {
  const model = routineModels[binding.model]
  return model ? { ...binding, model } : binding
}

const dollars = z.number().finite().min(0).max(10_000)
export const providerId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
export const modelId = z.union([z.literal('*'), z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,159}$/)])
export const priceSchema = z.strictObject({ input: dollars, cached: dollars, output: dollars })
export const billingSchema = z.enum(['token', 'subscription'])
export const pricingSchema = z.strictObject({
  prices: z.array(priceSchema.extend({ provider: providerId, model: modelId })).max(2000),
  billing: z.record(providerId, billingSchema),
}).default({ prices: [], billing: {} })
export type Price = z.infer<typeof priceSchema>
export type Billing = z.infer<typeof billingSchema>
export type Pricing = z.infer<typeof pricingSchema>

const noPricing: Pricing = { prices: [], billing: {} }

function priced(pricing: Pricing, condition: string) {
  return `with pr(provider, model, pin, pcached, pout) as materialized (select json_extract(value,'$.provider'), json_extract(value,'$.model'),
      json_extract(value,'$.input'), json_extract(value,'$.cached'), json_extract(value,'$.output') from json_each(?)),
    bl(provider, billing) as materialized (select key, value from json_each(?)),
    c as (select u.*, coalesce(b.billing, case when u.provider like '%-account' then 'subscription' else 'token' end) billing,
      (max(u.input-u.cached,0)*coalesce(e.pin,w.pin) + u.cached*coalesce(e.pcached,w.pcached) + u.output*coalesce(e.pout,w.pout))/1e6 referenceUsd,
      coalesce(u.cost, (max(u.input-u.cached,0)*coalesce(e.pin,w.pin) + u.cached*coalesce(e.pcached,w.pcached) + u.output*coalesce(e.pout,w.pout))/1e6) usd
      from model_usage u left join pr e on e.provider=u.provider and e.model=u.model
      left join pr w on w.provider=u.provider and w.model='*' and e.provider is null
      left join bl b on b.provider=u.provider ${condition})`
}

const pricingArgs = (pricing: Pricing) => [JSON.stringify(pricing.prices), JSON.stringify(pricing.billing)] as const
const money = `coalesce(sum(case when u.billing='token' then u.usd end),0) billed, coalesce(sum(case when u.billing='subscription' then u.referenceUsd end),0) equivalent,
  coalesce(sum(case when (u.billing='subscription' and u.referenceUsd is null) or (u.billing='token' and u.usd is null) then u.total end),0) unpriced,
  coalesce(sum(u.cost),0) reportedUsd, count(u.cost) reportedCostCalls,
  coalesce(sum(case when u.billing='token' and u.cost is null then u.usd end),0) estimatedMeteredUsd`

const reportBucketMs = 60_000
const reportCacheSize = 32
type ReportEntry = { revision: number; starts: number[]; until: number; value: unknown }
const reportCache = new WeakMap<Pack, Map<string, ReportEntry>>()

function sameWindowRows(p: Pack, entry: ReportEntry, starts: number[], until: number) {
  // Both SQL bounds are inclusive. Moving a lower bound drops/adds the older
  // endpoint, while moving an upper bound drops/adds the newer endpoint.
  const after = entry.until !== until && p.rows('select 1 from model_usage where at>? and at<=? limit 1',
    Math.min(entry.until, until), Math.max(entry.until, until)).length
  if (after) return false
  return starts.every((since, i) => entry.starts[i] === since || !p.rows(
    'select 1 from model_usage where at>=? and at<? limit 1',
    Math.min(entry.starts[i], since), Math.max(entry.starts[i], since)).length)
}

function cachedReport<T>(p: Pack, key: unknown[], starts: number[], until: number, compute: () => T): T {
  const revision = p.one('select coalesce(max(rowid),0) r from model_usage').r as number
  const id = JSON.stringify(key)
  let cache = reportCache.get(p)
  if (!cache) reportCache.set(p, cache = new Map())
  const hit = cache.get(id)
  if (hit?.revision === revision && sameWindowRows(p, hit, starts, until)) return hit.value as T
  const value = compute()
  cache.delete(id)
  cache.set(id, { revision, starts, until, value })
  if (cache.size > reportCacheSize) cache.delete(cache.keys().next().value!)
  return value
}
const bucket = (at: number) => Math.floor(at / reportBucketMs)

export function spendReport(p: Pack, windows: Record<string, number>, until = Date.now(), pricing: Pricing = noPricing) {
  return cachedReport(p, ['spend', Object.entries(windows).map(([name, since]) => [name, bucket(since)]), bucket(until), pricing],
    Object.values(windows), until, () => uncachedSpendReport(p, windows, until, pricing))
}

function uncachedSpendReport(p: Pack, windows: Record<string, number>, until: number, pricing: Pricing) {
  return Object.fromEntries(Object.entries(windows).map(([name, since]) =>
    [name, p.one(`${priced(pricing, 'where u.at>=? and u.at<=?')} select ${money} from c u`, ...pricingArgs(pricing), since, until) as { billed: number; equivalent: number; unpriced: number; reportedUsd: number; reportedCostCalls: number; estimatedMeteredUsd: number }]))
}

export function usageReport(p: Pack, since: number, until = Date.now(), pricing: Pricing = noPricing) {
  const seriesBucket = usageSeriesBucket(since, until)
  // Names and task descriptions can change without recording any model usage.
  const names = p.rows('select id,name from agents order by id')
  const report = cachedReport(p, ['usage', bucket(since), bucket(until), seriesBucket, pricing, names], [since], until,
    () => uncachedUsageReport(p, since, until, pricing))
  const taskInputs = new Map(p.rows(`select id,substr(coalesce(input,''),1,140) input from tasks
    where id in (select value from json_each(?))`, JSON.stringify(report.topTasks.map(t => t.task))).map(t => [t.id, t.input]))
  return {
    ...report,
    since, until,
    topTasks: report.topTasks.map<(typeof report.topTasks)[number]>(t => ({ ...t, input: taskInputs.get(t.task) ?? '' })),
    rateLimits: p.rows('select provider, body, at from model_rate_limits').map((r) => ({ provider: r.provider, at: r.at, ...JSON.parse(r.body) })),
    lightModels: p.rows("select substr(key,13) provider, value model from owner_inputs where key like 'light-model:%'"),
  }
}

function usageSeriesBucket(since: number, until: number) {
  return until - since > 2 * 86_400_000 ? 3_600_000 * 6 : until - since > 6 * 3_600_000 ? 3_600_000 : 300_000
}

function uncachedUsageReport(p: Pack, since: number, until: number, pricing: Pricing) {
  const head = priced(pricing, 'where u.at>=? and u.at<=?')
  const where = 'from c u'
  const args = [...pricingArgs(pricing), since, until] as const
  const totals = p.one(`${head} select count(*) calls, coalesce(sum(input),0) input, coalesce(sum(cached),0) cached, coalesce(sum(output),0) output,
    coalesce(sum(reasoning),0) reasoning, coalesce(sum(total),0) total, coalesce(sum(measured=0),0) unmeasured,
    coalesce(sum(outcome not in ('ok','suspended')),0) failed, ${money} ${where}`, ...args)
  type Group = { key: string; label: string; calls: number; input: number; cached: number; output: number; reasoning: number; total: number; failed: number; billed: number; equivalent: number; unpriced: number; reportedUsd: number; reportedCostCalls: number; estimatedMeteredUsd: number }
  const group = (key: string, label = key, extra = ''): Group[] => p.rows(`${head} select ${key} key, ${label} label${extra}, count(*) calls, sum(input) input, sum(cached) cached,
    sum(output) output, sum(reasoning) reasoning, sum(total) total, sum(outcome not in ('ok','suspended')) failed, ${money} ${where} group by ${key} order by total desc, calls desc limit 50`, ...args) as Group[]
  const latency = p.rows(`select model, ms from model_usage where at>=? and at<=? and ms is not null and outcome='ok' order by model, ms`, since, until)
  const byModelLatency = new Map<string, number[]>()
  for (const r of latency) byModelLatency.set(r.model, [...(byModelLatency.get(r.model) ?? []), r.ms])
  const pct = (xs: number[], q: number) => xs.length ? xs[Math.min(xs.length - 1, Math.floor(q * xs.length))] : null
  const bucket = usageSeriesBucket(since, until)
  return {
    since, until, bucket, totals,
    byModel: group("u.provider||':'||u.model", 'u.model', ', u.provider provider, u.model model, max(u.billing) billing').map((r) => ({ ...r, p50: pct(byModelLatency.get(r.label) ?? [], 0.5), p90: pct(byModelLatency.get(r.label) ?? [], 0.9) })),
    byMember: group('u.member', "coalesce((select name from agents a where a.id=u.member),'Owner and system')"),
    bySurface: group('u.surface'),
    byTier: group('u.tier'),
    series: p.rows(`${head} select (u.at/${bucket})*${bucket} t, u.model model, sum(total) total, sum(output) output, count(*) calls, ${money} ${where} group by 1,2 order by 1`, ...args),
    topTasks: p.rows(`${head} select u.task, coalesce((select name from agents a where a.id=u.member),'') member, substr(coalesce(t.input,''),1,140) input,
      count(*) calls, sum(u.total) total, sum(u.output) output, max(u.model) model, max(u.tier) tier, ${money}
      from c u left join tasks t on t.id=u.task where u.task is not null group by u.task order by billed desc, equivalent desc, total desc limit 25`, ...args),
    recent: p.rows(`${priced(pricing, 'order by u.at desc limit 60')} select u.at, u.surface, u.provider, u.model, u.effort, u.tier, u.total, u.output, u.ms, u.outcome, u.measured,
      u.billing, case when u.billing='subscription' then u.referenceUsd else u.usd end usd, u.cost reportedUsd, coalesce((select name from agents a where a.id=u.member),'') member from c u order by u.at desc`, ...pricingArgs(pricing)),
  }
}
