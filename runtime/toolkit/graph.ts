import { workBrief } from '../work-handoffs.ts'
// A bounded view over the Pack's existing records. Opening the graph never
// starts an agent, crawls the homebase, or creates another search index.
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { indexPath } from '../ceremony-index.ts'
import { storedWorkspace } from '../pack-config.ts'
import type { Pack } from '../store.ts'
import type { ProjectGraph } from './repository-graph.ts'
import type { Row } from './contracts.ts'

export type GraphKind =
  | 'pack'
  | 'source'
  | 'file'
  | 'note'
  | 'memory'
  | 'agent'
  | 'module'
  | 'concept'
  | 'outcome'
export type GraphNode = {
  id: string
  label: string
  kind: GraphKind
  detail: string
  fileVersion?: {source: string; path: string; hash: string}
  chat?: { thread: string; event: string }
}
export type GraphEdge = { from: string; to: string; relation: string }
export type PackGraph = {
  nodes: GraphNode[]
  edges: GraphEdge[]
  indexing: { label: string; state: string; done: number; total: number }[]
  files: number
  memories: number
  graphIssues?: {label:string;issue:string}[]
  repositories?: {id:string;label:string; revision:string; current:boolean; files:number; embedded:number; semantic:number; imports:number; projects:ProjectGraph[]}[]
  audit?: { indexed: number; paths: number; edges: number }
}
export function knowledgeGraph(
  p: Pack,
  permitted: Row[],
  memoryAllowed: boolean,
  query: string,
  ownerSetup: boolean,
  viewer?: string,
): PackGraph {
  const nodes = new Map<string, GraphNode>(),
    edges = new Map<string, GraphEdge>()
  const node = (id: string, label: string, kind: GraphKind, detail: string) => {
    nodes.set(id, { id, label, kind, detail })
    return id
  }
  const link = (from: string, to: string, relation: string) => {
    if (from !== to && nodes.has(from) && nodes.has(to))
      edges.set(JSON.stringify([from, to, relation]), { from, to, relation })
  }
  const pack = node(
    'pack',
    p.one('select name from pack').name,
    'pack',
    'Shared knowledge in this Pack',
  )
  const sources = permitted.filter(
    (s) => !s.owner && ['disk', 'vault', 'artifact'].includes(s.kind),
  )
  const allowedIds = JSON.stringify(sources.map((s) => s.id))
  const indexing: PackGraph['indexing'] = p
    .rows(
      `select s.label, j.state, j.done, j.total from kit_jobs j join kit_sources s on s.id=j.source
     where j.state in ('queued','running') and s.id in (select value from json_each(?)) order by j.created`,
      allowedIds,
    )
    .map(({ label, state, done, total }) => ({ label, state, done, total }))
  const term = '%' + query.replace(/[\\%_]/g, '\\$&') + '%'
  const homebase = storedWorkspace(p).homebase
  const indexedIds = JSON.stringify(
    sources
      .filter(
        (s) =>
          s.kind !== 'vault' &&
          ['ready', 'degraded', 'indexing'].includes(s.state),
      )
      .map((s) => s.id),
  )
  // Counts cover every authorized source even when the neighborhood is capped.
  const files =
    p.one(
      'select count(*) n from kit_files where source in (select value from json_each(?))',
      indexedIds,
    ).n +
    (sources.some((s) => s.kind === 'vault')
      ? p.one('select count(*) n from knowledge_docs where active=1').n
      : 0)
  const matching = new Set(
    query
      ? p
          .rows(
            "select distinct source from kit_files where source in (select value from json_each(?)) and path like ? escape '\\'",
            indexedIds,
            term,
          )
          .map((row) => row.source)
      : [],
  )
  const relevant = (s: Row) =>
    matching.has(s.id) ||
    Boolean(query && s.label.toLowerCase().includes(query.toLowerCase()))
  let memories = 0
  let auditCounts: PackGraph['audit']
  const sourceKey = (id: string) => 'source/' + id
  const fileKey = (id: string, path: string) => 'file/' + id + '/' + path
  const visibleSources = [...sources]
    .sort(
      (a, b) =>
        Number(b.location === homebase) - Number(a.location === homebase) ||
        Number(b.kind === 'vault') - Number(a.kind === 'vault') ||
        Number(relevant(b)) - Number(relevant(a)) ||
        a.label.localeCompare(b.label),
    )
    .slice(0, 24)
  const perSource = Math.min(
    query ? 12 : 5,
    Math.max(1, Math.floor(36 / Math.max(1, visibleSources.length))),
  )
  for (const s of visibleSources) {
    const key = node(
      sourceKey(s.id),
      s.label,
      'source',
      s.kind === 'disk'
        ? 'Repository or document · ' + s.state
        : s.kind === 'vault'
          ? 'Shared Markdown notes'
          : 'Approved Pack artifact',
    )
    link(pack, key, 'includes')
    if (s.kind === 'vault') {
      const notes = p.rows(
        "select d.id,d.name,v.at from knowledge_docs d join knowledge_versions v on v.id=d.head where d.active=1 and d.name like ? escape '\\' order by v.at desc,d.id limit 10",
        term,
      )
      for (const d of notes)
        link(
          key,
          node('note/' + d.id, d.name, 'note', 'Shared note · ' + d.name),
          'contains',
        )
      const ids = JSON.stringify(notes.map((d) => d.id))
      const links = p.rows(
        `select a.id a,a.name fromName,b.id b,b.name toName from knowledge_links l
        join knowledge_docs a on a.id=l.doc and a.active=1 join knowledge_docs b on b.name=l.target and b.active=1
        where a.id in (select value from json_each(?)) or b.id in (select value from json_each(?)) order by a.name,b.name limit 14`,
        ids,
        ids,
      )
      for (const e of links) {
        for (const [id, name] of [
          [e.a, e.fromName],
          [e.b, e.toName],
        ])
          link(
            key,
            node('note/' + id, name, 'note', 'Shared note · ' + name),
            'contains',
          )
        link('note/' + e.a, 'note/' + e.b, 'links to')
      }
      if (viewer) {
        const cited = p.rows(
          `select distinct d.id,a.name from tasks t join active_agents a on a.id=t.owner
          join segments s on s.task=t.id join json_each(s.manifest,'$.knowledge') k
          join knowledge_docs d on d.id=json_extract(k.value,'$.id') and d.active=1 and d.head=json_extract(k.value,'$.version')
          where t.owner=? and d.id in(select value from json_each(?)) limit 10`,
          viewer,
          ids,
        )
        for (const d of cited)
          link(
            node('agent/' + viewer, d.name, 'agent', 'Pack member'),
            'note/' + d.id,
            'cited',
          )
      }
    } else if (['ready', 'degraded', 'indexing'].includes(s.state)) {
      for (const f of p.rows(
        "select path from kit_files where source=? and path like ? escape '\\' order by path limit ?",
        s.id,
        term,
        perSource,
      ))
        link(
          key,
          node(fileKey(s.id, f.path), basename(f.path), 'file', f.path),
          'contains',
        )
    }
  }
  const repositories: NonNullable<PackGraph['repositories']> = []
  for (const s of sources.filter(s=>s.kind==='disk')) {
    const snapshot=p.rows('select * from kit_graph_snapshot where source=?',s.id)[0]
    if (!snapshot) continue
    const current=snapshot.revision===s.revision && ['ready','degraded'].includes(s.state)
    const counts=p.one("select count(*) filter(where origin='semantic') semantic,count(*) filter(where origin in ('source','inferred import')) imports from kit_graph_edges where source=?",s.id)
    repositories.push({id:s.id,label:s.label,revision:snapshot.revision,current,files:snapshot.files,embedded:snapshot.embedded,semantic:counts.semantic,imports:counts.imports,projects:JSON.parse(snapshot.projects)})
    if(!current || !visibleSources.some(v=>v.id===s.id)) continue
    for(const kind of ['semantic','source','inferred import','project:EXTRACTED','project:INFERRED','project:AMBIGUOUS']) {
      const rows=p.rows("select a,b,relation,detail from kit_graph_edges where source=? and origin=? and a!=b and (a like ? escape '\\' or b like ? escape '\\') order by rowid limit 4",s.id,kind,term,term)
      for(const r of rows) {
        const file=(path:string)=>node(fileKey(s.id,path),basename(path),'file',path)
        const a=file(r.a), b=file(r.b)
        link(sourceKey(s.id),a,'contains')
        link(a,b,r.relation+' · '+(kind==='semantic' ? 'inferred · '+r.detail : kind.replace('project:','project graph · ')))
      }
    }
  }
  const home = sources.find((s) => s.kind === 'disk' && s.location === homebase)
  if (home || (ownerSetup && homebase && !p.rows('select 1 from kit_homebase_index where path=? and excluded=1',homebase).length)) {
    const audit = p.rows(
      "select revision,state,phase,json_extract(report,'$.coverage.edges') reportEdges from team_audit where homebase=?",
      homebase,
    )[0]
    if (audit) {
      const hub = home
        ? sourceKey(home.id)
        : node('homebase', basename(homebase!), 'source', 'Pack builder index')
      if (!home) link(pack, hub, 'includes')
      // The writer commits each batch. A reader during initial creation or a
      // writer lock picks up the next committed checkpoint on the next refresh.
      let db: DatabaseSync | undefined
      try {
        const path = indexPath(p, audit.revision)
        if (existsSync(path)) {
          db = new DatabaseSync(path, { readOnly: true })
          const cp = db
            .prepare('select position,stats from checkpoint limit 1')
            .get()
          if (cp) {
            const stats = JSON.parse(String(cp.stats))
            auditCounts = {
              indexed: Number(stats.indexed),
              paths: Number(stats.paths),
              edges: Number(audit.reportEdges ?? stats.edges),
            }
          }
          if (cp && ['queued', 'running'].includes(audit.state)) {
            indexing.push({
              label: 'Homebase audit',
              state: 'indexing',
              done: Number(cp.position),
              total: JSON.parse(String(cp.stats)).paths,
            })
          }
          // A text-only repository can grow without a single import edge.
          // Surface newly committed documents as the audit advances as well.
          if (!home || !p.rows('select 1 from kit_graph_snapshot where source=?',home.id).length) {
          for (const record of db
            .prepare(
              "select path from paths where content is not null and path like ? escape '\\' order by rowid desc limit 5",
            )
            .all(term)) {
            const path = String(record.path)
            const file = node(
              fileKey(home?.id ?? 'homebase', path),
              basename(path),
              'file',
              path,
            )
            link(hub, file, 'indexed in audit')
          }
          const records = db
            .prepare(
              "select source,target,relation,origin from edges where relation='imports' and (source like ? escape '\\' or target like ? escape '\\') order by rowid limit 12",
            )
            .all(term, term)
          for (const r of records) {
            const from = String(r.source),
              to = String(r.target)
            const src = node(
              fileKey(home?.id ?? 'homebase', from),
              basename(from),
              'file',
              from,
            )
            const target =
              nodes.get(fileKey(home?.id ?? 'homebase', to))?.id ??
              node(
                fileKey(home?.id ?? 'homebase', to),
                basename(to),
                'module',
                to + ' · Pack builder snapshot',
              )
            link(hub, src, 'indexed in audit')
            link(
              src,
              target,
              r.origin === 'source' ? 'imports' : 'inferred import',
            )
          }
          const concepts = db
            .prepare(
              "select source,target,relation,path,origin from edges where origin like 'graph:%' and (source like ? escape '\\' or target like ? escape '\\') order by rowid limit 6",
            )
            .all(term, term)
          for (const r of concepts) {
            const path = String(r.path),
              name = String(r.source),
              target = String(r.target)
            const file = node(
              fileKey(home?.id ?? 'homebase', path),
              basename(path),
              'file',
              path,
            )
            const a = node(
              'concept/' + name,
              name,
              'concept',
              'Project graph · ' + name,
            )
            const b = node(
              'concept/' + target,
              target,
              'concept',
              'Project graph · ' + target,
            )
            link(hub, file, 'indexed in audit')
            link(file, a, 'appears in graph')
            link(a, b, String(r.relation) + ' · ' + String(r.origin).slice(6))
          }
          }
        }
      } catch (e) {
        if (!String(e).match(/locked|busy|no such table|unable to open/i))
          throw e
      } finally {
        db?.close()
      }
      if (
        ['queued', 'running'].includes(audit.state) &&
        !indexing.some((j) => j.label === 'Homebase audit')
      )
        indexing.push({
          label: 'Homebase audit',
          state: audit.phase,
          done: 0,
          total: 0,
        })
    }
  }
  if (memoryAllowed) {
    const active =
      "from kit_memory m join kit_versions v on v.memory=m.id and v.version=m.head where m.visibility='shared' and v.state='active' and not exists(select 1 from kit_denials where member=? and resource='memory/'||m.id)"
    memories = p.one('select count(*) n ' + active,viewer ?? '').n
    for (const m of p.rows(
      'select m.id,m.author,v.title,v.kind,v.version ' +
        active +
        " and v.title like ? escape '\\' order by v.at desc,m.id limit 10",
      viewer ?? '',term,
    )) {
      const saved = node(
        'memory/' + m.id,
        m.title,
        'memory',
        m.kind + ' · shared · version ' + m.version,
      )
      link(pack, saved, 'remembers')
      const author = p.rows(
        'select name from active_agents where id=?',
        m.author,
      )[0]
      if (author)
        link(
          node(
            'agent/' + m.author,
            author.name,
            'agent',
            'Pack member credited on shared memory',
          ),
          saved,
          'authored',
        )
    }
  }
  if (viewer) {
    // Only the lead's own view links to personal chat. Other members can
    // discover the explicitly published memory and its shared evidence.
    const published = `select m.id,v.title,v.body,v.kind,v.version,a.run,a.member
      from kit_versions v join kit_memory m on m.id=v.memory and m.head=v.version
      join kit_activity a on a.id=v.origin and a.actor='agent'
      where v.state='active' and m.visibility='shared' and not exists(
        select 1 from kit_denials where member=? and resource='memory/'||m.id)`
    const outcomes = p.rows(
      `with published as (${published})
      select t.id,t.owner,t.thread,e.id event,lead.name,json_extract(e.body,'$.segment') segment,
        (select w.question from work_handoffs w join tasks c on c.id=w.child
         where c.parent=t.id order by w.rowid limit 1) question
      from work_outcomes o join tasks t on t.id=o.task join events e on e.id=o.event
      join active_threads h on h.id=t.thread join active_agents lead on lead.id=t.owner
      where not exists(select 1 from expired_source_tasks where task=t.id)
      and not exists(select 1 from hidden_messages where event=e.id or event in
        (select w.request from work_handoffs w join tasks c on c.id=w.child where c.parent=t.id))
      and ((t.owner=? and exists(select 1 from tasks c join work_handoffs w on c.id=w.child
        where c.parent=t.id and w.question like ? escape '\\'))
        or (? and exists(select 1 from published v where v.run=json_extract(e.body,'$.segment')
          and v.member=t.owner and (v.title like ? escape '\\' or v.body like ? escape '\\'))))
      order by e.at desc,e.rowid desc limit 6`,
      viewer,
      viewer,
      term,
      Number(memoryAllowed),
      term,
      term,
    )
    for (const result of outcomes) {
      const destinations: string[] = []
      if (result.owner === viewer) {
        const id = node(
          'outcome/' + result.id,
          result.question.slice(0, 96),
          'outcome',
          result.name +
            ' resumed the original task. Open the reply for the result.',
        )
        nodes.get(id)!.chat = { thread: result.thread, event: result.event }
        link(
          node('agent/' + viewer, result.name, 'agent', 'Pack member'),
          id,
          'completed',
        )
        destinations.push(id)
      }
      if (memoryAllowed) {
        const decisions = p.rows(
          `select * from (${published}) where run=? and member=? limit 4`,
          viewer,
          result.segment,
          result.owner,
        )
        for (const d of decisions) {
          const key = node(
            'memory/' + d.id,
            d.title,
            'memory',
            d.kind + ' · shared · version ' + d.version,
          )
          link(pack, key, 'remembers')
          if (result.owner === viewer)
            link(destinations[0], key, 'saved decision')
          destinations.push(key)
        }
      }
      if (!destinations.length) continue
      for (const branch of p.rows(
        `select c.id,c.owner,a.name from work_handoffs w join tasks c on c.id=w.child
        join events leadReply on leadReply.id=?
        join active_threads pair on pair.id=c.thread join active_agents a on a.id=c.owner
        where c.parent=? and (w.answer=json_extract(leadReply.body,'$.source') or w.answer in(select value from json_each(leadReply.body,'$.sources')))
        and not exists(select 1 from expired_source_tasks where task=c.id)
        and not exists(select 1 from kit_disabled where tool='team.consult')
        and not exists(select 1 from kit_denials where resource='team.consult' and member in (?,?,c.owner))
        order by w.rowid limit 3`,
        result.event,
        result.id,
        viewer,
        result.owner,
      )) {
        const specialist = node(
          'agent/' + branch.owner,
          branch.name,
          'agent',
          'Pack member',
        )
        for (const dest of destinations)
          link(specialist, dest, 'contributed to')
        for (const item of workBrief(p, branch.id, viewer, true)?.evidence ??
          []) {
          const kind = item.id.split('/')[0] as 'memory' | 'note' | 'file'
          if (kind === 'memory' && !memoryAllowed) continue
          const ref = nodes.has(item.id)
            ? item.id
            : node(
                item.id,
                item.title,
                kind,
                'Reviewed during handoff · ' + item.revision,
              )
          if (kind === 'file') {
            nodes.get(ref)!.fileVersion = {source:item.id.split('/')[1], path:item.title, hash:item.revision}
          }
          for (const dest of destinations)
            link(dest, ref, 'reviewed during handoff')
        }
      }
    }
  }
  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    indexing,
    files,
    memories,
    audit: auditCounts,
    repositories,
    graphIssues: p.rows('select s.label,e.issue from kit_graph_failures e join kit_sources s on s.id=e.source where s.id in(select value from json_each(?))',allowedIds).map(r=>({label:r.label,issue:r.issue})),
  }
}
