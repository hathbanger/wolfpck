import { lookup as resolve } from 'node:dns'
import type { IncomingMessage } from 'node:http'
import { request } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { imageSize } from 'image-size'
import { attachmentTypes, imageExtension } from './upload-types.ts'

export type LinkPreview = {
  url: string
  site: string
  siteName?: string
  title: string
  description?: string
  image?: string
  imageAlt?: string
}

const limits = { bytes: 512 * 1024, image: 1024 * 1024, ms: 6000, redirects: 3 }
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

function metadata(html: string, url: URL) {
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
  const description = text(
    meta.get('og:description') ?? meta.get('twitter:description') ?? meta.get('description'),
    240,
  )
  const siteName = text(meta.get('og:site_name'), 60)
  const card: LinkPreview = {
    url: url.href,
    site: url.hostname.replace(/^www\./, ''),
    ...(siteName ? { siteName } : {}),
    title,
    ...(description && description !== title ? { description } : {}),
  }
  for (const name of ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']) {
    const source = text(meta.get(name), 4096)
    if (!source) continue
    const image = previewUrl(source, url.href)
    if (image && image.href !== url.href) {
      const alt = text(meta.get(name.startsWith('og:') ? 'og:image:alt' : 'twitter:image:alt'), 200)
      return { card, image, alt }
    }
  }
  return { card }
}

export function readPreview(html: string, url: URL) {
  return metadata(html, url)?.card ?? null
}

type Reply = Pick<IncomingMessage, 'headers' | 'statusCode'> & AsyncIterable<Uint8Array> & { destroy(): void }
type FetchPreview = (url: URL, signal: AbortSignal, accept: string) => Promise<Reply>

const get: FetchPreview = (url, signal, accept) =>
  new Promise((resolve, reject) => {
    const call = request(
      url,
      {
        signal,
        lookup: publicLookup,
        agent: false,
        headers: {
          accept,
          'accept-encoding': 'identity',
          'user-agent': 'Mozilla/5.0 (compatible; LinkPreview/1.0)',
        },
      },
      resolve,
    )
    call.on('error', reject)
    call.end()
  })

const images = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

// The page, its artwork and all redirects share one deadline and the same public address checks.
async function resource(first: URL, signal: AbortSignal, fetch: FetchPreview, types: string[]) {
  let url = first
  for (let hop = 0; hop <= limits.redirects; hop++) {
    const response = await fetch(url, signal, types.join(', '))
    try {
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400 && response.headers.location) {
        const next = previewUrl(response.headers.location, url.href)
        if (!next) return
        url = next
        continue
      }
      const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
      if (status !== 200 || !type || !types.includes(type)) return
      const html = type === 'text/html'
      if (!html && Number(response.headers['content-length']) > limits.image) return
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of response) {
        size += chunk.length
        if (!html && size > limits.image) return
        chunks.push(chunk)
        if (html && size >= limits.bytes) break
      }
      const bytes = Buffer.concat(chunks)
      if (html) return { url, html: bytes.subarray(0, limits.bytes).toString('utf8') }
      const extension = imageExtension(bytes)
      if (!extension || attachmentTypes[extension] !== type) return
      const { width, height } = imageSize(bytes)
      if (width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 12_000_000)
        return { url, image: `data:${type};base64,${bytes.toString('base64')}` }
      return
    } finally {
      response.destroy()
    }
  }
}

export async function loadPreview(first: URL, withImage: boolean, fetch: FetchPreview): Promise<LinkPreview | null> {
  const signal = AbortSignal.timeout(limits.ms)
  const page = await resource(first, signal, fetch, withImage ? ['text/html', ...images] : ['text/html'])
  if (!page) return null
  const { url } = page
  if (page.image) {
    const title = text(url.pathname.split('/').pop(), 140) || 'Image'
    return { url: url.href, site: url.hostname.replace(/^www\./, ''), title, image: page.image }
  }
  const parsed = metadata(page.html ?? '', url)
  if (!parsed) return null
  if (withImage && parsed.image) {
    const artwork = await resource(parsed.image, signal, fetch, images).catch(() => undefined)
    if (artwork?.image) return { ...parsed.card, image: artwork.image, ...(parsed.alt ? { imageAlt: parsed.alt } : {}) }
  }
  return parsed.card
}

type Entry = { at: number; value: Promise<LinkPreview | null> }
const metadataCache = new Map<string, Entry>()
// Bound the base64 payloads independently of the much smaller text entries.
const richCache = new Map<string, Entry>()

export function linkPreview(value: string, withImage = false): Promise<LinkPreview | null> {
  const url = previewUrl(value)
  if (!url) return Promise.resolve(null)
  const cache = withImage ? richCache : metadataCache
  const hit = cache.get(url.href)
  if (hit && Date.now() - hit.at < 3_600_000) return hit.value
  const loaded = loadPreview(url, withImage, get).catch(() => null)
  cache.set(url.href, { at: Date.now(), value: loaded })
  if (cache.size > (withImage ? 12 : 200)) cache.delete(cache.keys().next().value!)
  return loaded
}
