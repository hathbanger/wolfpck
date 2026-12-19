import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'wolfpack/extension'
import extension, {
  fitSummary, summaryLimit, blendedPrice, expiringSoon, findModels, formatPrice, formatTokens, line, matchesProviders,
  meetsNeeds, modelsUrl, newModels, normalizeModel, parseCatalog, perMillion, pickFair, providersFrom, sortModels,
} from '../index.ts'

const day = 86_400_000
const secondsAgo = (days: number) => Math.floor((Date.now() - days * day) / 1000)
const dateIn = (days: number) => new Date(Date.now() + days * day).toISOString().slice(0, 10)

function raw(id: string, o: { days: number; prompt?: string; completion?: string; ctx?: number; params?: string[]; input?: string[]; expires?: string | null; name?: string }) {
  return {
    id,
    canonical_slug: id + '-2026',
    name: o.name ?? id.split('/')[1],
    created: secondsAgo(o.days),
    description: 'A model.',
    context_length: o.ctx ?? 128_000,
    architecture: { modality: 'text->text', input_modalities: o.input ?? ['text'], output_modalities: ['text'], tokenizer: 'Other' },
    pricing: { prompt: o.prompt ?? '0.000001', completion: o.completion ?? '0.000002' },
    top_provider: { context_length: o.ctx ?? 128_000, max_completion_tokens: 16_384, is_moderated: false },
    supported_parameters: o.params ?? ['max_tokens', 'temperature'],
    knowledge_cutoff: null,
    expiration_date: o.expires ?? null,
  }
}

const catalog = [
  raw('anthropic/claude-nova', { days: 2, prompt: '0.000003', completion: '0.000015', ctx: 200_000, params: ['tools', 'reasoning', 'structured_outputs'], input: ['text', 'image'], name: 'Anthropic: Claude Nova' }),
  raw('openai/gpt-zed', { days: 5, prompt: '0.00000125', completion: '0.00001', ctx: 1_048_576, params: ['tools', 'include_reasoning', 'response_format'] }),
  raw('openai/gpt-zed:free', { days: 5, prompt: '0', completion: '0', ctx: 32_000, params: ['tools'] }),
  raw('deepseek/deep-v9', { days: 20, prompt: '0.0000002', completion: '0.0000008', params: ['tools', 'reasoning'] }),
  raw('openrouter/auto', { days: 1, prompt: '-1', completion: '-1', ctx: 2_000_000, params: ['tools', 'reasoning'] }),
  raw('google/gem-old', { days: 400, prompt: '0.0000001', completion: '0.0000004', params: ['tools', 'reasoning', 'structured_outputs'], input: ['text', 'image'], expires: dateIn(10) }),
  raw('google/gem-gone', { days: 500, prompt: '0.00000005', completion: '0.0000001', params: ['tools', 'reasoning'], expires: dateIn(-3) }),
  raw('mistralai/mist-later', { days: 200, expires: dateIn(60) }),
  { name: 'no id' },
]

