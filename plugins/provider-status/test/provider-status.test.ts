import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { z } from 'wolfpack/extension'
import extension, { fitSummary, summaryLimit, clip, componentText, hasIssues, line, parseSummary, providers, providerKeys, providersFrom } from '../index.ts'

const hoursFromNow = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()

const operational = (name: string) => ({
  page: { id: 'p', name, url: `https://${name}.example`, updated_at: '2026-12-19T09:00:00.000Z' },
  status: { indicator: 'none', description: 'All Systems Operational' },
  components: [
    { name: 'API', status: 'operational', group: false },
    { name: 'Website', status: 'operational', group: false },
  ],
  incidents: [],
  scheduled_maintenances: [],
})

const githubDegraded = {
  page: { id: 'g', name: 'GitHub', url: 'https://www.githubstatus.com', updated_at: '2026-12-19T09:24:24.465Z' },
  status: { indicator: 'minor', description: 'Partial System Outage' },
  components: [
    { name: 'Git Operations', status: 'operational', group: false },
    { name: 'Actions', status: 'degraded_performance', group: false },
    { name: 'Codespaces', status: 'partial_outage', group: false },
    { name: 'Visit www.githubstatus.com for more information', status: 'operational', group: true },
  ],
  incidents: [
    {
      name: 'Disruption with some GitHub services', status: 'investigating', impact: 'minor', shortlink: 'https://stspg.io/abc',
      started_at: '2026-12-19T08:50:00.000Z', created_at: '2026-12-19T08:51:00.000Z', components: [{ name: 'Actions' }],
      incident_updates: [
        { body: 'We are investigating reports of degraded performance.', status: 'investigating', created_at: '2026-12-19T08:51:00.000Z' },
        { body: 'Actions   runs are\n\nqueued. ' + 'More detail. '.repeat(40), status: 'identified', created_at: '2026-12-19T09:10:00.000Z' },
      ],
    },
    { name: 'Old thing', status: 'resolved', impact: 'major', incident_updates: [] },
  ],
  scheduled_maintenances: [
    { name: 'Database upgrade', status: 'scheduled', impact: 'maintenance', scheduled_for: hoursFromNow(3), scheduled_until: hoursFromNow(5), shortlink: 'https://stspg.io/m1', components: [{ name: 'Codespaces' }] },
    { name: 'Far future work', status: 'scheduled', impact: 'maintenance', scheduled_for: hoursFromNow(72), scheduled_until: hoursFromNow(74) },
    { name: 'Done work', status: 'completed', impact: 'maintenance', scheduled_for: hoursFromNow(-5) },
  ],
}

const componentsOnly = {
  page: { id: 'o', name: 'OpenAI', url: 'https://status.openai.com/' },
  status: { description: 'All Systems Operational', indicator: 'none' },
  components: [{ name: 'Chat Completions', status: 'operational' }, { name: 'Responses', status: 'operational' }],
}

type Reply = (url: URL) => Response | Promise<Response>

function fakeContext(options: { settings?: Record<string, unknown>; replies?: Partial<Record<string, Reply>> } = {}) {
  const calls: URL[] = []
  let accessed = 0
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  const defaults: Record<string, Reply> = {
    'status.openai.com': () => json(componentsOnly),
    'status.claude.com': () => json(operational('Claude')),
    'www.githubstatus.com': () => json(githubDegraded),
    'www.cloudflarestatus.com': () => json(operational('Cloudflare')),
    'status.npmjs.org': () => json(operational('npm')),
    'status.flyio.net': () => json(operational('Fly')),
  }
  const ctx = {
    settings: options.settings ?? {}, signal: new AbortController().signal, access: () => { accessed++ },
    fetch: async (input: string | URL) => {
      const url = new URL(String(input))
      calls.push(url)
      assert.equal(url.protocol, 'https:')
      assert.equal(url.pathname, '/api/v2/summary.json')
      const reply = options.replies?.[url.hostname] ?? defaults[url.hostname]
      assert.ok(reply, `unexpected host ${url.hostname}`)
      return reply(url)
    },
  }
  return { ctx: ctx as never, calls, accessed: () => accessed }
}

