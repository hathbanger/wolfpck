import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { HttpError, json, readJson, sse, type Req, type Res, type Route } from '../http.ts'
import { dossierInterviewer, interviewLimits, type InterviewClient } from './dossier-interview.ts'
import { allows, audienceRule, matchesRule, viewerEmails, type PageAccess, type Viewer } from '../../runtime/page-access.ts'
import { authorizeUrl, completeSignIn, defaultEndpoints, jwksCache, SignInError, type Endpoints } from './providers.ts'
import { firstName, namedBy } from './named.ts'
import { watchScreen } from './watch.ts'
import { decisionScreen, deniedScreen, dossierScreen, errorScreen, interviewScreen, type Nudge, homeScreen, requestedScreen, signedOutScreen, signInScreen, viewerBadge } from './screens.ts'
import { memberNames, memberPacks, planProfile, adoptViewer, claimPersonInvite, dossierInterview, DossierError, profileNudge, saveDossierInterview, editSelfDossier, personForViewer, selfDossier } from '../../runtime/people.ts'
import type { Medal } from '../../runtime/watering-wall.ts'
import { authConfig, providers, type Provider, type ViewerAuthStore } from './store.ts'

type Command = (action: string, args: Record<string, unknown>) => Promise<any>
export type GatedPage = { token: string; pack: string; access: PageAccess; members: boolean }
export type WatchedRoom = { page: string; pack: string; packId: string; alpha: string; turns: unknown[]; access: PageAccess; members: boolean }
type WallMedal = Medal & { pack: string }
export type ListedPage = GatedPage & { title: string; summary?: string; author: string; published: number; packName: string }

const pagePath = /^\/(?:p\/[a-f0-9]{48}|invite\/[A-Za-z0-9_-]{43}|me\/(?:dossier|start)|watering-holes)$/
const safeNext = (next: string | null) => (next && pagePath.test(next) ? next : '/')

