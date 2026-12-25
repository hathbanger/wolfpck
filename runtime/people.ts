import { xMessageRecipient } from './x-dm-intent.ts'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

export const personName = z.string().trim().min(1).max(100)
export const personAliases = z.array(personName).max(20)
export const planGrants = ['start','code','publish','agents'] as const
export type PlanGrant = typeof planGrants[number]
export const personMembership = z.strictObject({
  pack: z.uuid(),
  plans: z.array(z.enum(planGrants)).max(4).optional(),
  // Noted by an agent or a shared-page visit, not added by the owner: opens no Pack pages.
  guest: z.boolean().optional(),
  context: z.string().trim().max(800),
  email: z.union([z.literal(''), z.email().max(254)]),
  telegram: z.string().trim().regex(/^(?:[a-zA-Z0-9_]{3,32})?$/),
  github: z.string().trim().regex(/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)?$/),
  x: z.string().trim().regex(/^[a-zA-Z0-9_]{0,15}$/).optional(),
})
export const personAccount = z.string().trim().regex(
  /^(?:github:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?|email:[^\s@:]+@[^\s@]+\.[^\s@]+|slack:[A-Z0-9]{6,15}|telegram:[a-zA-Z0-9_]{3,32}|x:[a-zA-Z0-9_]{1,15})$/,
  'Write each account as github:login, email:address, slack:USERID, telegram:handle or x:handle.')
export const personAccounts = z.array(personAccount).max(20)
export const personFields = z.strictObject({
  name: personName, aliases: personAliases, accounts: personAccounts.default([]), memberships: z.array(personMembership).max(100),
}).refine(value => new Set(value.memberships.map(item => item.pack)).size === value.memberships.length, 'Choose each Pack once.')
export type PersonFields = z.infer<typeof personFields>
type PackChoice = {id: string; name: string}
type Person = PersonFields & {id: string; version: number}
type Membership = PersonFields['memberships'][number]
type Suggestion = {id: string; fields: PersonFields; source: 'Telegram'|'Agent chat'; observedAt: number}
type StoredPerson = { id: string; version: number; fields: string }
type Observation = { scope: string; user: string; handle: string; seen_at: number }
const scopePattern = /^(\d+):([a-f0-9-]{36}):([a-f0-9-]{36})$/i
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/^@/, '').trim()
const accountHandle = (account: string) => account.slice(account.indexOf(':') + 1)
const accountsOf = (accounts: readonly string[] | undefined, provider: string) =>
  (accounts ?? []).filter(account => account.startsWith(provider + ':')).map(accountHandle)
const pathFor = (root: string) => join(root, 'preferences.sqlite')

