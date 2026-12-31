// Pack-local provenance for generated context. Store references only, never note bodies.
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { Pack } from './store.ts'

// Saved memory references are namespaced so they cannot be mistaken for vault documents.
// A 'listed/' reference is a document whose name was shown and nothing else, so editing its text leaves it current.
const staleDocument = `s.doc not like 'memory/%' and not exists(select 1 from knowledge_docs d
  where d.active=1 and d.name=s.name and (d.id=s.doc and d.head=s.version or 'listed/'||d.id=s.doc))`
const staleMemory = `s.doc like 'memory/%' and (
  not exists(select 1 from kit_memory m join kit_versions v on v.memory=m.id and v.version=m.head
    where m.id=substr(s.doc,8) and m.visibility='shared' and m.head=cast(s.version as integer) and v.state='active')
  or s.name<>coalesce((select id from kit_sources where kind='memory' and owner is null and location='shared'),'')
  or exists(select 1 from segments g where g.id=s.context and json_extract(g.manifest,'$.memoryRecallRetired')=1)
  or exists(select 1 from kit_disabled where tool='memory.search')
  or exists(select 1 from kit_exposure x join kit_denials d on d.member=x.member and d.resource=x.resource
    where x.context=s.context and x.resource in (s.doc,s.name,'memory.search')))`
const expiredSource = (test: string) => `exists(select 1 from source_context s where s.context=ids.c and (${test}))`
const staleExposure = `from kit_exposure x join kit_epoch e on e.member=x.member and e.resource=x.resource`
const sourceChecks = (db: DatabaseSync) => {
  const tables = new Set((db.prepare("select name from sqlite_master where type='table'").all() as { name: string }[]).map(r => r.name))
  return [
    ...(tables.has('source_context') && tables.has('knowledge_docs') ? [expiredSource(staleDocument)] : []),
    ...(tables.has('source_context') && tables.has('kit_memory') ? [expiredSource(staleMemory)] : []),
    ...(tables.has('kit_exposure') && tables.has('kit_epoch') ? [`exists(select 1 ${staleExposure} where x.context=ids.c and x.epoch<e.epoch)`] : []),
  ]
}

export const memorySourceContextMigration = `
DROP VIEW IF EXISTS expired_context;
CREATE VIEW expired_context AS SELECT s.* FROM source_context s WHERE (${staleDocument}) OR (${staleMemory})
 UNION ALL SELECT x.context,'','','' ${staleExposure} WHERE x.epoch<e.epoch;`

export function contextExpiredFunction(db: DatabaseSync) {
  let schema = -1, statement: StatementSync | undefined, versionOf: StatementSync | undefined
  return (context: unknown) => {
    if (context === null || context === undefined) return 0
    versionOf ??= db.prepare('pragma schema_version')
    const version = Number((versionOf.get() as { schema_version: number }).schema_version)
    if (version !== schema) {
      const checks = sourceChecks(db)
      statement = checks.length ? db.prepare(`select 1 from (select ?1 c) ids where ${checks.join(' or ')} limit 1`) : undefined
      schema = version
    }
    return statement?.get(String(context)) ? 1 : 0
  }
}

export function expiredTaskFunction(db: DatabaseSync) {
  let schema = -1, statement: StatementSync | undefined, versionOf: StatementSync | undefined
  return (task: unknown) => {
    if (task === null || task === undefined) return 0
    versionOf ??= db.prepare('pragma schema_version')
    const version = Number((versionOf.get() as { schema_version: number }).schema_version)
    if (version !== schema) {
      const checks = sourceChecks(db)
      statement = checks.length ? db.prepare(`select 1 from (select ?1 c union all select id from segments where task=?1) ids
        where ${checks.join(' or ')} limit 1`) : undefined
      schema = version
    }
    return statement?.get(String(task)) ? 1 : 0
  }
}

/** What this run was reading changed. A new attempt starts from the current version. */
export class SourcesChanged extends Error {}

export type Source = { id: string; version: string; name: string }
type Inputs = { tasks?: string[]; contexts?: string[] }
export function rememberSources(p: Pack, context: string, sources: Source[]) {
  for (const s of sources)
    p.run(
      'insert or ignore into source_context values(?,?,?,?)',
      context,
      s.id,
      s.version,
      s.name,
    )
}
/** Whether a Library reference still names what was read or shown. Memory references are checked where they are used. */
export const documentCurrent = (p: Pack, { id, version, name }: Source) =>
  !p.rows(`select 1 from (select ? doc,? version,? name) s where ${staleDocument}`, id, version, name).length
