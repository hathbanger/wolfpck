import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { z } from 'wolfpack/extension'
import extension, { fitSummary, summaryLimit, behind, compactCount, compareVersions, fromPackageJson, minVersion, parseSpec } from '../index.ts'

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()

const registry: Record<string, { latest: string; date: string; deprecated?: string; downloads?: number; versions?: Record<string, { deprecated?: string }>; advisories?: unknown[] }> = {
  lodash: { latest: '4.17.21', date: daysAgo(1500), downloads: 60_000_000, versions: { '4.17.15': {} }, advisories: [
    { id: 1, title: 'Prototype Pollution in lodash', severity: 'moderate', url: 'https://github.com/advisories/GHSA-1', vulnerable_versions: '<4.17.19' },
    { id: 2, title: 'Command Injection in lodash', severity: 'high', url: 'https://github.com/advisories/GHSA-2', vulnerable_versions: '<4.17.21' },
  ] },
  request: { latest: '2.88.2', date: daysAgo(2000), deprecated: 'request has been deprecated', downloads: 15_000_000 },
  '@scope/kit': { latest: '2.1.0', date: daysAgo(10), downloads: 1234, versions: { '1.4.0': { deprecated: 'upgrade to 2.x' } } },
  zod: { latest: '3.24.1', date: daysAgo(30), downloads: 20_500_000 },
}

function fakeContext(options: { p?: unknown; fail?: (url: URL) => Response | undefined } = {}) {
  const calls: { url: URL; body?: any }[] = []
  let accessed = 0
  const reply = (status: number, body?: unknown) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const ctx = {
    settings: {}, p: options.p, signal: new AbortController().signal, access: () => { accessed++ },
    fetch: async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      const failed = options.fail?.(url)
      if (failed) return failed
      if (url.hostname === 'api.npmjs.org') {
        const name = decodeURIComponent(url.pathname.replace('/downloads/point/last-week/', ''))
        return registry[name] ? reply(200, { downloads: registry[name].downloads, package: name }) : reply(404, { error: 'not found' })
      }
      assert.equal(url.hostname, 'registry.npmjs.org')
      if (url.pathname === '/-/v1/search') {
        const name = url.searchParams.get('text')!
        const pkg = registry[name]
        return reply(200, { objects: pkg ? [{ package: { name: name + '-other', version: '9.9.9', date: daysAgo(1) } }, { package: { name, version: pkg.latest, date: pkg.date } }] : [] })
      }
      if (url.pathname === '/-/npm/v1/security/advisories/bulk') {
        const body = JSON.parse(String(init!.body))
        return reply(200, Object.fromEntries(Object.keys(body).filter(n => registry[n]?.advisories).map(n => [n, registry[n].advisories])))
      }
      const [, encoded, version] = /^\/([^/]+)\/([^/]+)$/.exec(url.pathname)!
      const name = decodeURIComponent(encoded)
      const pkg = registry[name]
      if (!pkg) return reply(404, 'Not Found')
      if (version === 'latest') return reply(200, { name, version: pkg.latest, ...(pkg.deprecated ? { deprecated: pkg.deprecated } : {}) })
      const v = pkg.versions?.[decodeURIComponent(version)]
      return v ? reply(200, { name, version, ...v }) : reply(404, 'version not found')
    },
  }
  return { ctx: ctx as never, calls, accessed: () => accessed }
}

async function run(raw: Record<string, unknown>, ctx: never) {
  const tool = extension.tools!['npm-watch.check']
  const result = await tool.run(z.strictObject(tool.input).parse(raw), ctx)
  tool.output.parse(result.data)
  return result as { summary: string; data: any }
}

test('checks named packages for versions, downloads, deprecation and advisories', async () => {
  const fake = fakeContext()
  const result = await run({ packages: ['lodash@4.17.15', 'request', '@scope/kit@^1.4.0', 'zod@3.24.1', 'left-padd'] }, fake.ctx)
  const by = Object.fromEntries(result.data.packages.map((p: any) => [p.name, p]))
  assert.equal(by.lodash.latest, '4.17.21')
  assert.equal(by.lodash.behind, 'patch')
  assert.equal(by.lodash.outdated, true)
  assert.equal(by.lodash.weeklyDownloads, 60_000_000)
  assert.equal(by.lodash.publishedAt, registry.lodash.date)
  assert.deepEqual(by.lodash.advisories.map((a: any) => a.severity), ['high', 'moderate'])
  assert.equal(by.lodash.advisoriesFor, '4.17.15')
  assert.match(by.lodash.attention.join('|'), /2 advisories for 4\.17\.15, worst high: Command Injection/)
  assert.match(by.lodash.attention.join('|'), /no release in 4 years/)
  assert.equal(by.request.deprecated, 'request has been deprecated')
  assert.equal(by.request.current, null)
  assert.equal(by.request.advisoriesFor, '2.88.2')
  assert.equal(by['@scope/kit'].behind, 'major')
  assert.equal(by['@scope/kit'].currentDeprecated, 'upgrade to 2.x')
  assert.match(by['@scope/kit'].attention.join('|'), /1\.4\.0 is deprecated: upgrade to 2\.x/)
  assert.deepEqual(by.zod.attention, [])
  assert.equal(by.zod.outdated, false)
  assert.equal(by['left-padd'].error, 'not found on the npm registry')
  const bulk = fake.calls.find(c => c.url.pathname.endsWith('/advisories/bulk'))!
  assert.deepEqual(bulk.body, { lodash: ['4.17.15'], request: ['2.88.2'], '@scope/kit': ['1.4.0'], zod: ['3.24.1'] })
  assert.ok(fake.calls.some(c => c.url.href === 'https://registry.npmjs.org/@scope%2fkit/latest'))
  assert.equal(result.data.needAttention, 4)
  assert.match(result.summary, /^Checked 5 packages: 4 need attention\./)
  assert.match(result.summary, /⚠ lodash 4\.17\.15: 2 advisories/)
  assert.match(result.summary, /OK: zod 3\.24\.1 \(20\.5M\/wk\)/)
  assert.equal(fake.accessed(), 1)
})

