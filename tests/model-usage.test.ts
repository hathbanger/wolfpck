import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { carryUsage, metered, normalizeUsage, withCarried, rateLimitSummary, recordModelUsage, turnUsageTracker, usageReport, usageTaps, type CallTrace, type UsageEvent } from '../runtime/model-usage.ts'
import { mergeUsage } from '../server/console/usage.ts'

function pack(name = 'Usage') {
  const root = mkdtempSync(join(tmpdir(), 'usage-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), name)
  const thread = p.agent('Tally', 'Triage', 'T', { provider: 'codex-account', model: 'gpt-6.2-sol' })
  const member = p.one('select owner from threads where id=?', thread).owner as string
  return { root, p, member, close: () => { p.db.close(); rmSync(root, { recursive: true, force: true }) } }
}

test('usage from every provider shape normalizes to the same token counts', () => {
  assert.deepEqual(normalizeUsage({ inputTokens: 100, cachedInputTokens: 60, outputTokens: 20, reasoningOutputTokens: 5, totalTokens: 120 }),
    { input: 100, cached: 60, output: 20, reasoning: 5, total: 120 })
  assert.deepEqual(normalizeUsage({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 }),
    { input: 100, cached: 40, output: 10, reasoning: 0, total: 110 })
  assert.deepEqual(normalizeUsage({ input_tokens: 50, output_tokens: 5, input_tokens_details: { cached_tokens: 30 }, output_tokens_details: { reasoning_tokens: 2 }, total_tokens: 55 }),
    { input: 50, cached: 30, output: 5, reasoning: 2, total: 55 })
  assert.deepEqual(normalizeUsage({ prompt_tokens: 9, completion_tokens: 3 }), { input: 9, cached: 0, output: 3, reasoning: 0, total: 12 })
  assert.deepEqual(normalizeUsage({ prompt_eval_count: 7, eval_count: 2 }), { input: 7, cached: 0, output: 2, reasoning: 0, total: 9 })
  assert.deepEqual(normalizeUsage({ input: 4, output: 1, cacheRead: 2, totalTokens: 5 }), { input: 6, cached: 2, output: 1, reasoning: 0, total: 5 })
  assert.equal(normalizeUsage({}), undefined)
  assert.equal(normalizeUsage({ input_tokens: -5, output_tokens: 'x' }), undefined)
})

test('a resumed Codex thread counts only the tokens of the current turn', () => {
  const t = turnUsageTracker()
  assert.equal(t.usage(), undefined)
  t.observe({ total: { inputTokens: 1100, outputTokens: 120, totalTokens: 1220 }, last: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } })
  t.observe({ total: { inputTokens: 1400, cachedInputTokens: 200, outputTokens: 150, totalTokens: 1550 }, last: { inputTokens: 300, outputTokens: 30, totalTokens: 330 } })
  assert.deepEqual(t.usage(), { input: 400, cached: 200, output: 50, reasoning: 0, total: 450 })
})

test('plan rate limits keep only the windows Codex reports', () => {
  assert.deepEqual(rateLimitSummary({ planType: 'pro', primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_900_000_000 }, secondary: null }),
    { planType: 'pro', windows: [{ name: 'primary', usedPercent: 42, windowMinutes: 300, resetsAt: 1_900_000_000 }] })
  assert.equal(rateLimitSummary({ primary: null }), undefined)
})

test('metered calls land in the ledger, feed telemetry and roll up by model, agent, surface and tier', async (t) => {
  const { p, member, close } = pack()
  t.after(close)
  const seen: UsageEvent[] = []
  const tap = (e: UsageEvent) => void seen.push(e)
  usageTaps.add(tap)
  t.after(() => usageTaps.delete(tap))
  const call = { member, surface: 'task', provider: 'codex-account', model: 'gpt-6.2-sol' }
  const answer = await metered(p, call, async () => ({ text: 'ok', usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 100, totalTokens: 1100 },
    rateLimits: { windows: [{ name: 'primary', usedPercent: 12 }] } }))
  assert.equal(answer.text, 'ok')
  await metered(p, { ...call, model: 'gpt-6-luna', tier: 'light', effort: 'low', surface: 'handoff' }, async () => ({ usage: { input_tokens: 200, output_tokens: 20 } }))
  await assert.rejects(metered(p, { ...call, surface: 'chat' }, async () => { throw Error('provider down') }), /provider down/)
  await metered(p, { ...call, provider: 'ollama', model: 'llama3.2:3b' }, async () => ({ text: 'no usage' }))
  recordModelUsage(p, { surface: 'build', provider: 'codex-account', model: 'gpt-6.2-sol', outcome: 'ok', tokens: { input: 1, cached: 0, output: 1, reasoning: 0, total: 2 } })
  p.run('update model_usage set at=? where surface=?', Date.now() - 3 * 86_400_000, 'build')

  const r = usageReport(p, Date.now() - 86_400_000)
  assert.equal(r.totals.calls, 4)
  assert.equal(r.totals.total, 1320)
  assert.equal(r.totals.cached, 800)
  assert.equal(r.totals.failed, 1)
  assert.equal(r.totals.unmeasured, 2)
  assert.deepEqual(r.byModel.map((m) => [m.label, m.total, m.calls]), [['gpt-6.2-sol', 1100, 2], ['gpt-6-luna', 220, 1], ['llama3.2:3b', 0, 1]])
  assert.equal(r.byMember[0].label, 'Tally')
  assert.deepEqual(Object.fromEntries(r.byTier.map((g) => [g.key, g.calls])), { standard: 3, light: 1 })
  assert.equal(r.recent.find((x) => x.tier === 'light')?.effort, 'low')
  assert.equal(r.rateLimits[0].windows[0].usedPercent, 12)
  assert.ok(r.byModel[0].p50 != null)
  assert.equal(seen.length, 5)
  assert.deepEqual(seen.find((e) => e.surface === 'chat')!.outcome, 'failed')
  assert.equal(usageReport(p, Date.now() - 7 * 86_400_000).totals.calls, 5)
})