export const listedSource = (id: string, name: string): Source => ({ id: 'listed/' + id, version: '', name })
export function sourcesFor(
  p: Pack,
  { tasks = [], contexts = [] }: Inputs,
): Source[] {
  if (!tasks.length && !contexts.length) return []
  return p.rows(
    `select distinct doc id,version,name from source_context where context in (
    select value from json_each(?) union all select value from json_each(?) union all select id from segments where task in (select value from json_each(?)))`,
    JSON.stringify(contexts),
    JSON.stringify(tasks),
    JSON.stringify(tasks),
  ) as Source[]
}
export function reconcileSources(p: Pack) {
  if (p.rows('select 1 from source_context limit 1').length) p.knowledge.sync()
}
export function contextExpired(p: Pack, context: string) {
  return p.one('select context_expired(?) expired', context).expired === 1
}
// Report a record identifier, not a document path, note body, or member identity.
export function expiredSourceRecord(p: Pack, context: string) {
  const row = p.rows(
    `select 'source access record' kind,x.resource id ${staleExposure}
     where x.context=? and x.epoch<e.epoch
     union all select 'shared note record',s.doc from source_context s
     where s.context=? and (${staleDocument})
     union all select 'shared memory record',substr(s.doc,8) from source_context s
     where s.context=? and (${staleMemory}) limit 1`,
    context,
    context,
    context,
  )[0]
  if (!row) return 'a source record'
  // Resource keys can contain paths or private names. Include only opaque UUIDs.
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(row.id)
    ? `${row.kind} ${row.id}`
    : row.kind
}
// An already dispatched turn may finish with the snapshot it received. Only
// memory freshness is deferred; document and access-lineage invalidation still apply.
export function activeContextExpired(p: Pack, context: string) {
  return !!p.rows(
    `select 1 from source_context s where s.context=? and (${staleDocument})
     union all select 1 ${staleExposure} where x.context=? and x.epoch<e.epoch limit 1`,
    context,
    context,
  ).length
}
export function taskExpired(p: Pack, task: string) {
  return p.one('select expired_task(?) expired', task).expired === 1
}
// On a backend switch, reopen only direct citations of the last personal
// segment. Match the recorded revision and path before exposing any text.
export function currentCitations(p: Pack, context: string, thread: string) {
  return p.rows(
    `select distinct d.id,d.head version,d.name,v.hash,v.at,v.author,
       substr(v.body,1+coalesce(json_extract(k.value,'$.start'),0),600) text
     from segments s,json_each(s.manifest,'$.knowledge') k
     join knowledge_docs d on d.active=1 and d.id=json_extract(k.value,'$.id')
       and d.head=json_extract(k.value,'$.version') and d.name=json_extract(k.value,'$.name')
     join knowledge_versions v on v.id=d.head
     where s.id=? and s.thread=? limit 3`, context, thread,
  )
}
export function replacements(p: Pack, context: string, thread: string) {
  // Only re-open a shared document previously retrieved in this conversation. A teammate's
  // answer may depend on other files without granting a reason to inject those files here.
  return p.rows(
    `select distinct d.id,d.head version,d.name,v.hash,v.at,v.author,substr(v.body,1,600) text
    from expired_context x join knowledge_docs d on d.id=x.doc and d.active=1 join knowledge_versions v on v.id=d.head
    where x.context=? and exists(select 1 from segments s,json_each(s.manifest,'$.knowledge') k
      where s.thread=? and json_extract(k.value,'$.id')=d.id)
    order by d.name limit 3`,
    context,
    thread,
  )
}
export function installSourceContext(p: Pack) {
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS source_context(context TEXT NOT NULL,doc TEXT NOT NULL,version TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(context,doc,version,name));
    CREATE INDEX IF NOT EXISTS segments_by_task ON segments(task);
    CREATE VIEW IF NOT EXISTS expired_context AS SELECT s.* FROM source_context s LEFT JOIN knowledge_docs d ON d.id=s.doc AND d.active=1 AND d.head=s.version AND d.name=s.name WHERE d.id IS NULL;
    CREATE VIEW IF NOT EXISTS expired_source_tasks AS SELECT t.id task FROM tasks t JOIN expired_context x ON x.context=t.id UNION ALL SELECT s.task FROM segments s JOIN expired_context x ON x.context=s.id;
  `)
  // v12 recorded direct tool hits, but not the full set of inputs to a resumed segment.
  // Conservatively carry earlier dependencies along its thread and root when importing.
  const threads = new Map<string, Map<string, Source>>(),
    roots = new Map<string, Map<string, Source>>()
  const byKey = (m: Map<string, Map<string, Source>>, id: string) => {
    let refs = m.get(id)
    if (!refs) {
      refs = new Map()
      m.set(id, refs)
    }
    return refs
  }
  for (const s of p.rows(
    'select s.id,s.thread,t.root,s.manifest from segments s join tasks t on t.id=s.task order by s.rowid',
  )) {
    const thread = byKey(threads, s.thread),
      root = byKey(roots, s.root)
    const direct: Source[] = JSON.parse(s.manifest).knowledge ?? []
    for (const ref of [...root.values(), ...direct])
      thread.set(JSON.stringify([ref.id, ref.version, ref.name]), ref)
    for (const [key, ref] of thread) root.set(key, ref)
    rememberSources(p, s.id, [...thread.values()])
  }
  for (const t of p.rows('select id,root from tasks where parent is not null'))
    rememberSources(p, t.id, [...(roots.get(t.root)?.values() ?? [])])
  p.db.exec('pragma user_version=13')
}

// Older events predate explicit segment IDs. Their task is the narrowest recorded association.
export const citationSegments = `s.task=e.task and s.thread=e.thread and e.kind='text' and e.author=t.owner
  and (json_extract(e.body,'$.segment') is null or s.id=json_extract(e.body,'$.segment')) and json_array_length(s.manifest,'$.knowledge')>0`
export function citationDetails(p: Pack, event: string, thread: string) {
  p.knowledge.sync()
  return p.rows(
    `select distinct json_extract(k.value,'$.id') id,json_extract(k.value,'$.name') name,
    json_extract(k.value,'$.version') version,d.name currentName,
    case when d.id is null then 'unavailable' when d.head<>json_extract(k.value,'$.version') then 'updated'
      when d.name<>json_extract(k.value,'$.name') then 'renamed' else 'current' end status
    from events e join active_threads h on h.id=e.thread join tasks t on t.id=e.task join segments s on ${citationSegments}
    join json_each(s.manifest,'$.knowledge') k left join knowledge_docs d on d.id=json_extract(k.value,'$.id') and d.active=1
    where e.thread=? and e.id=? order by name`,
    thread,
    event,
  )
}
