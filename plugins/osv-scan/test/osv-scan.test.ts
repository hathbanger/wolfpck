import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { z } from 'wolfpack/extension'
import extension, {
  fitSummary, summaryLimit, collapse, compareVersions, cvss3Score, describe, fixedVersion, parseCargoLock, parseGoSum, parseNpmLock, parseRequirements, readLockfiles, severityOf,
} from '../index.ts'

const vulns: Record<string, any> = {
  'GHSA-39vw-qp34-rmwf': {
    id: 'GHSA-39vw-qp34-rmwf', summary: 'Uncontrolled recursion in serde_yaml', aliases: ['RUSTSEC-2018-0005'],
    database_specific: { severity: 'MODERATE' },
    affected: [{ package: { name: 'serde_yaml', ecosystem: 'crates.io' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0.6.0-rc1' }, { fixed: '0.8.4' }] }] }],
    references: [{ type: 'ADVISORY', url: 'https://github.com/advisories/GHSA-39vw-qp34-rmwf' }],
  },
  'RUSTSEC-2018-0005': {
    id: 'RUSTSEC-2018-0005', summary: 'Uncontrolled recursion leads to abort in deserialization', aliases: ['GHSA-39vw-qp34-rmwf'],
    affected: [{ package: { name: 'serde_yaml', ecosystem: 'crates.io' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0.6.0-rc1' }, { fixed: '0.8.4' }] }] }],
    references: [{ type: 'ADVISORY', url: 'https://rustsec.org/advisories/RUSTSEC-2018-0005.html' }],
  },
  'GHSA-35jh-r3h4-6jhm': {
    id: 'GHSA-35jh-r3h4-6jhm', summary: 'Command Injection in lodash', aliases: ['CVE-2021-23337'],
    severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H' }],
    database_specific: { severity: 'HIGH' },
    affected: [{ package: { name: 'lodash', ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }] }],
  },
  'GHSA-p6mc-m468-83gw': {
    id: 'GHSA-p6mc-m468-83gw', summary: 'Prototype Pollution in lodash', aliases: ['CVE-2020-8203'],
    severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:H/A:H' }],
    affected: [{ package: { name: 'lodash', ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '3.7.0' }, { fixed: '4.17.19' }] }] }],
  },
  'PYSEC-2018-28': {
    id: 'PYSEC-2018-28', details: 'Requests before 2.20.0 sends an HTTP Authorization header to an http URI.\nMore text.', aliases: ['CVE-2018-18074'],
    affected: [{ package: { name: 'requests', ecosystem: 'PyPI' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '2.20.0' }] }] }],
  },
  'GO-2022-0236': {
    id: 'GO-2022-0236', summary: 'Panic in golang.org/x/net', aliases: ['CVE-2021-31525'],
    severity: [{ type: 'CVSS_V4', score: 'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:N/VA:H/SC:N/SI:N/SA:N' }],
    affected: [
      { package: { name: 'stdlib', ecosystem: 'Go' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.15.12' }] }] },
      { package: { name: 'golang.org/x/net', ecosystem: 'Go' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '0.0.0-20210428140749-89ef3d95e781' }] }] },
    ],
  },
}

const affected: Record<string, string[]> = {
  'crates.io:serde_yaml@0.8.0': ['GHSA-39vw-qp34-rmwf', 'RUSTSEC-2018-0005'],
  'npm:lodash@4.17.15': ['GHSA-35jh-r3h4-6jhm', 'GHSA-p6mc-m468-83gw'],
  'PyPI:requests@2.19.0': ['PYSEC-2018-28'],
  'Go:golang.org/x/net@v0.0.0-20210226172049-e18ecbb05110': ['GO-2022-0236', 'GHSA-gone'],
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
      assert.equal(url.hostname, 'api.osv.dev')
      if (url.pathname === '/v1/querybatch') {
        const { queries } = JSON.parse(String(init!.body))
        return reply(200, { results: queries.map((q: any) => {
          const ids = affected[`${q.package.ecosystem}:${q.package.name}@${q.version}`]
          return ids ? { vulns: ids.map(id => ({ id, modified: '2024-01-01T00:00:00Z' })) } : {}
        }) })
      }
      const id = decodeURIComponent(url.pathname.replace('/v1/vulns/', ''))
      return vulns[id] ? reply(200, vulns[id]) : reply(404, { code: 5, message: 'Bug not found.' })
    },
  }
  return { ctx: ctx as never, calls, accessed: () => accessed }
}

