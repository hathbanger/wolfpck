import { isIP } from 'node:net'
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

export const recordTypes = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'CAA', 'SOA'] as const
export type RecordType = typeof recordTypes[number]
export const defaultTypes: RecordType[] = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS']

const typeCodes: Record<RecordType, number> = { A: 1, NS: 2, CNAME: 5, SOA: 6, MX: 15, TXT: 16, AAAA: 28, CAA: 257 }
const rcodes: Record<number, string> = { 0: 'NOERROR', 1: 'FORMERR', 2: 'SERVFAIL', 3: 'NXDOMAIN', 4: 'NOTIMP', 5: 'REFUSED' }
const hostTypes = new Set<RecordType>(['CNAME', 'MX', 'NS', 'SOA'])
const maxDomains = 10
const concurrency = 6
const requestTimeoutMs = 8000

export const resolvers = [
  { id: 'cloudflare', label: 'Cloudflare', url: 'https://cloudflare-dns.com/dns-query', headers: { accept: 'application/dns-json' } },
  { id: 'google', label: 'Google', url: 'https://dns.google/resolve', headers: { accept: 'application/json' } },
] as const
type ResolverId = typeof resolvers[number]['id']

const answer = z.object({ data: z.string(), ttl: z.number() })

const view = z.object({
  status: z.string().nullable(),
  rcode: z.number().nullable(),
  ad: z.boolean().nullable(),
  answers: z.array(answer),
  error: z.string().nullable(),
})

const record = z.object({
  name: z.string(),
  type: z.enum(recordTypes),
  status: z.string(),
  agree: z.boolean(),
  ad: z.boolean(),
  values: z.array(z.string()),
  cloudflare: view,
  google: view,
})

const expectation = z.object({
  value: z.string(),
  cloudflare: z.boolean(),
  google: z.boolean(),
  met: z.boolean(),
  foundIn: z.array(z.string()),
})

const email = z.object({
  spf: z.array(z.string()),
  dmarc: z.string().nullable(),
  dmarcPolicy: z.string().nullable(),
  dmarcRecord: record,
})

const domainResult = z.object({
  domain: z.string(),
  status: z.string(),
  records: z.array(record),
  email: email.nullable(),
  expectations: z.array(expectation),
  flags: z.array(z.string()),
  problems: z.array(z.string()),
  notes: z.array(z.string()),
})

export type View = z.infer<typeof view>
export type DnsRecord = z.infer<typeof record>
export type DomainResult = z.infer<typeof domainResult>
export type Query = (url: string, init: RequestInit) => Promise<Response>

export const infoFlags = new Set(['no_caa', 'no_spf', 'no_dmarc'])

