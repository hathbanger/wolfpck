import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { normalizeUsage, recordModelUsage, spendReport, streamedCost, usageReport, type Tokens } from '../runtime/model-usage.ts'
import { mergeUsage } from '../server/console/usage.ts'
import { defaultPrices, effectivePrices, pricesPath, pricing, readPrices, writePrices } from '../server/prices.ts'
import { budgetState, spendWindows } from '../server/spend.ts'

function pack(name = 'Spend') {
  const root = mkdtempSync(join(tmpdir(), 'spend-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), name)
  const thread = p.agent('Tally', 'Triage', 'T', { provider: 'codex-account', model: 'gpt-6.2-sol' })
  const member = p.one('select owner from threads where id=?', thread).owner as string
  return { root, p, member, close: () => { p.db.close(); rmSync(root, { recursive: true, force: true }) } }
}

const tokens = (input: number, cached: number, output: number, reasoning = 0, cost?: number): Tokens =>
  ({ input, cached, output, reasoning, total: input + output, ...(cost === undefined ? {} : { cost }) })
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)

function seed(p: Pack, member: string) {
  const task = randomUUID()
  const call = (provider: string, model: string, t: Tokens, surface = 'task') =>
    recordModelUsage(p, { member, task, surface, provider, model, outcome: 'ok', tokens: t })
  call('anthropic', 'claude-sonnet-5-5', tokens(1_000_000, 400_000, 100_000, 50_000))
  call('ollama', 'llama3.2:3b', tokens(5_000, 0, 500))
  call('openai', 'gpt-6.2-sol', tokens(2_000, 1_000, 300), 'chat')
  call('codex-account', 'gpt-6.2-sol', tokens(1_000_000, 800_000, 20_000, 5_000), 'handoff')
  call('openrouter', 'qwen/qwen-4-max', tokens(10_000, 0, 1_000, 0, 0.5))
  return task
}

test('cost per call prices uncached input, cached input and output, never adds reasoning twice, and leaves unknown models unpriced', (t) => {
  const { p, member, close: done } = pack()
  t.after(done)
  seed(p, member)
  const file = { prices: { 'codex-account': { '*': { input: 1, cached: 0.1, output: 8 } } }, billing: {} }
  const r = usageReport(p, Date.now() - 3_600_000, Date.now() + 1, pricing(file))
  close(r.totals.billed, (600_000 * 2 + 400_000 * 0.1 + 100_000 * 10) / 1e6 + 0.5)
  close(r.totals.equivalent, (200_000 * 1 + 800_000 * 0.1 + 20_000 * 8) / 1e6)
  assert.equal(r.totals.unpriced, 2_300)
  const model = (provider: string) => r.byModel.find((m: any) => m.provider === provider) as any
  close(model('anthropic').billed, 2.24)
  assert.equal(model('anthropic').billing, 'token')
  assert.equal(model('ollama').billed, 0)
  assert.equal(model('ollama').unpriced, 0)
  assert.equal(model('openai').unpriced, 2_300)
  assert.equal(model('openai').billed, 0)
  close(model('openrouter').billed, 0.5)
  assert.equal(model('codex-account').billing, 'subscription')
  assert.equal(model('codex-account').billed, 0)
  close(model('codex-account').equivalent, 0.44)
  close(r.bySurface.find((g) => g.key === 'handoff')!.equivalent, 0.44)
  assert.equal(r.bySurface.find((g) => g.key === 'chat')!.unpriced, 2_300)
  close(r.byMember[0].billed, 2.74)
  close(r.byTier[0].equivalent, 0.44)
  close(r.series.reduce((s: number, x: any) => s + x.billed, 0), 2.74)
  close(r.topTasks[0].billed, 2.74)
  close(r.topTasks[0].equivalent, 0.44)
  assert.equal(r.topTasks[0].unpriced, 2_300)
  assert.equal(r.recent.find((x: any) => x.provider === 'openai')!.usd, null)
  close(r.recent.find((x: any) => x.provider === 'openrouter')!.usd, 0.5)
})

test('an exact model price wins over the provider wildcard, and without a table every call is unpriced', (t) => {
  const { p, member, close: done } = pack()
  t.after(done)
  recordModelUsage(p, { member, surface: 'task', provider: 'openai', model: 'gpt-6.2-sol', outcome: 'ok', tokens: tokens(1_000_000, 0, 0) })
  recordModelUsage(p, { member, surface: 'task', provider: 'openai', model: 'gpt-6-luna', outcome: 'ok', tokens: tokens(1_000_000, 0, 0) })
  const file = { prices: { openai: { '*': { input: 1, cached: 0, output: 0 }, 'gpt-6.2-sol': { input: 3, cached: 0, output: 0 } } }, billing: {} }
  const r = usageReport(p, Date.now() - 3_600_000, Date.now() + 1, pricing(file))
  close(r.byModel.find((m: any) => m.model === 'gpt-6.2-sol')!.billed, 3)
  close(r.byModel.find((m: any) => m.model === 'gpt-6-luna')!.billed, 1)
  close(r.totals.billed, 4)
  const bare = usageReport(p, Date.now() - 3_600_000, Date.now() + 1)
  assert.equal(bare.totals.billed, 0)
  assert.equal(bare.totals.unpriced, 2_000_000)
})

test('billed spend and API-equivalent value stay apart, and a provider can be reclassified', (t) => {
  const { p, member, close: done } = pack()
  t.after(done)
  seed(p, member)
  const file = { prices: { 'codex-account': { 'gpt-6.2-sol': { input: 1, cached: 0.1, output: 8 } } }, billing: { anthropic: 'subscription' as const } }
  const r = usageReport(p, Date.now() - 3_600_000, Date.now() + 1, pricing(file))
  close(r.totals.billed, 0.5)
  close(r.totals.equivalent, 2.24 + 0.44)
  const unknown = { prices: [{ provider: 'claude-account', model: '*', input: 1, cached: 0, output: 0 }], billing: {} }
  recordModelUsage(p, { member, surface: 'task', provider: 'claude-account', model: 'any', outcome: 'ok', tokens: tokens(1_000_000, 0, 0) })
  const s = spendReport(p, { all: 0 }, Date.now() + 1, unknown)
  close(s.all.billed, 0.5)
  close(s.all.equivalent, 1)
})

test('spend windows sum each range separately', (t) => {
  const { p, member, close: done } = pack()
  t.after(done)
  const file = pricing({ prices: {}, billing: {} })
  recordModelUsage(p, { member, surface: 'task', provider: 'anthropic', model: 'claude-opus-5-5', outcome: 'ok', tokens: tokens(1_000_000, 0, 0) })
  recordModelUsage(p, { member, surface: 'task', provider: 'anthropic', model: 'claude-opus-5-5', outcome: 'ok', tokens: tokens(0, 0, 1_000_000) })
  p.run("update model_usage set at=? where output>0", Date.now() - 10 * 86_400_000)
  const s = spendReport(p, { week: Date.now() - 7 * 86_400_000, month: Date.now() - 30 * 86_400_000 }, Date.now() + 1, file)
  close(s.week.billed, 4)
  close(s.month.billed, 24)
  const w = spendWindows(new Date(2026, 11, 13, 15, 30))
  assert.equal(w.today, new Date(2026, 11, 13).getTime())
  assert.equal(w.calendarMonth, new Date(2026, 11, 1).getTime())
  assert.equal(w.month, new Date(2026, 11, 13, 15, 30).getTime() - 30 * 86_400_000)
})

test('usage from Pi and the Anthropic API counts cache reads inside input, and OpenRouter reports its own cost', () => {
  assert.deepEqual(normalizeUsage({ input: 100, output: 10, cacheRead: 300, cacheWrite: 50, totalTokens: 460, cost: { total: 0 } }),
    { input: 450, cached: 300, output: 10, reasoning: 0, total: 460 })
  assert.deepEqual(normalizeUsage({ input_tokens: 20, cache_read_input_tokens: 500, cache_creation_input_tokens: 80, output_tokens: 7 }),
    { input: 600, cached: 500, output: 7, reasoning: 0, total: 607 })
  assert.deepEqual(normalizeUsage({ prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 600 }, completion_tokens_details: { reasoning_tokens: 20 }, cost: 0.0123, is_byok: false }),
    { input: 1000, cached: 600, output: 50, reasoning: 20, total: 1050, cost: 0.0123 })
  assert.equal(normalizeUsage({ prompt_tokens: 10, completion_tokens: 1, cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: 0.02 } })!.cost, 0.021)
  assert.equal(normalizeUsage({ prompt_tokens: 10, completion_tokens: 1, cost: 0.001, is_byok: true })!.cost, undefined)
  const sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":1,"cost":0.004}}\n\ndata: [DONE]\n'
  assert.equal(streamedCost(sse), 0.004)
  assert.equal(streamedCost('{"usage":{"prompt_tokens":5,"cost":0.25}}'), 0.25)
  assert.equal(streamedCost('data: {"usage":{"prompt_tokens":5}}\n'), undefined)
})