async function run(raw: Record<string, unknown>, ctx: never) {
  const tool = extension.tools!['osv-scan.scan']
  const result = await tool.run(z.strictObject(tool.input).parse(raw), ctx)
  tool.output.parse(result.data)
  return result as { summary: string; data: any; provenance?: string[] }
}

const npmLock = JSON.stringify({
  name: 'app', lockfileVersion: 3,
  packages: {
    '': { name: 'app', version: '1.0.0' },
    'node_modules/lodash': { version: '4.17.15' },
    'node_modules/@scope/kit': { version: '2.1.0' },
    'node_modules/a/node_modules/lodash': { version: '4.17.15' },
    'node_modules/b/node_modules/lodash': { version: '4.17.21' },
    'node_modules/alias': { name: 'real-pkg', version: '1.2.0' },
    'node_modules/linked': { resolved: '../linked', link: true },
    'packages/local': { version: '0.0.1' },
    'node_modules/gitdep': { version: 'git+ssh://git@github.com/x/y.git#abc' },
  },
})

const cargoLock = `version = 3

[[package]]
name = "serde_yaml"
version = "0.8.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "abc"
dependencies = [
 "yaml-rust",
]

[[package]]
name = "my-app"
version = "0.1.0"

[[package]]
name = "forked"
version = "1.0.0"
source = "git+https://github.com/x/forked#deadbeef"

[[package]]
name = "sparse-crate"
version = "2.0.0"
source = "sparse+https://index.crates.io/"

[metadata]
"checksum x" = "y"
`

const goSum = `golang.org/x/net v0.0.0-20210226172049-e18ecbb05110 h1:abc=
golang.org/x/net v0.0.0-20210226172049-e18ecbb05110/go.mod h1:def=
github.com/old/thing v2.0.0+incompatible h1:ghi=
github.com/old/thing v2.0.0+incompatible/go.mod h1:jkl=
github.com/only/resolved v1.0.0/go.mod h1:mno=

`

const requirements = `# pinned
requests==2.19.0
Django[argon2]==3.2.1 ; python_version >= "3.8"
flask>=2.0
numpy==1.26.*
-r other.txt
urllib3==1.26.5 \\
    --hash=sha256:abc
`

test('scans named packages, collapses aliases and picks the fixed version', async () => {
  const fake = fakeContext()
  const result = await run({ packages: [
    { name: 'serde_yaml', version: '0.8.0', ecosystem: 'crates.io' },
    { name: 'lodash', version: '4.17.15', ecosystem: 'npm' },
    { name: 'zod', version: '3.22.4', ecosystem: 'npm' },
    { name: 'lodash', version: '4.17.15', ecosystem: 'npm' },
  ] }, fake.ctx)
  assert.equal(result.data.scanned, 3)
  assert.deepEqual(result.data.byEcosystem, { 'crates.io': 1, npm: 2 })
  assert.equal(result.data.vulnerable, 2)
  assert.equal(result.data.vulnerabilities, 3)
  const [lodash, serde] = result.data.findings
  assert.equal(lodash.package, 'lodash')
  assert.equal(lodash.worst, 'high')
  assert.deepEqual(lodash.vulnerabilities.map((v: any) => [v.id, v.severity, v.fixed]), [['GHSA-35jh-r3h4-6jhm', 'high', '4.17.21'], ['GHSA-p6mc-m468-83gw', 'high', '4.17.19']])
  assert.equal(lodash.vulnerabilities[1].cvss.score, 7.4)
  assert.deepEqual(lodash.vulnerabilities[0].aliases, ['CVE-2021-23337'])
  assert.equal(serde.vulnerabilities.length, 1)
  assert.equal(serde.vulnerabilities[0].id, 'GHSA-39vw-qp34-rmwf')
  assert.deepEqual(serde.vulnerabilities[0].aliases, ['RUSTSEC-2018-0005'])
  assert.equal(serde.vulnerabilities[0].severity, 'moderate')
  assert.equal(serde.vulnerabilities[0].fixed, '0.8.4')
  assert.equal(serde.vulnerabilities[0].url, 'https://osv.dev/vulnerability/GHSA-39vw-qp34-rmwf')
  assert.deepEqual(serde.vulnerabilities[0].references, ['https://github.com/advisories/GHSA-39vw-qp34-rmwf', 'https://rustsec.org/advisories/RUSTSEC-2018-0005.html'])
  const batch = fake.calls.find(c => c.url.pathname === '/v1/querybatch')!
  assert.deepEqual(batch.body.queries[0], { package: { name: 'serde_yaml', ecosystem: 'crates.io' }, version: '0.8.0' })
  assert.equal(batch.body.queries.length, 3)
  assert.equal(result.summary, [
    'Scanned 3 packages (npm 2, crates.io 1): 2 vulnerable.',
    '⚠ high: lodash 4.17.15 — GHSA-35jh-r3h4-6jhm fixed in 4.17.21',
    '⚠ high: lodash 4.17.15 — GHSA-p6mc-m468-83gw fixed in 4.17.19',
    '⚠ moderate: serde_yaml 0.8.0 — GHSA-39vw-qp34-rmwf fixed in 0.8.4',
  ].join('\n'))
  assert.deepEqual(result.provenance, ['https://osv.dev/vulnerability/GHSA-35jh-r3h4-6jhm', 'https://osv.dev/vulnerability/GHSA-p6mc-m468-83gw', 'https://osv.dev/vulnerability/GHSA-39vw-qp34-rmwf'])
  assert.equal(fake.accessed(), 1)
})