export function normalizeDomain(raw: string) {
  const text = raw.trim().toLowerCase()
  if (!text) throw new KitError('failed', 'An empty domain name was given.')
  if (/\s/.test(text)) throw new KitError('denied', `"${raw}" is not a domain name: it contains spaces.`)
  let host = text
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(host)) {
    try { host = new URL(host).hostname } catch { throw new KitError('denied', `"${raw}" is not a domain name.`) }
  } else {
    host = host.split(/[/?#]/)[0].replace(/^[^@]*@/, '')
    if (!host.startsWith('[')) host = host.replace(/:\d+$/, '')
  }
  host = host.replace(/\.$/, '')
  const bare = host.replace(/^\[|\]$/g, '')
  if (isIP(bare)) throw new KitError('denied', `${bare} is an IP address. dns-check looks up domain names only.`)
  if (!/^[a-z0-9_.-]+$/.test(host)) {
    try { host = new URL(`http://${host}`).hostname } catch { throw new KitError('denied', `"${raw}" is not a domain name.`) }
    if (!/^[a-z0-9_.-]+$/.test(host)) throw new KitError('denied', `"${raw}" is not a domain name.`)
  }
  if (host.length > 253) throw new KitError('denied', `${host.slice(0, 40)}… is longer than 253 characters.`)
  const labels = host.split('.')
  if (labels.length < 2) throw new KitError('denied', `"${raw}" is not a fully qualified domain name. Use a name such as example.com.`)
  const labelPattern = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/
  if (!labels.every(l => labelPattern.test(l))) throw new KitError('denied', `"${raw}" is not a valid domain name.`)
  if (/^\d+$/.test(labels[labels.length - 1])) throw new KitError('denied', `"${raw}" looks like an IP address, not a domain name.`)
  return host
}

export function domainsFrom(given: unknown, setting: unknown, expect: Record<string, unknown> = {}) {
  const raw = Array.isArray(given) && given.length ? given.map(String) : String(setting ?? '').split(/[\s,]+/)
  const domains = [...new Set([...raw.map(s => s.trim()).filter(Boolean), ...Object.keys(expect)].map(normalizeDomain))]
  if (!domains.length) throw new KitError('setup_required', 'Pass one or more domains, for example ["example.com"], or set default domains in the dns-check settings.')
  if (domains.length > maxDomains) throw new KitError('failed', `dns-check looks up to ${maxDomains} domains at a time; got ${domains.length}.`)
  return domains
}

export function typesFrom(given: unknown) {
  const list = Array.isArray(given) && given.length ? (given as RecordType[]) : defaultTypes
  return recordTypes.filter(t => list.includes(t))
}

export function unquoteTxt(data: string) {
  const text = data.trim()
  if (!text.startsWith('"')) return text
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] !== '"') { i++; continue }
    i++
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\' && i + 1 < text.length) {
        const digits = /^\d{3}/.exec(text.slice(i + 1))
        if (digits) { out += String.fromCharCode(Number(digits[0])); i += 4; continue }
        out += text[i + 1]
        i += 2
        continue
      }
      out += text[i++]
    }
    i++
  }
  return out
}

export function decodeCaa(data: string) {
  const m = /^\\#\s+\d+\s+([0-9a-f\s]+)$/i.exec(data.trim())
  if (!m) return data.trim()
  const bytes = m[1].replace(/\s+/g, '').match(/../g)?.map(h => parseInt(h, 16)) ?? []
  if (bytes.length < 2) return data.trim()
  const tagLength = bytes[1]
  const tag = String.fromCharCode(...bytes.slice(2, 2 + tagLength))
  const value = String.fromCharCode(...bytes.slice(2 + tagLength))
  return `${bytes[0]} ${tag} "${value}"`
}

export function normalizeData(type: RecordType, data: string) {
  const text = String(data).trim()
  if (type === 'TXT') return unquoteTxt(text)
  if (type === 'CAA') return decodeCaa(text)
  if (type === 'SOA') return text.split(/\s+/).map((part, i) => (i < 2 ? part.toLowerCase().replace(/\.$/, '') : part)).join(' ')
  if (hostTypes.has(type)) return text.toLowerCase().replace(/\.$/, '')
  return text.toLowerCase()
}

export function parseResponse(type: RecordType, body: any): View {
  const rcode = typeof body?.Status === 'number' ? body.Status as number : null
  const answers = (Array.isArray(body?.Answer) ? body.Answer : [])
    .filter((a: any) => a?.type === typeCodes[type] && typeof a?.data === 'string')
    .map((a: any) => ({ data: normalizeData(type, a.data), ttl: Number(a.TTL ?? 0) }))
    .sort((a: { data: string }, b: { data: string }) => a.data.localeCompare(b.data))
  return {
    status: rcode === null ? null : rcodes[rcode] ?? `RCODE${rcode}`,
    rcode,
    ad: typeof body?.AD === 'boolean' ? body.AD : null,
    answers,
    error: rcode === null ? 'response had no Status' : null,
  }
}