function withDirectory<T>(root: string, operation: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(pathFor(root))
  try {
    db.exec(`pragma busy_timeout=1000;
      create table if not exists people_contacts(
        id text primary key, version integer not null, fields text not null
      );
      create table if not exists people_owner(
        slot integer primary key check(slot=1), contact text not null
      );
      create table if not exists people_suggestions(
        id text primary key, source text not null, fields text, observed_at integer not null,
        state text not null default 'pending'
      );
      create table if not exists people_facts(
        id text primary key, person text not null, kind text not null, value text not null, detail text,
        source text not null, source_ref text, source_label text, learned_by text, pack text not null,
        at integer not null, state text not null default 'active'
      );
      create index if not exists people_facts_person on people_facts(person, state);
      create table if not exists people_invites(
        id text primary key, token text not null unique, person text not null, pack text not null,
        created integer not null, expires integer not null, claimed integer, provider text, subject text
      );
      create table if not exists people_interviews(
        person text primary key, messages text not null, transcript text not null, saved integer not null default 0,
        finished integer, input integer not null default 0, output integer not null default 0, updated integer not null
      );
      create table if not exists plan_owner_profiles(
        provider text not null, subject text not null, person text not null, primary key(provider,subject)
      );
      create table if not exists people_agents(
        fingerprint text primary key, person text not null, name text not null, source text not null,
        key_id text not null, linked integer not null
      );
      create table if not exists people_identities(
        provider text not null, subject text not null, person text not null, at integer not null, verified integer,
        primary key(provider, subject)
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
      name: '@'+handle, aliases: [], accounts: [],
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
    const contacts = parseRows(db.prepare("select * from people_contacts order by lower(json_extract(fields,'$.name')),id").all() as StoredPerson[])
    const facts = (db.prepare("select * from people_facts where state in ('active','pending') order by at desc").all() as Record<string, unknown>[]).map(factRow)
    const people = contacts.map(person => ({...person, ...linkedAgents(db,person.id), facts: facts.filter(fact => fact.person === person.id)}))
    const suggestions = (db.prepare("select id,source,fields,observed_at from people_suggestions where state='pending' order by observed_at desc,id").all() as
      {id: string; source: Suggestion['source']; fields: string; observed_at: number}[])
      .map(row => ({id: row.id, source: row.source, fields: personFields.parse(JSON.parse(row.fields)), observedAt: row.observed_at}))
    return {people, suggestions, packs}
  }))
}

const reviewSchema = z.discriminatedUnion('action', [
  z.strictObject({action:z.literal('setOwner'), id:z.uuid(), version:z.number().int().positive()}),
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
    if (review.action === 'setOwner') {
      if (!db.prepare('select 1 from people_contacts where id=? and version=?').get(review.id,review.version))
        throw Error('This person changed. Reload People and review the current record.')
      db.prepare('insert into people_owner values(1,?) on conflict(slot) do update set contact=excluded.contact').run(review.id)
      return {id:review.id}
    }
    if (review.action === 'delete') {
      if (!db.prepare('delete from people_contacts where id=? and version=?').run(review.id, review.version).changes)
        throw Error('This person changed. Reload People and review the current record.')
      db.prepare('delete from people_owner where contact=?').run(review.id)
      db.prepare('delete from people_agents where person=?').run(review.id)
      return {id: review.id}
    }
    if (review.suggestion) {
      if (!db.prepare("update people_suggestions set state=?, fields=null where id=? and state='pending'")
        .run(review.action === 'save' ? 'approved' : 'dismissed', review.suggestion).changes)
        throw Error('This suggestion has already been reviewed. Reload People.')
    }
    if (review.action === 'dismiss') return {id: review.suggestion}
    // A client that predates `guest` sends it back missing: keep what is stored.
    const stored = review.id ? contactFields(db, review.id)?.memberships ?? [] : []
    const fields = JSON.stringify({ ...review.fields, memberships: review.fields.memberships.map(({ guest, ...m }) =>
      guest ?? stored.find(old => old.pack === m.pack)?.guest ? { ...m, guest: true } : m) })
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

/** Display identity only. Provider pairing is the authority for connected sends. */
export function reviewedOwnerProfile(root:string, pack:string) {
  const file=pathFor(root)
  if (!existsSync(file)) return
  const db=new DatabaseSync(file,{readOnly:true,timeout:1000})
  try {
    if (!db.prepare("select 1 from sqlite_schema where name='people_owner' and type='table'").get()) return
    const row=db.prepare(`select c.fields from people_owner o join people_contacts c on c.id=o.contact where o.slot=1`).get()
    if (typeof row?.fields!=='string') return
    const {name,aliases,accounts,memberships}=personFields.parse(JSON.parse(row.fields))
    const here=memberships.find(value=>value.pack===pack)
    if (!here) return
    const all=[...new Set([here.github && `github:${here.github}`, here.email && `email:${here.email}`, ...accounts].filter((a): a is string => !!a))]
    return {name,aliases,...(all.length ? {accounts:all} : {})}
  } finally { db.close() }
}

export function xPersonRequest(text: string) {
  const match = xMessageRecipient(text)
  if (match && !match.recipient.startsWith('@')) return match
}

export function lookupPeople(root: string, pack: string, query: string) {
  return lookupPeopleBindings(root,pack,query).map(({id,version,...contact})=>contact)
}

export function lookupDossiers(root: string, pack: string, query: string) {
  const matches = lookupPeopleBindings(root,pack,query)
  const facts = personFacts(root, matches.map(person => person.id))
  return matches.map(({id,version,...contact}) => ({...contact, facts: (facts.get(id) ?? []).filter(f => f.state === 'active')
    .map(f => ({kind: f.kind, value: f.value, ...(f.detail ? {detail: f.detail} : {}), source: f.sourceLabel ?? f.source, at: new Date(f.at).toISOString().slice(0, 10)}))}))
}

export function approvedPeopleInPack(root: string, pack: string) {
  const file = pathFor(root)
  if (!existsSync(file)) return []
  const db = new DatabaseSync(file, {readOnly: true})
  try {
    db.exec('pragma busy_timeout=1000')
    if (!db.prepare("select 1 from sqlite_schema where name='people_contacts' and type='table'").get()) return []
    return parseRows(db.prepare(`select id,version,fields from people_contacts
      where exists(select 1 from json_each(fields,'$.memberships') where json_extract(value,'$.pack')=?)
      order by lower(json_extract(fields,'$.name')),id`).all(pack) as StoredPerson[]).flatMap(person => {
      const {pack: _pack, plans:_plans, guest:_guest, ...contact} = person.memberships.find(item => item.pack === pack)!
      return [{id:person.id,version:person.version,name:person.name, aliases:person.aliases, accounts:person.accounts ?? [], ...contact}]
    })
  } finally { db.close() }
}

export function lookupPeopleBindings(root: string, pack: string, query: string) {
  const exact=normalize(query)
  return approvedPeopleInPack(root,pack).filter(person=>[person.name,...person.aliases,person.email,person.github,person.telegram,person.x,
    ...person.accounts,...person.accounts.map(accountHandle)].some(value=>value && normalize(value)===exact)).slice(0,10)
}

export const factKinds = ['birthday','work_anniversary','role','team','location','timezone','relationship','project','preference','note'] as const
export type FactKind = typeof factKinds[number]
const singleKinds = new Set<FactKind>(['birthday','work_anniversary','role','team','location','timezone','relationship'])
const datePattern = /^(?:\d{4}-)?(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/
export const personFact = z.strictObject({
  kind: z.enum(factKinds),
  value: z.string().trim().min(1).max(200),
  detail: z.string().trim().max(500).optional(),
}).refine(fact => fact.kind !== 'birthday' && fact.kind !== 'work_anniversary' || datePattern.test(fact.value),
  'Write birthdays and anniversaries as MM-DD, or YYYY-MM-DD when the year is known.')
export type PersonFact = z.infer<typeof personFact>
export type FactSource = { source: 'owner'|'self'|'slack'|'github'|'email'|'telegram'|'agent'; ref?: string; label?: string; learnedBy?: string }
const trusted = (source: string) => source === 'owner' || source === 'self'
export type StoredFact = PersonFact & { id: string; person: string; source: FactSource['source']; sourceRef?: string; sourceLabel?: string
  learnedBy?: string; pack: string; at: number; state: 'active'|'superseded'|'pending' }
export const rememberInput = z.strictObject({
  person: personName,
  aliases: personAliases.default([]),
  email: personMembership.shape.email.default(''),
  github: personMembership.shape.github.default(''),
  telegram: personMembership.shape.telegram.default(''),
  accounts: personAccounts.default([]),
  facts: z.array(personFact).max(20).default([]),
})

const factRow = (row: Record<string, unknown>): StoredFact => ({
  id: String(row.id), person: String(row.person), kind: row.kind as FactKind, value: String(row.value),
  ...(row.detail ? { detail: String(row.detail) } : {}), source: row.source as FactSource['source'],
  ...(row.source_ref ? { sourceRef: String(row.source_ref) } : {}), ...(row.source_label ? { sourceLabel: String(row.source_label) } : {}),
  ...(row.learned_by ? { learnedBy: String(row.learned_by) } : {}), pack: String(row.pack), at: Number(row.at), state: row.state as StoredFact['state'],
})

const sameValue = (a: string, b: string) => normalize(a) === normalize(b)

function keysOf(person: Person) {
  return [person.name, ...person.aliases, ...(person.accounts ?? []).map(accountHandle),
    ...person.memberships.flatMap(m => [m.email, m.github, m.telegram, m.x ?? ''])].filter(Boolean).map(normalize)
}
const mergeAccounts = (existing: readonly string[], added: readonly string[], memberships: readonly Membership[]) => {
  const held = new Set([...existing.map(normalize), ...memberships.flatMap(m => [m.github && 'github:' + m.github, m.email && 'email:' + m.email]).filter(Boolean).map(a => normalize(a as string))])
  return [...existing, ...added.filter(account => !held.has(normalize(account)) && held.add(normalize(account)))].slice(0, 20)
}

export function rememberPerson(root: string, pack: string, raw: unknown, source: FactSource, now = Date.now()) {
  const input = rememberInput.parse(raw)
  return withDirectory(root, db => transaction(db, () => {
    const people = parseRows(db.prepare('select id,version,fields from people_contacts').all() as StoredPerson[])
    const wanted = [input.person, ...input.aliases, input.email, input.github, input.telegram, ...input.accounts.map(accountHandle)].filter(Boolean).map(normalize)
    const matches = people.filter(person => keysOf(person).some(key => wanted.includes(key)))
    const inPack = matches.filter(person => person.memberships.some(m => m.pack === pack))
    const chosen = inPack.length === 1 ? inPack : matches
    if (chosen.length > 1) throw Error(`Several people match ${input.person}: ${chosen.map(p => p.name).join(', ')}. Ask the owner which one they mean.`)
    let person = chosen[0]
    const created = !person
    const before = new Set(person?.accounts ?? [])
    // A shared-page visitor can match by display name alone, so they never add an account to a member.
    const fill = (m: Membership) => source.source === 'self' && !m.guest ? m : ({ ...m, email: m.email || input.email, github: m.github || input.github, telegram: m.telegram || input.telegram })
    if (!person) {
      const memberships = [{ pack, context: '', email: input.email, github: input.github, telegram: input.telegram, guest: true }]
      const fields = personFields.parse({ name: input.person, aliases: input.aliases, accounts: mergeAccounts([], input.accounts, memberships), memberships })
      person = { id: randomUUID(), version: 1, ...fields }
      db.prepare('insert into people_contacts(id,version,fields) values(?,?,?)').run(person.id, 1, JSON.stringify(fields))
    } else {
      const aliases = [...new Set([...person.aliases, ...input.aliases.filter(a => !sameValue(a, person!.name))])].slice(0, 20)
      const memberships = person.memberships.some(m => m.pack === pack)
        ? person.memberships.map(m => m.pack === pack ? fill(m) : m)
        : [...person.memberships, fill({ pack, context: '', email: '', github: '', telegram: '', guest: true })]
      const fields = personFields.parse({ name: person.name, aliases, accounts: mergeAccounts(person.accounts ?? [], input.accounts, memberships), memberships })
      if (JSON.stringify(fields) !== JSON.stringify({ name: person.name, aliases: person.aliases, accounts: person.accounts ?? [], memberships: person.memberships })) {
        db.prepare('update people_contacts set version=version+1, fields=? where id=?').run(JSON.stringify(fields), person.id)
        person = { ...person, ...fields, version: person.version + 1 }
      }
    }
    return { person: { id: person.id, name: person.name, created }, accounts: (person.accounts ?? []).filter(account => !before.has(account)),
      ...writeFacts(db, person.id, pack, input.facts, source, now) }
  }))
}

function writeFacts(db: DatabaseSync, person: string, pack: string, facts: PersonFact[], source: FactSource, now: number) {
    const result = { added: [] as PersonFact[], updated: [] as PersonFact[], pending: [] as PersonFact[], unchanged: [] as PersonFact[] }
    const insert = db.prepare(`insert into people_facts(id,person,kind,value,detail,source,source_ref,source_label,learned_by,pack,at,state)
      values(?,?,?,?,?,?,?,?,?,?,?,?)`)
    for (const fact of facts) {
      const active = (db.prepare("select * from people_facts where person=? and kind=? and state='active' order by at desc").all(person, fact.kind) as Record<string, unknown>[]).map(factRow)
      if (active.some(existing => sameValue(existing.value, fact.value))) { result.unchanged.push(fact); continue }
      let state: StoredFact['state'] = 'active'
      if (singleKinds.has(fact.kind) && active.length) {
        if (active.some(existing => trusted(existing.source)) && !trusted(source.source)) state = 'pending'
        else db.prepare("update people_facts set state='superseded' where person=? and kind=? and state='active'").run(person, fact.kind)
      }
      insert.run(randomUUID(), person, fact.kind, fact.value, fact.detail ?? null, source.source, source.ref ?? null,
        source.label ?? null, source.learnedBy ?? null, pack, now, state)
      ;(state === 'pending' ? result.pending : singleKinds.has(fact.kind) && active.length ? result.updated : result.added).push(fact)
    }
    return result
}

export function personFacts(root: string, ids: readonly string[]) {
  if (!ids.length || !existsSync(pathFor(root))) return new Map<string, StoredFact[]>()
  return withDirectory(root, db => {
    const out = new Map<string, StoredFact[]>()
    const rows = db.prepare(`select * from people_facts where state in ('active','pending')
      and person in (select value from json_each(?)) order by at desc`).all(JSON.stringify(ids)) as Record<string, unknown>[]
    for (const fact of rows.map(factRow)) out.set(fact.person, [...(out.get(fact.person) ?? []), fact])
    return out
  })
}

const factReview = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('delete'), id: z.uuid() }),
  z.strictObject({ action: z.literal('accept'), id: z.uuid() }),
])

export function reviewFact(root: string, raw: unknown) {
  const review = factReview.parse(raw)
  return withDirectory(root, db => transaction(db, () => {
    const row = db.prepare("select * from people_facts where id=? and state in ('active','pending')").get(review.id) as Record<string, unknown> | undefined
    if (!row) throw Error('This fact changed. Reload People.')
    const fact = factRow(row)
    if (review.action === 'delete') db.prepare('delete from people_facts where id=?').run(fact.id)
    else {
      if (singleKinds.has(fact.kind)) db.prepare("update people_facts set state='superseded' where person=? and kind=? and state='active'").run(fact.person, fact.kind)
      db.prepare("update people_facts set state='active' where id=?").run(fact.id)
    }
    return { id: fact.id }
  }))
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function mentionedPeople(root: string, pack: string, text: string, limit = 5) {
  if (!text.trim()) return []
  const people = approvedPeopleInPack(root, pack)
  const hits = people.filter(person => [person.name, ...person.aliases].some(name => name.length >= 3 &&
      new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(name)}($|[^\\p{L}\\p{N}])`, 'iu').test(text)) ||
    [person.github, person.telegram, person.x ?? '', ...accountsOf(person.accounts, 'github'), ...accountsOf(person.accounts, 'telegram'), ...accountsOf(person.accounts, 'x')]
      .some(handle => handle && new RegExp(`@${escapeRegex(handle)}(?![\\w-])`, 'i').test(text)) ||
    [person.email, ...accountsOf(person.accounts, 'email')].some(email => !!email && text.toLowerCase().includes(email.toLowerCase()))).slice(0, limit)
  const facts = personFacts(root, hits.map(person => person.id))
  return hits.map(({ id, version: _version, ...person }) => ({ ...person,
    facts: (facts.get(id) ?? []).filter(f => f.state === 'active').slice(0, 15)
      .map(f => ({ kind: f.kind, value: f.value, ...(f.detail ? { detail: f.detail } : {}), source: f.sourceLabel ?? f.source, at: new Date(f.at).toISOString().slice(0, 10) })) }))
}

