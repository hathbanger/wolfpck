import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'wolfpack/extension'
import extension, { fitSummary, summaryLimit, compare, decodeCaa, domainsFrom, normalizeData, normalizeDomain, parseResponse, typesFrom, unquoteTxt } from '../index.ts'

const codes: Record<string, number> = { A: 1, NS: 2, CNAME: 5, SOA: 6, MX: 15, TXT: 16, AAAA: 28, CAA: 257 }

type Zone = Record<string, Record<string, string[]> | 'NXDOMAIN' | 'SERVFAIL'>

const base: Zone = {
  'example.com': {
    A: ['93.184.215.14', '93.184.215.15', '93.184.215.16'],
    AAAA: ['2606:2800:21f:cb07:6820:80da:af6b:8b2c'],
    MX: ['10 mail.example.com.'],
    NS: ['a.iana-servers.net.', 'b.iana-servers.net.'],
    TXT: ['v=spf1 -all', 'site-verification=abc123'],
  },
  '_dmarc.example.com': { TXT: ['v=DMARC1; p=reject; rua=mailto:d@example.com'] },
  'www.example.org': { CNAME: ['example.org.'], A: ['203.0.113.7'] },
  '_dmarc.www.example.org': 'NXDOMAIN',
  'gone.example.net': 'NXDOMAIN',
  '_dmarc.gone.example.net': 'NXDOMAIN',
  'broken.example.net': 'SERVFAIL',
  '_dmarc.broken.example.net': 'SERVFAIL',
}

function quoteTxt(value: string) {
  const parts = value.match(/.{1,20}/g) ?? ['']
  return parts.map(p => `"${p.replace(/"/g, '\\"')}"`).join(' ')
}

function fakeContext(options: { settings?: Record<string, unknown>; google?: Zone; ad?: boolean; fail?: (url: URL) => Response | Promise<Response> | undefined } = {}) {
  const calls: URL[] = []
  let accessed = 0
  const ctx = {
    settings: options.settings ?? {}, signal: new AbortController().signal, access: () => { accessed++ },
    fetch: async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push(url)
      const failed = await options.fail?.(url)
      if (failed) return failed
      const cloudflare = url.hostname === 'cloudflare-dns.com'
      if (cloudflare) {
        assert.equal(url.pathname, '/dns-query')
        assert.equal(new Headers(init?.headers).get('accept'), 'application/dns-json')
      } else {
        assert.equal(url.hostname, 'dns.google')
        assert.equal(url.pathname, '/resolve')
      }
      const name = url.searchParams.get('name')!
      const type = url.searchParams.get('type')!
      const zone = !cloudflare && options.google ? { ...base, ...options.google } : base
      const entry = zone[name]
      const dot = cloudflare ? '' : '.'
      const body: Record<string, unknown> = { Status: 0, TC: false, RD: true, RA: true, AD: options.ad ?? false, CD: false, Question: [{ name: name + dot, type: codes[type] }] }
      if (entry === 'NXDOMAIN') body.Status = 3
      else if (entry === 'SERVFAIL') body.Status = 2
      else if (entry) {
        const answers: unknown[] = []
        if (entry.CNAME && type !== 'CNAME') answers.push({ name: name + dot, type: 5, TTL: 300, data: entry.CNAME[0] })
        for (const data of entry[type] ?? []) answers.push({ name: name + dot, type: codes[type], TTL: cloudflare ? 300 : 120, data: type === 'TXT' && cloudflare ? quoteTxt(data) : data })
        if (answers.length) body.Answer = answers
      } else body.Status = 3
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/dns-json' } })
    },
  }
  return { ctx: ctx as never, calls, accessed: () => accessed }
}

async function run(raw: Record<string, unknown>, ctx: never) {
  const tool = extension.tools!['dns-check.lookup']
  const result = await tool.run(z.strictObject(tool.input).parse(raw), ctx)
  tool.output.parse(result.data)
  return result as { summary: string; data: any; provenance: string[] }
}