export function compare(name: string, type: RecordType, cloudflare: View, google: View): DnsRecord {
  const set = (v: View) => [...new Set(v.answers.map(a => a.data))].sort()
  const a = set(cloudflare)
  const b = set(google)
  const ok = !cloudflare.error && !google.error
  const agree = ok && cloudflare.status === google.status && a.length === b.length && a.every((x, i) => x === b[i])
  const statuses = [cloudflare.status, google.status].filter((s): s is string => s !== null)
  return {
    name, type,
    status: statuses.length === 0 ? 'UNKNOWN' : statuses.every(s => s === statuses[0]) ? statuses[0] : 'MIXED',
    agree,
    ad: cloudflare.ad === true && google.ad === true,
    values: [...new Set([...a, ...b])].sort(),
    cloudflare, google,
  }
}

function failure(error: unknown, timedOut: boolean) {
  if (timedOut) return `no answer within ${requestTimeoutMs} ms`
  const e = error as Error & { cause?: { code?: string; message?: string } }
  return e.cause?.code ?? e.cause?.message ?? e.message
}

async function ask(query: Query, resolver: typeof resolvers[number], name: string, type: RecordType, signal?: AbortSignal): Promise<View> {
  const url = `${resolver.url}?${new URLSearchParams({ name, type })}`
  const deadline = AbortSignal.any([AbortSignal.timeout(requestTimeoutMs), ...(signal ? [signal] : [])])
  const empty = (error: string): View => ({ status: null, rcode: null, ad: null, answers: [], error })
  let res: Response
  try { res = await query(url, { signal: deadline, headers: { ...resolver.headers, 'user-agent': 'wolfpack-dns-check/0.1' } }) }
  catch (error) {
    if (signal?.aborted) throw new KitError('failed', 'dns-check was cancelled before the resolvers answered.')
    return empty(failure(error, deadline.aborted))
  }
  if (!res.ok) { await res.body?.cancel().catch(() => {}); return empty(`HTTP ${res.status}`) }
  try { return parseResponse(type, await res.json()) } catch { return empty('response was not JSON') }
}

export async function lookup(query: Query, name: string, type: RecordType, signal?: AbortSignal) {
  const [cloudflare, google] = await Promise.all(resolvers.map(r => ask(query, r, name, type, signal)))
  return compare(name, type, cloudflare, google)
}

function viewOf(r: DnsRecord, id: ResolverId) { return id === 'cloudflare' ? r.cloudflare : r.google }

export function checkExpectations(records: DnsRecord[], wanted: string[]) {
  return wanted.map(value => {
    const needle = value.toLowerCase()
    const hit = (id: ResolverId) => records.filter(r => viewOf(r, id).answers.some(a => a.data.toLowerCase().includes(needle)))
    const cf = hit('cloudflare')
    const gg = hit('google')
    return {
      value,
      cloudflare: cf.length > 0,
      google: gg.length > 0,
      met: cf.length > 0 && gg.length > 0,
      foundIn: [...new Set([...cf, ...gg].map(r => r.type))],
    }
  })
}

export function emailPosture(txt: DnsRecord, dmarcRecord: DnsRecord) {
  const spf = txt.values.filter(v => /^v=spf1(\s|$)/i.test(v))
  const dmarc = dmarcRecord.values.find(v => /^v=dmarc1\s*(;|$)/i.test(v)) ?? null
  const policy = dmarc ? /(?:^|;)\s*p\s*=\s*([a-z]+)/i.exec(dmarc)?.[1]?.toLowerCase() ?? null : null
  return { spf, dmarc, dmarcPolicy: policy, dmarcRecord }
}

const label = (id: ResolverId) => resolvers.find(r => r.id === id)!.label

