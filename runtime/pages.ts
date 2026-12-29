import { packAlphaContacts } from './command-center-home.ts'
import { notificationAlphaChat } from './notification-policy.ts'
import { randomBytes } from 'node:crypto'
import { pageBody, type PageBody } from './page-schema.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'
import { effectiveAccess, narrows, openToMembers, pageAccess, parseAccess, type PageAccess } from './page-access.ts'

export const pageSchema = `
  CREATE TABLE IF NOT EXISTS pages (
    token TEXT PRIMARY KEY, member TEXT NOT NULL REFERENCES agents, task TEXT REFERENCES tasks,
    title TEXT NOT NULL, body TEXT NOT NULL, published INTEGER NOT NULL, revoked INTEGER
  );
`

export { pageBody, pageInput, type PageBody } from './page-schema.ts'
export type Page = PageBody & { token: string; author: string; published: number; access?: PageAccess; members?: boolean; pack?: string; packName?: string }

const clean = (body: PageBody) => {
  const text = JSON.stringify(body)
  if (scrub(text) !== text) throw Error('This page contains credential-like text. Remove it before publishing: pages are read outside Wolfpack.')
  return body
}

export function ensurePageAccessColumns(p: Pick<Pack, 'rows' | 'db'>) {
  if (!p.rows('pragma table_info(pages)').some((c) => c.name === 'access')) p.db.exec('alter table pages add column access text')
  if (!p.rows('pragma table_info(pack)').some((c) => c.name === 'page_access')) p.db.exec('alter table pack add column page_access text')
}

const ownerOnly = JSON.stringify({ mode: 'signed-in', allow: [] })

// Every Page is public, open to its Pack, or confidential. A Page nobody marked is not confidential,
// unless it holds a plan or release. A confidential Page never opens from its link alone.
export function settlePageRules(p: Pick<Pack, 'rows' | 'run'>) {
  p.run(`update pages set body=json_set(body,'$.confidential',json(case when json_type(body,'$.plan')='object' or json_type(body,'$.release')='object' then 'true' else 'false' end))
    where json_valid(body) and coalesce(json_type(body,'$.confidential'),'null')='null'`)
  const base = p.rows('select page_access from pack limit 1')[0]?.page_access
  for (const page of p.rows("select token,access from pages where revoked is null and json_valid(body) and json_extract(body,'$.confidential')=1"))
    if (effectiveAccess(page.access, base).mode === 'link') p.run('update pages set access=? where token=?', ownerOnly, page.token)
}

export function packPageAccess(p: Pack) {
  return parseAccess(p.rows('select page_access from pack limit 1')[0]?.page_access)
}

export function setPackPageAccess(p: Pack, input: unknown) {
  const access = input === null ? null : pageAccess.parse(input)
  p.run('update pack set page_access=?', access ? JSON.stringify(access) : null)
  settlePageRules(p)
  return access
}

export function pageAccessFor(p: Pack, token: string) {
  const row = p.rows('select access from pages where token=? and revoked is null', token)[0]
  if (!row) throw Error('No such page')
  return effectiveAccess(row.access, packPageAccess(p))
}

export function setPageAccess(p: Pack, token: string, input: unknown) {
  const access = input === null ? null : pageAccess.parse(input)
  if (access?.mode!=='signed-in' && p.rows('select 1 from watering_holes where page=?',token).length)
    throw Error('The Watering Hole requires signed-in participants')
  if (!p.run('update pages set access=? where token=? and revoked is null', access ? JSON.stringify(access) : null, token).changes)
    throw Error('No such page')
  if (access?.mode === 'link') p.run("update pages set body=json_set(body,'$.confidential',json('false')) where token=?", token)
  settlePageRules(p)
  return pageAccessFor(p, token)
}

export function grantPageAccess(p: Pack, token: string, rule: string) {
  const current = pageAccessFor(p, token)
  if (current.mode === 'link') return current
  return setPageAccess(p, token, { ...current, allow: [...current.allow, rule] })
}

