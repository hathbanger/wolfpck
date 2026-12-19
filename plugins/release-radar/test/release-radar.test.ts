import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'wolfpack/extension'
import extension, { fitSummary, summaryLimit, age, cleanLine, highlights, isBreaking, isPrereleaseTag, line, normalizeRepo, rateLimitMessage, reposFrom, selectReleases } from '../index.ts'

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()

const rel = (tag: string, days: number, extra: Record<string, unknown> = {}) => ({
  tag_name: tag, name: tag, published_at: daysAgo(days), created_at: daysAgo(days), prerelease: false, draft: false,
  html_url: `https://github.com/x/y/releases/tag/${tag}`, body: `## Changes\n- fixed ${tag}`, ...extra,
})

const pages: Record<string, unknown[]> = {
  'many/stable': [rel('v3.0.0', 11), ...Array.from({ length: 9 }, (_, i) => rel(`v2.${9 - i}.0`, 20 + i))],
}

const repos: Record<string, unknown[]> = {
  'many/stable': Array.from({ length: 10 }, (_, i) => rel(`v4.0.0-rc.${10 - i}`, i, { prerelease: true })),
  'openai/codex': [
    rel('rust-v0.131.0-alpha.1', 1, { prerelease: true }),
    rel('rust-v0.130.0', 2, { body: '## Highlights\n- **New** `exec` mode\n- [Faster](https://x.dev) startup\n\n## Breaking changes\n- removed `--legacy`\n- one\n- two\n**Full Changelog**: https://github.com/openai/codex/compare/a...b' }),
    rel('rust-v0.129.0', 6),
    rel('rust-v0.128.0', 12, { name: 'Codex 0.128' }),
    rel('rust-v0.120.0', 40),
    rel('draft', 0, { draft: true }),
  ],
  'nodejs/node': [rel('v25.2.0', 20), rel('v25.1.0', 35)],
  'empty/repo': [],
  'busy/alpha': Array.from({ length: 10 }, (_, i) => rel(`v2.0.0-alpha.${10 - i}`, i, { prerelease: true })),
}

function fakeContext(options: { settings?: Record<string, unknown>; token?: string; fail?: (url: URL) => Response | undefined } = {}) {
  const calls: { url: URL; headers: Record<string, string> }[] = []
  let accessed = 0
  const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  const ctx = {
    settings: options.settings ?? {}, signal: new AbortController().signal, access: () => { accessed++ },
    secret: (name: string) => name === 'GITHUB_TOKEN' ? options.token : undefined,
    fetch: async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push({ url, headers: { ...(init?.headers as Record<string, string>) } })
      assert.equal(url.hostname, 'api.github.com')
      const failed = options.fail?.(url)
      if (failed) return failed
      const latest = /^\/repos\/([^/]+\/[^/]+)\/releases\/latest$/.exec(url.pathname)
      if (latest) return latest[1] === 'busy/alpha' ? reply(200, rel('v1.9.0', 60)) : reply(404, { message: 'Not Found' })
      const m = /^\/repos\/([^/]+\/[^/]+)\/releases$/.exec(url.pathname)
      assert.ok(m, url.pathname)
      assert.ok(Number(url.searchParams.get('per_page')) <= 10)
      const list = repos[m[1]]
      if (!list) return reply(404, { message: 'Not Found' })
      const page = Number(url.searchParams.get('page') ?? 1)
      return reply(200, page === 1 ? list : page === 2 ? pages[m[1]] ?? [] : [])
    },
  }
  return { ctx: ctx as never, calls, accessed: () => accessed }
}

async function run(raw: Record<string, unknown>, ctx: never) {
  const tool = extension.tools!['release-radar.check']
  const result = await tool.run(z.strictObject(tool.input).parse(raw), ctx)
  tool.output.parse(result.data)
  return result as { summary: string; data: any; provenance: string[]; outcome: string }
}