// The fact has to belong to a named person. "We gotta work on the harness" is a request, not news about someone.
const factSubject = String.raw`(?<![\p{L}\p{N}_@])(?!(?:It|This|That|There|Here|He|She|They|We|You|I|What|Which|Who|Nothing|Everything|Something)(?![\p{L}]))(?:\p{Lu}[\p{L}'’-]*|@[A-Za-z0-9_-]{2,})`
const factPatterns = [
  String.raw`${factSubject}['’]s (?:work )?(?:birthday|b-?day|anniversary|time ?zone)\b`,
  String.raw`\b(?:[Bb]irthday|[Aa]nniversary) (?:is )?(?:for|of|to) ${factSubject}`,
  String.raw`\b[Mm]y (?:birthday|anniversary|time ?zone) is\b`,
  String.raw`${factSubject}(?:['’]s)? (?:(?:is|was|has|also|now|just|recently|got|been) ){0,3}(?:reports to|moved to|joined|promoted|prefers|works (?:on|in|at|from)|based in|lives in)\b`,
  String.raw`${factSubject}(?: is|['’]s) (?:now )?(?:working (?:on|in|at|from)|(?:our|the|a|an) (?:new )?[a-z]+ (?:lead|manager|engineer|designer|pm|director|vp|head))\b`,
].map(pattern => new RegExp(pattern, 'u'))
export function personFactStatement(text: string) {
  return factPatterns.some(pattern => pattern.test(text))
}