test('filters by severity and ecosystem', async () => {
  const packages = [
    { name: 'serde_yaml', version: '0.8.0', ecosystem: 'crates.io' },
    { name: 'lodash', version: '4.17.15', ecosystem: 'npm' },
  ]
  const high = await run({ packages, minSeverity: 'high' }, fakeContext().ctx)
  assert.deepEqual(high.data.findings.map((f: any) => f.package), ['lodash'])
  assert.equal(high.data.filtered, 1)
  assert.match(high.summary, /1 below high hidden\./)
  const crates = await run({ packages, ecosystems: ['crates.io'] }, fakeContext().ctx)
  assert.equal(crates.data.scanned, 1)
  assert.deepEqual(crates.data.byEcosystem, { 'crates.io': 1 })
  await assert.rejects(run({ packages, ecosystems: ['Go'] }, fakeContext().ctx), (e: any) => e.outcome === 'setup_required' && /no exact package versions to scan in Go/.test(e.message))
})

test('reads lockfiles from the homebase when no packages are named', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'osv-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'package-lock.json'), npmLock)
  writeFileSync(join(dir, 'Cargo.lock'), cargoLock)
  writeFileSync(join(dir, 'go.sum'), goSum)
  writeFileSync(join(dir, 'requirements.txt'), requirements)
  const p = { one: () => ({ homebase: dir, location: 'local' }) }
  const result = await run({}, fakeContext({ p }).ctx)
  assert.deepEqual(result.data.sources.map((s: any) => [s.file, s.ecosystem, s.packages, s.error]), [
    [join(dir, 'package-lock.json'), 'npm', 4, null],
    [join(dir, 'Cargo.lock'), 'crates.io', 2, null],
    [join(dir, 'go.sum'), 'Go', 2, null],
    [join(dir, 'requirements.txt'), 'PyPI', 3, null],
  ])
  assert.equal(result.data.scanned, 11)
  assert.deepEqual(result.data.byEcosystem, { npm: 4, 'crates.io': 2, Go: 2, PyPI: 3 })
  assert.equal(result.data.vulnerable, 4)
  const go = result.data.findings.find((f: any) => f.ecosystem === 'Go')
  assert.equal(go.vulnerabilities.find((v: any) => v.id === 'GO-2022-0236').fixed, '0.0.0-20210428140749-89ef3d95e781')
  assert.equal(go.vulnerabilities.find((v: any) => v.id === 'GO-2022-0236').cvss.score, null)
  const gone = go.vulnerabilities.find((v: any) => v.id === 'GHSA-gone')
  assert.deepEqual([gone.detailed, gone.severity, gone.error], [false, 'unknown', 'not found on OSV'])
  const py = result.data.findings.find((f: any) => f.ecosystem === 'PyPI')
  assert.equal(py.vulnerabilities[0].summary, 'Requests before 2.20.0 sends an HTTP Authorization header to an http URI.')
  assert.match(result.summary, /^Scanned 11 packages \(npm 4, PyPI 3, crates\.io 2, Go 2\): 4 vulnerable\./)
  assert.match(result.summary, /⚠ unknown: golang\.org\/x\/net v0\.0\.0-20210226172049-e18ecbb05110 — GHSA-gone details not fetched/)
  assert.match(result.summary, /1 vulnerability lookup failed\./)
  const npmOnly = await run({ ecosystems: ['npm'] }, fakeContext({ p }).ctx)
  assert.equal(npmOnly.data.scanned, 4)
})