test('an OpenRouter cost lands in the nullable cost column and wins over the price table', (t) => {
  const { p, member, close: done } = pack()
  t.after(done)
  recordModelUsage(p, { member, surface: 'task', provider: 'openrouter', model: 'qwen/qwen-4-max', outcome: 'ok', tokens: tokens(1_000_000, 0, 0, 0, 0.07) })
  recordModelUsage(p, { member, surface: 'task', provider: 'openrouter', model: 'qwen/qwen-4-max', outcome: 'ok', tokens: tokens(1_000_000, 0, 0) })
  assert.deepEqual(p.rows('select cost from model_usage order by rowid').map((r) => r.cost), [0.07, null])
  const r = usageReport(p, Date.now() - 3_600_000, Date.now() + 1, pricing({ prices: { openrouter: { 'qwen/qwen-4-max': { input: 1, cached: 0, output: 0 } } }, billing: {} }))
  close(r.totals.billed, 1.07)
  close(r.totals.reportedUsd, 0.07)
  assert.equal(r.totals.reportedCostCalls, 1)
  close(r.totals.estimatedMeteredUsd, 1)
  const spend = spendReport(p, { month: 0 }, Date.now()+1, pricing({prices:{openrouter:{'*':{input:1,cached:0,output:0}}},billing:{}}))
  close(spend.month.reportedUsd, 0.07)
  close(spend.month.estimatedMeteredUsd, 1)
  const subscription = spendReport(p, { month: 0 }, Date.now()+1, pricing({prices:{openrouter:{'*':{input:1,cached:0,output:0}}},billing:{openrouter:'subscription'}}))
  close(subscription.month.equivalent, 2)
  close(subscription.month.reportedUsd, 0.07)
})