export class DossierError extends Error {}
export const inviteDays = 7
export type DossierViewer = { provider: 'google'|'github'; subject: string; email?: string; login?: string; name?: string }
const inviteDigest = (token: string) => createHash('sha256').update(token).digest('hex')
const contactFields = (db: DatabaseSync, id: unknown) => {
  const row = db.prepare('select fields from people_contacts where id=?').get(String(id)) as { fields: string } | undefined
  return row && JSON.parse(row.fields) as PersonFields
}

/** `guest` signs someone in without making them a member of any Pack. */
export function createPersonInvite(root: string, person: string, now = Date.now(), guest = false) {
  return withDirectory(root, db => transaction(db, () => {
    const fields = contactFields(db, person)
    if (!fields) throw new DossierError('This person changed. Reload People.')
    db.prepare('delete from people_invites where person=? and claimed is null').run(person)
    const token = randomBytes(32).toString('base64url')
    const expires = now + inviteDays * 86_400_000
    db.prepare('insert into people_invites(id,token,person,pack,created,expires) values(?,?,?,?,?,?)')
      .run(randomUUID(), inviteDigest(token), person, guest ? '' : fields.memberships[0]?.pack ?? '', now, expires)
    return { token, expires, name: fields.name }
  }))
}

export function claimPersonInvite(root: string, token: string, viewer: DossierViewer, now = Date.now()) {
  return withDirectory(root, db => transaction(db, () => {
    const invite = db.prepare('select * from people_invites where token=?').get(inviteDigest(token)) as Record<string, unknown> | undefined
    if (!invite) throw new DossierError('This invite link isn’t valid. Ask the person who sent it for a new one.')
    if (invite.claimed) {
      if (invite.provider === viewer.provider && invite.subject === viewer.subject) return String(invite.person)
      throw new DossierError('This invite link was already used. Ask the person who sent it for a new one.')
    }
    if (Number(invite.expires) <= now) throw new DossierError('This invite link expired. Ask the person who sent it for a new one.')
    const fields = contactFields(db, invite.person)
    if (!fields) throw new DossierError('This invite no longer points to anyone. Ask the person who sent it for a new one.')
    db.prepare('update people_invites set claimed=?, provider=?, subject=? where id=?').run(now, viewer.provider, viewer.subject, String(invite.id))
    db.prepare(`insert into people_identities(provider,subject,person,at) values(?,?,?,?)
      on conflict(provider,subject) do update set person=excluded.person, at=excluded.at, verified=null`).run(viewer.provider, viewer.subject, String(invite.person), now)
    const memberships = fields.memberships.map(({ guest, ...m }) => ({ ...m, ...(guest && m.pack !== invite.pack ? { guest } : {}),
      email: m.email || (viewer.email ?? ''), github: m.github || (viewer.login ?? '') }))
    const seen = [viewer.login && `github:${viewer.login}`, viewer.email && `email:${viewer.email}`].filter((a): a is string => !!a && personAccount.safeParse(a).success)
    const filled = personFields.safeParse({ ...fields, accounts: mergeAccounts(fields.accounts ?? [], seen, memberships), memberships })
    if (filled.success && JSON.stringify(filled.data) !== JSON.stringify(fields))
      db.prepare('update people_contacts set version=version+1, fields=? where id=?').run(JSON.stringify(filled.data), String(invite.person))
    return String(invite.person)
  }))
}

