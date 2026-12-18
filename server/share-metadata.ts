import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Handler, Route } from './http.ts'

const cards = {
  pages: { image: 'wolfpack-pages-v2.jpg', alt: 'Published Page card with a brushed jade Wolfpack wolf.' },
  council: { image: 'wolfpack-council-v2.jpg', alt: 'Council Watch card with a graphite Wolfpack wolf and a blue edge.' },
  interview: { image: 'wolfpack-interview-v2.jpg', alt: 'Seat Interview card with a copper Wolfpack wolf.' },
} as const
type Surface = keyof typeof cards
const assetPath = '/share-assets/'
const allowedImages = new Set<string>([...Object.values(cards).map(card => card.image),
  'wolfpack-pages-v1.jpg','wolfpack-council-v1.jpg','wolfpack-interview-v1.jpg'])

export const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => '&#'+c.charCodeAt(0)+';')

function webUrl(value: string) {
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch {}
}

export function shareImage(surface: Surface, base = '', imagePath = assetPath + cards[surface].image) {
  const url = webUrl(base)
  return url ? new URL(imagePath,url).href : imagePath
}

export function previewText(value: string, limit: number) {
  const chars = Array.from(value.replace(/\s+/gu,' ').trim())
  if (chars.length <= limit) return chars.join('')
  const prefix = chars.slice(0,limit-1).join('').trimEnd()
  const lastSpace = prefix.lastIndexOf(' ')
  return (lastSpace > prefix.length*0.75 ? prefix.slice(0,lastSpace) : prefix)+'…'
}

export function shareMetadata(o: {
  surface: Surface; title: string; description: string; base?: string; canonical?: string; published?: string
  imagePath?: string; imageAlt?: string
}) {
  const title = previewText(o.title,70), description = previewText(o.description,200)
  const image = shareImage(o.surface,o.base,o.imagePath), alt = o.imageAlt ?? cards[o.surface].alt
  const canonical = o.canonical && webUrl(o.canonical)?.href
  const property = (key: string, value: string) => '<meta property="'+key+'" content="'+escapeHtml(value)+'">'
  const meta = (key: string, value: string) => '<meta name="'+key+'" content="'+escapeHtml(value)+'">'
  return [
    meta('description',description),
    property('og:type',o.published ? 'article' : 'website'),
    property('og:site_name','Wolfpack'), property('og:locale','en_US'),
    property('og:title',title), property('og:description',description),
    ...(canonical ? ['<link rel="canonical" href="'+escapeHtml(canonical)+'">',property('og:url',canonical)] : []),
    ...(o.published ? [property('article:published_time',o.published)] : []),
    property('og:image',image),
    ...(image.startsWith('https:') ? [property('og:image:secure_url',image)] : []),
    property('og:image:type','image/jpeg'), property('og:image:width','1200'), property('og:image:height','630'), property('og:image:alt',alt),
    meta('twitter:card','summary_large_image'), meta('twitter:title',title), meta('twitter:description',description),
    meta('twitter:image',image), meta('twitter:image:alt',alt),
  ].join('\n')
}

export function shareAssetRoutes(): Route[] {
  const serve: Handler = (req,res,[image]) => {
    if (!allowedImages.has(image)) return res.writeHead(404,{'cache-control':'no-store'}).end()
    const bytes = readFileSync(join(import.meta.dirname,'share-assets',image))
    res.writeHead(200,{'content-type':'image/jpeg','content-length':bytes.length,
      'cache-control':'public, max-age=31536000, immutable','x-content-type-options':'nosniff'})
    res.end(req.method === 'HEAD' ? undefined : bytes)
  }
  return ['GET','HEAD'].map(method => [method,/^\/share-assets\/([a-z0-9-]+\.jpg)$/,serve])
}
