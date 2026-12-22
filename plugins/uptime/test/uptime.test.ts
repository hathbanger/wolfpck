import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { z } from 'wolfpack/extension'
import extension, { fitSummary, summaryLimit, certificate, cleanError, isPrivateAddress, normalizeUrl, probe, urlsFrom, type Deps } from '../index.ts'

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `127.0.0.1:${(server.address() as AddressInfo).port}`
}

function site() {
  return createServer((req, res) => {
    if (req.url === '/ok') { res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '5' }); return res.end('hello') }
    if (req.url === '/chunked') { res.writeHead(200, { 'content-type': 'text/html' }); res.write('<p>'); return res.end('streamed</p>') }
    if (req.url === '/moved') { res.writeHead(301, { location: '/hop' }); return res.end() }
    if (req.url === '/hop') { res.writeHead(302, { location: '/ok' }); return res.end() }
    if (req.url === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end() }
    if (req.url === '/ftp') { res.writeHead(302, { location: 'ftp://files.example/' }); return res.end() }
    if (req.url === '/fail') { res.writeHead(503); return res.end('down') }
    if (req.url === '/slow') return
    res.writeHead(404); res.end()
  })
}

async function run(raw: Record<string, unknown>, settings: Record<string, unknown>) {
  const tool = extension.tools!['uptime.check']
  let accessed = 0
  const ctx = { settings, fetch, signal: new AbortController().signal, access: () => { accessed++ } }
  const result = await tool.run(z.strictObject(tool.input).parse(raw), ctx as never)
  tool.output.parse(result.data)
  assert.equal(accessed, 1)
  return result as { summary: string; data: any }
}

test('reports status, redirect chain, latency and content length for local URLs', async t => {
  const server = site()
  const host = await listen(server)
  t.after(() => { server.closeAllConnections(); server.close() })
  const result = await run({ urls: [`http://${host}/ok`, `http://${host}/moved`, `http://${host}/chunked`, `http://${host}/fail`], timeoutMs: 2000 }, { allowPrivate: true })
  const [ok, moved, chunked, fail] = result.data.results
  assert.equal(ok.status, 200)
  assert.equal(ok.contentLength, 5)
  assert.equal(ok.contentLengthSource, 'header')
  assert.equal(ok.contentType, 'text/plain')
  assert.equal(typeof ok.latencyMs, 'number')
  assert.deepEqual(ok.flags, [])
  assert.equal(ok.tls, null)
  assert.deepEqual(moved.redirects.map((r: any) => [r.status, r.location]), [[301, `http://${host}/hop`], [302, `http://${host}/ok`]])
  assert.equal(moved.finalUrl, `http://${host}/ok`)
  assert.equal(moved.status, 200)
  assert.equal(chunked.contentLength, '<p>streamed</p>'.length)
  assert.equal(chunked.contentLengthSource, 'body')
  assert.deepEqual(fail.flags, ['bad_status'])
  assert.equal(result.data.flagged, 1)
  assert.match(result.summary, /^Checked 4 sites: 3 healthy, 1 flagged\./)
  assert.match(result.summary, /✓ http:\/\/127\.0\.0\.1:\d+\/moved: 200 in \d+ ms, 2 redirects to/)
  assert.match(result.summary, /✗ http:\/\/127\.0\.0\.1:\d+\/fail: HTTP 503/)
})

test('bounds redirects and time, and refuses non-http redirects', async t => {
  const server = site()
  const host = await listen(server)
  t.after(() => { server.closeAllConnections(); server.close() })
  const result = await run({ urls: [`http://${host}/loop`, `http://${host}/slow`, `http://${host}/ftp`], timeoutMs: 1000, maxRedirects: 2 }, { allowPrivate: true })
  const [loop, slow, ftp] = result.data.results
  assert.deepEqual(loop.flags, ['too_many_redirects'])
  assert.equal(loop.redirects.length, 3)
  assert.deepEqual(slow.flags, ['timeout'])
  assert.match(slow.error, /no response within 1000 ms/)
  assert.ok(slow.totalMs < 2500)
  assert.deepEqual(ftp.flags, ['bad_redirect'])
})

test('refuses private and local addresses unless allowed', async () => {
  let fetched = 0
  const deps: Deps = {
    fetch: (async () => { fetched++; return new Response('') }) as typeof fetch,
    resolve: async host => host === 'intranet.example' ? ['10.1.2.3'] : ['93.184.215.14'],
    certificate: async () => { throw new Error('no tls in this test') },
    timeoutMs: 1000, maxRedirects: 3, allowPrivate: false, warnDays: 14,
  }
  for (const url of ['http://127.0.0.1:9/', 'http://localhost/', 'https://intranet.example/', 'http://[::1]/']) {
    const r = await probe(url, deps)
    assert.deepEqual(r.flags, ['private_address'], url)
    assert.equal(r.tls, null)
  }
  assert.equal(fetched, 0)
  const redirectInward: Deps = { ...deps, fetch: (async () => new Response(null, { status: 302, headers: { location: 'http://intranet.example/admin' } })) as typeof fetch }
  const r = await probe('http://public.example/', redirectInward)
  assert.deepEqual(r.flags, ['private_address'])
  assert.equal(r.redirects.length, 1)
})

