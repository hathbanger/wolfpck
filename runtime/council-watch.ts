import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { publicBase } from './pages.ts'
import type { Pack } from './store.ts'

export const councilWatchSchema = `
create table if not exists council_watches(
  id text primary key,
  series text not null,
  token_hash text not null unique,
  created integer not null,
  expires integer,
  revoked integer);
create index if not exists council_watches_series on council_watches(series);
`

export const watchTokenPattern = /^[A-Za-z0-9_-]{43}$/

export const hashWatchToken = (token: string) => createHash('sha256').update(token).digest('hex')

export function watchUrl(token: string) {
  const host = (process.env.WOLFPACK_COUNCIL_WATCH_BASE ?? '').replace(/\/+$/, '')
  return host ? `${host}/${token}` : `${publicBase()}/w/${token}`
}

const seriesOf = (p: Pack, thread: string) => {
  const council = p.rows('select id,config from councils where id=?', thread)[0]
  if (!council) throw Error('Choose a Council to share.')
  return String(JSON.parse(council.config).series ?? council.id)
}

const createInput = z.strictObject({ thread: z.uuid(), days: z.number().int().min(1).max(365).optional() })

export function createCouncilWatch(p: Pack, input: unknown, now = Date.now()) {
  const a = createInput.parse(input)
  const series = seriesOf(p, a.thread)
  const token = randomBytes(32).toString('base64url')
  const id = randomUUID()
  const expires = a.days ? now + a.days * 86_400_000 : null
  p.run('insert into council_watches values(?,?,?,?,?,null)', id, series, hashWatchToken(token), now, expires)
  return { id, url: watchUrl(token), created: now, expires }
}

export function listCouncilWatches(p: Pack, thread: string, now = Date.now()) {
  return p.rows(
    'select id,created,expires from council_watches where series=? and revoked is null and (expires is null or expires>?) order by created desc',
    seriesOf(p, thread),
    now,
  ).map((r) => ({ id: r.id as string, created: r.created as number, expires: (r.expires as number | null) ?? null }))
}

export function revokeCouncilWatch(p: Pack, id: string, now = Date.now()) {
  return p.run('update council_watches set revoked=? where id=? and revoked is null', now, z.uuid().parse(id)).changes > 0
}