test('looks up each type on both resolvers and reports agreement, email posture and expectations', async () => {
  const fake = fakeContext({ ad: true })
  const result = await run({ domains: ['https://Example.com/path?q=1'], expect: { 'example.com': ['93.184.215.14', 'site-verification=abc123'] } }, fake.ctx)
  const [d] = result.data.domains
  assert.equal(d.domain, 'example.com')
  assert.equal(d.status, 'NOERROR')
  assert.deepEqual(d.records.map((r: any) => r.type), ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS'])
  const a = d.records.find((r: any) => r.type === 'A')
  assert.deepEqual(a.cloudflare.answers, [{ data: '93.184.215.14', ttl: 300 }, { data: '93.184.215.15', ttl: 300 }, { data: '93.184.215.16', ttl: 300 }])
  assert.equal(a.google.answers[0].ttl, 120)
  assert.equal(a.agree, true)
  assert.equal(a.ad, true)
  assert.deepEqual(d.records.find((r: any) => r.type === 'MX').values, ['10 mail.example.com'])
  assert.deepEqual(d.records.find((r: any) => r.type === 'TXT').cloudflare.answers.map((x: any) => x.data), ['site-verification=abc123', 'v=spf1 -all'])
  assert.equal(d.records.find((r: any) => r.type === 'TXT').agree, true)
  assert.deepEqual(d.email.spf, ['v=spf1 -all'])
  assert.equal(d.email.dmarcPolicy, 'reject')
  assert.deepEqual(d.expectations.map((e: any) => [e.value, e.met, e.foundIn]), [['93.184.215.14', true, ['A']], ['site-verification=abc123', true, ['TXT']]])
  assert.deepEqual(d.flags, [])
  assert.equal(result.data.flagged, 0)
  assert.match(result.summary, /^Looked up 1 domain \(A, AAAA, CNAME, MX, TXT, NS\) on Cloudflare and Google: 1 fine, 0 flagged\./)
  assert.match(result.summary, /✓ example\.com: A 93\.184\.215\.14, 93\.184\.215\.15 \+1 · both resolvers agree · DNSSEC · 2\/2 expected found · DMARC p=reject · SPF/)
  assert.ok(fake.calls.some(u => u.searchParams.get('name') === '_dmarc.example.com' && u.hostname === 'dns.google'))
  assert.equal(fake.calls.length, 14)
  assert.deepEqual(result.provenance, ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve'])
  assert.equal(fake.accessed(), 1)
})

test('flags disagreement, NXDOMAIN, SERVFAIL, missing expectations and missing CAA, SPF and DMARC', async () => {
  const google: Zone = { 'example.com': { ...(base['example.com'] as Record<string, string[]>), A: ['198.51.100.9'] } }
  const fake = fakeContext({ google, settings: { domains: 'example.com, gone.example.net broken.example.net www.example.org' } })
  const result = await run({ types: ['A', 'TXT', 'CAA', 'CNAME'], expect: { 'www.example.org': ['198.51.100.1'], 'example.com': ['93.184.215.14'] } }, fake.ctx)
  const by = Object.fromEntries(result.data.domains.map((d: any) => [d.domain, d]))
  assert.deepEqual(Object.keys(by), ['example.com', 'gone.example.net', 'broken.example.net', 'www.example.org'])
  assert.deepEqual(by['example.com'].flags, ['disagree', 'expectation_missing', 'no_caa'])
  assert.deepEqual(by['example.com'].problems, ['resolvers disagree on A (propagating?)', '"93.184.215.14" only on Cloudflare (propagating?)'])
  assert.equal(by['example.com'].records[0].agree, false)
  assert.deepEqual(by['example.com'].records[0].values, ['198.51.100.9', '93.184.215.14', '93.184.215.15', '93.184.215.16'])
  assert.equal(by['gone.example.net'].status, 'NXDOMAIN')
  assert.deepEqual(by['gone.example.net'].flags, ['nxdomain'])
  assert.equal(by['broken.example.net'].status, 'SERVFAIL')
  assert.deepEqual(by['broken.example.net'].flags, ['servfail'])
  const www = by['www.example.org']
  assert.deepEqual(www.records.find((r: any) => r.type === 'A').values, ['203.0.113.7'])
  assert.deepEqual(www.records.find((r: any) => r.type === 'CNAME').values, ['example.org'])
  assert.deepEqual(www.flags, ['expectation_missing', 'no_caa', 'no_spf', 'no_dmarc'])
  assert.equal(result.data.flagged, 4)
  assert.match(result.summary, /⚠ example\.com: resolvers disagree on A \(propagating\?\); "93\.184\.215\.14" only on Cloudflare/)
  assert.match(result.summary, /⚠ gone\.example\.net: does not exist \(NXDOMAIN\)/)
  assert.match(result.summary, /⚠ www\.example\.org: expected "198\.51\.100\.1" not found; no CAA record/)
  assert.ok(result.summary.length <= summaryLimit)
})

test('flags a DMARC disagreement and multiple SPF records', async () => {
  const google: Zone = { '_dmarc.example.com': 'NXDOMAIN', 'example.com': { TXT: ['v=spf1 -all', 'v=spf1 include:x -all'] } }
  const fake = fakeContext({ google })
  const result = await run({ domains: ['example.com'], types: ['TXT'] }, fake.ctx)
  const [d] = result.data.domains
  assert.deepEqual(d.flags, ['disagree', 'spf_multiple'])
  assert.match(d.problems[0], /resolvers disagree on TXT, _dmarc TXT/)
  assert.equal(d.email.dmarcRecord.google.status, 'NXDOMAIN')
})

test('reports resolver failures per domain and fails when neither resolver answers', async () => {
  const half = fakeContext({ fail: u => (u.hostname === 'dns.google' ? new Response('nope', { status: 503 }) : undefined) })
  const partial = await run({ domains: ['example.com'], types: ['A'] }, half.ctx)
  const [d] = partial.data.domains
  assert.deepEqual(d.flags, ['resolver_error'])
  assert.equal(d.problems[0], 'Google lookup failed (A): HTTP 503')
  assert.equal(d.records[0].agree, false)
  const junk = fakeContext({ fail: u => (u.hostname === 'cloudflare-dns.com' ? new Response('<html>', { status: 200 }) : undefined) })
  const notJson = await run({ domains: ['example.com'], types: ['A'] }, junk.ctx)
  assert.equal(notJson.data.domains[0].records[0].cloudflare.error, 'response was not JSON')
  const offline = { settings: {}, access() {}, signal: new AbortController().signal, fetch: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }) } }
  await assert.rejects(run({ domains: ['example.com'] }, offline as never), (e: any) => e.outcome === 'failed' && /could not reach either resolver: ENOTFOUND/.test(e.message))
})

