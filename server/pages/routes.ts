import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { observeTap, type RecordTap } from '../public-metrics.ts'
import { HttpError, readJson, log, type Req, type Res, type Route } from '../http.ts'
import { pageBody, pageLinks, type Page } from '../../runtime/pages.ts'
import { roomVerifier } from '../../runtime/extensions/registry.ts'
import type { AgentVerifier } from '../../runtime/extensions/api.ts'
import { pageOperation } from '../../runtime/page-interactions.ts'
import { agentOperations } from '../../runtime/page-rooms.ts'
import { packAlphaContacts } from '../../runtime/command-center-home.ts'
import { pageRevision } from '../../runtime/page-work.ts'
import { effectiveAccess, openToMembers } from '../../runtime/page-access.ts'
import { jobProgress } from '../../runtime/watering-work.ts'
import { roomMedals, roomPulls, type Medal } from '../../runtime/watering-wall.ts'
import type { ListedPage, ViewerAuth } from '../viewer-auth/routes.ts'
import { md, pageHtml, pageJson, pageMarkdown } from './render.ts'
import { pageCard, pagePreview, pageTags } from './share-card.ts'
import { roomHtml } from './room.ts'
import type { Insights } from '../insights.ts'

// Only the authenticated browser response gets markup. Use the same Markdown
// renderer as the page itself, including its raw HTML and remote image rules.
function chatTurn(row: { question: string; answer?: string }) {
  return { ...row, questionHtml: answerHtml(row.question), ...(row.answer && { answerHtml: answerHtml(row.answer) }) }
}

function withReportHtml(state: any) {
  if (state?.wateringHole) return withRoomHtml(state)
  if (state?.messages) state = { ...state, messages: state.messages.map(chatTurn) }
  const room = state?.room
  if (room?.active) state = { ...state, room: { ...room, messages: room.messages.map(chatTurn),
    ...(room.writing && { writing: chatTurn(room.writing) }) } }
  if (!state?.execution?.runs) return state
  const runs = state.execution.runs.map((run: { lastUpdate?: string }) =>
    run.lastUpdate ? { ...run, lastUpdateHtml: md(run.lastUpdate) } : run)
  return { ...state, execution: { ...state.execution, runs } }
}

const rendered = new Map<string, string>()
function answerHtml(answer: unknown) {
  const text = String(answer)
  let html = rendered.get(text)
  if (html === undefined) {
    if (rendered.size >= 1000) rendered.clear()
    rendered.set(text, html = md(text))
  }
  return html
}

function withRoomHtml(state: any) {
  const reply = (row: any) => row.answer ? { ...row, answerHtml: answerHtml(row.answer) } : row
  return { ...state, messages: state.messages.map(reply), wateringHole: state.wateringHole.map((row: any) => ({
    ...reply(row), questionHtml: answerHtml(row.question),
    ...(row.work?.result ? { work: { ...row.work, resultHtml: answerHtml(row.work.result) } } : {}),
  })) }
}