test('asks for packages when there is no homebase or lockfile, and reports broken lockfiles', async t => {
  await assert.rejects(run({}, fakeContext().ctx), (e: any) => e.outcome === 'setup_required' && /Name the packages/.test(e.message))
  await assert.rejects(run({}, fakeContext({ p: { one: () => ({ homebase: '', location: 'none' }) } }).ctx), (e: any) => e.outcome === 'setup_required')
  const dir = mkdtempSync(join(tmpdir(), 'osv-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const p = { one: () => ({ homebase: dir, location: 'local' }) }
  await assert.rejects(run({}, fakeContext({ p }).ctx), (e: any) => e.outcome === 'setup_required' && /no package-lock\.json, Cargo\.lock, go\.sum or requirements\.txt/.test(e.message))
  writeFileSync(join(dir, 'package-lock.json'), '{nope')
  await assert.rejects(run({}, fakeContext({ p }).ctx), (e: any) => e.outcome === 'failed' && /could not read any lockfile/.test(e.message))
  writeFileSync(join(dir, 'requirements.txt'), 'requests==2.19.0\n')
  const partial = await run({}, fakeContext({ p }).ctx)
  assert.equal(partial.data.scanned, 1)
  assert.match(partial.data.sources[0].error, /^could not parse/)
  assert.match(partial.summary, /package-lock\.json: could not parse/)
})

test('fails clearly when OSV is down and degrades when detail lookups fail', async () => {
  const packages = [{ name: 'lodash', version: '4.17.15', ecosystem: 'npm' }]
  await assert.rejects(run({ packages }, fakeContext({ fail: u => u.pathname === '/v1/querybatch' ? new Response('', { status: 503 }) : undefined }).ctx),
    (e: any) => e.outcome === 'failed' && /could not query OSV: api\.osv\.dev answered HTTP 503/.test(e.message))
  await assert.rejects(run({ packages }, fakeContext({ fail: u => u.pathname === '/v1/querybatch' ? new Response('', { status: 429 }) : undefined }).ctx), /rate limiting/)
  const offline = { settings: {}, access() {}, signal: new AbortController().signal, fetch: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) } }
  await assert.rejects(run({ packages }, offline as never), /could not reach api\.osv\.dev: ENOTFOUND/)
  const flaky = await run({ packages }, fakeContext({ fail: u => u.pathname.includes('p6mc') ? new Response('', { status: 500 }) : undefined }).ctx)
  const failed = flaky.data.findings[0].vulnerabilities.find((v: any) => v.id === 'GHSA-p6mc-m468-83gw')
  assert.deepEqual([failed.detailed, failed.error], [false, 'api.osv.dev answered HTTP 500'])
  assert.match(flaky.summary, /GHSA-p6mc-m468-83gw details not fetched/)
  assert.match(flaky.summary, /1 vulnerability lookup failed\./)
})

test('caps detail fetches and reports the rest as truncated', async () => {
  const many = Array.from({ length: 70 }, (_, i) => `GHSA-many-${String(i).padStart(4, '0')}`)
  let inFlight = 0
  let peak = 0
  const base = fakeContext({ fail: u => u.pathname === '/v1/querybatch' ? new Response(JSON.stringify({ results: [{ vulns: many.map(id => ({ id })) }] }), { status: 200 }) : undefined })
  const fetcher = (base.ctx as any).fetch
  const ctx = { ...(base.ctx as any), fetch: async (input: string, init?: RequestInit) => {
    inFlight++
    peak = Math.max(peak, inFlight)
    await new Promise(r => setTimeout(r, 2))
    try { return await fetcher(input, init) } finally { inFlight-- }
  } }
  const result = await run({ packages: [{ name: 'big', version: '1.0.0', ecosystem: 'npm' }] }, ctx as never)
  assert.equal(result.data.truncated, 10)
  assert.ok(peak <= 6)
  assert.equal(result.data.findings[0].vulnerabilities.length, 70)
  assert.equal(result.data.findings[0].vulnerabilities.filter((v: any) => /not fetched/.test(v.error ?? '')).length, 10)
  assert.ok(result.summary.length <= summaryLimit)
  assert.match(result.summary, /\n…\d+ more in data\.$/)
})