test('lists recent releases per repo with highlights, latest and breaking flag', async () => {
  const fake = fakeContext()
  const result = await run({ repos: ['openai/codex', 'nodejs/node', 'empty/repo'] }, fake.ctx)
  const [codex, node, empty] = result.data.repos
  assert.deepEqual(codex.releases.map((r: any) => r.tag), ['rust-v0.130.0', 'rust-v0.129.0', 'rust-v0.128.0'])
  assert.equal(codex.latest.tag, 'rust-v0.130.0')
  assert.equal(codex.breaking, true)
  assert.equal(codex.releases[0].breaking, true)
  assert.equal(codex.releases[1].breaking, false)
  assert.deepEqual(codex.releases[0].highlights, ['Highlights', 'New exec mode', 'Faster startup', 'Breaking changes', 'removed --legacy'])
  assert.equal(codex.releases[2].name, 'Codex 0.128')
  assert.equal(node.releases.length, 0)
  assert.equal(node.latest.tag, 'v25.2.0')
  assert.equal(empty.latest, null)
  assert.equal(result.data.failed, 0)
  assert.equal(result.data.authenticated, false)
  assert.equal(result.outcome, 'ok')
  assert.equal(result.summary, [
    'openai/codex: 3 releases in 14 days, latest rust-v0.130.0 (2d ago) ⚠ breaking',
    'nodejs/node: nothing new in 14 days (latest v25.2.0, 20d ago)',
    'empty/repo: no releases published',
  ].join('\n'))
  assert.deepEqual(result.provenance.slice(0, 3), codex.releases.map((r: any) => r.url))
  assert.ok(result.provenance.includes('https://github.com/x/y/releases/tag/v25.2.0'))
  const headers = fake.calls[0].headers
  assert.equal(headers.accept, 'application/vnd.github+json')
  assert.match(headers['user-agent'], /release-radar/)
  assert.equal(headers.authorization, undefined)
  assert.equal(fake.accessed(), 1)
})

test('uses the repos setting, then the built-in default, and honours days and prereleases', async () => {
  const fromSetting = fakeContext({ settings: { repos: 'openai/codex,  https://github.com/nodejs/node.git' } })
  const set = await run({ days: 45, includePrereleases: true }, fromSetting.ctx)
  assert.deepEqual(set.data.repos.map((r: any) => r.repo), ['openai/codex', 'nodejs/node'])
  assert.deepEqual(set.data.repos[0].releases.map((r: any) => r.tag), ['rust-v0.131.0-alpha.1', 'rust-v0.130.0', 'rust-v0.129.0', 'rust-v0.128.0', 'rust-v0.120.0'])
  assert.equal(set.data.repos[1].releases.length, 2)
  assert.match(set.summary, /^openai\/codex: 5 releases in 45 days/)
  const defaults = fakeContext()
  const def = await run({}, defaults.ctx)
  assert.deepEqual(def.data.repos.map((r: any) => r.repo), ['openai/codex', 'electron/electron', 'nodejs/node'])
  assert.equal(def.data.repos[1].error, 'not found on GitHub (unknown or private repository)')
  assert.match(def.summary, /✗ electron\/electron: not found on GitHub/)
})

test('falls back to the latest stable release when a full page is all prereleases', async () => {
  const fake = fakeContext()
  const result = await run({ repos: ['busy/alpha'] }, fake.ctx)
  const [busy] = result.data.repos
  assert.equal(busy.releases.length, 0)
  assert.equal(busy.latest.tag, 'v1.9.0')
  assert.equal(busy.truncated, false)
  assert.deepEqual(fake.calls.map(c => c.url.pathname + c.url.search), ['/repos/busy/alpha/releases?per_page=10', '/repos/busy/alpha/releases?per_page=10&page=2', '/repos/busy/alpha/releases/latest'])
  const pre = await run({ repos: ['busy/alpha'], includePrereleases: true }, fakeContext().ctx)
  assert.match(pre.summary, /^busy\/alpha: 10\+ releases in 14 days, latest v2\.0\.0-alpha\.10 \(just now\)/)
})