test('the console merges usage across Packs', async (t) => {
  const a = pack('North'), b = pack('South')
  t.after(() => { a.close(); b.close() })
  for (const [x, n] of [[a, 100], [b, 300]] as const)
    await metered(x.p, { member: x.member, surface: 'task', provider: 'codex-account', model: 'gpt-6.2-sol' }, async () => ({ usage: { input_tokens: n, output_tokens: 10 } }))
  const since = Date.now() - 3_600_000, until = Date.now() + 1
  const merged = mergeUsage([
    { pack: { id: a.p.id, name: 'North' }, report: usageReport(a.p, since, until) },
    { pack: { id: b.p.id, name: 'South' }, report: usageReport(b.p, since, until) },
  ], since, until)
  assert.equal(merged.totals.total, 420)
  assert.equal(merged.byModel.length, 1)
  assert.equal(merged.byModel[0].calls, 2)
  assert.deepEqual(merged.byMember.map((m) => m.label).sort(), ['Tally · North', 'Tally · South'])
  assert.equal(merged.byPack.length, 2)
  assert.equal(merged.series.reduce((s, x) => s + x.total, 0), 420)
})

test('a turn suspended for a teammate keeps its tokens and is not counted as a stopped or failed call', async (t) => {
  const { p, member, close } = pack()
  t.after(close)
  const call = { member, surface: 'build', provider: 'codex-account', model: 'gpt-6.2-sol' }
  const aborted = () => Object.assign(new DOMException('This operation was aborted', 'AbortError'),
    { usage: { inputTokens: 900, cachedInputTokens: 600, outputTokens: 40, totalTokens: 940 } })
  await assert.rejects(metered(p, call, async () => { throw aborted() }, () => true), { name: 'AbortError' })
  await assert.rejects(metered(p, call, async () => { throw aborted() }, () => false), { name: 'AbortError' })
  await assert.rejects(metered(p, call, async () => { throw Error('provider down') }, () => true), /provider down/)
  assert.deepEqual(p.rows('select outcome, total, measured from model_usage order by rowid').map((r) => [r.outcome, r.total, r.measured]),
    [['suspended', 940, 1], ['stopped', 940, 1], ['failed', 0, 0]])
  const r = usageReport(p, Date.now() - 3_600_000)
  assert.equal(r.totals.failed, 2)
  assert.equal(r.bySurface[0].failed, 2)
})

test('an aborted CLI turn records the usage observed before the stop, including earlier packet steps', async (t) => {
  const { p, member, close } = pack()
  t.after(close)
  const call = { member, surface: 'build', provider: 'claude-code', model: 'claude-sonnet-5-5' }
  const inFlight = carryUsage(new DOMException('This operation was aborted', 'AbortError'), { input: 300, cached: 200, output: 10, reasoning: 0, total: 310 })
  const stopped = withCarried(inFlight, { input: 1000, cached: 0, output: 50, reasoning: 0, total: 1050 })
  await assert.rejects(metered(p, call, async () => { throw stopped }, () => false), { name: 'AbortError' })
  assert.deepEqual(p.rows('select outcome,input,cached,output,total,measured from model_usage').map(r => [r.outcome, r.input, r.cached, r.output, r.total, r.measured]),
    [['stopped', 1300, 200, 60, 1360, 1]])
  assert.equal(carryUsage('reason', { input: 1, cached: 0, output: 0, reasoning: 0, total: 1 }), 'reason')
})

test('Antigravity cache reads beside input count toward input and total', () => {
  assert.deepEqual(normalizeUsage({ input_tokens: 29330, output_tokens: 940, reasoning_output_tokens: 0, cache_read_input_tokens: 68964 }),
    { input: 98294, cached: 68964, output: 940, reasoning: 0, total: 99234 })
})

test('a stopped call keeps the record of where its time went, and a call without one stores nothing', async () => {
  const { p, member, close } = pack()
  try {
    const call = { member, surface: 'authority', provider: 'codex-account', model: 'gpt-6.2-sol' }
    const trace: CallTrace = {}
    await assert.rejects(metered(p, { ...call, trace }, async () => {
      Object.assign(trace, { launched: 900, connected: 1300, reconnects: 1, reconnectedAt: 1500, status: 429 })
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    }))
    await metered(p, { ...call, trace: {} }, async () => ({ text: 'ok' }))
    assert.deepEqual(
      p.rows('select outcome,trace from model_usage order by rowid').map(row => [row.outcome, row.trace && JSON.parse(row.trace)]),
      [['failed', { launched: 900, connected: 1300, reconnects: 1, reconnectedAt: 1500, status: 429 }], ['ok', null]],
    )
  } finally { close() }
})
