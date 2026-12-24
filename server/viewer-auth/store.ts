import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { accountRule } from '../../runtime/page-identity.ts'
import { audienceRule, type Viewer } from '../../runtime/page-access.ts'

export const providers = ['google', 'github'] as const
export type Provider = (typeof providers)[number]

const clientId = z.string().trim().min(8).max(256).regex(/^[\x21-\x7e]+$/)
const providerConfig = z.object({ clientId, enabled: z.boolean().default(true) })
export const authConfig = z.object({
  google: providerConfig.optional(),
  github: providerConfig.optional(),
  owner: z.array(audienceRule).max(20).default([]),
  sessionDays: z.number().int().min(1).max(90).default(30),
})
export type AuthConfig = z.infer<typeof authConfig>

export const idleDays = 14
export const flowMinutes = 10
const sealVersion = 1

const hash = (value: string) => createHash('sha256').update(value).digest('base64url')
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url')

export function viewerAuthStore(dir: string, masterKey: () => Buffer, now = () => Date.now()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const configFile = join(dir, 'viewer-auth.json')
  const sealedFile = join(dir, 'viewer-auth.sealed')
  const db = new DatabaseSync(join(dir, 'viewers.sqlite'))
  db.exec(`pragma journal_mode=wal; pragma busy_timeout=5000;
    create table if not exists flows(state text primary key, provider text not null, verifier text not null, nonce text not null,
      next text not null, created integer not null);
    create table if not exists sessions(id text primary key, provider text not null, subject text not null, viewer text not null,
      created integer not null, seen integer not null, expires integer not null, revoked integer, agent text);
    create index if not exists sessions_subject on sessions(provider, subject);
    create table if not exists views(id integer primary key, page text not null, provider text not null, subject text not null,
      email text, name text, at integer not null);
    create table if not exists page_opens(page text primary key, total integer not null);
    create index if not exists views_page on views(page, at);
    create table if not exists requests(id text primary key, page text not null, pack text not null, provider text not null,
      subject text not null, viewer text not null, note text, at integer not null, decided integer, decision text,
      unique(page, provider, subject));`)

  function readConfig(): AuthConfig {
    if (!existsSync(configFile)) return authConfig.parse({})
    const parsed = authConfig.safeParse(JSON.parse(readFileSync(configFile, 'utf8')))
    return parsed.success ? parsed.data : authConfig.parse({})
  }
  function writePrivate(file: string, data: string | Buffer) {
    const tmp = file + '.' + randomUUID()
    writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
  }
  function readSecrets(): Partial<Record<Provider, string>> {
    if (!existsSync(sealedFile)) return {}
    const sealed = readFileSync(sealedFile)
    if (sealed[0] !== sealVersion) throw Error('Unsupported viewer sign-in secret file')
    const decipher = createDecipheriv('aes-256-gcm', masterKey(), sealed.subarray(1, 13))
    decipher.setAAD(Buffer.from('wolfpack.viewer-auth'))
    decipher.setAuthTag(sealed.subarray(13, 29))
    return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString('utf8'))
  }
  function writeSecrets(secrets: Partial<Record<Provider, string>>) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', masterKey(), nonce)
    cipher.setAAD(Buffer.from('wolfpack.viewer-auth'))
    const body = Buffer.concat([cipher.update(JSON.stringify(secrets), 'utf8'), cipher.final()])
    writePrivate(sealedFile, Buffer.concat([Buffer.from([sealVersion]), nonce, cipher.getAuthTag(), body]))
  }
  const rowViewer = (row: Record<string, unknown>) => {
    const v=JSON.parse(String(row.viewer)) as Viewer
    return {...v,account:accountRule(v)}
  }

  return {
    config: readConfig,
    saveConfig(input: unknown) {
      const next = authConfig.parse(input)
      writePrivate(configFile, JSON.stringify(next, null, 2) + '\n')
      return next
    },
    secret: (provider: Provider) => readSecrets()[provider],
    hasSecret: (provider: Provider) => {
      try {
        return !!readSecrets()[provider]
      } catch {
        return false
      }
    },
    saveSecret(provider: Provider, value: string | null) {
      if (value !== null && !/^[\x21-\x7e]{8,512}$/.test(value)) throw Error('Paste the client secret exactly as the provider shows it.')
      const secrets = readSecrets()
      if (value === null) delete secrets[provider]
      else secrets[provider] = value
      writeSecrets(secrets)
    },
    beginFlow(provider: Provider, next: string) {
      const cutoff = now() - flowMinutes * 60_000
      db.prepare('delete from flows where created<?').run(cutoff)
      if ((db.prepare('select count(*) n from flows').get() as { n: number }).n >= 2000) throw Error('Too many sign-ins in progress. Try again in a few minutes.')
      const flow = { state: token(), verifier: token(48), nonce: token(), next }
      db.prepare('insert into flows values(?,?,?,?,?,?)').run(flow.state, provider, flow.verifier, flow.nonce, next, now())
      return flow
    },
    takeFlow(provider: Provider, state: string) {
      const row = db.prepare('delete from flows where state=? and provider=? returning verifier,nonce,next,created').get(state, provider) as
        { verifier: string; nonce: string; next: string; created: number } | undefined
      if (!row || row.created < now() - flowMinutes * 60_000) return
      return row
    },
    createSession(viewer: Viewer, agent?: string) {
      db.prepare('delete from sessions where expires<? or revoked<? or seen<?').run(now() - 7 * 86_400_000, now() - 7 * 86_400_000, now() - 90 * 86_400_000)
      db.prepare('delete from views where at<?').run(now() - 365 * 86_400_000)
      const secret = token()
      const days = readConfig().sessionDays
      db.prepare('insert into sessions values(?,?,?,?,?,?,?,null,?)').run(hash(secret), viewer.provider, viewer.subject,
        JSON.stringify(viewer), now(), now(), now() + days * 86_400_000, agent?.slice(0, 200) ?? null)
      return { secret, maxAge: days * 86_400 }
    },
    session(secret: string | undefined) {
      if (!secret || secret.length > 200) return
      const id = hash(secret)
      const row = db.prepare('select * from sessions where id=? and revoked is null').get(id) as Record<string, number | string> | undefined
      if (!row) return
      const t = now()
      if (Number(row.expires) <= t || Number(row.seen) <= t - idleDays * 86_400_000) return
      if (t - Number(row.seen) > 60_000) db.prepare('update sessions set seen=? where id=?').run(t, id)
      return { id, viewer: rowViewer(row) }
    },
    endSession(secret: string | undefined) {
      if (secret) db.prepare('update sessions set revoked=? where id=? and revoked is null').run(now(), hash(secret))
    },
    sessions() {
      const t = now()
      return (db.prepare(`select id,viewer,created,seen,expires,agent from sessions where revoked is null and expires>? and seen>?
        order by seen desc limit 500`).all(t, t - idleDays * 86_400_000) as Record<string, unknown>[])
        .map((row) => ({ id: String(row.id).slice(0, 16), viewer: rowViewer(row), created: Number(row.created), seen: Number(row.seen),
          expires: Number(row.expires), agent: row.agent ? String(row.agent) : undefined }))
    },
    revokeSessions(match: { id?: string; provider?: string; subject?: string; all?: boolean }) {
      const t = now()
      if (match.all) return Number(db.prepare('update sessions set revoked=? where revoked is null').run(t).changes)
      if (match.id) return Number(db.prepare("update sessions set revoked=? where revoked is null and substr(id,1,16)=?").run(t, match.id).changes)
      if (match.provider && match.subject)
        return Number(db.prepare('update sessions set revoked=? where revoked is null and provider=? and subject=?').run(t, match.provider, match.subject).changes)
      return 0
    },
    recordPageOpen(page: string) {
      db.prepare(`insert into page_opens(page,total) values(?,1)
        on conflict(page) do update set total=total+1`).run(page)
    },
    pageOpens(pages: string[]): Record<string, number> {
      const rows = db.prepare('select page,total from page_opens where page in (select value from json_each(?))').all(JSON.stringify(pages))
      return Object.fromEntries(rows.map(row => [String(row.page), Number(row.total)]))
    },
    recordView(page: string, viewer: Viewer) {
      const recent = db.prepare('select 1 from views where page=? and provider=? and subject=? and at>?')
        .get(page, viewer.provider, viewer.subject, now() - 30 * 60_000)
      if (!recent) db.prepare('insert into views(page,provider,subject,email,name,at) values(?,?,?,?,?,?)')
        .run(page, viewer.provider, viewer.subject, viewer.email ?? null, viewer.name ?? null, now())
    },
    views(page?: string, limit = 200) {
      return (db.prepare(`select page,provider,subject,email,name,at from views where (? is null or page=?) order by at desc limit ?`)
        .all(page ?? null, page ?? null, limit) as Record<string, unknown>[])
        .map((r) => ({ page: String(r.page), provider: String(r.provider), login: undefined as string | undefined,
          email: r.email ? String(r.email) : undefined, name: r.name ? String(r.name) : undefined, at: Number(r.at) }))
    },
    viewCounts() {
      return Object.fromEntries((db.prepare(`select page, count(distinct provider||':'||subject) viewers, max(at) last from views group by page`)
        .all() as { page: string; viewers: number; last: number }[]).map((r) => [r.page, { viewers: r.viewers, last: r.last }]))
    },
    requestAccess(page: string, pack: string, viewer: Viewer, note?: string) {
      db.prepare(`insert into requests values(?,?,?,?,?,?,?,?,null,null)
        on conflict(page,provider,subject) do update set note=excluded.note, at=excluded.at, decided=null, decision=null
        where requests.decision is not 'denied'`).run(randomUUID(), page, pack, viewer.provider, viewer.subject, JSON.stringify(viewer),
        note?.slice(0, 500) ?? null, now())
    },
    requests(open = true, page: string | null = null) {
      return (db.prepare(`select * from requests where (? = 0 or decided is null) and (? is null or page=?) order by at desc limit 200`).all(open ? 1 : 0,page,page) as Record<string, unknown>[])
        .map((r) => ({ id: String(r.id), page: String(r.page), pack: String(r.pack), viewer: rowViewer(r),
          note: r.note ? String(r.note) : undefined, at: Number(r.at), decision: r.decision ? String(r.decision) : undefined }))
    },
    request(id: string) {
      const r = db.prepare('select * from requests where id=?').get(id) as Record<string, unknown> | undefined
      return r && { id: String(r.id), page: String(r.page), pack: String(r.pack), viewer: rowViewer(r), decided: r.decided !== null }
    },
    decideRequest(id: string, decision: 'approved' | 'denied') {
      return Number(db.prepare('update requests set decided=?, decision=? where id=? and decided is null').run(now(), decision, id).changes) > 0
    },
    reopenRequest(id: string) {
      db.prepare("update requests set decided=null, decision=null where id=? and decision='approved'").run(id)
    },
    pendingRequest(page: string, viewer: Viewer) {
      const r = db.prepare('select decided, decision from requests where page=? and provider=? and subject=?').get(page, viewer.provider, viewer.subject) as
        { decided: number | null; decision: string | null } | undefined
      return r ? (r.decided === null ? 'pending' : r.decision) : undefined
    },
    close: () => db.close(),
  }
}

export type ViewerAuthStore = ReturnType<typeof viewerAuthStore>