test('pages past a run of prereleases, at most three pages', async () => {
  const fake = fakeContext()
  const result = await run({ repos: ['many/stable'] }, fake.ctx)
  assert.deepEqual(result.data.repos[0].releases.map((r: any) => r.tag), ['v3.0.0'])
  assert.equal(result.data.repos[0].truncated, false)
  assert.equal(fake.calls.length, 2)
  assert.equal(result.summary, 'many/stable: 1 release in 14 days, latest v3.0.0 (11d ago)')
  const wide = fakeContext()
  const all = await run({ repos: ['many/stable'], days: 90 }, wide.ctx)
  assert.equal(wide.calls.length, 3)
  assert.equal(all.data.repos[0].releases.length, 10)
  assert.equal(all.data.repos[0].latest.tag, 'v3.0.0')
})

test('sends GITHUB_TOKEN as a bearer token when set', async () => {
  const fake = fakeContext({ token: 'ghp_secret' })
  const result = await run({ repos: ['nodejs/node'] }, fake.ctx)
  assert.equal(fake.calls[0].headers.authorization, 'Bearer ghp_secret')
  assert.equal(result.data.authenticated, true)
  assert.doesNotMatch(JSON.stringify(result), /ghp_secret/)
})

test('reports rate limits and failures per repo without failing the call', async () => {
  const reset = Math.floor(Date.now() / 1000) + 23 * 60
  const limited = fakeContext({ fail: u => u.pathname.includes('nodejs') ? new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } }) : undefined })
  const result = await run({ repos: ['openai/codex', 'nodejs/node'] }, limited.ctx)
  const node = result.data.repos[1]
  assert.equal(node.rateLimited, true)
  assert.match(node.error, /^GitHub rate limit reached; resets in 2[34] min \(\d\d:\d\d UTC\)$/)
  assert.equal(result.data.failed, 1)
  assert.equal(result.outcome, 'ok')
  assert.match(result.summary, /✗ nodejs\/node: GitHub rate limit reached; resets in/)
  const forbidden = await run({ repos: ['nodejs/node'] }, fakeContext({ fail: () => new Response('', { status: 403 }) }).ctx)
  assert.equal(forbidden.data.repos[0].error, 'GitHub answered HTTP 403')
  assert.equal(forbidden.data.repos[0].rateLimited, false)
  assert.equal(forbidden.outcome, 'failed')
  const secondary = await run({ repos: ['nodejs/node'] }, fakeContext({ fail: () => new Response('', { status: 429, headers: { 'retry-after': '60' } }) }).ctx)
  assert.match(secondary.data.repos[0].error, /resets in 1 min/)
  const offline = { settings: {}, secret: () => undefined, access() {}, fetch: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) } }
  const down = await run({ repos: ['nodejs/node', 'openai/codex'] }, offline as never)
  assert.deepEqual(down.data.repos.map((r: any) => r.error), ['could not reach api.github.com: ENOTFOUND', 'could not reach api.github.com: ENOTFOUND'])
  assert.equal(down.outcome, 'failed')
  const aborted = new AbortController()
  aborted.abort()
  const timedOut = { settings: {}, secret: () => undefined, access() {}, signal: aborted.signal, fetch: async () => { throw new DOMException('aborted', 'AbortError') } }
  await assert.rejects(run({ repos: ['nodejs/node'] }, timedOut as never), (e: any) => e.outcome === 'failed' && /timed out/.test(e.message))
})

test('limits concurrency to four requests at a time', async () => {
  let active = 0
  let peak = 0
  const ctx = {
    settings: {}, secret: () => undefined, access() {}, signal: new AbortController().signal,
    fetch: async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise(r => setTimeout(r, 5))
      active--
      return new Response('[]', { status: 200 })
    },
  }
  await run({ repos: Array.from({ length: 12 }, (_, i) => `o/r${i}`) }, ctx as never)
  assert.equal(peak, 4)
})

test('rejects malformed or too many repositories', async () => {
  await assert.rejects(run({ repos: ['not a repo'] }, fakeContext().ctx), (e: any) => e.outcome === 'failed' && /is not a GitHub repository/.test(e.message))
  await assert.rejects(run({ repos: ['../etc'] }, fakeContext().ctx), /is not a GitHub repository/)
  await assert.rejects(run({ repos: Array.from({ length: 16 }, (_, i) => `o/r${i}`) }, fakeContext().ctx))
  await assert.rejects(run({}, fakeContext({ settings: { repos: ' , ' } }).ctx), (e: any) => e.outcome === 'setup_required')
})