export function personForViewer(root: string, viewer: DossierViewer) {
  if (!existsSync(pathFor(root))) return undefined
  return withDirectory(root, db => (db.prepare(`select person from people_identities where provider=? and subject=?
    and person in (select id from people_contacts)`).get(viewer.provider, viewer.subject) as { person: string } | undefined)?.person)
}

export function selfDossier(root: string, person: string) {
  return withDirectory(root, db => {
    const fields = contactFields(db, person)
    if (!fields) return undefined
    const facts = (db.prepare("select * from people_facts where person=? and state in ('active','pending') order by at desc").all(person) as Record<string, unknown>[]).map(factRow)
    const verified = (db.prepare('select max(verified) v from people_identities where person=?').get(person) as { v: number | null }).v
    return { id: person, name: fields.name, aliases: fields.aliases, facts, ...linkedAgents(db,person), ...(verified ? { verified } : {}) }
  })
}

const selfEdit = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), kind: z.enum(factKinds), value: z.string(), detail: z.string().optional() }),
  z.strictObject({ action: z.literal('delete'), id: z.uuid() }),
  z.strictObject({ action: z.literal('verify') }),
])

export function editSelfDossier(root: string, person: string, viewer: DossierViewer, raw: unknown, now = Date.now()) {
  const edit = selfEdit.parse(raw)
  return withDirectory(root, db => transaction(db, () => {
    const fields = contactFields(db, person)
    if (!fields) throw new DossierError('Your dossier changed. Reload the page.')
    if (edit.action === 'verify') {
      db.prepare('update people_identities set verified=? where provider=? and subject=? and person=?').run(now, viewer.provider, viewer.subject, person)
      return { verified: now }
    }
    if (edit.action === 'delete') {
      if (!db.prepare('delete from people_facts where id=? and person=?').run(edit.id, person).changes) throw new DossierError('That detail changed. Reload the page.')
      return { deleted: edit.id }
    }
    const fact = personFact.parse({ kind: edit.kind, value: edit.value, ...(edit.detail?.trim() ? { detail: edit.detail } : {}) })
    const pack = fields.memberships[0]?.pack ?? ''
    return writeFacts(db, person, pack, [fact], { source: 'self', ref: `${viewer.provider}:${viewer.subject}`,
      label: `${fields.name.split(/\s+/)[0]}, on their own dossier`, learnedBy: fields.name }, now)
  }))
}