test('prices.json is validated, merged over the defaults and persisted', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'prices-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.deepEqual(readPrices(root).file, { prices: {}, billing: {} })
  for (const bad of [
    { prices: { openai: { 'gpt-6.2-sol': { input: -1, cached: 0, output: 1 } } } },
    { prices: { openai: { 'gpt-6.2-sol': { input: 1, output: 1 } } } },
    { prices: { openai: { 'gpt-6.2-sol': { input: 1, cached: 0, output: 1, extra: 2 } } } },
    { prices: { OpenAI: { x: { input: 1, cached: 0, output: 1 } } } },
    { prices: { openai: { 'bad model': { input: 1, cached: 0, output: 1 } } } },
    { billing: { openai: 'free' } },
    { monthlyBudgetUsd: 0 },
    { surprise: true },
  ]) assert.throws(() => writePrices(root, bad), JSON.stringify(bad))
  assert.equal(existsSync(pricesPath(root)), false)
  const saved = writePrices(root, {
    prices: { 'codex-account': { 'gpt-6.2-sol': { input: 1.5, cached: 0.15, output: 12 } }, anthropic: { 'claude-opus-5-5': { input: 5, cached: 0.5, output: 25 } } },
    billing: { openrouter: 'subscription' },
    monthlyBudgetUsd: 50,
  })
  assert.equal(statSync(pricesPath(root)).mode & 0o777, 0o600)
  assert.deepEqual(readPrices(root).file, saved)
  assert.deepEqual(JSON.parse(readFileSync(pricesPath(root), 'utf8')), saved)
  const rows = effectivePrices(saved)
  assert.deepEqual(rows.find((r) => r.model === 'claude-opus-5-5'), { provider: 'anthropic', model: 'claude-opus-5-5', input: 5, cached: 0.5, output: 25, source: 'override' })
  assert.equal(rows.find((r) => r.model === 'claude-haiku-5-5')!.source, 'default')
  assert.equal(rows.find((r) => r.provider === 'ollama')!.model, '*')
  assert.equal(rows.some((r) => r.provider === 'openai'), false)
  assert.equal(pricing(saved).billing.openrouter, 'subscription')
  assert.equal(pricing(saved).billing['codex-account'], 'subscription')
  assert.equal(pricing(saved).billing.anthropic, 'token')
  writeFileSync(pricesPath(root), '{"prices":{"openai":{"x":{"input":"one"}}}}')
  const broken = readPrices(root)
  assert.deepEqual(broken.file, { prices: {}, billing: {} })
  assert.match(broken.error!, /invalid/)
  mkdirSync(join(root, 'empty'))
  assert.equal(readPrices(join(root, 'empty')).error, undefined)
})

