import { xMessageRecipient } from './x-dm-intent.ts'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

export const personName = z.string().trim().min(1).max(100)
export const personAliases = z.array(personName).max(20)
export const personMembership = z.strictObject({
  pack: z.uuid(),
  context: z.string().trim().max(800),
  email: z.union([z.literal(''), z.email().max(254)]),
  telegram: z.string().trim().regex(/^(?:[a-zA-Z0-9_]{3,32})?$/),
  github: z.string().trim().regex(/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)?$/),
  x: z.string().trim().regex(/^[a-zA-Z0-9_]{0,15}$/).optional(),
})
export const personFields = z.strictObject({
  name: personName, aliases: personAliases, memberships: z.array(personMembership).max(100),
}).refine(value => new Set(value.memberships.map(item => item.pack)).size === value.memberships.length, 'Choose each Pack once.')
export type PersonFields = z.infer<typeof personFields>
type PackChoice = {id: string; name: string}
type Person = PersonFields & {id: string; version: number}
type Suggestion = {id: string; fields: PersonFields; source: 'Telegram'|'Agent chat'; observedAt: number}
type StoredPerson = { id: string; version: number; fields: string }
type Observation = { scope: string; user: string; handle: string; seen_at: number }
const scopePattern = /^(\d+):([a-f0-9-]{36}):([a-f0-9-]{36})$/i
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/^@/, '').trim()
const pathFor = (root: string) => join(root, 'preferences.sqlite')

function withDirectory<T>(root: string, operation: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(pathFor(root))
  try {
    db.exec(`pragma busy_timeout=1000;
      create table if not exists people_contacts(
        id text primary key, version integer not null, fields text not null
      );
      create table if not exists people_suggestions(
        id text primary key, source text not null, fields text, observed_at integer not null,
        state text not null default 'pending'
      );`)
    return operation(db)
  } finally { db.close() }
}

function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('begin immediate')
  try {
    const result = run()
    db.exec('commit')
    return result
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}

function parseRows(rows: StoredPerson[]): Person[] {
  return rows.map(({id, version, fields}) => ({id, version, ...personFields.parse(JSON.parse(fields))}))
}

function telegramObservations(root: string) {
  const path = join(root, 'server', 'server.sqlite')
  if (!existsSync(path)) return []
  const db = new DatabaseSync(path, {readOnly: true})
  try {
    db.exec('pragma busy_timeout=1000')
    if (!db.prepare("select 1 from sqlite_schema where name='telegram_guest_handles' and type='table'").get()) return []
    return db.prepare('select scope,user,handle,seen_at from telegram_guest_handles order by seen_at desc').all() as Observation[]
  } finally { db.close() }
}

function saveSuggestion(db: DatabaseSync, source: Suggestion['source'], key: string, fields: PersonFields, at: number) {
  const id = createHash('sha256').update(source).update('\0').update(key).digest('hex')
  db.prepare('insert or ignore into people_suggestions(id,source,fields,observed_at) values(?,?,?,?)')
    .run(id, source, JSON.stringify(fields), at)
  return id
}

export function recordPersonSuggestion(root: string, key: string, fields: PersonFields) {
  return withDirectory(root, db => saveSuggestion(db, 'Agent chat', key, personFields.parse(fields), Date.now()))
}

function syncObservations(db: DatabaseSync, observations: Observation[], packIds: readonly string[]) {
  const knownPacks = new Set(packIds)
  for (const {scope, user, handle, seen_at} of observations) {
    const match = scopePattern.exec(scope)
    if (!match || !knownPacks.has(match[2]) || !/^[a-z0-9_]{3,32}$/i.test(handle)) continue
    saveSuggestion(db, 'Telegram', JSON.stringify([scope, user, normalize(handle)]), {
      name: '@'+handle, aliases: [],
      memberships: [{pack: match[2], context: '', email: '', telegram: handle, github: ''}],
    }, seen_at)
  }
}

export function peoplePending(root: string, packIds: readonly string[]) {
  const observations = telegramObservations(root)
  return withDirectory(root, db => transaction(db, () => {
    syncObservations(db,observations,packIds)
    return Number(db.prepare("select count(*) total from people_suggestions where state='pending'").get()?.total)
  }))
}