function readCookies(req: Req) {
  const out: Record<string, string> = {}
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

async function readForm(req: Req, limit = 4096) {
  if (!/^application\/x-www-form-urlencoded\b/.test(req.headers['content-type'] ?? '')) return new URLSearchParams()
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new HttpError(413, 'Request too large')
    chunks.push(chunk)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

export function viewerAuth(store: ViewerAuthStore, o: { publicUrl: () => string | undefined; fetch?: typeof fetch; endpoints?: Endpoints; now?: () => number; interviewClient?: () => InterviewClient }) {
  const fetcher = o.fetch ?? fetch
  const endpoints = o.endpoints ?? defaultEndpoints
  const jwks = jwksCache(fetcher, endpoints.google.jwks, o.now)
  const base = () => (o.publicUrl() ?? '').replace(/\/+$/, '')
  const secure = () => base().startsWith('https://')
  const sessionCookie = () => (secure() ? '__Host-wolfpack_viewer' : 'wolfpack_viewer')
  const flowCookie = () => (secure() ? '__Host-wolfpack_signin' : 'wolfpack_signin')
  const nudgeCookie = 'wolfpack_profile_later'
  const cookie = (name: string, value: string, maxAge: number) =>
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure() ? '; Secure' : ''}`
  const redirectUri = (provider: Provider) => `${base()}/auth/${provider}/callback`
  const ready = (provider: Provider) => {
    const c = store.config()[provider]
    return !!c && c.enabled && store.hasSecret(provider)
  }
  const enabled = () => providers.filter(ready)
  let pageFor: (token: string) => GatedPage | undefined = () => undefined
  let listPages: () => ListedPage[] = () => []
  let run: Command | undefined
  let dossierRoot: string | undefined
  let listRooms: () => WatchedRoom[] = () => []
  const attach = (resolve: typeof pageFor, list?: typeof listPages) => {
    if (list) listPages = list
    return (pageFor = resolve)
  }
  const isOwner = (v: Viewer) => matchesRule('owner', v, store.config().owner)
  const packsOf = (v: Viewer) => {
    try { return dossierRoot ? memberPacks(dossierRoot, v) : new Set<string>() }
    catch { return new Set<string>() }
  }
  const canOpen = (page: Pick<GatedPage, 'pack' | 'access' | 'members'>, v: Viewer, packs?: ReadonlySet<string>) =>
    allows(page.access, v, store.config().owner) || !!page.members && (packs ?? packsOf(v)).has(page.pack)
  const needsOrgs = (next?: string) => {
    const access = next && next !== '/' ? pageFor(next.slice(3))?.access : undefined
    const rules = [...store.config().owner, ...(access?.mode === 'signed-in' ? [...access.allow,...(access.packReaders?.rules ?? [])] : [])]
    return rules.some((r) => r.startsWith('github-org:'))
  }

  function headers(res: Res, nonce: string, script = false) {
    res.setHeader('content-security-policy',
      `default-src 'none'; style-src 'nonce-${nonce}';${script ? ` script-src 'nonce-${nonce}'; connect-src 'self';` : ''} font-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`)
    res.setHeader('x-frame-options', 'DENY')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-robots-tag', 'noindex, nofollow')
    res.setHeader('cross-origin-opener-policy', 'same-origin')
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()')
    if (secure()) res.setHeader('strict-transport-security', 'max-age=31536000')
  }
  function html(res: Res, status: number, render: (nonce: string) => string, extra: string[] = [], script = false) {
    const nonce = randomBytes(16).toString('base64')
    headers(res, nonce, script)
    if (extra.length) res.setHeader('set-cookie', extra)
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
    res.end(render(nonce))
  }
  function redirect(res: Res, location: string, cookies: string[] = []) {
    res.setHeader('cache-control', 'no-store')
    res.setHeader('referrer-policy', 'no-referrer')
    if (cookies.length) res.setHeader('set-cookie', cookies)
    res.writeHead(303, { location })
    res.end()
  }
  function sameOrigin(req: Req) {
    const origin = req.headers.origin
    if (!origin || origin === 'null') return req.headers['sec-fetch-site'] === undefined || req.headers['sec-fetch-site'] === 'same-origin'
    const expected = base() ? new URL(base()).origin : undefined
    const host = req.headers.host ? `${secure() ? 'https' : 'http'}://${req.headers.host}` : undefined
    return origin === expected || origin === host
  }

  const viewer = (req: Req) => store.session(readCookies(req)[sessionCookie()])?.viewer

  async function decide(id: string, decision: 'approved' | 'denied') {
    const request = store.request(id)
    if (!request || request.decided) throw new HttpError(404, 'No open request')
    const v = request.viewer
    const rule = v.email ?? (v.login ? `github:${v.login}` : undefined)
    if (decision === 'approved') {
      if (!rule) throw new HttpError(400, 'This account has no email or GitHub login to allow.')
      if (!run) throw new HttpError(503, 'Wolfpack is still starting. Try again.')
    }
    // Settle the decision first, so a decline and an approval at the same moment cannot both take effect.
    if (!store.decideRequest(id, decision)) throw new HttpError(404, 'No open request')
    if (decision !== 'approved') return
    try { await run!('grantPageAccess', { pack: request.pack, token: request.page, rule }) }
    catch (error) {
      store.reopenRequest(id)
      throw error
    }
  }

  const knownNames = (pack: string, v: Viewer) => {
    try { return dossierRoot ? memberNames(dossierRoot, pack, v) : [] }
    catch { return [] }
  }

  /** Page access for an agent acting on the owner's own message. `said` is that message, never quoted or thread text. */
  async function agentAccess(raw: unknown) {
    const a = z.object({ pack: z.uuid(), page: z.string().regex(/^[a-f0-9]{48}$/), action: z.enum(['check', 'approve']),
      request: z.uuid().optional(), said: z.string().max(40_000), shared: z.boolean() }).parse(raw)
    const waiting = store.requests().filter((r) => r.page === a.page && r.pack === a.pack).map((r) => {
      const names = knownNames(a.pack, r.viewer)
      return { request: r.id, at: r.at, member: names.length > 0, named: namedBy(a.said, a.page, names, r.viewer),
        person: names[0], firsts: names.map((name) => firstName(name).toLowerCase()),
        who: names.find((name) => a.said.toLowerCase().includes(name.toLowerCase())) ?? (a.shared && names[0] ? firstName(names[0]) : names[0]) ?? (r.viewer.login && '@' + r.viewer.login) ?? (a.shared ? 'an account I don’t recognize' : r.viewer.email ?? 'an unknown account') }
    })
    const people = waiting.map(({ request, who, member, at }) => ({ request, who, member, since: new Date(at).toISOString(),
      ...(!who.startsWith('an ') && { ownerReply: `let ${who} in` }) }))
    if (a.action === 'check') return { waiting: people }
    const match = waiting.find((r) => r.request === a.request)
    if (!match) return { failure: 'That request is not waiting on this Page. Check the Page again and use a request it lists.' }
    if (!match.named) return { failure: `The owner’s message does not clearly ask to let ${match.who} in, so nothing changed. Ask the owner to reply “let ${match.who} in”.` }
    if (match.named === 'by one name' && waiting.some((r) => r.request !== match.request && r.person !== match.person && r.firsts.some((first) => match.firsts.includes(first))))
      return { failure: `More than one person waiting goes by that name. Ask the owner for the full name.` }
    try { await decide(match.request, 'approved') }
    catch (error) {
      if (error instanceof HttpError) return { failure: error.message }
      throw error
    }
    return { approved: match.who, waiting: people.filter((r) => r.request !== match.request) }
  }

  function home(req: Req, res: Res, _params: string[], url: URL) {
    const v = viewer(req)
    if (!v) return html(res, 200, (n) => signInScreen(n, { next: '/', providers: enabled() }))
    const owner = isOwner(v)
    const packs = packsOf(v)
    const pages = listPages().filter((p) => owner || (p.access.mode === 'signed-in' && canOpen(p, v, packs)))
    const reviewPage = owner ? url.searchParams.get('reviewPage') : null
    const titles = new Map(pages.map((p) => [p.token, p.title]))
    html(res, 200, (n) => homeScreen(n, {
      viewer: v, owner, pages, now: Date.now(), watch: owner || visibleRooms(v).length > 0,
      counts: owner ? store.viewCounts() : {},
      opens: store.pageOpens(pages.map(page => page.token)),
      reviewPage: reviewPage !== null,
      requests: owner ? store.requests(true,reviewPage).map((r) => ({ ...r, title: titles.get(r.page) })) : [],
      sessions: owner ? store.sessions().length : 0,
      dossier: !!dossierRoot && !!(personForViewer(dossierRoot, v) || owner && planProfile(dossierRoot,'',v,true).person),
    }))
  }

  async function start(req: Req, res: Res, [provider]: string[], url: URL) {
    const p = provider as Provider
    const next = safeNext(url.searchParams.get('next'))
    if (!ready(p)) return html(res, 404, (n) => errorScreen(n, 'That sign-in option isn’t available on this server.', next))
    const config = store.config()[p]!
    const flow = store.beginFlow(p, next)
    const domains = store.config().owner.filter((r) => r.startsWith('@'))
    const location = authorizeUrl(p, endpoints, { clientId: config.clientId, redirectUri: redirectUri(p) },
      { ...flow, orgs: needsOrgs(next), hint: domains.length === 1 ? { domain: domains[0].slice(1) } : undefined })
    redirect(res, location, [cookie(flowCookie(), flow.state, 600)])
  }

  async function callback(req: Req, res: Res, [provider]: string[], url: URL) {
    const p = provider as Provider
    const state = url.searchParams.get('state') ?? ''
    const code = url.searchParams.get('code') ?? ''
    const clear = cookie(flowCookie(), '', 0)
    if (url.searchParams.get('error')) return html(res, 400, (n) => errorScreen(n, 'Sign-in was cancelled.'), [clear])
    if (!state || !code || readCookies(req)[flowCookie()] !== state)
      return html(res, 400, (n) => errorScreen(n, 'This sign-in started in another browser or expired. Open the page link again.'), [clear])
    const flow = store.takeFlow(p, state)
    if (!flow) return html(res, 400, (n) => errorScreen(n, 'This sign-in expired. Open the page link again.'), [clear])
    const config = store.config()[p]
    const secret = store.secret(p)
    if (!config || !secret) return html(res, 404, (n) => errorScreen(n, 'That sign-in option isn’t available on this server.', flow.next), [clear])
    try {
      const signedIn = await completeSignIn(p, {
        fetch: fetcher, endpoints, code, verifier: flow.verifier, nonce: flow.nonce, orgs: needsOrgs(flow.next),
        client: { clientId: config.clientId, clientSecret: secret, redirectUri: redirectUri(p) },
        jwks,
      })
      if (!signedIn.email && !signedIn.login) throw new SignInError('Your account has no verified email address.')
      const session = store.createSession(signedIn, String(req.headers['user-agent'] ?? ''))
      redirect(res, flow.next, [clear, cookie(sessionCookie(), session.secret, session.maxAge)])
    } catch (e) {
      const message = e instanceof SignInError ? e.message : 'The provider could not be reached. Try again.'
      html(res, 400, (n) => errorScreen(n, message, flow.next), [clear])
    }
  }

  const visibleRooms = (v: Viewer) => {
    const packs = packsOf(v)
    return listRooms().filter(room => canOpen({ pack: room.packId, access: room.access, members: room.members }, v, packs))
  }
  // The room's own page checks this again before it issues an invitation.
  const canSend = (v: Viewer, pack: string) => {
    if (isOwner(v)) return true
    if (!dossierRoot) return false
    const profile = planProfile(dossierRoot, pack, v, false)
    return !!profile.person && profile.grants.includes('agents')
  }

  const watchRoutes = (rooms: () => WatchedRoom[], wall: () => Promise<WallMedal[]>): Route[] => {
    listRooms = rooms
    return [
      ['GET', /^\/watering-holes$/, (req, res) => {
        const v = viewer(req)
        res.setHeader('vary', 'Cookie')
        if (!v) return html(res, 200, n => signInScreen(n, { next: '/watering-holes', providers: enabled() }))
        const owner = isOwner(v)
        if (!owner && !visibleRooms(v).length)
          return html(res, 403, n => errorScreen(n, 'No Watering Hole is shared with this account. Ask the Wolfpack owner to add you to one.', '/watering-holes'))
        html(res, 200, n => watchScreen(n, { owner, name: v.name ?? v.login ?? v.email ?? 'Signed in' }), [], true)
      }],
      ['GET', /^\/watering-holes\/feed$/, async (req, res) => {
        res.setHeader('vary', 'Cookie')
        res.setHeader('cache-control', 'private, no-store')
        res.setHeader('x-content-type-options', 'nosniff')
        res.setHeader('x-robots-tag', 'noindex, nofollow')
        res.setHeader('content-type', 'application/json; charset=utf-8')
        const medals = viewer(req) ? await wall() : []
        // Decide access after the wait, so a session or room that just ended is not served.
        const v = viewer(req)
        const owner = !!v && isOwner(v)
        const open = v ? visibleRooms(v) : []
        if (!v || !owner && !open.length) {
          res.statusCode = v ? 403 : 401
          res.end(JSON.stringify({ error: v ? 'No shared rooms' : 'Sign-in required' }))
          return
        }
        const pages = new Set(open.map(room => room.page))
        res.end(JSON.stringify({
          rooms: open.map(({ packId, access: _access, members: _members, ...room }) => ({ ...room, canSend: canSend(v, packId) })),
          medals: owner ? medals : medals.filter(medal => pages.has(medal.page)),
        }))
      }],
    ]
  }

  const publicRoutes: Route[] = [
    ['GET', /^\/(?:me)?$/, home],
    ['POST', /^\/auth\/requests\/([0-9a-f-]{36})$/, async (req, res, [id]) => {
      if (!sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused')
      const v = viewer(req)
      if (!v || !isOwner(v)) throw new HttpError(403, 'Only the owner can decide access requests')
      const decision = (await readForm(req)).get('decision')
      if (decision !== 'approved' && decision !== 'denied') throw new HttpError(400, 'Choose approve or decline')
      await decide(id, decision)
      redirect(res, '/#requests')
    }],
    ['GET', /^\/auth\/signin$/, (_req, res, _p, url) => html(res, 200, (n) => signInScreen(n, { next: safeNext(url.searchParams.get('next')), providers: enabled() }))],
    ['GET', /^\/auth\/(google|github)\/start$/, start],
    ['GET', /^\/auth\/(google|github)\/callback$/, callback],
    ['GET', /^\/auth\/me$/, (req, res) => {
      const v = viewer(req)
      json(res, 200, { viewer: v ? { provider: v.provider, email: v.email, login: v.login, name: v.name } : null, providers: enabled() })
    }],
    ['POST', /^\/auth\/signout$/, (req, res, _p, url) => {
      if (!sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused')
      store.endSession(readCookies(req)[sessionCookie()])
      const next = safeNext(url.searchParams.get('next'))
      html(res, 200, (n) => signedOutScreen(n, next === '/' ? undefined : next), [cookie(sessionCookie(), '', 0)])
    }],
  ]

  function nudgeFor(req: Req, v: Viewer, page: GatedPage): Nudge | undefined {
    if (!dossierRoot || readCookies(req)[nudgeCookie] || allows({ mode: 'signed-in', allow: [] }, v, store.config().owner)) return undefined
    try {
      const n = profileNudge(dossierRoot, v)
      return n && { ...n, token: page.token }
    } catch { return undefined }
  }

  function helloRoutes(resolve: (token: string) => GatedPage | undefined): Route[] {
    return [
      ['GET', /^\/me\/hello$/, (req, res, _p, url) => {
        const token = url.searchParams.get('page') ?? ''
        const v = viewer(req)
        if (!v) return redirect(res, `/auth/signin?next=${encodeURIComponent('/me/start')}`)
        const page = /^[a-f0-9]{48}$/.test(token) ? resolve(token) : undefined
        if (!dossierRoot || !page || page.access.mode === 'link' || !canOpen(page, v)) return redirect(res, '/me/start')
        adoptViewer(dossierRoot, page.pack, v)
        redirect(res, '/me/start')
      }],
      ['GET', /^\/me\/later$/, (_req, res, _p, url) => {
        res.setHeader('set-cookie', cookie(nudgeCookie, 'later', 7 * 86400))
        redirect(res, safeNext(url.searchParams.get('next')))
      }],
    ]
  }

  function requestRoute(resolve: (token: string) => GatedPage | undefined): Route {
    return ['POST', /^\/auth\/request$/, async (req, res, _p, url) => {
      if (!sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused')
      const next = safeNext(url.searchParams.get('next'))
      const v = viewer(req)
      if (!v) return redirect(res, `/auth/signin?next=${encodeURIComponent(next)}`)
      const page = next === '/' ? undefined : resolve(next.slice(3))
      if (!page) throw new HttpError(404, 'Not found')
      const form = await readForm(req)
      const before = store.pendingRequest(page.token, v)
      store.requestAccess(page.token, page.pack, v, form.get('note')?.trim() || undefined)
      if (before !== 'pending' && before !== 'denied')
        void run?.('pageAccessRequested', { pack: page.pack, token: page.token, who: v.email ?? (v.login ? '@' + v.login : 'Someone'), ...(knownNames(page.pack, v)[0] && { name: knownNames(page.pack, v)[0] }) })
          .catch(() => console.error('Could not tell the owner about a page access request.'))
      html(res, 200, (n) => requestedScreen(n, v))
    }]
  }

  function gate(req: Req, res: Res, page: GatedPage, format: string, tags?:string): { reviewReaders?: boolean; viewer?: Viewer; badge?: (nonce: string) => string } | false {
    if (page.access.mode === 'link') return {}
    const metadata=(doc:string)=>tags ? doc.replace(/<title>[\s\S]*?(?=<style nonce=)/,()=>tags+'\n') : doc
    const next = `/p/${page.token}`
    const v = viewer(req)
    if (!v) {
      if (format !== 'html') {
        res.setHeader('www-authenticate', `Bearer realm="wolfpack-pages"`)
        json(res, 401, { error: 'sign_in_required', signIn: `${base()}/auth/signin?next=${encodeURIComponent(next)}` })
      } else if (tags) html(res,200,n=>metadata(signInScreen(n,{next,providers:enabled()})))
      else redirect(res, `/auth/signin?next=${encodeURIComponent(next)}`)
      return false
    }
    if (!canOpen(page, v)) {
      if (format !== 'html') json(res, 403, { error: 'not_shared_with_you' })
      else html(res, 403, (n) => metadata(deniedScreen(n, { viewer: v, next, request: store.pendingRequest(page.token, v) ?? undefined, canRequest: true })))
      return false
    }
    store.recordView(page.token, v)
    res.setHeader('cache-control', 'private, no-store')
    const nudge = nudgeFor(req, v, page)
    return { reviewReaders:isOwner(v), viewer: v, badge: (nonce) => viewerBadge(nonce, v, next, nudge) }
  }

  const providerInput = z.object({
    clientId: z.string().trim().min(8).max(256).optional(),
    clientSecret: z.string().trim().min(8).max(512).nullable().optional(),
    enabled: z.boolean().optional(),
  })
  const configInput = z.object({
    google: providerInput.optional(),
    github: providerInput.optional(),
    owner: z.array(audienceRule).max(20).optional(),
    sessionDays: z.number().int().min(1).max(90).optional(),
  })
  const summary = () => {
    const c = store.config()
    return {
      publicUrl: base() || undefined,
      secure: secure(),
      owner: c.owner,
      sessionDays: c.sessionDays,
      providers: Object.fromEntries(providers.map((p) => [p, {
        clientId: c[p]?.clientId, enabled: c[p]?.enabled ?? false, secret: store.hasSecret(p), ready: ready(p), redirectUri: redirectUri(p),
      }])),
      sessions: store.sessions().length,
      requests: store.requests().length,
    }
  }

  function ownerRoutes(command: Command): Route[] {
    run = command
    return [
      ['GET', /^\/v1\/viewer-auth$/, (_req, res) => json(res, 200, summary())],
      ['PUT', /^\/v1\/viewer-auth$/, async (req, res) => {
        const input = configInput.parse(await readJson(req, 16_000))
        const current = store.config()
        const next = { ...current, ...(input.owner && { owner: input.owner }), ...(input.sessionDays && { sessionDays: input.sessionDays }) }
        for (const p of providers) {
          const change = input[p]
          if (!change) continue
          const clientId = change.clientId ?? current[p]?.clientId
          if (!clientId) throw new HttpError(400, `Add the ${p === 'google' ? 'Google' : 'GitHub'} client ID first.`)
          next[p] = { clientId, enabled: change.enabled ?? current[p]?.enabled ?? true }
          if (change.clientSecret !== undefined) store.saveSecret(p, change.clientSecret)
        }
        store.saveConfig(authConfig.parse(next))
        json(res, 200, summary())
      }],
      ['GET', /^\/v1\/viewer-auth\/sessions$/, (_req, res) => json(res, 200, store.sessions())],
      ['DELETE', /^\/v1\/viewer-auth\/sessions(?:\/([A-Za-z0-9_-]{16}))?$/, (_req, res, [id]) =>
        json(res, 200, { revoked: store.revokeSessions(id ? { id } : { all: true }) })],
      ['GET', /^\/v1\/viewer-auth\/views$/, (_req, res, _p, url) => {
        const page = url.searchParams.get('page')
        json(res, 200, { views: store.views(page && /^[a-f0-9]{48}$/.test(page) ? page : undefined), counts: store.viewCounts() })
      }],
      ['GET', /^\/v1\/viewer-auth\/requests$/, (_req, res) => json(res, 200, store.requests())],
      ['POST', /^\/v1\/viewer-auth\/requests\/([0-9a-f-]{36})$/, async (req, res, [id]) => {
        const { decision } = z.object({ decision: z.enum(['approved', 'denied']) }).parse(await readJson(req, 1000))
        await decide(id, decision)
        json(res, 200, { decision })
      }],
      ['POST', /^\/v1\/viewer-auth\/packs\/([0-9a-f-]{36})\/pages\/([a-f0-9]{48})\/access$/, async (req, res, [pack, token]) => {
        const body = await readJson(req, 32_000)
        json(res, 200, { access: await command('setPageAccess', { pack, token, access: body.access ?? null }) })
      }],
      ['GET', /^\/v1\/viewer-auth\/packs\/([0-9a-f-]{36})\/access$/, async (_req, res, [pack]) =>
        json(res, 200, await command('packPageAccess', { pack }))],
      ['PUT', /^\/v1\/viewer-auth\/packs\/([0-9a-f-]{36})\/access$/, async (req, res, [pack]) => {
        const body = await readJson(req, 32_000)
        json(res, 200, await command('packPageAccess', { pack, access: body.access ?? null }))
      }],
    ]
  }

  function dossierRoutes(root: string): Route[] {
    dossierRoot = root
    const viewerPerson=(v:Viewer)=> (isOwner(v) ? planProfile(root,'',v,true).person : undefined) ?? personForViewer(root,v)
    const interviewer = dossierInterviewer(root, o.interviewClient)
    const talking = new Set<string>()
    const clock = () => (o.now ?? Date.now)()
    const show = (res: Res, status: number, v: Viewer, extra: { welcome?: boolean; verified?: boolean; error?: string } = {}) => {
      const person = viewerPerson(v)
      html(res, status, (n) => dossierScreen(n, { viewer: v, dossier: person ? selfDossier(root, person) : undefined, now: clock(), ...extra }))
    }
    return [
      ['GET', /^\/invite\/([A-Za-z0-9_-]{43})$/, (req, res, [token]) => {
        const v = viewer(req)
        if (!v) return html(res, 200, (n) => signInScreen(n, { next: `/invite/${token}`, providers: enabled() }))
        try {
          claimPersonInvite(root, token, v, clock())
        } catch (error) {
          if (error instanceof DossierError) return html(res, 410, (n) => errorScreen(n, error.message, undefined, false))
          throw error
        }
        redirect(res, '/me/start')
      }],
      ['GET', /^\/me\/start$/, (req, res) => {
        const v = viewer(req)
        if (!v) return redirect(res, '/auth/signin?next=%2Fme%2Fstart')
        const person = viewerPerson(v)
        const d = person ? selfDossier(root, person) : undefined
        if (!person || !d) return show(res, 200, v)
        const i = dossierInterview(root, person)
        html(res, 200, (n) => decisionScreen(n, { viewer: v, name: d.name, facts: d.facts.filter((f) => f.state === 'active').length, started: i.messages.length > 0, finished: !!i.finished }))
      }],
      ['POST', /^\/me\/chat\/open$/, (req, res) => {
        if (!sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused')
        const v = viewer(req)
        if (!v) return redirect(res, '/auth/signin?next=%2Fme%2Fstart')
        const person = viewerPerson(v)
        if (!person) return show(res, 404, v)
        const i = dossierInterview(root, person)
        if (i.finished) saveDossierInterview(root, { ...i, finished: undefined })
        redirect(res, '/me/chat')
      }],
      ['GET', /^\/me\/chat$/, (req, res) => {
        const v = viewer(req)
        if (!v) return redirect(res, '/auth/signin?next=%2Fme%2Fstart')
        const person = viewerPerson(v)
        const d = person ? selfDossier(root, person) : undefined
        if (!person || !d) return show(res, 200, v)
        const i = dossierInterview(root, person)
        html(res, 200, (n) => interviewScreen(n, { viewer: v, name: d.name, transcript: i.transcript, finished: !!i.finished, saved: i.saved, confirmed: !!d.verified }), [], true)
      }],
      ['POST', /^\/me\/chat\/message$/, async (req, res) => {
        if (!sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused')
        const v = viewer(req)
        if (!v) throw new HttpError(401, 'Sign in again.')
        const person = viewerPerson(v)
        const d = person ? selfDossier(root, person) : undefined
        if (!person || !d) throw new HttpError(404, 'No profile is linked to this account.')
        const input = await readJson(req, 8_000)
        const start = input.start === true
        const text = typeof input.text === 'string' ? input.text.trim() : ''
        const i = dossierInterview(root, person)
        if (i.finished) throw new HttpError(409, 'We already wrapped up. Open your profile to change anything.')
        if (start ? i.messages.length > 0 : !text || text.length > interviewLimits.text) throw new HttpError(400, start ? 'We already started.' : 'Write a message of up to 2,000 characters.')
        if (!start && !i.messages.length) throw new HttpError(409, 'Reload the page to start.')
        if (i.input > interviewLimits.inputTokens || i.transcript.filter((l) => l.role === 'person').length >= interviewLimits.turns)
          throw new HttpError(429, 'That’s all the chat I’m allowed. Edit the rest in your profile.')
        if (talking.has(person)) throw new HttpError(409, 'Still thinking. One message at a time.')
        talking.add(person)
        const send = sse(res)
        try { await interviewer(person, d.name, v, start ? undefined : text, send) }
        finally { talking.delete(person); res.end() }
      }],
      ['GET', /^\/me\/dossier$/, (req, res, _p, url) => {
        const v = viewer(req)
        if (!v) return redirect(res, '/auth/signin?next=%2Fme%2Fdossier')
        show(res, 200, v, { welcome: url.searchParams.has('welcome'), verified: url.searchParams.has('verified') })
      }],
      ['POST', /^\/me\/dossier$/, async (req, res) => {
        if (!sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused')
        const v = viewer(req)
        if (!v) return redirect(res, '/auth/signin?next=%2Fme%2Fdossier')
        const person = viewerPerson(v)
        if (!person) return show(res, 404, v)
        const form = Object.fromEntries([...(await readForm(req))].filter(([, value]) => value !== ''))
        try {
          editSelfDossier(root, person, v, form, clock())
        } catch (error) {
          if (error instanceof DossierError) return show(res, 409, v, { error: error.message })
          if (error instanceof z.ZodError) return show(res, 400, v, { error: error.issues[0]?.message ?? 'Check that detail and try again.' })
          throw error
        }
        redirect(res, form.action === 'verify' ? '/me/dossier?verified=1' : '/me/dossier#facts')
      }],
    ]
  }

  function participant(req: Req, page: Pick<GatedPage, 'pack' | 'access' | 'members'>) {
    const session=store.session(readCookies(req)[sessionCookie()])
    const v=session?.viewer
    if (v && canOpen(page,v)) return { viewer:v, owner:isOwner(v), session:session.id }
  }
  return { agentAccess, pageOpens: store.pageOpens, recordPageOpen: store.recordPageOpen, viewer, gate, participant, attach, watchRoutes, publicRoutes, requestRoute, helloRoutes, ownerRoutes, dossierRoutes, summary }
}

export type ViewerAuth = ReturnType<typeof viewerAuth>