export function assess(domain: string, records: DnsRecord[], mail: DomainResult['email'], expectations: DomainResult['expectations']): DomainResult {
  const flags: string[] = []
  const problems: string[] = []
  const notes: string[] = []
  const add = (flag: string, text: string) => { if (!flags.includes(flag)) flags.push(flag); problems.push(text) }
  const all = records.flatMap(r => [r.cloudflare.status, r.google.status]).filter((s): s is string => s !== null)
  const status = !all.length ? 'UNKNOWN' : all.every(s => s === 'NXDOMAIN') ? 'NXDOMAIN' : all.every(s => s === 'NOERROR') ? 'NOERROR' : all.includes('SERVFAIL') ? 'SERVFAIL' : 'MIXED'
  const compared = mail ? [...records, mail.dmarcRecord] : records
  const errors = new Map<string, string>()
  for (const r of compared) for (const id of ['cloudflare', 'google'] as const) {
    const v = viewOf(r, id)
    if (v.error && !errors.has(id)) errors.set(id, `${label(id)} lookup failed (${r.type}): ${v.error}`)
  }
  for (const text of errors.values()) add('resolver_error', text)
  if (records.some(r => r.cloudflare.status === 'NXDOMAIN' && r.google.status === 'NXDOMAIN')) add('nxdomain', 'does not exist (NXDOMAIN)')
  const servfail = records.filter(r => r.cloudflare.status === 'SERVFAIL' || r.google.status === 'SERVFAIL')
  if (servfail.length) add('servfail', `SERVFAIL on ${servfail.map(r => r.type).join(', ')} (broken DNSSEC or unreachable nameservers?)`)
  const disagree = compared.filter(r => !r.agree && !r.cloudflare.error && !r.google.error)
  if (disagree.length) add('disagree', `resolvers disagree on ${disagree.map(r => (r.name === domain ? r.type : `${r.name.slice(0, -domain.length - 1)} ${r.type}`)).join(', ')} (propagating?)`)
  for (const e of expectations.filter(e => !e.met)) {
    add('expectation_missing', e.cloudflare || e.google ? `"${e.value}" only on ${e.cloudflare ? 'Cloudflare' : 'Google'} (propagating?)` : `expected "${e.value}" not found`)
  }
  const exists = status !== 'NXDOMAIN'
  const caa = records.find(r => r.type === 'CAA')
  if (exists && caa && caa.agree && caa.status === 'NOERROR' && !caa.values.length) { flags.push('no_caa'); notes.push('no CAA record (any CA may issue)') }
  if (exists && mail) {
    if (mail.spf.length > 1) add('spf_multiple', `${mail.spf.length} SPF records (only one is allowed)`)
    const txt = records.find(r => r.type === 'TXT')
    if (!mail.spf.length && txt?.status === 'NOERROR') { flags.push('no_spf'); notes.push('no SPF') }
    if (mail.dmarc) notes.push(`DMARC p=${mail.dmarcPolicy ?? '?'}`)
    else if (['NOERROR', 'NXDOMAIN'].includes(mail.dmarcRecord.status)) { flags.push('no_dmarc'); notes.push('no DMARC') }
    if (mail.spf.length === 1) notes.push('SPF')
  }
  return { domain, status, records, email: mail, expectations, flags, problems, notes }
}

export function line(d: DomainResult) {
  const warned = d.flags.some(f => !infoFlags.has(f))
  if (warned) return `⚠ ${d.domain}: ${[...d.problems, ...d.notes].join('; ')}`
  const shown = (['A', 'AAAA', 'CNAME'] as const).map(t => d.records.find(r => r.type === t && r.values.length)).find(Boolean)
  const parts: string[] = []
  if (shown) {
    const values = shown.values.slice(0, 2).join(', ') + (shown.values.length > 2 ? ` +${shown.values.length - 2}` : '')
    parts.push(`${shown.type} ${values}`)
  } else parts.push('no address records')
  parts.push('both resolvers agree')
  if (d.records.length && d.records.every(r => r.ad)) parts.push('DNSSEC')
  if (d.expectations.length) parts.push(`${d.expectations.length}/${d.expectations.length} expected found`)
  return `✓ ${d.domain}: ${[...parts, ...d.notes].join(' · ')}`
}

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i]) }
  }))
  return out
}

