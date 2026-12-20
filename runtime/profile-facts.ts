import type { Pack } from './store.ts'

// These declarations extend an agent's Pack-facing profile. Values always come
// from a standalone owner statement. Personal chats and notebooks stay private.
const sensitive =
  /\b(?:private|confidential|secret|password|passphrase|pin|credential|token|api[- ]?key|access[- ]?key|recovery|account number|address|ssn|between us|off the record|don['’]t share|do not share)\b/iu
const qualifier =
  /\b(?:if|unless|until|but|except|only (?:when|for)|keep (?:this|it)|don['’]t|do not)\b/iu
const property = /^[\p{L}][\p{L} -]{0,59}$/u

function declaration(text: string, addressee?: string, capabilities = false) {
  if (text.length > 320 || sensitive.test(text) || qualifier.test(text)) return
  let statement = text
    .trim()
    .replace(/^(?:(?:hey|ok(?:ay)?|actually)[,!]?\s+)+/i, '')
    .replace(/[.!]$/, '')
  if (
    addressee &&
    statement.slice(0, addressee.length).toLowerCase() ===
      addressee.toLowerCase()
  ) {
    const rest = statement.slice(addressee.length)
    if (/^[,:!\s]/u.test(rest)) statement = rest.replace(/^[,:!\s]+/u, '')
  }
  if (/[?!;\n."“”`@\/]/u.test(statement)) return
  const explicit = /^(?:for|in) your (?:pack |agent )?profile[, :]\s*/i.exec(
    statement,
  )
  const clause = explicit
    ? statement.slice(explicit[0].length).trim()
    : statement
  const match =
    /^(?:your |ur |you )?([\p{L}][\p{L} -]{0,59}?)\s*(?:\s+is\s+|:\s*)(?:now\s+)?(.+)$/iu.exec(
      clause,
    )
  if (!match) return
  const field = match[1]
    .trim()
    .toLowerCase()
    .replace(/^fav(?:e|ourite)?\b/i, 'favorite')
    .replace(/\bcolour\b/g, 'color')
  // Implicit declarations describe a disposition or professional role. An
  // explicitly labeled profile entry may use any owner-chosen field name.
  const disposition =
    /^(?:(?:favorite|preferred|usual|default|typical|standard|go-to)\s|(?:role|specialty|speciality|expertise|style|approach|focus|motto|specialization|specialisation)$)/i.test(
      field,
    )
  const capability =
    capabilities &&
    /^(?:super ?power|strength|skill|talent|special ability|area of expertise)$/i.test(
      field,
    )
  if (
    !explicit &&
    (!/^(?:your|ur|you)\s/i.test(clause) || !(disposition || capability))
  )
    return
  const value = match[2].trim()
  if (
    !property.test(field) ||
    !value ||
    value.length > 160 ||
    /\b(?:and (?:my|our|your|you|i|then)|my|between us)\b/iu.test(value) ||
    !/^[\p{L}\p{N}][\p{L}\p{N} ,’'&-]*$/u.test(value)
  )
    return
  return { field, value }
}

// Kept for migrations of standalone declarations saved by earlier releases.
export function profileDeclaration(text: string, addressee?: string) {
  return declaration(text, addressee)
}

const maxProfileMessage = 1600
export function profileDeclarations(text: string, memberName: string) {
  if (
    text.length > maxProfileMessage ||
    sensitive.test(text) ||
    qualifier.test(text) ||
    /[?"“”`]|\b(?:example|hypothetical|pretend|roleplay|keep this|only for|just between|don't tell|do not tell)\b/iu.test(
      text,
    )
  )
    return []
  const clauses = text
    .trim()
    .replace(/[.!]+$/, '')
    .split(/(?:[.!;]\s+|;|\r?\n+|,?\s+and\s+(?=(?:your|ur)\s))/iu)
  const facts = new Map<string, string>()
  for (const clause of clauses) {
    const identity = /^(?:your|ur) name is (.+)$/iu.exec(clause.trim())
    if (
      identity &&
      identity[1].trim().toLowerCase() === memberName.toLowerCase()
    )
      continue
    const fact = declaration(clause, memberName, true)
    // Mixed narration, private instructions or a different addressee cannot make a public profile.
    if (!fact) return []
    facts.set(fact.field, fact.value)
  }
  return Array.from(facts, ([field, value]) => ({ field, value }))
}

export function upgradeProfileDeclarations(p: Pack) {
  p.db.exec(`
    ALTER TABLE profile_facts RENAME TO old_profile_facts;
    CREATE TABLE profile_facts(member TEXT NOT NULL REFERENCES agents,field TEXT NOT NULL,value TEXT NOT NULL,source TEXT NOT NULL REFERENCES events,PRIMARY KEY(member,field));
    INSERT INTO profile_facts SELECT member,field,value,source FROM old_profile_facts;
    DROP TABLE old_profile_facts;
    CREATE INDEX profile_facts_source ON profile_facts(source);`)
  // Newest declaration wins, including previously supported details the owner removed.
  // Only previously unrecognized declarations can add a missing field.
  const seen = new Set<string>()
  const history = p.db
    .prepare(
      `select e.id,e.rowid as sequence,h.owner,a.name,json_extract(e.body,'$.text') text,
      exists(select 1 from hidden_messages m where m.event=e.id) as hidden
    from events e join threads h on h.id=e.thread join agents a on a.id=h.owner
    where e.kind='text' and e.author='owner' and h.peer is null
      and length(json_extract(e.body,'$.text'))<=? and json_extract(e.body,'$.workingRequest') is null
      and coalesce(json_extract(e.body,'$.lane'),'')<>'operator'
      and not exists(select 1 from groups g where g.id=h.id) order by e.rowid desc`,
    )
    .iterate(maxProfileMessage)
  for (const row of history) {
    const text = String(row.text),
      name = String(row.name)
    const legacy = profileDeclaration(text, name)
    for (const fact of legacy ? [legacy] : profileDeclarations(text, name)) {
      const key = row.owner + '/' + fact.field
      if (seen.has(key)) continue
      seen.add(key)
      if (legacy || row.hidden) continue
      p.run(
        `insert into profile_facts(member,field,value,source) values(?,?,?,?)
        on conflict(member,field) do update set value=excluded.value,source=excluded.source
        where (select rowid from events where id=profile_facts.source) < ?`,
        row.owner,
        fact.field,
        fact.value,
        row.id,
        row.sequence,
      )
    }
  }
  p.db.exec('pragma user_version=21')
}

export const profileSchema = `
  CREATE TABLE IF NOT EXISTS profile_facts(member TEXT NOT NULL REFERENCES agents,field TEXT NOT NULL,value TEXT NOT NULL,source TEXT NOT NULL UNIQUE REFERENCES events,PRIMARY KEY(member,field));
  PRAGMA user_version=16;`