// This connection is read-only. Take one snapshot of the host, access and
// shared turns without opening a participant session or a Page view.
function openRoom(db: DatabaseSync) {
  db.exec('begin')
  try {
    const room = db.prepare(`select h.page,h.member,h.thread,g.body,g.access,p.name,p.page_access
      from watering_holes h join pages g on g.token=h.page and g.member=h.member cross join pack p
      where g.revoked is null order by h.opened desc limit 1`).get()
    if (!room || effectiveAccess(room.access, room.page_access).mode !== 'signed-in') return
    const alpha = packAlphaContacts({ rows: (sql, ...args) => db.prepare(sql).all(...args) }).alpha
    if (!alpha || alpha.member !== room.member || alpha.thread !== room.thread) return
    const page = String(room.page)
    const revision = pageRevision(JSON.parse(String(room.body)), alpha.member)
    const turns = db.prepare(`select d.started, t.speaker, d.question, coalesce(v.author,a.name) author, d.answer, q.failed,
        (select t2.state from watering_jobs j join tasks t2 on t2.id=j.task where j.page=d.page and j.post=d.request order by j.rowid desc limit 1) work
      from page_dialogue d join page_turns t using(page,reader,request) join agents a on a.id=d.member
      left join watering_visits v on v.page=d.page and v.request=d.request
      left join watering_queue q on q.page=d.page and q.request=d.request
      where d.page=? and d.member=? and d.reader='watering-hole' and t.revision=?
      and (d.answer is not null or q.request is not null)
      order by d.rowid desc limit 50`).all(page, alpha.member, revision)
      .map(({ failed, work, ...turn }) => ({ ...turn, ...(turn.answer ? { answerHtml: answerHtml(turn.answer) } : {}), ...(failed ? { failed: true } : {}), ...(work ? { work: jobProgress(String(work)) } : {}) }))
    const access = effectiveAccess(room.access, room.page_access)
    const members = openToMembers(access, JSON.parse(String(room.body)).confidential)
    return { page, pack: String(room.name), alpha: alpha.name, turns, access, members }
  } finally {
    db.exec('rollback')
  }
}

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
    room(token: string) {
      const id = this.get(token)?.pack
      if (!id) return
      try {
        const row = open(id).prepare('select p.name from watering_holes h cross join pack p where h.page=?').get(token)
        return row && String(row.name)
      } catch {
        return
      }
    },
    get(token: string): Page | undefined {
      if (!existsSync(packsDir)) return
      for (const id of readdirSync(packsDir)) {
        if (!existsSync(join(packsDir, id, 'state.sqlite'))) continue
        let row: Record<string, unknown> | undefined
        try {
          row = open(id).prepare(`select g.token,g.body,g.published,g.access,a.name author,(select page_access from pack limit 1) pack_access
            from pages g join agents a on a.id=g.member where g.token=? and g.revoked is null`).get(token) as Record<string, unknown> | undefined
        } catch {
          try {
            row = open(id).prepare(`select g.token,g.body,g.published,a.name author from pages g join agents a on a.id=g.member
              where g.token=? and g.revoked is null`).get(token) as Record<string, unknown> | undefined
          } catch {
            continue
          }
        }
        if (!row) continue
        const body = pageBody.safeParse(JSON.parse(String(row.body)))
        if (!body.success) return
        return { ...body.data, token, author: String(row.author), published: Number(row.published), pack: id,
          access: effectiveAccess(row.access, row.pack_access), members: openToMembers(effectiveAccess(row.access, row.pack_access), body.data.confidential) }
      }
    },
    wateringHoles() {
      if (!existsSync(packsDir)) return []
      const rooms = []
      for (const id of readdirSync(packsDir)) {
        if (!existsSync(join(packsDir, id, 'state.sqlite'))) continue
        try {
          const room = openRoom(open(id))
          if (room) rooms.push({ ...room, packId: id })
        } catch {
          // A Pack that has not upgraded or is unavailable must fail closed.
          continue
        }
      }
      return rooms.sort((a, b) => a.pack.localeCompare(b.pack))
    },
    async wateringWall() {
      if (!existsSync(packsDir)) return []
      const wall: (Medal & { pack: string })[] = []
      for (const id of readdirSync(packsDir)) {
        if (!existsSync(join(packsDir, id, 'state.sqlite'))) continue
        try {
          const db = open(id)
          const pulls = roomPulls({ rows: (sql, ...args) => db.prepare(sql).all(...args) })
          const pack = db.prepare('select p.name,w.homebase from pack p cross join pack_workspace w where w.id=1').get()
          const medals = await roomMedals(pulls, String(pack?.homebase ?? ''))
          wall.push(...medals.map(medal => ({ ...medal, pack: String(pack?.name) })))
        } catch {
          // Without a readable Pack and git history there is no proof to hang.
          continue
        }
      }
      return wall.sort((a, b) => b.merged - a.merged)
    },
    list(): ListedPage[] {
      if (!existsSync(packsDir)) return []
      const out: ListedPage[] = []
      for (const id of readdirSync(packsDir)) {
        if (!existsSync(join(packsDir, id, 'state.sqlite'))) continue
        try {
          const pack = open(id).prepare('select name, page_access from pack limit 1').get() as { name?: string; page_access?: string } | undefined
          const rows = open(id).prepare(`select g.token,g.published,g.access,a.name author,json_extract(g.body,'$.title') title,json_extract(g.body,'$.summary') summary,json_extract(g.body,'$.confidential') confidential
            from pages g join agents a on a.id=g.member where g.revoked is null order by g.published desc limit 300`).all() as Record<string, unknown>[]
          for (const r of rows) out.push({ token: String(r.token), title: String(r.title ?? 'Untitled page'), summary: r.summary ? String(r.summary) : undefined,
            author: String(r.author), published: Number(r.published), pack: id, packName: pack?.name ?? 'Pack', access: effectiveAccess(r.access, pack?.page_access),
            members: openToMembers(effectiveAccess(r.access, pack?.page_access), r.confidential) })
        } catch {
          continue
        }
      }
      return out.sort((a, b) => b.published - a.published)
    },
    close() {
      for (const db of dbs.values()) db.close()
      dbs.clear()
    },
  }
}

