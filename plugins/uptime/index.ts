import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { connect } from 'node:tls'
import { defineExtension, KitError, z } from 'wolfpack/extension'

export const summaryLimit = 600

export function fitSummary(lines: string[], max = summaryLimit) {
  const cut = (text: string, room: number) => {
    let out = ''
    for (const ch of text) {
      if (out.length + ch.length > room - 1) return out.trimEnd() + '…'
      out += ch
    }
    return out
  }
  let out = ''
  for (let i = 0; i < lines.length; i++) {
    const rest = lines.length - i - 1
    const tail = rest ? `\n…${rest} more in data.` : ''
    const next = out ? out + '\n' + lines[i] : lines[i]
    if (next.length + tail.length <= max) { out = next; continue }
    const more = `\n…${lines.length - i} more in data.`
    if (out && out.length + more.length <= max) return out + more
    return cut(next, max)
  }
  return out
}

const day = 86_400_000
const bodyCap = 5 * 1024 * 1024
const concurrency = 5

const tlsShape = z.object({
  authorized: z.boolean(),
  authorizationError: z.string().nullable(),
  subject: z.string(),
  issuer: z.string(),
  validFrom: z.string(),
  validTo: z.string(),
  daysToExpiry: z.number(),
  protocol: z.string().nullable(),
})

const tlsResult = z.union([tlsShape, z.object({ error: z.string() })])

const result = z.object({
  url: z.string(),
  finalUrl: z.string(),
  status: z.number().nullable(),
  redirects: z.array(z.object({ url: z.string(), status: z.number(), location: z.string() })),
  latencyMs: z.number().nullable(),
  totalMs: z.number(),
  contentLength: z.number().nullable(),
  contentLengthSource: z.enum(['header', 'body', 'body-truncated']).nullable(),
  contentType: z.string().nullable(),
  tls: tlsResult.nullable(),
  flags: z.array(z.string()),
  problems: z.array(z.string()),
  error: z.string().nullable(),
})

export type Tls = z.infer<typeof tlsShape>
export type Probe = z.infer<typeof result>

export type Deps = {
  fetch: typeof fetch
  resolve?: (host: string) => Promise<string[]>
  certificate?: typeof certificate
  timeoutMs: number
  maxRedirects: number
  allowPrivate: boolean
  warnDays: number
  signal?: AbortSignal
}

export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase()
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127)
  }
  if (isIP(ip) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
    if (mapped) return isPrivateAddress(mapped[1])
    return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || /^ff/.test(ip)
  }
  return false
}

async function systemResolve(host: string) {
  return (await lookup(host, { all: true, verbatim: true })).map(a => a.address)
}

class Refused extends Error {
  flag: string
  constructor(flag: string, message: string) { super(message); this.flag = flag }
}

async function guardHost(url: URL, deps: Deps) {
  if (deps.allowPrivate) return
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Refused('private_address', `${host} is a local name. Turn on the allowPrivate setting to check private hosts.`)
  }
  let addresses: string[]
  try { addresses = isIP(host) ? [host] : await (deps.resolve ?? systemResolve)(host) }
  catch (error) { throw new Refused('unreachable', `DNS lookup for ${host} failed: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`) }
  const blocked = addresses.find(isPrivateAddress)
  if (blocked) throw new Refused('private_address', `${host} resolves to private address ${blocked}. Turn on the allowPrivate setting to check private hosts.`)
}

export function certificate(host: string, port: number, timeoutMs: number, now = Date.now()): Promise<Tls> {
  return new Promise((resolve, reject) => {
    const name = host.replace(/^\[|\]$/g, '')
    const socket = connect({ host: name, port, servername: isIP(name) ? undefined : name, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] })
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(`TLS handshake with ${name}:${port} timed out after ${timeoutMs} ms`)) }, timeoutMs)
    socket.once('error', error => { clearTimeout(timer); reject(error) })
    socket.once('secureConnect', () => {
      clearTimeout(timer)
      const cert = socket.getPeerCertificate()
      const protocol = socket.getProtocol()
      const authorizationError = socket.authorizationError ? String(socket.authorizationError) : null
      socket.end()
      if (!cert || !cert.valid_to) return reject(new Error(`${name}:${port} presented no certificate`))
      const expires = Date.parse(cert.valid_to)
      resolve({
        authorized: socket.authorized,
        authorizationError,
        subject: String(cert.subject?.CN ?? cert.subjectaltname ?? ''),
        issuer: String(cert.issuer?.O ?? cert.issuer?.CN ?? ''),
        validFrom: new Date(Date.parse(cert.valid_from)).toISOString(),
        validTo: new Date(expires).toISOString(),
        daysToExpiry: Math.floor((expires - now) / day),
        protocol: protocol ?? null,
      })
    })
  })
}