test('flags certificates that expire soon, have expired or are untrusted', async () => {
  const base: Omit<Deps, 'certificate'> = {
    fetch: (async () => new Response('ok', { status: 200 })) as typeof fetch,
    resolve: async () => ['93.184.215.14'], timeoutMs: 1000, maxRedirects: 3, allowPrivate: false, warnDays: 14,
  }
  const cert = (daysToExpiry: number, authorized = true) => async () => ({
    authorized, authorizationError: authorized ? null : 'SELF_SIGNED_CERT_IN_CHAIN', subject: 'example.com', issuer: 'Test CA',
    validFrom: new Date().toISOString(), validTo: new Date().toISOString(), daysToExpiry, protocol: 'TLSv1.3',
  })
  assert.deepEqual((await probe('https://example.com/', { ...base, certificate: cert(90) })).flags, [])
  assert.deepEqual((await probe('https://example.com/', { ...base, certificate: cert(13) })).flags, ['cert_expiring'])
  assert.deepEqual((await probe('https://example.com/', { ...base, certificate: cert(-2) })).flags, ['cert_expired'])
  const untrusted = await probe('https://example.com/', { ...base, certificate: cert(200, false) })
  assert.deepEqual(untrusted.flags, ['cert_untrusted'])
  assert.deepEqual(untrusted.problems, ['certificate not trusted (SELF_SIGNED_CERT_IN_CHAIN)'])
  const downgraded = await probe('https://example.com/', { ...base, certificate: cert(90), fetch: (async (u: URL) => String(u).startsWith('https') ? new Response(null, { status: 301, headers: { location: 'http://example.com/' } }) : new Response('ok')) as typeof fetch })
  assert.deepEqual(downgraded.flags, ['insecure_redirect'])
})

function opensslAvailable() {
  try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true } catch { return false }
}

test('reads the peer certificate from a local TLS server', { skip: !opensslAvailable() && 'openssl is not installed' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uptime-tls-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'openssl.cnf')
  writeFileSync(config, '[req]\ndistinguished_name=subject\n[subject]\n')
  execFileSync('openssl', ['req', '-config', config, '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '5', '-subj', '/CN=uptime.test/O=Uptime Test'], { stdio: 'ignore' })
  const server = createHttpsServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }, (_, res) => res.end('secure'))
  const host = await listen(server as unknown as Server)
  t.after(() => { server.closeAllConnections(); server.close() })
  const port = Number(host.split(':')[1])
  const info = await certificate('127.0.0.1', port, 2000)
  assert.equal(info.subject, 'uptime.test')
  assert.equal(info.issuer, 'Uptime Test')
  assert.ok(info.daysToExpiry >= 4 && info.daysToExpiry <= 5, String(info.daysToExpiry))
  assert.equal(info.authorized, false)
  assert.ok(info.authorizationError)
  const result = await run({ urls: [`https://${host}/`], timeoutMs: 3000 }, { allowPrivate: true })
  const [r] = result.data.results
  assert.ok(r.flags.includes('cert_expiring'))
  assert.ok(r.flags.includes('cert_untrusted'))
  assert.match(result.summary, /certificate expires in [45] days/)
})

test('certificate rejects when the server does not speak TLS', async t => {
  const server = site()
  const host = await listen(server)
  t.after(() => { server.closeAllConnections(); server.close() })
  await assert.rejects(certificate('127.0.0.1', Number(host.split(':')[1]), 1000))
})

test('input validation', async () => {
  assert.equal(normalizeUrl('example.com'), 'https://example.com/')
  assert.throws(() => normalizeUrl('ftp://example.com'), (e: any) => e.outcome === 'denied' && /http and https URLs only/.test(e.message))
  assert.throws(() => normalizeUrl('file:///etc/passwd'), (e: any) => e.outcome === 'denied')
  assert.throws(() => normalizeUrl('https://user:pw@example.com'), /Remove the credentials/)
  assert.deepEqual(urlsFrom(undefined, 'a.example, b.example a.example'), ['https://a.example/', 'https://b.example/'])
  assert.throws(() => urlsFrom([], ''), (e: any) => e.outcome === 'setup_required')
  await assert.rejects(run({}, {}), (e: any) => e.outcome === 'setup_required')
})

test('OpenSSL errors are shortened to their reason', () => {
  assert.equal(cleanError('0013ED0602000000:error:0A000458:SSL routines:ssl3_read_bytes:tlsv1 unrecognized name:../deps/openssl/openssl/ssl/record/rec_layer_s3.c:918:SSL alert number 112\n'), 'tlsv1 unrecognized name')
  assert.equal(cleanError('read ECONNRESET'), 'read ECONNRESET')
})

test('private address ranges', () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.ok(isPrivateAddress(ip), ip)
  for (const ip of ['8.8.8.8', '172.32.0.1', '93.184.215.14', '2606:4700::1111', '::ffff:1.1.1.1']) assert.ok(!isPrivateAddress(ip), ip)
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