export type InterviewLine = { role: 'person' | 'agent'; text: string; at: number }
export type DossierInterview = { person: string; messages: unknown[]; transcript: InterviewLine[]; saved: number; finished?: number; input: number; output: number }

export function dossierInterview(root: string, person: string): DossierInterview {
  return withDirectory(root, db => {
    const row = db.prepare('select * from people_interviews where person=?').get(person) as Record<string, unknown> | undefined
    if (!row) return { person, messages: [], transcript: [], saved: 0, input: 0, output: 0 }
    return { person, messages: JSON.parse(String(row.messages)), transcript: JSON.parse(String(row.transcript)), saved: Number(row.saved),
      ...(row.finished ? { finished: Number(row.finished) } : {}), input: Number(row.input), output: Number(row.output) }
  })
}

export function saveDossierInterview(root: string, interview: DossierInterview, now = Date.now()) {
  withDirectory(root, db => db.prepare(`insert into people_interviews(person,messages,transcript,saved,finished,input,output,updated) values(?,?,?,?,?,?,?,?)
    on conflict(person) do update set messages=excluded.messages, transcript=excluded.transcript, saved=excluded.saved,
    finished=excluded.finished, input=excluded.input, output=excluded.output, updated=excluded.updated`)
    .run(interview.person, JSON.stringify(interview.messages), JSON.stringify(interview.transcript), interview.saved,
      interview.finished ?? null, interview.input, interview.output, now))
}

export type ProfileNudge = { state: 'new' | 'started'; first: string }

export function profileNudge(root: string, viewer: DossierViewer): ProfileNudge | undefined {
  const fallback = (viewer.name ?? viewer.login ?? viewer.email?.split('@')[0] ?? 'there').split(/\s+/)[0]
  const person = personForViewer(root, viewer)
  if (!person) return { state: 'new', first: fallback }
  const dossier = selfDossier(root, person)
  if (!dossier || dossier.verified) return undefined
  const interview = dossierInterview(root, person)
  if (interview.finished) return undefined
  return { state: interview.messages.length ? 'started' : 'new', first: dossier.name.split(/\s+/)[0] || fallback }
}