export function normalizeUrl(raw: string) {
  const text = raw.trim()
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`
  let url: URL
  try { url = new URL(withScheme) } catch { throw new KitError('failed', `"${raw}" is not a URL.`) }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new KitError('denied', `uptime checks http and https URLs only, not ${url.protocol} (${raw}).`)
  if (url.username || url.password) throw new KitError('denied', `Remove the credentials from ${url.host} before checking it.`)
  return url.href
}

export function urlsFrom(given: unknown, setting: unknown) {
  const raw = Array.isArray(given) && given.length ? given.map(String) : String(setting ?? '').split(/[\s,]+/)
  const urls = [...new Set(raw.map(s => s.trim()).filter(Boolean).map(normalizeUrl))]
  if (!urls.length) throw new KitError('setup_required', 'Pass one or more URLs, or set default URLs in the uptime settings.')
  if (urls.length > 20) throw new KitError('failed', `uptime checks up to 20 URLs at a time; got ${urls.length}.`)
  return urls
}

async function measureBody(res: Response) {
  if (!res.body) return { bytes: 0, truncated: false }
  const reader = res.body.getReader()
  let bytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) return { bytes, truncated: false }
    bytes += value.byteLength
    if (bytes >= bodyCap) { await reader.cancel().catch(() => {}); return { bytes, truncated: true } }
  }
}

export function cleanError(message: string) {
  const ssl = /:error:[0-9A-F]+:[^:]*:[^:]*:([^:]+):/i.exec(message)
  return (ssl ? ssl[1] : message.split('\n')[0]).trim()
}

function failureText(error: unknown, timedOut: boolean, timeoutMs: number) {
  if (timedOut) return `no response within ${timeoutMs} ms`
  const e = error as Error & { cause?: Error & { code?: string } }
  const cause = e.cause
  const text = cleanError(cause?.message ?? e.message)
  return cause?.code && !text.includes(cause.code) ? `${cause.code}: ${text}` : text
}

export async function probe(url: string, deps: Deps): Promise<Probe> {
  const started = performance.now()
  const deadline = AbortSignal.any([AbortSignal.timeout(deps.timeoutMs), ...(deps.signal ? [deps.signal] : [])])
  const out: Probe = {
    url, finalUrl: url, status: null, redirects: [], latencyMs: null, totalMs: 0,
    contentLength: null, contentLengthSource: null, contentType: null, tls: null, flags: [], problems: [], error: null,
  }
  let current = new URL(url)
  try {
    while (true) {
      await guardHost(current, deps)
      const hopStart = performance.now()
      const res = await deps.fetch(current, { redirect: 'manual', signal: deadline, headers: { 'user-agent': 'wolfpack-uptime/0.1', accept: '*/*' } })
      const location = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel().catch(() => {})
        const next = new URL(location, current)
        out.redirects.push({ url: current.href, status: res.status, location: next.href })
        if (next.protocol !== 'http:' && next.protocol !== 'https:') { out.status = res.status; out.error = `redirects to unsupported scheme ${next.protocol}`; out.flags.push('bad_redirect'); break }
        if (out.redirects.length > deps.maxRedirects) { out.status = res.status; out.error = `more than ${deps.maxRedirects} redirects`; out.flags.push('too_many_redirects'); break }
        current = next
        continue
      }
      out.latencyMs = Math.round(performance.now() - hopStart)
      out.status = res.status
      out.contentType = res.headers.get('content-type')
      const header = res.headers.get('content-length')
      if (header !== null && /^\d+$/.test(header)) {
        out.contentLength = Number(header)
        out.contentLengthSource = 'header'
        await res.body?.cancel().catch(() => {})
      } else {
        const body = await measureBody(res)
        out.contentLength = body.bytes
        out.contentLengthSource = body.truncated ? 'body-truncated' : 'body'
      }
      break
    }
  } catch (error) {
    if (error instanceof Refused) { out.flags.push(error.flag); out.error = error.message }
    else {
      const timedOut = deadline.aborted && !deps.signal?.aborted
      out.flags.push(timedOut ? 'timeout' : 'unreachable')
      out.error = failureText(error, timedOut, deps.timeoutMs)
    }
  }
  out.finalUrl = current.href
  if (current.protocol === 'https:' && !out.flags.includes('private_address')) {
    const remaining = Math.max(1000, deps.timeoutMs - (performance.now() - started))
    try {
      out.tls = await (deps.certificate ?? certificate)(current.hostname, Number(current.port || 443), Math.round(remaining))
    } catch (error) {
      out.tls = { error: cleanError((error as Error).message) }
    }
  }
  if (new URL(url).protocol === 'https:' && current.protocol === 'http:') out.flags.push('insecure_redirect')
  if (out.status !== null && (out.status < 200 || out.status >= 400)) out.flags.push('bad_status')
  if (out.tls && 'daysToExpiry' in out.tls) {
    if (out.tls.daysToExpiry < 0) out.flags.push('cert_expired')
    else if (out.tls.daysToExpiry < deps.warnDays) out.flags.push('cert_expiring')
    if (!out.tls.authorized) out.flags.push('cert_untrusted')
  } else if (out.tls) out.flags.push('tls_error')
  out.problems = out.flags.map(flag => describe(flag, out))
  out.totalMs = Math.round(performance.now() - started)
  return out
}

function describe(flag: string, r: Probe) {
  const tls = r.tls && 'daysToExpiry' in r.tls ? r.tls : undefined
  switch (flag) {
    case 'bad_status': return `HTTP ${r.status}`
    case 'cert_expired': return `certificate expired ${-tls!.daysToExpiry} days ago`
    case 'cert_expiring': return `certificate expires in ${tls!.daysToExpiry} days`
    case 'cert_untrusted': return `certificate not trusted (${tls!.authorizationError ?? 'unknown reason'})`
    case 'tls_error': return `TLS check failed: ${(r.tls as { error: string }).error}`
    case 'insecure_redirect': return 'redirects from https to http'
    default: return r.error ?? flag
  }
}

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i]) }
  }))
  return out
}

function line(r: Probe) {
  if (r.flags.length) return `✗ ${r.url}: ${r.problems.join('; ')}`
  const cert = r.tls && 'daysToExpiry' in r.tls ? `, cert ${r.tls.daysToExpiry} days` : ''
  const hops = r.redirects.length ? `, ${r.redirects.length} redirect${r.redirects.length === 1 ? '' : 's'} to ${r.finalUrl}` : ''
  return `✓ ${r.url}: ${r.status} in ${r.latencyMs} ms${hops}${cert}`
}

export default defineExtension({
  tools: {
    'uptime.check': {
      group: 'Operations', label: 'Site pulse', verb: 'read',
      description: 'Check whether sites are up. For each URL (or the default URLs in settings) reports HTTP status, the redirect chain, latency in ms, content length, TLS certificate days to expiry and flags: bad_status (not 2xx or 3xx), cert_expiring (under the warning threshold, 14 days by default), cert_expired, cert_untrusted, timeout, unreachable and private_address. http and https only.',
      search: ['uptime', 'is the site up', 'health check', 'ssl certificate expiry', 'tls expiry', 'status code', 'latency'],
      timeoutMs: 60_000,
      input: {
        urls: z.array(z.string().trim().min(1).max(2000)).max(20).optional(),
        timeoutMs: z.number().int().min(1000).max(12_000).default(8000),
        maxRedirects: z.number().int().min(0).max(10).default(5),
      },
      output: z.object({ checkedAt: z.string(), warnDays: z.number(), flagged: z.number(), results: z.array(result) }),
      run: async (args, ctx) => {
        const urls = urlsFrom(args.urls, ctx.settings.urls)
        const warnDays = Number(ctx.settings.warnDays ?? 14)
        const deps: Deps = {
          fetch: ctx.fetch,
          timeoutMs: Number(args.timeoutMs ?? 8000),
          maxRedirects: Number(args.maxRedirects ?? 5),
          allowPrivate: ctx.settings.allowPrivate === true,
          warnDays: Number.isFinite(warnDays) && warnDays > 0 ? warnDays : 14,
          signal: ctx.signal,
        }
        const checkedAt = new Date().toISOString()
        const results = await pool(urls, concurrency, url => probe(url, deps))
        ctx.access()
        const flagged = results.filter(r => r.flags.length).length
        const head = `Checked ${results.length} ${results.length === 1 ? 'site' : 'sites'}: ${results.length - flagged} healthy, ${flagged} flagged.`
        return {
          summary: fitSummary([head, ...results.map(line)]),
          data: { checkedAt, warnDays: deps.warnDays, flagged, results },
          outcome: 'ok',
        }
      },
    },
  },
})