test('lockfile parsers', () => {
  assert.deepEqual(parseNpmLock(npmLock).map(d => `${d.name}@${d.version}`), ['lodash@4.17.15', '@scope/kit@2.1.0', 'lodash@4.17.21', 'real-pkg@1.2.0'])
  assert.deepEqual(parseNpmLock(JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: '1.0.0', dependencies: { b: { version: '2.0.0' } } }, c: { version: 'file:../c' } } })).map(d => d.name), ['a', 'b'])
  assert.deepEqual(parseCargoLock(cargoLock).map(d => `${d.name}@${d.version}`), ['serde_yaml@0.8.0', 'sparse-crate@2.0.0'])
  assert.deepEqual(parseGoSum(goSum).map(d => `${d.name}@${d.version}`), ['golang.org/x/net@v0.0.0-20210226172049-e18ecbb05110', 'github.com/old/thing@v2.0.0'])
  assert.deepEqual(parseRequirements(requirements).map(d => `${d.name}@${d.version}`), ['requests@2.19.0', 'Django@3.2.1', 'urllib3@1.26.5'])
  assert.throws(() => parseNpmLock('{nope'))
})

test('readLockfiles skips missing files', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'osv-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'go.sum'), goSum)
  const found = await readLockfiles(dir)
  assert.deepEqual(found.sources.map(s => s.ecosystem), ['Go'])
  assert.equal(found.deps.length, 2)
})

test('version, severity and fix helpers', () => {
  assert.equal(compareVersions('0', '0.0.1'), -1)
  assert.equal(compareVersions('v1.2.3', '1.2.3'), 0)
  assert.equal(compareVersions('0.6.0-rc1', '0.8.0'), -1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(compareVersions('0.0.0-20210226172049-e18ecbb05110', '0.0.0-20210428140749-89ef3d95e781'), -1)
  assert.equal(compareVersions('2.20.0', '2.9.1'), 1)
  assert.equal(compareVersions('2.0.0rc1', '2.0.0'), -1)
  assert.equal(compareVersions('1.10', '1.9.9'), 1)
  assert.equal(cvss3Score('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'), 9.8)
  assert.equal(cvss3Score('CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H'), 7.2)
  assert.equal(cvss3Score('CVSS:3.0/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N'), 6.1)
  assert.equal(cvss3Score('CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:N/I:N/A:N'), 0)
  assert.equal(cvss3Score('CVSS:4.0/AV:N'), null)
  assert.equal(cvss3Score('CVSS:3.1/AV:Q/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'), null)
  const dep = { name: 'pkg', version: '1.5.0', ecosystem: 'npm' as const }
  const pkg = { name: 'pkg', ecosystem: 'npm' }
  assert.deepEqual(severityOf({ severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }] }, dep), { severity: 'critical', cvss: { score: 9.8, vector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' } })
  assert.equal(severityOf({ affected: [{ package: pkg, ecosystem_specific: { severity: 'medium' } }] }, dep).severity, 'moderate')
  assert.equal(severityOf({}, dep).severity, 'unknown')
  const branches = { affected: [{ package: pkg, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.2.0' }, { introduced: '1.4.0' }, { fixed: '1.6.1' }] }] }] }
  assert.equal(fixedVersion(branches, dep), '1.6.1')
  assert.equal(fixedVersion(branches, { ...dep, version: '1.1.0' }), '1.2.0')
  assert.equal(fixedVersion({ affected: [{ package: pkg, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '1.0.0' }, { last_affected: '1.9.0' }] }] }] }, dep), null)
  assert.equal(fixedVersion({ affected: [{ package: pkg, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }] }] }] }, dep), null)
  assert.equal(fixedVersion({ affected: [{ package: pkg, versions: ['1.5.0'], ranges: [{ type: 'SEMVER', events: [{ introduced: '2.0.0' }, { fixed: '2.0.3' }] }] }] }, dep), '2.0.3')
  assert.equal(fixedVersion({ affected: [{ package: { name: 'other', ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '9.0.0' }] }] }] }, dep), null)
  assert.equal(fixedVersion({ affected: [{ package: { name: 'Py_Thing', ecosystem: 'PyPI' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '2.0' }] }] }] }, { name: 'py-thing', version: '1.0', ecosystem: 'PyPI' }), '2.0')
  const a = describe('RUSTSEC-1', { aliases: ['GHSA-x', 'CVE-1'], summary: 'A' }, dep)
  const b = describe('GHSA-x', { aliases: ['RUSTSEC-1'], database_specific: { severity: 'HIGH' } }, dep)
  const c = describe('GHSA-y', {}, dep)
  const merged = collapse([a, c, b])
  assert.deepEqual(merged.map(v => [v.id, v.severity, v.aliases]), [['GHSA-x', 'high', ['CVE-1', 'RUSTSEC-1']], ['GHSA-y', 'unknown', []]])
  assert.equal(merged[0].summary, 'A')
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