export function adoptViewer(root: string, pack: string, viewer: DossierViewer, now = Date.now()) {
  const known = personForViewer(root, viewer)
  if (known) return known
  const keys = [viewer.email && `email:${viewer.email.toLowerCase()}`, viewer.login && `github:${viewer.login.toLowerCase()}`].filter((k): k is string => !!k)
  const verified = (p: Person) => [...(p.accounts ?? []), ...p.memberships.flatMap(m => [m.email && `email:${m.email}`, m.github && `github:${m.github}`])]
    .filter((k): k is string => !!k).map(k => k.toLowerCase())
  const match = withDirectory(root, db => parseRows(db.prepare('select id,version,fields from people_contacts').all() as StoredPerson[])
    .find(p => verified(p).some(k => keys.includes(k)))?.id)
  const person = match ?? rememberPerson(root, pack, {
    person: viewer.name?.trim() || viewer.login || viewer.email!.split('@')[0],
    ...(viewer.email ? { email: viewer.email } : {}), ...(viewer.login ? { github: viewer.login } : {}),
  }, { source: 'self', label: 'Signed in to a shared page' }, now).person.id
  withDirectory(root, db => db.prepare(`insert into people_identities(provider,subject,person,at) values(?,?,?,?)
    on conflict(provider,subject) do nothing`).run(viewer.provider, viewer.subject, person, now))
  return person
}

function linkedAgents(db:DatabaseSync, person:string) {
  const agents=db.prepare('select name,source,key_id keyId,linked from people_agents where person=? order by linked desc').all(person) as {name:string;source:string;keyId:string;linked:number}[]
  return agents.length ? {agents} : {}
}

// A suggested match or editable profile fact never grants a plan capability.
export function planProfile(root:string,pack:string,v:DossierViewer,owner:boolean) {
  const defaults: {person?:string;display?:string;grants:readonly PlanGrant[]}={grants:owner ? planGrants : []}
  if (!existsSync(pathFor(root))) return defaults
  return withDirectory(root,db=>{
    const row=owner
      ? db.prepare(`select person from plan_owner_profiles where provider=? and subject=?
          and person in (select id from people_contacts)`).get(v.provider,v.subject)
      : db.prepare(`select i.person from people_identities i join people_invites v
         on i.person=v.person and i.subject=v.subject and i.provider=v.provider
         where i.provider=? and i.subject=? and v.claimed is not null`).get(v.provider,v.subject)
    if (!row?.person) return defaults
    const person=String(row.person)
    const fields=contactFields(db,person)
    if (!fields) return defaults
    const membership=fields.memberships.find(m=>m.pack===pack)
    return {person,display:fields.name.split(/\s/)[0],grants:owner ? planGrants : membership?.plans ?? []}
  })
}

const guestAccount = (rule: string) =>
  rule.startsWith('github:') ? { github: rule.slice(7) } : rule.includes('@') && !rule.startsWith('@') ? { email: rule } : undefined

function guestContact(db: DatabaseSync, rule: string) {
  const account = guestAccount(rule)
  if (!account) return undefined
  const saved = account.github ? rule : 'email:' + rule
  return parseRows(db.prepare('select id,version,fields from people_contacts').all() as StoredPerson[]).find(person =>
    person.accounts.some(a => a.toLowerCase() === saved) ||
    person.memberships.some(m => (account.github ? m.github : m.email).toLowerCase() === (account.github ?? account.email)))
}

const hasClaimed = (db: DatabaseSync, person: string) => !!db.prepare(`select 1 from people_identities i join people_invites v
  on i.person=v.person and i.subject=v.subject and i.provider=v.provider where i.person=? and v.claimed is not null`).get(person)

/** Whether each named guest can already take part in this Pack's rooms. Organizations and domains are not one person. */
export function guestReadiness(root: string, pack: string, rules: readonly string[]) {
  if (!existsSync(pathFor(root))) return rules.map(rule => ({ rule, person: !!guestAccount(rule), ready: false }))
  return withDirectory(root, db => rules.map(rule => {
    const contact = guestContact(db, rule)
    return { rule, person: !!guestAccount(rule), ...(contact && { name: contact.name }),
      ready: !!contact && hasClaimed(db, contact.id) && !!contact.memberships.find(m => m.pack === pack)?.plans?.includes('agents') }
  }))
}