test('helpers', () => {
  assert.equal(normalizeRepo(' https://github.com/nodejs/node/ '), 'nodejs/node')
  assert.equal(normalizeRepo('github.com/openai/codex/releases'), 'openai/codex')
  assert.throws(() => normalizeRepo('owner/..'))
  assert.deepEqual(reposFrom(undefined, 'a/b a/B, c/d'), ['a/b', 'c/d'])
  assert.deepEqual(reposFrom(['x/y'], 'a/b'), ['x/y'])
  assert.equal(cleanLine('* **Fix** [#12](https://github.com/x/y/pull/12) in `cli` by @me'), 'Fix #12 in cli by @me')
  assert.equal(cleanLine('### <img src="x"> Added _thing_'), 'Added thing')
  assert.equal(cleanLine('- ' + 'x'.repeat(300)).length, 160)
  assert.equal(cleanLine('* \\[[`192428e58a`](https://github.com/nodejs/node/commit/192428e58a)] - **crypto**: update root certificates (Bot) [#68239](https://github.com/nodejs/node/pull/68239)'), 'crypto: update root certificates (Bot) #68239')
  assert.deepEqual(highlights('## Release Notes for v44.13.3\n## Fixes\n- fixed a crash'), ['Fixes', 'fixed a crash'])
  assert.equal(isPrereleaseTag('v27.0.0-alpha.0.4.0'), true)
  assert.equal(isPrereleaseTag('rust-v0.131.0-alpha.1'), true)
  assert.equal(isPrereleaseTag('v1.0.0-rc1'), true)
  assert.equal(isPrereleaseTag('v2.0.0-rc.1'), true)
  assert.equal(isPrereleaseTag('v25.2.0'), false)
  assert.equal(isPrereleaseTag('release-2024'), false)
  assert.deepEqual(highlights('Intro paragraph.\n\n```\n- not a bullet\n```\n| a | b |\n- one\n- two'), ['one', 'two'])
  assert.deepEqual(highlights('Just a plain note.\nSecond line.'), ['Just a plain note.', 'Second line.'])
  assert.deepEqual(highlights(null), [])
  assert.equal(highlights(Array.from({ length: 20 }, (_, i) => `- item ${i}`).join('\n')).length, 5)
  assert.equal(isBreaking('BREAKING: config moved'), true)
  assert.equal(isBreaking('See the migration guide'), true)
  assert.equal(isBreaking('The flag is deprecated'), true)
  assert.equal(isBreaking('Removed old API'), true)
  assert.equal(isBreaking('Bug fixes and performance'), false)
  assert.equal(isBreaking(null, undefined), false)
  const now = Date.parse('2026-12-19T12:00:00Z')
  assert.equal(age('2026-12-19T11:30:00Z', now), 'just now')
  assert.equal(age('2026-12-19T07:00:00Z', now), '5h ago')
  assert.equal(age('2026-12-17T12:00:00Z', now), '2d ago')
  assert.equal(age('2026-08-19T12:00:00Z', now), '4mo ago')
  assert.equal(age(null, now), 'date unknown')
  assert.equal(rateLimitMessage(new Headers({ 'x-ratelimit-reset': String(now / 1000 + 600) }), now), 'GitHub rate limit reached; resets in 10 min (12:10 UTC)')
  assert.match(rateLimitMessage(new Headers(), now), /set GITHUB_TOKEN/)
  const picked = selectReleases([rel('a', 1), rel('b', 3, { prerelease: true }), rel('c', 30), { ...rel('d', 0), draft: true }], 14, false)
  assert.deepEqual(picked.releases.map(r => r.tag), ['a'])
  assert.equal(picked.latest?.tag, 'a')
  assert.equal(picked.truncated, false)
  const report = { repo: 'o/r', url: '', releases: [], latest: null, breaking: false, truncated: false, rateLimited: false, error: null }
  assert.equal(line({ ...report, releases: [{ tag: 'v1', name: 'v1', published: daysAgo(1), prerelease: false, url: '', highlights: [], breaking: false }] }, 1), 'o/r: 1 release in 1 day, latest v1 (1d ago)')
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