async function run(raw: Record<string, unknown>, ctx: never) {
  const tool = extension.tools!['provider-status.check']
  const result = await tool.run(z.strictObject(tool.input).parse(raw), ctx)
  tool.output.parse(result.data)
  return result as { summary: string; data: any; provenance?: string[] }
}

test('reads every provider in parallel and reports degraded components, incidents and maintenance', async () => {
  const fake = fakeContext()
  const result = await run({}, fake.ctx)
  assert.deepEqual(fake.calls.map(u => u.hostname).sort(), Object.values(providers).map(p => p.host).sort())
  const by = Object.fromEntries(result.data.providers.map((p: any) => [p.key, p]))
  assert.deepEqual(result.data.providers.map((p: any) => p.key), providerKeys)
  assert.equal(by.github.indicator, 'minor')
  assert.deepEqual(by.github.components, [{ name: 'Actions', status: 'degraded_performance' }, { name: 'Codespaces', status: 'partial_outage' }])
  assert.equal(by.github.incidents.length, 1)
  const inc = by.github.incidents[0]
  assert.equal(inc.name, 'Disruption with some GitHub services')
  assert.equal(inc.shortlink, 'https://stspg.io/abc')
  assert.equal(inc.started, '2026-12-19T08:50:00.000Z')
  assert.equal(inc.updatedAt, '2026-12-19T09:10:00.000Z')
  assert.match(inc.update, /^Actions runs are queued\. More detail\./)
  assert.ok(inc.update.length <= 280 && inc.update.endsWith('…'))
  assert.deepEqual(by.github.maintenances.map((m: any) => m.name), ['Database upgrade'])
  assert.deepEqual(by.anthropic.components, [])
  assert.equal(by.anthropic.incidentFeed, true)
  assert.equal(by.openai.incidentFeed, false)
  assert.deepEqual(by.openai.incidents, [])
  assert.equal(result.data.withIssues, 1)
  assert.deepEqual(result.provenance, ['https://www.githubstatus.com'])
  const lines = result.summary.split('\n')
  assert.equal(lines.length, 6)
  assert.equal(lines[0], '✓ OpenAI: All Systems Operational')
  assert.match(lines[2], /^⚠ GitHub: Partial System Outage — Actions degraded, Codespaces partial outage; incident: Disruption with some GitHub services \(minor, investigating\); maintenance: Database upgrade \(starts \d{4}-\d\d-\d\d \d\d:\d\d UTC\)$/)
  assert.equal(fake.accessed(), 1)
})

test('one unreachable or broken status page is captured in data, not thrown', async () => {
  const fake = fakeContext({ replies: {
    'www.cloudflarestatus.com': () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }) },
    'status.npmjs.org': () => new Response('down', { status: 503 }),
    'status.flyio.net': () => new Response('<html>', { status: 200 }),
    'status.claude.com': () => new Response(JSON.stringify({ hello: 'world' }), { status: 200 }),
  } })
  const result = await run({}, fake.ctx)
  const by = Object.fromEntries(result.data.providers.map((p: any) => [p.key, p]))
  assert.equal(by.cloudflare.error, 'ECONNRESET')
  assert.equal(by.npm.error, 'HTTP 503')
  assert.equal(by.fly.error, 'response is not JSON')
  assert.equal(by.anthropic.error, 'response is not a Statuspage summary')
  assert.equal(by.github.error, null)
  assert.equal(result.data.withIssues, 5)
  assert.match(result.summary, /✗ Cloudflare: unavailable \(ECONNRESET\)/)
  assert.match(result.summary, /✗ npm: unavailable \(HTTP 503\)/)
  assert.ok(result.provenance!.includes('https://status.npmjs.org'))
})

test('fails only when no status page can be read', async () => {
  const down = () => new Response('', { status: 502 })
  const fake = fakeContext({ replies: { 'status.openai.com': down, 'www.githubstatus.com': down } })
  await assert.rejects(run({ providers: ['openai', 'github'] }, fake.ctx), (e: any) => e.outcome === 'failed' && /could not read any status page: OpenAI HTTP 502; GitHub HTTP 502/.test(e.message))
})

