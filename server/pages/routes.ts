import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { HttpError, log, type Req, type Res, type Route } from '../http.ts'
import { pageBody, pageLinks, type Page } from '../../runtime/pages.ts'
import { pageHtml, pageJson, pageMarkdown } from './render.ts'
import { pageCard, pagePreview } from './share-card.ts'
import type { Insights } from '../insights.ts'

export function pageStore(packsDir: string) {
  const dbs = new Map<string, DatabaseSync>()
  const open = (id: string) => {
    let db = dbs.get(id)
    if (!db) {
      db = new DatabaseSync(join(packsDir, id, 'state.sqlite'), { readOnly: true })
      dbs.set(id, db)
    }
    return db
  }
  return {
    get(token: string): Page | undefined {
      if (!existsSync(packsDir)) return
      for (const id of readdirSync(packsDir)) {
        if (!existsSync(join(packsDir, id, 'state.sqlite'))) continue
        let row: Record<string, unknown> | undefined
        try {
          row = open(id).prepare(`select g.token,g.body,g.published,a.name author from pages g join agents a on a.id=g.member
            where g.token=? and g.revoked is null`).get(token) as Record<string, unknown> | undefined
        } catch {
          continue
        }
        if (!row) continue
        const body = pageBody.safeParse(JSON.parse(String(row.body)))
        if (!body.success) return
        return { ...body.data, token, author: String(row.author), published: Number(row.published) }
      }
    },
    close() {
      for (const db of dbs.values()) db.close()
      dbs.clear()
    },
  }
}

function headers(res: Res, nonce?: string, frameSrc = '') {
  res.setHeader('x-robots-tag', 'noindex, nofollow')
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('access-control-allow-origin', '*')
  if (nonce) {
    res.setHeader('content-security-policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'${frameSrc}`)
    res.setHeader('x-frame-options', 'DENY')
  }
}

function wants(req: Req, ext: string | undefined) {
  if (ext) return ext
  const accept = String(req.headers.accept ?? '')
  if (/text\/markdown/.test(accept) && !/text\/html/.test(accept)) return 'md'
  if (/application\/json/.test(accept) && !/text\/html/.test(accept)) return 'json'
  return 'html'
}

export function pageRoutes(store: ReturnType<typeof pageStore>, base: () => string | undefined, insights?: Insights): Route[] {
  const card = async (req: Req, res: Res, [token]: string[]) => {
    const page = store.get(token)
    if (!page) throw new HttpError(404, 'Not found')
    const bytes = await pageCard(pagePreview(page)).catch(() => {
      log('page.preview.unavailable')
      return readFileSync(join(import.meta.dirname,'..','share-assets','wolfpack-pages-v2.jpg'))
    })
    if (!store.get(token)) throw new HttpError(404, 'Not found')
    headers(res)
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': bytes.length })
    res.end(req.method === 'HEAD' ? undefined : bytes)
  }
  const serve = (req: Req, res: Res, [token, ext]: string[]) => {
    const page = store.get(token)
    if (!page) throw new HttpError(404, 'Not found')
    const links = pageLinks(token, base() ?? '')
    const format = wants(req, ext)
    res.setHeader('link', `<${links.markdown}>; rel="alternate"; type="text/markdown", <${links.json}>; rel="alternate"; type="application/json"`)
    res.setHeader('vary', 'accept')
    if (format === 'md') {
      headers(res)
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' })
      return res.end(pageMarkdown(page, links))
    }
    if (format === 'json') {
      headers(res)
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      return res.end(JSON.stringify(pageJson(page, links), null, 2))
    }
    const nonce = randomBytes(16).toString('base64')
    headers(res, nonce, insights?.frameSrc())
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(pageHtml(page, links, nonce).replace('</body>', () => (insights?.frame('pages') ?? '') + '</body>'))
  }
  const cardRoute = /^\/p\/([a-f0-9]{48})\/card-v2\.jpg$/
  return [['GET',cardRoute,card],['HEAD',cardRoute,card],['GET', /^\/p\/([a-f0-9]{48})(?:\.(md|json))?$/, serve]]
}