/** Tells the owner through the Pack's Alpha. The requester's own words stay on the approval screen, out of agent context. */
export function announceAccessRequest(p: Pack, token: string, who: string, name?: string) {
  const page = p.rows('select title,member from pages where token=? and revoked is null', token)[0]
  if (!page) return false
  const from = notificationAlphaChat(p) ?? packAlphaContacts(p).contacts.find((contact) => contact.member === page.member)
  if (!from) return false
  const account = who.replace(/[^\p{L}\p{N}@._+:-]/gu, '').slice(0, 120)
  const known = name?.replace(/[^\p{L}\p{N}'’ .-]/gu, '').trim().slice(0, 80)
  p.event(from.thread, null, from.member, 'text', {
    text: `${known ? `${known} (${account})` : account} asked to open “${page.title}”. Reply “let ${known || account} in”, or [approve or decline](${publicBase()}/#requests)`,
    pageAccessRequest: token,
  })
  return true
}

export function agentPageAccess(p: Pack, requested: unknown): PageAccess | null {
  if (requested === undefined || requested === null) return null
  const base = effectiveAccess(packPageAccess(p))
  const next: PageAccess = Array.isArray(requested) ? pageAccess.parse({ mode: 'signed-in', allow: requested }) : pageAccess.parse(requested)
  if (!narrows(base, next)) throw Error('This Pack limits who can open its pages. Publish without access, or name only people the Pack already allows.')
  return next
}

export function publicBase() {
  return (process.env.WOLFPACK_PAGE_BASE ?? process.env.WOLFPACK_PUBLIC_URL ?? '').replace(/\/+$/, '')
}

export const pageLinks = (token: string, base = publicBase()) => ({
  url: `${base}/p/${token}`,
  markdown: `${base}/p/${token}.md`,
  json: `${base}/p/${token}.json`,
})

export function publishPage(p: Pack, member: string, task: string | null, input: unknown, access: PageAccess | null = null) {
  const body = clean(pageBody.parse(input))
  body.confidential ??= !!(body.plan || body.release)
  const linkOnly = effectiveAccess(access, packPageAccess(p)).mode === 'link'
  const ownerDefault = body.release || (!body.confidential && (body.plan || body.poll))
  if ((body.confidential && linkOnly) || (!access && ownerDefault)) access = { mode: 'signed-in', allow: [] }
  const token = randomBytes(24).toString('hex')
  p.run('insert into pages(token,member,task,title,body,published,revoked,access) values(?,?,?,?,?,?,null,?)',
    token, member, task, body.title, JSON.stringify(body), Date.now(), access ? JSON.stringify(access) : null)
  const effective = access ?? effectiveAccess(packPageAccess(p))
  return { token, ...pageLinks(token), access: effective, members: openToMembers(effective, body.confidential) }
}

export function publishOwnerPage(p: Pack, member: string, input: unknown) {
  if (!p.rows('select 1 from agents where id=?', member).length) throw Error('Name an agent in this Pack as the page author.')
  const body = pageBody.parse(input)
  return publishPage(p, member, null, { ...body, confidential: body.confidential ?? true }, { mode: 'signed-in', allow: [] })
}

export function listPages(p: Pack, member?: string, limit = 20, before?: string) {
  return p.rows(
    `select g.token,g.title,g.published,g.access,json_extract(g.body,'$.confidential') confidential,a.name author from pages g join agents a on a.id=g.member
     where g.revoked is null and (? is null or g.member=?) and (? is null or (g.published,g.token) < (select published,token from pages where token=? and (? is null or member=?))) order by g.published desc,g.token desc limit ?`,
    member ?? null, member ?? null, before ?? null, before ?? null, member ?? null, member ?? null, limit,
  ).map((r) => ({ members: openToMembers(effectiveAccess(r.access, packPageAccess(p)), r.confidential), token: r.token as string, title: r.title as string, author: r.author as string,
    published: new Date(r.published as number).toISOString(), ...pageLinks(r.token as string),
    access: effectiveAccess(r.access, packPageAccess(p)), accessInherited: !parseAccess(r.access) }))
}

export function revokePage(p: Pack, token: string) {
  return p.run('update pages set revoked=? where token=? and revoked is null', Date.now(), token).changes > 0
}