function headers(res: Res, nonce?: string, frameSrc = '', forms = false) {
  res.setHeader('x-robots-tag', 'noindex, nofollow')
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('cache-control', res.getHeader('cache-control') === 'private, no-store' ? 'private, no-store' : 'no-store')
  if (nonce) {
    res.setHeader('content-security-policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action ${forms ? "'self'" : "'none'"}; frame-ancestors 'none'${frameSrc}`)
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

const genericCard = () => readFileSync(join(import.meta.dirname,'..','share-assets','wolfpack-pages-v5.jpg'))

export function pageRoutes(store: ReturnType<typeof pageStore>, base: () => string | undefined, insights?: Insights, auth?: ViewerAuth,
  command?: (action: string, args: Record<string, unknown>) => Promise<unknown>, registered?: AgentVerifier, recordTap?: RecordTap): Route[] {
  const card = async (req: Req, res: Res, [token]: string[]) => {
    const page = store.get(token)
    if (!page) throw new HttpError(404, 'Not found')
    const restricted = page.access?.mode === 'signed-in'
    if (restricted && !auth) throw new HttpError(404, 'Not found')
    const bytes = await pageCard(pagePreview(page)).catch(() => {
      log('page.preview.unavailable')
      return genericCard()
    })
    const current=store.get(token)
    if (!current || JSON.stringify(pagePreview(current))!==JSON.stringify(pagePreview(page))) throw new HttpError(404,'Not found')
    headers(res)
    if (!restricted) res.setHeader('access-control-allow-origin', '*')
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': bytes.length })
    res.end(req.method === 'HEAD' ? undefined : bytes)
  }
  const serve = (req: Req, res: Res, [token, ext]: string[]) => {
    const page = store.get(token)
    if (!page) throw new HttpError(404, 'Not found')
    const links = pageLinks(token, base() ?? '')
    const format = wants(req, ext)
    const restricted = page.access?.mode === 'signed-in'
    if (restricted && !auth) throw new HttpError(404, 'Not found')
    const granted = restricted ? auth!.gate(req, res, { token, pack: page.pack!, access: page.access!, members: !!page.members }, format, pageTags(page,links.url)) : {}
    if (!granted) return
    if (!restricted) res.setHeader('access-control-allow-origin', '*')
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
    const room = auth && command && granted.viewer ? store.room(token) : undefined
    // Count document navigations. A preview or prefetch only reads the total.
    const navigation = req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document' &&
      req.headers['sec-fetch-mode'] === 'navigate' && ![req.headers.purpose,req.headers['sec-purpose'],req.headers['x-purpose']]
        .some(value => /prefetch|prerender|preview/i.test(String(value ?? '')))
    const opens = auth ? (auth.pageOpens([token])[token] ?? 0) + Number(navigation) : undefined
    const reader = granted.viewer
    const html = (room && reader
      ? roomHtml({ ...page, room }, nonce, reader.name ?? reader.login ?? reader.email ?? 'a member', pageTags(page, links.url))
      : pageHtml(page, links, nonce, !!(auth && command), opens, granted.reviewReaders)).replace('</body>', () =>
      (room ? '' : granted.badge?.(nonce) ?? '') + (insights?.frame('pages') ?? '') + '</body>')
    headers(res, nonce, insights?.frameSrc(), !!granted.badge)
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    if (navigation && auth) res.once('finish', () => {
      try { auth.recordPageOpen(token) } catch { log('page.open.unrecorded') }
    })
    res.end(html)
  }
  const interact: Route = ['POST', /^\/p\/([a-f0-9]{48})\/interact$/, async (req,res,[token]) => {
    res.setHeader('cache-control','private, no-store')
    const origin = base()
    if (!origin || req.headers.origin !== new URL(origin).origin ||
        !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(403,'Request refused')
    const operation = pageOperation.safeParse(await readJson(req,12000))
    if (!operation.success) throw new HttpError(400,'Invalid page request')
    const page = store.get(token)
    if (!auth || !command || !page?.access || !page.pack) throw new HttpError(404,'Page unavailable')
    const actor = auth.participant(req,{ pack:page.pack, access:page.access, members:!!page.members })
    if (!actor) throw new HttpError(403,'Sign in to participate')
    if (operation.data.action === 'close' && !actor.owner) throw new HttpError(403,'Owner only')
    let state: unknown
    try {
      state = await command('hostedPageInteract',{ pack:page.pack, id:token, ...actor, operation:operation.data })
    } catch { throw new HttpError(409,'Could not complete the request. Refresh the page and try again.') }
    const current = store.get(token)
    const active = current?.access && auth.participant(req,{ pack:page.pack, access:current.access, members:!!current.members })
    if (!active || active.viewer.subject!==actor.viewer.subject || active.viewer.provider!==actor.viewer.provider)
      throw new HttpError(403,'Page unavailable')
    headers(res)
    res.writeHead(200,{'content-type':'application/json; charset=utf-8'})
    res.end(JSON.stringify(withReportHtml(state)))
  }]
  const agent:Route=['POST',/^\/p\/([a-f0-9]{48})\/agent\/([a-f0-9]{48})$/,async(req,res,[token,room],url)=>{
    res.setHeader('cache-control','private, no-store')
    const origin=base()
    const verifier=registered ?? roomVerifier(()=>base() ?? '')
    const verify=verifier?.verifyRegistered
    if (!origin || !command || !verify || !auth) throw new HttpError(503,'Registered TAP authentication unavailable')
    const chunks:Buffer[]=[]
    let size=0
    for await (const chunk of req) {
      size+=chunk.length
      if (size>12000) throw new HttpError(413,'Request too large')
      chunks.push(chunk)
    }
    const raw=Buffer.concat(chunks)
    const headers=new Headers()
    for (const [k,v] of Object.entries(req.headers)) {
      if (!v || /^(host|connection|content-length|cookie|authorization|cf-(warp-tag-id|access-.*))$/.test(k)) continue
      for (const value of Array.isArray(v)?v:[v]) headers.append(k,value)
    }
    const signed=new Request(new URL(origin).origin+url.pathname+url.search,{method:'POST',headers,body:raw})
    const proof=await observeTap(() => verify(signed), signed, 'hostedAgentRooms', verifier?.protocol === 'tap' ? recordTap : undefined)
    if (!proof.ok) throw new HttpError(401,'A registered agent must sign this request with TAP.')
    const page=store.get(token)
    if (!page?.pack) throw new HttpError(404,'Room unavailable')
    try {
      const operation=agentOperations.parse(JSON.parse(raw.toString('utf8')))
      const data=await command('hostedAgentInteract',{pack:page.pack,id:token,room,identity:proof.identity,operation})
      res.writeHead(200,{'content-type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(data))
    } catch {throw new HttpError(403,'Room or action unavailable')}
  }]
  const cardRoute = /^\/p\/([a-f0-9]{48})\/card-v(?:[2345]|6(?:-sealed)?|7-sealed)\.jpg$/
  const pageFor = (token: string) => {
    const page = store.get(token)
    return page?.pack && page.access ? { token, pack: page.pack, access: page.access, members: !!page.members } : undefined
  }
  return [agent,interact,['GET',cardRoute,card],['HEAD',cardRoute,card],['GET', /^\/p\/([a-f0-9]{48})(?:\.(md|json))?$/, serve],
    ...(auth ? [...auth.watchRoutes(store.wateringHoles, store.wateringWall), ...auth.publicRoutes, auth.requestRoute(auth.attach(pageFor, () => store.list())), ...auth.helloRoutes(auth.attach(pageFor, () => store.list()))] : [])]
}
