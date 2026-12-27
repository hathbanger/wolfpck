import { lookup as resolve } from 'node:dns'
import { request } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'

export type LinkPreview = { url: string; site: string; title: string; description?: string }

const limits = { bytes: 512 * 1024, ms: 6000, redirects: 3 }
const reserved = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  reserved.addSubnet(net, bits, 'ipv4')

// Only ordinary public addresses. IPv6 outside 2000::/3 is local, mapped or reserved; 6to4 and Teredo can carry a private IPv4.
export function publicAddress(address: string) {
  if (isIP(address) === 4) return !reserved.check(address, 'ipv4')
  return isIP(address) === 6 && /^[23][\da-f]{3}:/i.test(address) && !/^(?:2002:|2001:0{0,4}:|2001:db8:)/i.test(address)
}

// The address that is checked is the address that is dialled, so a name cannot change between the two.
export const publicLookup: LookupFunction = (host, options, done) =>
  resolve(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error, '')
    if (!found.length || !found.every(({ address }) => publicAddress(address)))
      return done(Error('Not a public address'), '')
    if (options.all) done(null, found)
    else done(null, found[0].address, found[0].family)
  })

export function previewUrl(value: string, base?: string) {
  if (!URL.canParse(value, base)) return
  const url = new URL(value, base)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (url.protocol !== 'https:' || url.port || url.username || url.password || isIP(host) || !host.includes('.')) return
  url.hash = ''
  return url
}

const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const text = (value: string | undefined, limit: number) => {
  const clean = (value ?? '')
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (all, decimal, hex, name) => {
      if (name) return named[name.toLowerCase()] ?? all
      const code = decimal ? Number(decimal) : parseInt(hex, 16)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim()
  return clean.length > limit ? clean.slice(0, limit - 1).trimEnd() + '…' : clean
}

export function readPreview(html: string, url: URL): LinkPreview | null {
  const meta = new Map<string, string>()
  for (const [tag] of html.matchAll(/<meta\s[^>]{1,4000}>/gi)) {
    const attribute = (name: string) => {
      const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)
      return found?.[1] ?? found?.[2]
    }
    const key = (attribute('property') ?? attribute('name'))?.toLowerCase(),
      content = attribute('content')
    if (key && content && !meta.has(key)) meta.set(key, content)
  }
  const title = text(
    meta.get('og:title') ?? meta.get('twitter:title') ?? /<title[^>]*>([^<]{1,2000})/i.exec(html)?.[1],
    140,
  )
  if (!title) return null
  const description = text(meta.get('og:description') ?? meta.get('description'), 200)
  return {
    url: url.href,
    site: url.hostname.replace(/^www\./, ''),
    title,
    ...(description && description !== title ? { description } : {}),
  }
}

type Answer = { redirect: string } | { html: string } | null
function get(url: URL, signal: AbortSignal) {
  return new Promise<Answer>((done, fail) => {
    const call = request(
      url,
      {
        signal,
        lookup: publicLookup,
        agent: false,
        headers: {
          accept: 'text/html',
          'accept-encoding': 'identity',
          'user-agent': 'Mozilla/5.0 (compatible; LinkPreview/1.0)',
        },
      },
      (response) => {
        const status = response.statusCode ?? 0
        const finish = (answer: Answer) => {
          done(answer)
          response.destroy()
        }
        if (status >= 300 && status < 400 && response.headers.location)
          return finish({ redirect: response.headers.location })
        if (status !== 200 || !/^text\/html\b/i.test(response.headers['content-type'] ?? '')) return finish(null)
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
          size += chunk.length
          if (size >= limits.bytes) finish({ html: Buffer.concat(chunks).subarray(0, limits.bytes).toString('utf8') })
        })
        response.on('end', () => finish({ html: Buffer.concat(chunks).toString('utf8') }))
        response.on('error', fail)
      },
    )
    call.on('error', fail)
    call.end()
  })
}

const cache = new Map<string, { at: number; value: Promise<LinkPreview | null> }>()

async function load(first: URL) {
  const signal = AbortSignal.timeout(limits.ms)
  let url = first
  for (let hop = 0; hop <= limits.redirects; hop++) {
    const answer = await get(url, signal)
    if (!answer) return null
    if ('html' in answer) return readPreview(answer.html, url)
    const next = previewUrl(answer.redirect, url.href)
    if (!next) return null
    url = next
  }
  return null
}

/** Title and description of a public web page, or null when there is nothing safe or useful to show. */
export function linkPreview(value: string): Promise<LinkPreview | null> {
  const url = previewUrl(value)
  if (!url) return Promise.resolve(null)
  const hit = cache.get(url.href)
  if (hit && Date.now() - hit.at < 3_600_000) return hit.value
  const loaded = load(url).catch(() => null)
  cache.set(url.href, { at: Date.now(), value: loaded })
  if (cache.size > 200) cache.delete(cache.keys().next().value!)
  return loaded
}