test('asks for domains and refuses names that are not domains', async () => {
  await assert.rejects(run({}, fakeContext().ctx), (e: any) => e.outcome === 'setup_required' && /set default domains/.test(e.message))
  await assert.rejects(run({}, fakeContext({ settings: { domains: ' , ' } }).ctx), (e: any) => e.outcome === 'setup_required')
  await assert.rejects(run({ domains: ['8.8.8.8'] }, fakeContext().ctx), (e: any) => e.outcome === 'denied' && /IP address/.test(e.message))
  await assert.rejects(run({ domains: ['exa mple.com'] }, fakeContext().ctx), /contains spaces/)
  await assert.rejects(run({ domains: ['ok.com'], expect: { '[::1]': ['x'] } }, fakeContext().ctx), /IP address/)
  await assert.rejects(run({ domains: Array.from({ length: 10 }, (_, i) => `d${i}.com`), expect: { 'extra.com': ['x'] } }, fakeContext().ctx), /up to 10 domains/)
})

test('domain helpers', () => {
  assert.equal(normalizeDomain('HTTPS://User@Example.COM:8443/a/b'), 'example.com')
  assert.equal(normalizeDomain('example.com.'), 'example.com')
  assert.equal(normalizeDomain('example.com/path'), 'example.com')
  assert.equal(normalizeDomain('_acme-challenge.example.com'), '_acme-challenge.example.com')
  assert.equal(normalizeDomain('bücher.de'), 'xn--bcher-kva.de')
  for (const bad of ['localhost', '127.0.0.1', '[2001:db8::1]', 'http://10.0.0.1/', '-bad.com', 'a..b.com', 'x.123', `${'a'.repeat(64)}.com`, `${'a.'.repeat(130)}com`, 'exa$mple.com']) {
    assert.throws(() => normalizeDomain(bad), (e: any) => e.outcome === 'denied', bad)
  }
  assert.deepEqual(domainsFrom(undefined, 'a.com, b.com a.com'), ['a.com', 'b.com'])
  assert.deepEqual(domainsFrom(['x.com'], 'a.com', { 'y.com': [] }), ['x.com', 'y.com'])
  assert.deepEqual(typesFrom(undefined), ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS'])
  assert.deepEqual(typesFrom(['SOA', 'A', 'A']), ['A', 'SOA'])
})

test('record helpers normalize both resolvers to the same values', () => {
  assert.equal(unquoteTxt('"v=spf1 include:_spf.google.com" " ~all"'), 'v=spf1 include:_spf.google.com ~all')
  assert.equal(unquoteTxt('"say \\"hi\\"\\059"'), 'say "hi";')
  assert.equal(unquoteTxt('plain text'), 'plain text')
  assert.equal(decodeCaa('\\# 19 00 05 69 73 73 75 65 6c 65 74 73 65 6e 63 72 79 70 74'), '0 issue "letsencrypt"')
  assert.equal(decodeCaa('0 issue "pki.goog"'), '0 issue "pki.goog"')
  assert.equal(normalizeData('SOA', 'NS1.Example.com. Hostmaster.example.com. 2024 7200 3600 1209600 300'), 'ns1.example.com hostmaster.example.com 2024 7200 3600 1209600 300')
  assert.equal(normalizeData('NS', 'A.IANA-SERVERS.NET.'), 'a.iana-servers.net')
  const cf = parseResponse('A', { Status: 0, AD: true, Answer: [{ name: 'w.example.com', type: 5, TTL: 60, data: 'example.com.' }, { name: 'example.com', type: 1, TTL: 30, data: '192.0.2.2' }, { name: 'example.com', type: 1, TTL: 30, data: '192.0.2.1' }] })
  assert.deepEqual(cf, { status: 'NOERROR', rcode: 0, ad: true, answers: [{ data: '192.0.2.1', ttl: 30 }, { data: '192.0.2.2', ttl: 30 }], error: null })
  assert.equal(parseResponse('A', { Status: 5 }).status, 'REFUSED')
  assert.equal(parseResponse('A', { Status: 9 }).status, 'RCODE9')
  assert.equal(parseResponse('A', {}).error, 'response had no Status')
  const gg = parseResponse('A', { Status: 0, AD: false, Answer: [{ name: 'example.com.', type: 1, TTL: 99, data: '192.0.2.1' }, { name: 'example.com.', type: 1, TTL: 99, data: '192.0.2.2' }] })
  const both = compare('example.com', 'A', cf, gg)
  assert.equal(both.agree, true)
  assert.equal(both.ad, false)
  assert.equal(compare('example.com', 'A', cf, parseResponse('A', { Status: 3 })).status, 'MIXED')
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