export function peopleDirectory(root: string, packs: PackChoice[]) {
  const observations = telegramObservations(root)
  return withDirectory(root, db => transaction(db, () => {
    syncObservations(db,observations,packs.map(pack=>pack.id))
    const people = parseRows(db.prepare("select * from people_contacts order by lower(json_extract(fields,'$.name')),id").all() as StoredPerson[])
    const suggestions = (db.prepare("select id,source,fields,observed_at from people_suggestions where state='pending' order by observed_at desc,id").all() as
      {id: string; source: Suggestion['source']; fields: string; observed_at: number}[])
      .map(row => ({id: row.id, source: row.source, fields: personFields.parse(JSON.parse(row.fields)), observedAt: row.observed_at}))
    return {people, suggestions, packs}
  }))
}

const reviewSchema = z.discriminatedUnion('action', [
  z.strictObject({action: z.literal('save'), id: z.uuid().optional(), version: z.number().int().positive().optional(),
    suggestion: z.string().regex(/^[a-f0-9]{64}$/).optional(), fields: personFields}),
  z.strictObject({action: z.literal('dismiss'), suggestion: z.string().regex(/^[a-f0-9]{64}$/)}),
  z.strictObject({action: z.literal('delete'), id: z.uuid(), version: z.number().int().positive()}),
])

export function reviewPerson(root: string, input: unknown, packs: PackChoice[]) {
  const review = reviewSchema.parse(input)
  if (review.action === 'save' && review.fields.memberships.some(item => !packs.some(pack => pack.id === item.pack)))
    throw Error('A selected Pack is no longer available. Reload People and choose again.')
  return withDirectory(root, db => transaction(db, () => {
    if (review.action === 'delete') {
      if (!db.prepare('delete from people_contacts where id=? and version=?').run(review.id, review.version).changes)
        throw Error('This person changed. Reload People and review the current record.')
      return {id: review.id}
    }
    if (review.suggestion) {
      if (!db.prepare("update people_suggestions set state=?, fields=null where id=? and state='pending'")
        .run(review.action === 'save' ? 'approved' : 'dismissed', review.suggestion).changes)
        throw Error('This suggestion has already been reviewed. Reload People.')
    }
    if (review.action === 'dismiss') return {id: review.suggestion}
    const fields = JSON.stringify(review.fields)
    if (review.id) {
      if (!db.prepare('update people_contacts set fields=?,version=version+1 where id=? and version=?')
        .run(fields, review.id, review.version ?? 0).changes)
        throw Error('This person changed. Reload People and review the current record.')
      return {id: review.id}
    }
    const id = randomUUID()
    db.prepare('insert into people_contacts values(?,1,?)').run(id, fields)
    return {id}
  }))
}

export function xPersonRequest(text: string) {
  const match = xMessageRecipient(text)
  if (match && !match.recipient.startsWith('@')) return match
}

export function lookupPeople(root: string, pack: string, query: string) {
  return lookupPeopleBindings(root,pack,query).map(({id,version,...contact})=>contact)
}

export function lookupPeopleBindings(root: string, pack: string, query: string) {
  const file = pathFor(root)
  if (!existsSync(file)) return []
  const db = new DatabaseSync(file, {readOnly: true})
  try {
    db.exec('pragma busy_timeout=1000')
    if (!db.prepare("select 1 from sqlite_schema where name='people_contacts' and type='table'").get()) return []
    const exact = normalize(query)
    return parseRows(db.prepare(`select id,version,fields from people_contacts
      where exists(select 1 from json_each(fields,'$.memberships') where json_extract(value,'$.pack')=?)
      order by lower(json_extract(fields,'$.name')),id`).all(pack) as StoredPerson[]).flatMap(person => {
      const {pack: _pack, ...contact} = person.memberships.find(item => item.pack === pack)!
      if (![person.name, ...person.aliases, contact.email, contact.github, contact.telegram, contact.x].some(value => value && normalize(value) === exact)) return []
      return [{id:person.id,version:person.version,name:person.name, aliases:person.aliases, ...contact}]
    }).slice(0, 10)
  } finally { db.close() }
}