function fakeContext(options: { settings?: Record<string, unknown>; respond?: () => Response | Promise<Response> } = {}) {
  const calls: { url: string; init?: RequestInit }[] = []
  let accessed = 0
  const ctx = {
    settings: options.settings ?? {}, signal: new AbortController().signal, access: () => { accessed++ },
    fetch: async (input: string | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      if (options.respond) return options.respond()
      return new Response(JSON.stringify({ data: catalog }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  }
  return { ctx: ctx as never, calls, accessed: () => accessed }
}

async function run(name: 'model-radar.new' | 'model-radar.compare', input: Record<string, unknown>, ctx: never) {
  const tool = extension.tools![name]
  const result = await tool.run(z.strictObject(tool.input).parse(input), ctx)
  tool.output.parse(result.data)
  assert.ok(result.summary.length <= summaryLimit)
  return result as { summary: string; data: any; provenance: string[] }
}

test('new lists recent models newest first with prices, capabilities and expiring models', async () => {
  const fake = fakeContext()
  const result = await run('model-radar.new', {}, fake.ctx)
  assert.equal(fake.calls.length, 1)
  assert.equal(fake.calls[0].url, modelsUrl)
  assert.equal(fake.accessed(), 1)
  assert.deepEqual(result.data.models.map((m: any) => m.id), ['openrouter/auto', 'anthropic/claude-nova', 'openai/gpt-zed', 'openai/gpt-zed:free'])
  assert.equal(result.data.days, 14)
  assert.equal(result.data.catalogSize, 8)
  const nova = result.data.models[1]
  assert.equal(nova.inputPerM, 3)
  assert.equal(nova.outputPerM, 15)
  assert.equal(nova.contextLength, 200_000)
  assert.equal(nova.maxOutput, 16_384)
  assert.deepEqual(nova.input, ['text', 'image'])
  assert.equal(nova.tools, true)
  assert.equal(nova.reasoning, true)
  assert.equal(nova.structuredOutputs, true)
  assert.equal(nova.url, 'https://openrouter.ai/anthropic/claude-nova')
  assert.deepEqual(result.data.expiring.map((m: any) => m.id), ['google/gem-gone', 'google/gem-old'])
  assert.match(result.summary, /^4 new models in 14 days \(all providers\):\n/)
  assert.match(result.summary, /Expiring within 30 days: google\/gem-gone \(\d{4}-\d\d-\d\d\), google\/gem-old/)
  assert.match(result.summary, /anthropic\/claude-nova 200K ctx \$3\/\$15 per 1M, tools, reasoning, vision/)
  assert.match(result.summary, /openai\/gpt-zed 1M ctx \$1\.25\/\$10 per 1M, tools, reasoning/)
  assert.match(result.summary, /openai\/gpt-zed:free 32K ctx free, tools/)
  assert.match(result.summary, /openrouter\/auto 2M ctx price unknown/)
  assert.deepEqual(result.provenance, result.data.models.map((m: any) => `https://openrouter.ai/${m.id}`))
})

test('new filters by days and providers, from input or the setting', async () => {
  const wide = await run('model-radar.new', { days: 30, providers: ['DeepSeek', 'openai/gpt-zed:free'] }, fakeContext().ctx)
  assert.deepEqual(wide.data.models.map((m: any) => m.id), ['openai/gpt-zed:free', 'deepseek/deep-v9'])
  assert.deepEqual(wide.data.providers, ['deepseek', 'openai/gpt-zed:free'])
  assert.deepEqual(wide.data.expiring, [])
  assert.match(wide.summary, /^2 new models in 30 days \(deepseek, openai\/gpt-zed:free\):/)
  const fromSetting = await run('model-radar.new', {}, fakeContext({ settings: { providers: 'google, mistralai' } }).ctx)
  assert.equal(fromSetting.data.count, 0)
  assert.match(fromSetting.summary, /^No new models in 14 days \(google, mistralai\)\.\nExpiring within 30 days: google\/gem-gone/)
  assert.deepEqual(fromSetting.provenance, [])
  await assert.rejects(run('model-radar.new', { days: 91 }, fakeContext().ctx))
})

test('compare looks up ids by exact id or substring and reports what did not match', async () => {
  const result = await run('model-radar.compare', { ids: ['openai/gpt-zed', 'nova', 'nope'], sort: 'context' }, fakeContext().ctx)
  assert.deepEqual(result.data.models.map((m: any) => m.id), ['openai/gpt-zed', 'anthropic/claude-nova'])
  assert.deepEqual(result.data.matches, [{ query: 'openai/gpt-zed', ids: ['openai/gpt-zed'] }, { query: 'nova', ids: ['anthropic/claude-nova'] }])
  assert.deepEqual(result.data.missing, ['nope'])
  assert.match(result.summary, /^Compared 2 models by context length:\nNo match for: nope\.\nopenai\/gpt-zed /)
  const broad = await run('model-radar.compare', { ids: ['gpt-zed'], sort: 'price' }, fakeContext().ctx)
  assert.deepEqual(broad.data.models.map((m: any) => m.id), ['openai/gpt-zed:free', 'openai/gpt-zed'])
  const needy = await run('model-radar.compare', { ids: ['gpt-zed'], needs: ['reasoning'] }, fakeContext().ctx)
  assert.deepEqual(needy.data.models.map((m: any) => m.id), ['openai/gpt-zed'])
  const crowd = Array.from({ length: 30 }, (_, i) => raw(`openai/gpt-cheap-${i}`, { days: 3, prompt: '0.0000000' + (i + 1) }))
  const crowded = fakeContext({ respond: () => new Response(JSON.stringify({ data: [...catalog, ...crowd] }), { status: 200 }) })
  const fair = await run('model-radar.compare', { ids: ['gpt-cheap', 'claude'] }, crowded.ctx)
  assert.equal(fair.data.models.length, 12)
  assert.ok(fair.data.models.some((m: any) => m.id === 'anthropic/claude-nova'))
  assert.equal(fair.data.eligible, 31)
  assert.equal(fair.data.truncated, 19)
  assert.match(fair.summary, /^Compared 12 models by price \(19 more matches not shown; use exact ids\):/)
  const none = await run('model-radar.compare', { ids: ['nope'] }, fakeContext().ctx)
  assert.match(none.summary, /^No models matched\.\nNo match for: nope\./)
})

test('compare without ids returns the cheapest models meeting needs, skipping unknown prices and retired models', async () => {
  const result = await run('model-radar.compare', { needs: ['tools', 'reasoning'] }, fakeContext().ctx)
  assert.deepEqual(result.data.models.map((m: any) => m.id), ['google/gem-old', 'deepseek/deep-v9', 'openai/gpt-zed', 'anthropic/claude-nova'])
  assert.equal(result.data.eligible, 4)
  assert.match(result.summary, /^4 cheapest models with tools, reasoning \(all providers; 4 qualify\):/)
  const vision = await run('model-radar.compare', { needs: ['vision', 'structured_outputs'], sort: 'newest' }, fakeContext().ctx)
  assert.deepEqual(vision.data.models.map((m: any) => m.id), ['anthropic/claude-nova', 'google/gem-old'])
  const scoped = await run('model-radar.compare', { needs: ['tools'] }, fakeContext({ settings: { providers: 'openai' } }).ctx)
  assert.deepEqual(scoped.data.models.map((m: any) => m.id), ['openai/gpt-zed:free', 'openai/gpt-zed'])
  const paid = await run('model-radar.compare', { needs: ['tools'], paidOnly: true }, fakeContext({ settings: { providers: 'openai' } }).ctx)
  assert.deepEqual(paid.data.models.map((m: any) => m.id), ['openai/gpt-zed'])
  const context = await run('model-radar.compare', { sort: 'context' }, fakeContext().ctx)
  assert.equal(context.data.models[0].id, 'openrouter/auto')
  assert.equal(context.data.models.length, 7)
  await assert.rejects(run('model-radar.compare', { needs: ['telepathy'] }, fakeContext().ctx))
  await assert.rejects(run('model-radar.compare', { ids: Array.from({ length: 13 }, (_, i) => `m${i}`) }, fakeContext().ctx))
})

test('fails clearly when OpenRouter is down or returns junk', async () => {
  const status = (code: number) => fakeContext({ respond: () => new Response('nope', { status: code }) }).ctx
  await assert.rejects(run('model-radar.new', {}, status(503)), (e: any) => e.outcome === 'failed' && /HTTP 503/.test(e.message))
  await assert.rejects(run('model-radar.compare', {}, status(429)), (e: any) => e.outcome === 'failed' && /rate limiting/.test(e.message))
  const junk = fakeContext({ respond: () => new Response('<html>', { status: 200 }) }).ctx
  await assert.rejects(run('model-radar.new', {}, junk), (e: any) => e.outcome === 'failed' && /not JSON/.test(e.message))
  const shape = fakeContext({ respond: () => new Response('{"models":[]}', { status: 200 }) }).ctx
  await assert.rejects(run('model-radar.new', {}, shape), (e: any) => e.outcome === 'failed' && /without a data array/.test(e.message))
  const offline = { settings: {}, access() {}, fetch: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) } }
  await assert.rejects(run('model-radar.new', {}, offline as never), (e: any) => e.outcome === 'failed' && /could not reach openrouter\.ai: ENOTFOUND/.test(e.message))
  await assert.rejects(run('model-radar.new', { providers: ['bad provider!'] }, fakeContext().ctx), /not an OpenRouter provider prefix/)
})

test('pricing, formatting and matching helpers', () => {
  assert.equal(perMillion('0.000003'), 3)
  assert.equal(perMillion('0.0000001'), 0.1)
  assert.equal(perMillion('0'), 0)
  assert.equal(perMillion('-1'), null)
  assert.equal(perMillion(undefined), null)
  assert.equal(perMillion('abc'), null)
  assert.equal(formatTokens(1_048_576), '1M')
  assert.equal(formatTokens(131_072), '131K')
  assert.equal(formatTokens(null), '?')
  const m = normalizeModel(catalog[0])!
  assert.equal(formatPrice(m), '$3/$15 per 1M')
  assert.equal(formatPrice({ ...m, inputPerM: 0, outputPerM: 0 }), 'free')
  assert.equal(formatPrice({ ...m, inputPerM: null, outputPerM: null }), 'price unknown')
  assert.equal(formatPrice({ ...m, outputPerM: null }), '$3/? per 1M')
  assert.equal(formatPrice({ ...m, inputPerM: 0.075, outputPerM: 0.3 }), '$0.075/$0.3 per 1M')
  assert.equal(blendedPrice(m), 18)
  assert.equal(line({ ...m, expires: '2027-01-01', expiresInDays: 5 }), 'anthropic/claude-nova 200K ctx $3/$15 per 1M, tools, reasoning, vision, expires 2027-01-01')
  assert.equal(normalizeModel({ id: '' }), null)
  assert.equal(normalizeModel(null), null)
  const bare = normalizeModel({ id: 'x/y' })!
  assert.deepEqual([bare.name, bare.created, bare.contextLength, bare.inputPerM, bare.tools, bare.expiresInDays], ['x/y', null, null, null, false, null])
  assert.equal(normalizeModel({ id: 'a/b', expiration_date: '2027-01-11' }, Date.parse('2027-01-01T12:00:00Z'))!.expiresInDays, 10)
  assert.ok(meetsNeeds(m, ['tools', 'reasoning', 'vision', 'structured_outputs']))
  assert.ok(!meetsNeeds({ ...m, input: ['text'] }, ['vision']))
  assert.ok(meetsNeeds(m, []))
  assert.ok(matchesProviders(m, ['anthropic']))
  assert.ok(matchesProviders(m, []))
  assert.ok(!matchesProviders(m, ['anthro']))
  assert.ok(matchesProviders(m, ['anthropic/claude']))
  const alias = normalizeModel({ id: '~anthropic/claude-latest' })!
  assert.equal(alias.provider, 'anthropic')
  assert.ok(matchesProviders(alias, ['anthropic']))
  assert.ok(matchesProviders(alias, ['anthropic/claude']))
  assert.deepEqual(providersFrom(undefined, 'openai, Anthropic openai'), ['openai', 'anthropic'])
  assert.deepEqual(providersFrom(['x-ai/'], 'openai'), ['x-ai'])
  assert.deepEqual(providersFrom([], ''), [])
  const all = parseCatalog({ data: catalog })
  assert.equal(all.length, 8)
  assert.deepEqual(newModels(all, 3, ['openrouter', 'anthropic']).map(x => x.id), ['openrouter/auto', 'anthropic/claude-nova'])
  assert.deepEqual(expiringSoon(all, ['google'], 5).map(x => x.id), ['google/gem-gone'])
  assert.deepEqual(sortModels(all, 'price').slice(-1).map(x => x.id), ['openrouter/auto'])
  assert.deepEqual(sortModels(all, 'newest')[0].id, 'openrouter/auto')
  const found = findModels(all, ['GPT-ZED', 'claude nova'])
  assert.deepEqual(found.models.map(x => x.id), ['openai/gpt-zed', 'openai/gpt-zed:free', 'anthropic/claude-nova'])
  assert.deepEqual(found.missing, [])
  assert.deepEqual(found.groups.map(g => g.length), [2, 1])
  const many = Array.from({ length: 20 }, (_, i) => normalizeModel(raw(`openai/gpt-${i}`, { days: i }))!)
  const fair = pickFair([many, [m], many.slice(0, 3)], 5)
  assert.deepEqual(fair.map(x => x.id), ['openai/gpt-0', 'anthropic/claude-nova', 'openai/gpt-1', 'openai/gpt-2', 'openai/gpt-3'])
  assert.equal(pickFair([[m], [m]], 12).length, 1)
})

test('summaries stay within the host limit, ending with a count of the lines left in data', async () => {
  assert.equal(fitSummary(['one', 'two']), 'one\ntwo')
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i} ` + '🐺 x'.repeat(10))
  const fitted = fitSummary(lines)
  assert.ok(fitted.length <= summaryLimit)
  assert.match(fitted, /\n…\d+ more in data\.$/)
  const single = fitSummary(['🐺'.repeat(400)])
  assert.ok(single.length <= summaryLimit)
  assert.ok(single.endsWith('…'))
  assert.doesNotMatch(single, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  const many = Array.from({ length: 60 }, (_, i) => raw(`openai/long-model-name-number-${i}`, { days: 1, params: ['tools', 'reasoning'] }))
  const big = fakeContext({ respond: () => new Response(JSON.stringify({ data: many }), { status: 200 }) })
  const result = await run('model-radar.new', {}, big.ctx)
  assert.equal(result.data.count, 60)
  assert.equal(result.provenance.length, 10)
  assert.match(result.summary, /\n…\d+ more in data\.$/)
})
