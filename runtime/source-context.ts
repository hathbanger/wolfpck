// Pack-local provenance for generated context. Store references only, never note bodies.
import type { Pack } from './store.ts'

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
  return !!p.rows(
    'select 1 from expired_context where context=? limit 1',
    context,
  ).length
}
export function taskExpired(p: Pack, task: string) {
  return !!p.rows(
    'select 1 from expired_source_tasks where task=? limit 1',
    task,
  ).length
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