/** Lets one named guest take part in this Pack's rooms. It opens none of the Pack's other Pages. */
export function welcomeGuest(root: string, pack: string, rule: string, now = Date.now()) {
  const account = guestAccount(rule)
  if (!account) throw Error('Name one person by email or GitHub account.')
  const { id, claimed } = withDirectory(root, db => transaction(db, () => {
    const known = guestContact(db, rule)
    const { id = randomUUID(), version = 0, ...fields } = known ??
      { name: account.github ?? account.email!.split('@')[0], aliases: [], accounts: [], memberships: [] }
    const membership: Membership = fields.memberships.find(m => m.pack === pack) ??
      { pack, guest: true, context: '', email: account.email ?? '', telegram: '', github: account.github ?? '' }
    const next = personFields.parse({ ...fields, memberships: [...fields.memberships.filter(m => m.pack !== pack),
      { ...membership, plans: [...new Set([...membership.plans ?? [], 'agents'])] }] })
    db.prepare(`insert into people_contacts values(?,?,?) on conflict(id) do update set version=excluded.version,fields=excluded.fields`)
      .run(id, version + 1, JSON.stringify(next))
    return { id, claimed: hasClaimed(db, id) }
  }))
  return claimed ? undefined : createPersonInvite(root, id, now, true)
}

export function claimedIdentities(root:string,pack?:string) {
  if (!existsSync(pathFor(root))) return []
  return withDirectory(root,db=>db.prepare(`select distinct i.person,i.provider,i.subject
    from people_identities i join people_invites v
      on i.person=v.person and i.subject=v.subject and i.provider=v.provider
    join people_contacts c on c.id=i.person where v.claimed is not null
      and (? is null or exists(select 1 from json_each(c.fields,'$.memberships') where json_extract(value,'$.pack')=?))`)
    .all(pack ?? null,pack ?? null) as {person:string;provider:DossierViewer['provider'];subject:string}[])
}

/** People this signed-in account belongs to: by a claimed invitation, or an email or GitHub login the owner saved for them. */
function memberPeople(root: string, viewer: DossierViewer & { emails?: string[] }) {
  if (!existsSync(pathFor(root))) return []
  const emails = [viewer.email, ...(viewer.emails ?? [])].filter(Boolean).map(e => e!.toLowerCase())
  const login = viewer.provider === 'github' ? viewer.login?.toLowerCase() : undefined
  const claimed = new Set(claimedIdentities(root).filter(i => i.provider === viewer.provider && i.subject === viewer.subject).map(i => i.person))
  const people = withDirectory(root, db => parseRows(db.prepare('select id,version,fields from people_contacts').all() as StoredPerson[]))
  return people.flatMap(person => {
    const added = person.memberships.filter(m => !m.guest)
    const known = claimed.has(person.id) || added.some(m =>
      !!m.email && emails.includes(m.email.toLowerCase()) || !!login && m.github.toLowerCase() === login)
    return known && added.length ? [{ name: person.name, aliases: person.aliases, packs: added.map(m => m.pack) }] : []
  })
}

export function memberPacks(root: string, viewer: DossierViewer & { emails?: string[] }): ReadonlySet<string> {
  return new Set(memberPeople(root, viewer).flatMap(person => person.packs))
}

/** Names the owner uses for this account in one Pack, saved name first. Leaves out names the account chose for itself, and short nicknames that read as ordinary words. */
export function memberNames(root: string, pack: string, viewer: DossierViewer & { emails?: string[] }) {
  return [...new Set(memberPeople(root, viewer).filter(person => person.packs.includes(pack)).flatMap(person => [person.name, ...person.aliases.filter(alias => alias.length > 3)]))]
}

export function linkedPlanAgent(root:string,person:string,fingerprint:string) {
  return withDirectory(root,db=>!!db.prepare('select 1 from people_agents where person=? and fingerprint=?').get(person,fingerprint))
}

export function linkPlanAgent(root:string,person:string,fingerprint:string,agent:{source:string;name:string;keyId:string}) {
  withDirectory(root,db=>transaction(db,()=>{
    if (!contactFields(db,person)) throw Error('Profile unavailable')
    if (!db.prepare(`insert into people_agents values(?,?,?,?,?,?)
      on conflict(fingerprint) do update set name=excluded.name where person=excluded.person`)
      .run(fingerprint,person,agent.name,agent.source,agent.keyId,Date.now()).changes)
      throw Error('Agent already linked')
  }))
}

// Called only for an authenticated owner actively inviting their own agent.
// Never infer a profile from a display name or attach to a suggested match.
export function ensurePlanOwner(root:string,v:DossierViewer) {
  return withDirectory(root,db=>transaction(db,()=>{
    const known=db.prepare(`select person from people_invites where provider=? and subject=? and claimed is not null
      and person in (select id from people_contacts) order by claimed desc limit 1`).get(v.provider,v.subject)
    const person=known ? String(known.person) : randomUUID()
    if (!known) {
      const fields=personFields.parse({name:(v.name || v.login || 'Page owner').slice(0,100),aliases:[],accounts:[],memberships:[]})
      db.prepare('insert into people_contacts values(?,1,?)').run(person,JSON.stringify(fields))
    }
    db.prepare('insert or replace into plan_owner_profiles values(?,?,?)').run(v.provider,v.subject,person)
    return person
  }))
}