test('limits providers from input or the setting, and refuses unknown keys', async () => {
  const fromInput = fakeContext({ settings: { providers: 'npm' } })
  const a = await run({ providers: ['anthropic', 'github', 'anthropic'] }, fromInput.ctx)
  assert.deepEqual(a.data.providers.map((p: any) => p.key), ['anthropic', 'github'])
  const fromSetting = fakeContext({ settings: { providers: 'npm, Fly' } })
  const b = await run({}, fromSetting.ctx)
  assert.deepEqual(fromSetting.calls.map(u => u.hostname).sort(), ['status.flyio.net', 'status.npmjs.org'])
  assert.deepEqual(b.data.providers.map((p: any) => p.key), ['npm', 'fly'])
  await assert.rejects(run({}, fakeContext({ settings: { providers: 'npm,aws' } }).ctx), (e: any) => e.outcome === 'failed' && /Unknown provider aws/.test(e.message))
  assert.throws(() => z.strictObject(extension.tools!['provider-status.check'].input).parse({ providers: ['aws'] }))
  assert.deepEqual(providersFrom(undefined, ''), providerKeys)
  assert.deepEqual(providersFrom([], ' '), providerKeys)
})

test('a component filter shows matching components whatever their status', async () => {
  const result = await run({ providers: ['github', 'openai'], component: 'git op' }, fakeContext().ctx)
  const [github, openai] = result.data.providers
  assert.equal(result.data.component, 'git op')
  assert.deepEqual(github.components, [{ name: 'Git Operations', status: 'operational' }])
  assert.equal(github.incidents.length, 0)
  assert.equal(github.maintenances.length, 0)
  assert.deepEqual(openai.components, [])
  assert.match(result.summary, /^⚠ GitHub: Partial System Outage — Git Operations operational$/m)
  assert.match(result.summary, /^✓ OpenAI: All Systems Operational — no component matches "git op"$/m)
  const actions = await run({ providers: ['github'], component: 'actions' }, fakeContext().ctx)
  assert.equal(actions.data.providers[0].incidents.length, 1)
})

test('manifest network permissions list exactly the status hosts', () => {
  const manifest = JSON.parse(readFileSync(new URL('../wolfpack-extension.json', import.meta.url), 'utf8'))
  assert.deepEqual(manifest.permissions.network, Object.values(providers).map(p => p.host))
  assert.equal(extension.tools!['provider-status.check'].verb, 'read')
})

test('helpers', () => {
  assert.equal(clip('  a\n\n b  '), 'a b')
  assert.equal(clip('x'.repeat(300), 10), 'xxxxxxxxx…')
  assert.doesNotMatch(clip('🐺'.repeat(200), 11), /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  assert.equal(componentText({ name: 'API', status: 'major_outage' }), 'API major outage')
  assert.equal(componentText({ name: 'API', status: 'something_new' }), 'API something new')
  const quiet = parseSummary('npm', operational('npm'))
  assert.equal(hasIssues(quiet), false)
  assert.equal(line(quiet), '✓ npm: All Systems Operational')
  const maint = parseSummary('npm', { ...operational('npm'), scheduled_maintenances: [{ name: 'Swap', status: 'in_progress', impact: 'maintenance' }] })
  assert.equal(hasIssues(maint), true)
  assert.equal(line(maint), '⚠ npm: All Systems Operational — maintenance: Swap (in progress)')
  const many = parseSummary('github', { ...githubDegraded, components: Array.from({ length: 5 }, (_, i) => ({ name: `C${i}`, status: 'major_outage' })) })
  assert.match(line(many), /C0 major outage, C1 major outage, C2 major outage \+2;/)
})

test('summaries stay within the host limit, ending with a count of the lines left in data', () => {
  assert.equal(fitSummary(['one', 'two']), 'one\ntwo')
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i} ` + '🐺 x'.repeat(10))
  const fitted = fitSummary(lines)
  assert.ok(fitted.length <= summaryLimit)
  assert.match(fitted, /\n…\d+ more in data\.$/)
  const single = fitSummary(['🐺'.repeat(400)])
  assert.ok(single.length <= summaryLimit)
  assert.ok(single.endsWith('…'))
  assert.doesNotMatch(single, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
})
