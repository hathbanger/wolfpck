import { randomBytes } from 'node:crypto'
import { pageBody, type PageBody } from './page-schema.ts'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'

export const pageSchema = `
  CREATE TABLE IF NOT EXISTS pages (
    token TEXT PRIMARY KEY, member TEXT NOT NULL REFERENCES agents, task TEXT REFERENCES tasks,
    title TEXT NOT NULL, body TEXT NOT NULL, published INTEGER NOT NULL, revoked INTEGER
  );
`

export { pageBody, pageInput, type PageBody } from './page-schema.ts'
export type Page = PageBody & { token: string; author: string; published: number }

const clean = (body: PageBody) => {
  const text = JSON.stringify(body)
  if (scrub(text) !== text) throw Error('This page contains credential-like text. Remove it before publishing: page links are public.')
  return body
}

export function publicBase() {
  return (process.env.WOLFPACK_PAGE_BASE ?? process.env.WOLFPACK_PUBLIC_URL ?? '').replace(/\/+$/, '')
}

export const pageLinks = (token: string, base = publicBase()) => ({
  url: `${base}/p/${token}`,
  markdown: `${base}/p/${token}.md`,
  json: `${base}/p/${token}.json`,
})

export function publishPage(p: Pack, member: string, task: string | null, input: unknown) {
  const body = clean(pageBody.parse(input))
  const token = randomBytes(24).toString('hex')
  p.run('insert into pages values(?,?,?,?,?,?,null)', token, member, task, body.title, JSON.stringify(body), Date.now())
  return { token, ...pageLinks(token) }
}

export function listPages(p: Pack, member?: string, limit = 20) {
  return p.rows(
    `select g.token,g.title,g.published,a.name author from pages g join agents a on a.id=g.member
     where g.revoked is null and (? is null or g.member=?) order by g.published desc limit ?`,
    member ?? null, member ?? null, limit,
  ).map((r) => ({ token: r.token as string, title: r.title as string, author: r.author as string,
    published: new Date(r.published as number).toISOString(), ...pageLinks(r.token as string) }))
}

export function revokePage(p: Pack, token: string) {
  return p.run('update pages set revoked=? where token=? and revoked is null', Date.now(), token).changes > 0
}
