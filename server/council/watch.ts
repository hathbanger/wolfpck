import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { hashWatchToken, watchTokenPattern } from '../../runtime/council-watch.ts'
import { scrub } from '../../runtime/toolkit/contracts.ts'
import type { Req, Res, Route } from '../http.ts'
import { limiter } from '../limits.ts'
import { shareMetadata } from '../share-metadata.ts'
import type { Insights } from '../insights.ts'

export const watchLimits = {
  refreshMs: 500,
  pollMs: 1_000,
  heartbeatMs: 15_000,
  streamsPerToken: 20,
  streamsTotal: 400,
  events: 600,
  text: 24_000,
}

type Row = Record<string, any>
export type WatchHit = { pack: string; db: DatabaseSync; series: string }

export function watchStore(packsDir: string, now: () => number = Date.now) {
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
    find(token: string): WatchHit | undefined {
      if (!watchTokenPattern.test(token) || !existsSync(packsDir)) return
      const hash = hashWatchToken(token)
      for (const pack of readdirSync(packsDir)) {
        if (!existsSync(join(packsDir, pack, 'state.sqlite'))) continue
        let row: Row | undefined
        try {
          const db = open(pack)
          row = db
            .prepare('select series from council_watches where token_hash=? and revoked is null and (expires is null or expires>?)')
            .get(hash, now()) as Row | undefined
          if (row) return { pack, db, series: String(row.series) }
        } catch {
          continue
        }
      }
    },
    close() {
      for (const db of dbs.values()) db.close()
      dbs.clear()
    },
  }
}

const diskPath = /(?:~|\/(?:Users|home|private|var|tmp|Volumes|opt|etc|Library|Applications))\/[^\s)\]'"`>]*/g
const clean = (value: unknown, max = watchLimits.text) =>
  scrub(String(value ?? '')).replace(diskPath, '[path]').slice(0, max)