export async function check(query: Query, domains: string[], types: RecordType[], expect: Record<string, string[]>, signal?: AbortSignal) {
  const jobs: { domain: string; name: string; type: RecordType }[] = []
  for (const domain of domains) {
    for (const type of types) jobs.push({ domain, name: domain, type })
    if (types.includes('TXT')) jobs.push({ domain, name: `_dmarc.${domain}`, type: 'TXT' })
  }
  const found = await pool(jobs, concurrency, job => lookup(query, job.name, job.type, signal))
  return domains.map(domain => {
    const mine = found.filter((r, i) => jobs[i].domain === domain)
    const records = mine.filter(r => r.name === domain)
    const dmarc = mine.find(r => r.name !== domain)
    const txt = records.find(r => r.type === 'TXT')
    const mail = txt && dmarc ? emailPosture(txt, dmarc) : null
    return assess(domain, records, mail, checkExpectations(records, expect[domain] ?? []))
  })
}

export default defineExtension({
  tools: {
    'dns-check.lookup': {
      group: 'Operations', label: 'DNS check', verb: 'read',
      description: 'Look up DNS records for up to 10 domains (or the default domains in settings) as two independent public resolvers see them: Cloudflare and Google, over DNS-over-HTTPS. For each record type returns both answer sets (data, ttl), whether they agree, the DNSSEC AD bit and the status (NOERROR, NXDOMAIN, SERVFAIL). With TXT it also reads _dmarc.<domain> and reports SPF and the DMARC policy. Pass expect to assert values, for example an IP or a TXT verification token. Flags: nxdomain, disagree (propagation in progress), expectation_missing, servfail, resolver_error, spf_multiple; info: no_caa, no_spf, no_dmarc.',
      search: ['dns', 'dns records', 'dns propagation', 'nslookup', 'dig', 'mx records', 'txt record', 'domain verification', 'spf', 'dmarc', 'caa', 'nameservers'],
      timeoutMs: 60_000,
      input: {
        domains: z.array(z.string().trim().min(1).max(300)).max(maxDomains).optional(),
        types: z.array(z.enum(recordTypes)).min(1).max(recordTypes.length).optional(),
        expect: z.record(z.string(), z.array(z.string().trim().min(1).max(500)).min(1).max(20)).optional(),
      },
      output: z.object({
        checkedAt: z.string(),
        resolvers: z.array(z.string()),
        types: z.array(z.enum(recordTypes)),
        flagged: z.number(),
        domains: z.array(domainResult),
      }),
      run: async (args, ctx) => {
        const rawExpect = (args.expect ?? {}) as Record<string, string[]>
        const expect: Record<string, string[]> = {}
        for (const [key, values] of Object.entries(rawExpect)) {
          const domain = normalizeDomain(key)
          expect[domain] = [...(expect[domain] ?? []), ...values]
        }
        const domains = domainsFrom(args.domains, ctx.settings.domains, expect)
        const types = typesFrom(args.types)
        const checkedAt = new Date().toISOString()
        const results = await check(ctx.fetch, domains, types, expect, ctx.signal)
        const views = results.flatMap(d => d.records.flatMap(r => [r.cloudflare, r.google]))
        if (views.length && views.every(v => v.error)) throw new KitError('failed', `dns-check could not reach either resolver: ${views[0].error}.`)
        ctx.access()
        const flagged = results.filter(d => d.flags.some(f => !infoFlags.has(f))).length
        const head = `Looked up ${results.length} ${results.length === 1 ? 'domain' : 'domains'} (${types.join(', ')}) on Cloudflare and Google: ${results.length - flagged} fine, ${flagged} flagged.`
        return {
          summary: fitSummary([head, ...results.map(line)]),
          data: { checkedAt, resolvers: resolvers.map(r => r.url), types, flagged, domains: results },
          provenance: resolvers.map(r => r.url),
          outcome: 'ok',
        }
      },
    },
  },
})