test('the default table prices the known Anthropic models and Ollama only', () => {
  assert.deepEqual(defaultPrices.anthropic['claude-opus-5-5'], { input: 4, cached: 0.2, output: 20 })
  assert.deepEqual(defaultPrices.anthropic['claude-sonnet-5-5'], { input: 2, cached: 0.1, output: 10 })
  assert.deepEqual(defaultPrices.anthropic['claude-haiku-5-5'], { input: 0.1, cached: 0.01, output: 0.5 })
  assert.deepEqual(defaultPrices.anthropic['claude-fable-5-2'], { input: 8, cached: 0.2, output: 40 })
  assert.deepEqual(defaultPrices.ollama['*'], { input: 0, cached: 0, output: 0 })
  assert.equal(defaultPrices.openai, undefined)
  assert.equal(defaultPrices['codex-account'], undefined)
})

test('the console merges spend across Packs and ranks tasks by billed spend', (t) => {
  const a = pack('North'), b = pack('South')
  t.after(() => { a.close(); b.close() })
  seed(a.p, a.member)
  recordModelUsage(b.p, { member: b.member, task: randomUUID(), surface: 'task', provider: 'anthropic', model: 'claude-haiku-5-5', outcome: 'ok', tokens: tokens(9_000_000, 0, 0) })
  const prices = pricing({ prices: {}, billing: {} })
  const since = Date.now() - 3_600_000, until = Date.now() + 1
  const merged = mergeUsage([
    { pack: { id: a.p.id, name: 'North' }, report: usageReport(a.p, since, until, prices) },
    { pack: { id: b.p.id, name: 'South' }, report: usageReport(b.p, since, until, prices) },
  ], since, until)
  close(merged.totals.billed, 2.74 + 0.9)
  close(merged.totals.reportedUsd, 0.5)
  assert.equal(merged.totals.reportedCostCalls, 1)
  close(merged.totals.estimatedMeteredUsd, 3.14)
  close(merged.byPack.find(x=>x.label==='North')!.reportedUsd, 0.5)
  assert.equal(merged.totals.equivalent, 0)
  assert.equal(merged.totals.unpriced, 2_300 + 1_020_000)
  close(merged.byPack.find((x) => x.label === 'South')!.billed, 0.9)
  close(merged.byModel.find((m) => m.key === 'anthropic:claude-sonnet-5-5')!.billed, 2.24)
  close(merged.series.reduce((s, x) => s + x.billed, 0), 3.64)
  assert.deepEqual(merged.topTasks.map((x) => x.pack), ['North', 'South'])
  assert.equal(budgetState(3, { calendarMonth: merged.totals } as any)!.exceeded, true)
  assert.equal(budgetState(5, { calendarMonth: merged.totals } as any)!.exceeded, false)
  assert.equal(budgetState(null, { calendarMonth: merged.totals } as any), null)
})