test('reads the homebase package.json when no packages are named', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'npm-watch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    dependencies: { zod: '^3.24.1', lodash: '~4.17.15', mine: 'file:../mine', gh: 'user/repo' },
    devDependencies: { request: '2.88.0', zod: '^3.0.0' },
  }))
  const p = { one: () => ({ homebase: dir, location: 'local' }) }
  const result = await run({}, fakeContext({ p }).ctx)
  assert.equal(result.data.source, join(dir, 'package.json'))
  assert.deepEqual(result.data.packages.map((r: any) => [r.name, r.source, r.declared, r.current]), [
    ['zod', 'dependencies', '^3.24.1', '3.24.1'],
    ['lodash', 'dependencies', '~4.17.15', '4.17.15'],
    ['request', 'devDependencies', '2.88.0', '2.88.0'],
  ])
  assert.deepEqual(result.data.skipped.map((s: any) => s.name), ['mine', 'gh'])
  assert.match(result.summary, /Skipped 2 non-registry dependencies: mine, gh\./)
  const prodOnly = await run({ includeDev: false }, fakeContext({ p }).ctx)
  assert.deepEqual(prodOnly.data.packages.map((r: any) => r.name), ['zod', 'lodash'])
})

test('asks for packages when there is no homebase or package.json', async t => {
  await assert.rejects(run({}, fakeContext().ctx), (e: any) => e.outcome === 'setup_required' && /Name the packages/.test(e.message))
  await assert.rejects(run({}, fakeContext({ p: { one: () => ({ homebase: '', location: 'none' }) } }).ctx), (e: any) => e.outcome === 'setup_required')
  const dir = mkdtempSync(join(tmpdir(), 'npm-watch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await assert.rejects(run({}, fakeContext({ p: { one: () => ({ homebase: dir, location: 'local' }) } }).ctx), /no readable package\.json/)
  writeFileSync(join(dir, 'package.json'), '{nope')
  await assert.rejects(run({}, fakeContext({ p: { one: () => ({ homebase: dir, location: 'local' }) } }).ctx), (e: any) => e.outcome === 'failed' && /not valid JSON/.test(e.message))
})

test('degrades per package and fails clearly when the registry is down', async () => {
  const noAdvisories = fakeContext({ fail: u => u.pathname.endsWith('/advisories/bulk') ? new Response('', { status: 503 }) : undefined })
  const partial = await run({ packages: ['zod'] }, noAdvisories.ctx)
  assert.equal(partial.data.advisoriesError, 'registry.npmjs.org answered HTTP 503')
  assert.match(partial.summary, /Advisories unavailable: registry\.npmjs\.org answered HTTP 503\./)
  const down = fakeContext({ fail: u => u.hostname === 'registry.npmjs.org' ? new Response('', { status: 429 }) : undefined })
  await assert.rejects(run({ packages: ['zod', 'lodash'] }, down.ctx), (e: any) => e.outcome === 'failed' && /could not check any package: registry\.npmjs\.org is rate limiting/.test(e.message))
  const offline = { settings: {}, access() {}, fetch: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) } }
  await assert.rejects(run({ packages: ['zod'] }, offline as never), /could not reach registry\.npmjs\.org: ENOTFOUND/)
})

test('rejects malformed package names', async () => {
  await assert.rejects(run({ packages: ['../etc/passwd'] }, fakeContext().ctx), /is not an npm package name/)
  await assert.rejects(run({ packages: ['react@git+https://x'] }, fakeContext().ctx), /no usable version/)
})

test('version helpers', () => {
  assert.deepEqual(parseSpec('@types/node@20.1.0'), { name: '@types/node', declared: '20.1.0', current: '20.1.0', source: 'input' })
  assert.deepEqual(parseSpec('react'), { name: 'react', declared: null, current: null, source: 'input' })
  assert.equal(minVersion('^1.2.3'), '1.2.3')
  assert.equal(minVersion('>=2.0.0 <3'), '2.0.0')
  assert.equal(minVersion('1.x'), '1.0.0')
  assert.equal(minVersion('~1'), '1.0.0')
  assert.equal(minVersion('^1.0.0 || ^2.0.0'), '1.0.0')
  assert.equal(minVersion('2.0.0-beta.1'), '2.0.0-beta.1')
  assert.equal(minVersion('<2'), null)
  assert.equal(minVersion('workspace:*'), null)
  assert.equal(minVersion('*'), null)
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0'), -1)
  assert.equal(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10'), -1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-beta.9'), 1)
  assert.equal(behind('1.2.3', '2.0.0'), 'major')
  assert.equal(behind('1.2.3', '1.3.0'), 'minor')
  assert.equal(behind('2.0.0-rc.1', '2.0.0'), 'prerelease')
  assert.equal(behind('3.0.0', '2.9.9'), null)
  assert.equal(compactCount(1234), '1.2k')
  assert.equal(compactCount(null), 'n/a')
  const { wanted, skipped } = fromPackageJson({ dependencies: { alias: 'npm:real-pkg@^1.2.0', any: '*' } }, true)
  assert.deepEqual(wanted.map(w => [w.name, w.current]), [['real-pkg', '1.2.0'], ['any', null]])
  assert.deepEqual(skipped, [])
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