const list = (value: unknown, max: number) => (Array.isArray(value) ? value.slice(0, max) : [])
const json = (text: unknown): Row => {
  try {
    const value = JSON.parse(String(text))
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const eventKinds = new Set([
  'text', 'council_assessments', 'council_timeline', 'council_position', 'council_answer',
  'council_ruling', 'council_hearing', 'council_sitting', 'council_report',
])

export function projectCouncilWatch(db: DatabaseSync, series: string) {
  const rows = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args) as Row[]
  const aliases = new Map<string, string>()
  const alias = (prefix: string, id: unknown) => {
    const key = prefix + ':' + String(id)
    let value = aliases.get(key)
    if (!value) {
      value = prefix + (aliases.size + 1)
      aliases.set(key, value)
    }
    return value
  }
  const known = (prefix: string, id: unknown) => aliases.get(prefix + ':' + String(id))
  const member = (id: unknown) => (id === undefined || id === null ? undefined : known('m', id))

  const sittings = rows(
    `select id,name,coalesce(json_extract(config,'$.number'),1) number,coalesce(json_extract(config,'$.title'),'') title
     from councils where (id=? or json_extract(config,'$.series')=?) and id in (select id from active_threads) order by created,rowid`,
    series,
    series,
  )
  if (!sittings.length) return
  const ids = sittings.map((s) => String(s.id))
  const marks = ids.map(() => '?').join(',')
  const sitting = (id: unknown) => known('c', id)
  for (const s of sittings) alias('c', s.id)

  const members = rows(
    `select council,id,kind,name,lens,chair from council_members where council in (${marks}) and kind='agent' order by chair desc,rowid`,
    ...ids,
  )
  for (const m of members) alias('m', m.id)
  const agentIds = [...new Set(members.map((m) => String(m.id)))]
  const agents = agentIds.length
    ? rows(
        `select id,name,avatar,color,pattern,glasses,rowid-1 portrait_index from agents where id in (${agentIds.map(() => '?').join(',')})`,
        ...agentIds,
      )
    : []

  const sessions = rows(
    `select id,council,objective,phase,opened,
       (select round from council_debates d where d.session=s.id) round,
       (select rounds from council_debates d where d.session=s.id) rounds
     from council_sessions s where council in (${marks}) order by opened,rowid`,
    ...ids,
  )
  for (const s of sessions) alias('s', s.id)
  const sessionIds = sessions.map((s) => String(s.id))
  const smarks = sessionIds.map(() => '?').join(',') || "''"
  const session = (id: unknown) => known('s', id)

  const turns = rows(
    `select c.session,c.member,c.kind,t.state from council_turns c join tasks t on t.id=c.task
     where c.session in (${smarks}) and c.attempt=(select max(attempt) from council_turns x where x.session=c.session and x.member=c.member and x.kind=c.kind)
     order by c.rowid`,
    ...sessionIds,
  )
  const talk = rows(
    `select c.session,c.member,t.state from council_talk c join tasks t on t.id=c.task where c.session in (${smarks}) order by c.round,c.rowid`,
    ...sessionIds,
  )
  const assessments = rows(`select session,member,stance,body from council_assessments where session in (${smarks})`, ...sessionIds)
  const murmurs = sessions
    .filter((s) => s.phase === 'assessing' || s.phase === 'reporting')
    .flatMap((s) =>
      members
        .filter((m) => m.council === s.council)
        .map((m) => {
          const spoke = talk.findLast((t) => t.session === s.id && t.member === m.id)
          const turn = turns.findLast((t) => t.session === s.id && t.member === m.id)
          const filed = assessments.some((a) => a.session === s.id && a.member === m.id)
          const state = spoke?.state === 'running' || turn?.state === 'running' ? 'running'
            : spoke?.state === 'queued' || (!filed && turn?.state === 'queued') ? 'queued'
            : filed ? 'filed' : 'idle'
          const text = state === 'running' ? (spoke?.state === 'running' ? 'Speaking to the Council' : 'Working')
            : state === 'queued' ? 'Up next' : state === 'filed' ? 'Assessment filed' : 'Waiting'
          return { session: session(s.id)!, member: member(m.id)!, state, text, steps: 0 }
        }),
    )

  const reports = rows(`select id,session,version,markdown,at from council_reports where session in (${smarks}) order by at,rowid`, ...sessionIds)
  for (const r of reports) alias('r', r.id)
  const reportIds = reports.map((r) => String(r.id))
  const briefs = reportIds.length
    ? rows(`select report,body from council_briefs where report in (${reportIds.map(() => '?').join(',')})`, ...reportIds)
    : []
  const hearings = rows(
    `select id,session,council,name,state,closing,opened,closed from council_hearings where council in (${marks}) order by opened`,
    ...ids,
  )
  for (const h of hearings) alias('h', h.id)
  const hearingIds = hearings.map((h) => String(h.id))
  const docket = hearingIds.length
    ? rows(
        `select d.id,d.hearing,d.n,d.kind,d.owner,d.title,d.detail,
          (select text from council_answers a where a.item=d.id order by a.at desc,a.rowid desc limit 1) answer,
          r.ruling,r.reason
         from council_docket d left join council_rulings r on r.item=d.id where d.hearing in (${hearingIds.map(() => '?').join(',')}) order by d.hearing,d.n`,
        ...hearingIds,
      )
    : []
  const artifacts = rows(`select id,council,name,lines,pages from council_artifacts where council in (${marks}) order by at,rowid`, ...ids)
  const events = rows(
    `select * from (select e.rowid n,e.thread,e.author,e.kind,e.body,e.at from events e
       where e.thread in (${marks}) and e.kind in (${[...eventKinds].map(() => '?').join(',')})
       and not exists(select 1 from hidden_messages h where h.event=e.id)
       order by e.rowid desc limit ?) order by n`,
    ...ids,
    ...eventKinds,
    watchLimits.events,
  )

  const eventBody = (kind: string, b: Row): Row | undefined => {
    if (kind === 'text') return { text: clean(b.text) }
    if (kind === 'council_assessments' || kind === 'council_timeline') return b.session && session(b.session) ? { session: session(b.session) } : undefined
    if (kind === 'council_position')
      return { target: member(b.target), finding: Number(b.finding) || 0, position: clean(b.position, 40), reason: clean(b.reason, 2000), claim: clean(b.claim, 400), ...(b.revised ? { revised: true } : {}) }
    if (kind === 'council_answer')
      return { text: clean(b.text), ...(b.item ? { item: Number(b.item), kind: clean(b.kind, 40), title: clean(b.title, 400) } : {}) }
    if (kind === 'council_ruling') return { item: Number(b.item) || 0, title: clean(b.title, 400), ruling: clean(b.ruling, 40), reason: clean(b.reason, 2000) }
    if (kind === 'council_hearing')
      return { hearing: known('h', b.hearing), name: clean(b.name, 80), state: b.state === 'open' ? 'open' : 'closed', items: Number(b.items) || 0, settled: Number(b.settled) || 0 }
    if (kind === 'council_sitting') return { number: Number(b.number) || 1, title: clean(b.title, 120) }
    if (kind === 'council_report') return known('r', b.report) ? { report: known('r', b.report) } : undefined
  }

  return {
    name: clean(sittings.at(-1)!.name, 120),
    sittings: sittings.map((s) => ({ id: sitting(s.id)!, number: Number(s.number), title: clean(s.title, 120) })),
    members: members.map((m) => ({
      council: sitting(m.council)!, id: member(m.id)!, kind: 'agent', name: clean(m.name, 80), lens: clean(m.lens, 80), chair: m.chair ? 1 : 0,
    })),
    agents: agents.map((a) => ({
      id: member(a.id)!, name: clean(a.name, 80), avatar: clean(a.avatar, 4), color: a.color ?? undefined,
      pattern: a.pattern ?? undefined, glasses: a.glasses ?? undefined, portrait_index: Number(a.portrait_index) || 0,
    })),
    sessions: sessions.map((s) => ({
      id: session(s.id)!, council: sitting(s.council)!, objective: clean(s.objective, 4000),
      phase: s.phase === 'assessing' && s.round !== null ? 'debating' : String(s.phase), round: s.round ?? null, rounds: s.rounds ?? null, opened: Number(s.opened),
    })),
    turns: turns.map((t) => ({ session: session(t.session)!, member: member(t.member), kind: t.kind === 'report' ? 'report' : 'assess', state: String(t.state) })).filter((t) => t.member),
    murmurs,
    assessments: assessments.flatMap((a) => {
      const body = json(a.body)
      const who = member(a.member)
      if (!who) return []
      return [{
        session: session(a.session)!, member: who, stance: clean(a.stance, 40),
        body: {
          summary: clean(body.summary, 4000),
          findings: list(body.findings, 12).map((f: Row) => ({
            claim: clean(f?.claim, 1000), basis: clean(f?.basis, 20), ...(f?.ref ? { ref: clean(f.ref, 400) } : {}),
          })),
          risks: list(body.risks, 12).map((r) => clean(r, 800)),
          questions: list(body.questions, 12).map((q) => clean(q, 800)),
          ...(body.alternative ? { alternative: clean(body.alternative, 2000) } : {}),
        },
      }]
    }),
    positions: rows(`select session,member,target,finding,position,reason from council_positions where session in (${smarks}) order by at,rowid`, ...sessionIds)
      .filter((x) => member(x.member) && member(x.target))
      .map((x) => ({ session: session(x.session)!, member: member(x.member)!, target: member(x.target)!, finding: Number(x.finding), position: clean(x.position, 40), reason: clean(x.reason, 2000) })),
    temperatures: rows(`select session,member,value,note,at from council_temperatures where session in (${smarks}) order by at,rowid`, ...sessionIds)
      .filter((t) => member(t.member))
      .map((t) => ({ session: session(t.session)!, member: member(t.member)!, value: Number(t.value), note: clean(t.note, 400), at: Number(t.at) })),
    posts: rows(`select session,member,text,at from council_posts where session in (${smarks}) order by at,rowid`, ...sessionIds)
      .filter((x) => member(x.member))
      .map((x) => ({ session: session(x.session)!, member: member(x.member)!, text: clean(x.text, 4000), at: Number(x.at) })),
    reports: reports.map((r) => ({ id: known('r', r.id)!, session: session(r.session)!, version: Number(r.version), markdown: clean(r.markdown), at: Number(r.at) })),
    briefs: briefs.map((b) => {
      const body = json(b.body)
      return {
        report: known('r', b.report)!,
        headline: clean(body.headline, 600),
        blockers: list(body.blockers, 8).map((x: Row) => ({
          title: clean(x?.title, 400), ...(x?.why ? { why: clean(x.why, 1200) } : {}),
          ...(x?.unblock ? { unblock: clean(x.unblock, 1200) } : {}), ...(x?.owner ? { owner: clean(x.owner, 120) } : {}),
        })),
      }
    }),
    hearings: hearings.map((h) => ({
      id: known('h', h.id)!, session: session(h.session) ?? null, council: sitting(h.council)!, name: clean(h.name, 80),
      state: h.state === 'open' ? 'open' : 'closed', closing: h.closing ? 1 : 0, status: '', opened: Number(h.opened), closed: h.closed === null ? null : Number(h.closed),
    })),
    docket: docket.map((d) => ({
      id: alias('d', d.id), hearing: known('h', d.hearing)!, n: Number(d.n), kind: clean(d.kind, 40), owner: member(d.owner) ?? null,
      title: clean(d.title, 400), detail: clean(d.detail, 2000), answer: d.answer === null ? null : clean(d.answer, 1500),
      ruling: d.ruling === null ? null : clean(d.ruling, 40), reason: d.reason === null ? null : clean(d.reason, 2000),
    })),
    artifacts: artifacts.map((a) => ({
      id: alias('a', a.id), council: sitting(a.council)!, name: clean(a.name, 200), lines: Number(a.lines), pages: a.pages === null ? null : Number(a.pages),
    })),
    events: events.flatMap((e) => {
      const body = eventBody(String(e.kind), json(e.body))
      if (!body) return []
      const raw = json(e.body)
      const author = e.author === 'owner' ? 'owner' : (member(e.author) ?? null)
      return [{
        id: 'e' + e.n, thread: sitting(e.thread)!, kind: String(e.kind), author,
        ...(author === null && raw.guest ? { guest: clean(raw.guest, 80) } : {}), body, at: Number(e.at),
      }]
    }),
  }
}

export type CouncilWatch = NonNullable<ReturnType<typeof projectCouncilWatch>>

const types: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

export const watchCsp =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function secure(res: Res) {
  res.setHeader('x-robots-tag', 'noindex, nofollow')
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('x-frame-options', 'DENY')
  res.setHeader('cross-origin-resource-policy', 'same-origin')
}

export function notFound(res: Res) {
  if (res.headersSent) return res.end()
  secure(res)
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end('Not found\n')
}

const hostOf = (req: Req) => String(req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '')
const first = (v: string | string[] | undefined) => [v].flat()[0]?.split(',')[0]?.trim() || undefined
const client = (req: Req) => first(req.headers['cf-connecting-ip']) ?? req.socket.remoteAddress ?? 'unknown'

type Watchers = { hit: WatchHit; streams: Set<Res>; poll?: ReturnType<typeof setInterval>; queued?: ReturnType<typeof setTimeout>; at: number; body?: string }

export function councilWatch(o: { packs: string; dist: string; now?: () => number; publicUrl?: () => string | undefined; hosts?: () => readonly string[]; insights?: Insights }) {
  const hosts = () => (o.hosts?.() ?? []).map(host => host.toLowerCase())
  const councilHost = (req: Req) => hosts().includes(hostOf(req))
  const store = watchStore(o.packs, o.now)
  const perIp = limiter({ capacity: 60, perSecond: 2, now: o.now })
  const cache = new Map<string, { at: number; body: string }>()
  const live = new Map<string, Watchers>()
  const tokens = new Map<string, string>()
  let streams = 0

  const render = (hit: WatchHit) => {
    const view = projectCouncilWatch(hit.db, hit.series)
    return view ? JSON.stringify(view) : undefined
  }
  const state = (token: string): string | undefined => {
    const hit = store.find(token)
    if (!hit) return
    const now = (o.now ?? Date.now)()
    const key = hashWatchToken(token)
    const kept = cache.get(key)
    if (kept && now - kept.at < watchLimits.refreshMs) return kept.body
    const body = render(hit)
    if (body === undefined) return
    cache.set(key, { at: now, body })
    if (cache.size > 1_000) for (const [k, v] of cache) if (now - v.at > watchLimits.refreshMs) cache.delete(k)
    return body
  }

  const end = (key: string) => {
    const w = live.get(key)
    if (!w) return
    clearInterval(w.poll)
    clearTimeout(w.queued)
    live.delete(key)
    tokens.delete(key)
    cache.delete(key)
    for (const res of w.streams) res.end()
  }
  const refresh = (key: string, token: string) => {
    const w = live.get(key)
    if (!w) return
    w.queued = undefined
    w.at = (o.now ?? Date.now)()
    const hit = store.find(token)
    if (!hit) return end(key)
    let body: string | undefined
    try {
      body = render(hit)
    } catch {
      return
    }
    if (body === undefined) return end(key)
    if (body === w.body) return
    w.body = body
    cache.set(key, { at: w.at, body })
    for (const res of w.streams) res.write(`event: state\ndata: ${body}\n\n`)
  }
  const soon = (key: string) => {
    const w = live.get(key)
    const token = tokens.get(key)
    if (!w || !token || w.queued) return
    const wait = Math.max(0, watchLimits.refreshMs - ((o.now ?? Date.now)() - w.at))
    w.queued = setTimeout(() => refresh(key, token), wait)
    w.queued.unref?.()
  }

  const limited = (req: Req, res: Res) => {
    const take = perIp.take(client(req))
    if (take.ok) return false
    secure(res)
    res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': String(take.retryAfter) })
    res.end('Too many requests\n')
    return true
  }

  const shell = (token: string, req: Req, res: Res) => {
    if (limited(req, res)) return
    if (!store.find(token)) return notFound(res)
    let html: string
    try {
      html = readFileSync(join(o.dist, 'council-watch.html'), 'utf8')
    } catch {
      return notFound(res)
    }
    secure(res)
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': watchCsp + (o.insights?.frameSrc() ?? '') })
    const brandedHost = hosts().find(host => host === hostOf(req))
    const metadata = shareMetadata({surface:'council',title:'Wolfpack Council Watch',
      description:'Follow a Wolfpack Council’s deliberations, findings, and rulings in a live, read-only view.',
      base:brandedHost ? 'https://'+brandedHost : o.publicUrl?.()})
    res.end(html.replace('</head>',() => metadata+'\n</head>').replace('</body>',() => (o.insights?.frame('watch') ?? '')+'</body>'))
  }

  const routes: Route[] = [
    ['GET', /^\/w\/assets\/([A-Za-z0-9._-]+)$/, (_req, res, [file]) => {
      const type = types[extname(file)]
      if (!type || file.startsWith('.')) return notFound(res)
      let bytes: Buffer
      try {
        bytes = readFileSync(join(o.dist, 'assets', file))
      } catch {
        return notFound(res)
      }
      secure(res)
      res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' })
      res.end(bytes)
    }],
    ['GET', /^\/w\/([A-Za-z0-9_-]{43})$/, (req, res, [token]) => shell(token, req, res)],
    ['GET', /^\/w\/([A-Za-z0-9_-]{43})\/state$/, (req, res, [token]) => {
      if (limited(req, res)) return
      const body = state(token)
      if (body === undefined) return notFound(res)
      secure(res)
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(body)
    }],
    ['GET', /^\/w\/([A-Za-z0-9_-]{43})\/events$/, (req, res, [token]) => {
      if (limited(req, res)) return
      const hit = store.find(token)
      if (!hit) return notFound(res)
      const key = hashWatchToken(token)
      let w = live.get(key)
      if ((w?.streams.size ?? 0) >= watchLimits.streamsPerToken || streams >= watchLimits.streamsTotal) {
        secure(res)
        res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '30' })
        return res.end('Too many viewers\n')
      }
      if (!w) {
        w = { hit, streams: new Set(), at: 0 }
        live.set(key, w)
        tokens.set(key, token)
        w.poll = setInterval(() => soon(key), watchLimits.pollMs)
        w.poll.unref?.()
      }
      secure(res)
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
      res.flushHeaders()
      res.write('retry: 3000\n\n')
      if (w.body) res.write(`event: state\ndata: ${w.body}\n\n`)
      w.streams.add(res)
      streams++
      const beat = setInterval(() => res.write(': keepalive\n\n'), watchLimits.heartbeatMs)
      beat.unref?.()
      res.once('close', () => {
        clearInterval(beat)
        streams--
        const current = live.get(key)
        if (!current) return
        current.streams.delete(res)
        if (!current.streams.size) {
          clearInterval(current.poll)
          clearTimeout(current.queued)
          live.delete(key)
          tokens.delete(key)
        }
      })
      if (!w.body) refresh(key, token)
    }],
    ['GET', /^\/([A-Za-z0-9_-]{43})$/, (req, res, [token]) => (councilHost(req) ? shell(token, req, res) : notFound(res))],
  ]

  return {
    routes,
    changed(pack: string) {
      for (const [key, w] of live) if (w.hit.pack === pack) soon(key)
    },
    viewers: () => streams,
    close() {
      for (const key of [...live.keys()]) end(key)
      store.close()
    },
  }
}
