import { basename } from 'node:path'
import { createHash } from 'node:crypto'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'
import { z } from 'zod'
import { storedWorkspace } from './pack-config.ts'
import { scrub, type Row } from './toolkit/contracts.ts'
import type { Pack } from './store.ts'
import { indexedPathAllowed, nestedSourceMounts, sharedDeniedSourcePaths } from './toolkit/sources.ts'

export type GuideRef = { source: string; path: string; hash: string }
export type GuideEntry = {
  key: string
  title: string
  text: string
  group: 'Overview' | 'Reading list' | 'Code map' | 'Team memory'
  refs: GuideRef[]
  by?: string
  version?: number
  at?: number
}
type Repository = {
  entries: GuideEntry[]
  files: number
  imports: number | null
  resources: string[]
}
const cache = new WeakMap<
  Pack,
  { signature: string; source: string; revision: string; scope: string; repo: Repository }
>()
export type GuideItem = GuideEntry & { stamp: string }
const currentStates = ['ready', 'degraded']

function plain(n: Nodes): string {
  if (n.type === 'text' || n.type === 'inlineCode') return n.value
  if ('children' in n) return n.children.map(plain).join('')
  return ''
}
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })
function shortIntro(text: string) {
  const excerpt = [...sentences.segment(scrub(text))]
    .slice(0, 2)
    .map((s) => s.segment)
    .join('')
    .trim()
  return excerpt.length <= 320
    ? excerpt
    : excerpt.slice(0, 319).replace(/\s+\S*$/, '') + '…'
}
export function documentOutline(body: string) {
  const nodes = fromMarkdown(body.slice(0, 5000)).children
  const heading = nodes.find((n) => n.type === 'heading')
  const sectionTitles = nodes
    .filter((n) => n.type === 'heading' && n !== heading)
    .map(plain)
    .slice(0, 4)
  const intro = nodes
    .filter((n) => n.type === 'paragraph')
    .map(plain)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .find((s) => s.length >= 24 && !/^https?:\/\//i.test(s))
  return {
    title: heading && scrub(plain(heading)).slice(0, 120),
    sections: sectionTitles.map(scrub),
    text: shortIntro(intro || sectionTitles.join(' · ')),
  }
}
function buildRepository(
  p: Pack,
  source: Row,
  graphCurrent: boolean,
  denied: string[],
): Repository {
  const entries: GuideEntry[] = []
  const ref = (file: Row): GuideRef => ({
    source: source.id,
    path: file.path,
    hash: file.hash,
  })
  const excluded = JSON.stringify(denied)
  const permitted = (column:string) => `not exists(select 1 from json_each(?) x where ${column}=x.value or substr(${column},1,length(x.value)+1)=x.value||'/')`
  const paths = p.rows(`select path from kit_files f where source=? and ${permitted('f.path')}`,source.id,excluded)
  const files = paths.length
  const resources = [source.id,...nestedSourceMounts(p,source)
    .filter(mount=>paths.some(file=>!indexedPathAllowed(file.path,[mount.path])))
    .map(mount=>mount.id)]
  const readme = p.rows(
    `select path,hash,substr(body,1,5000) body from kit_files f where source=? and path in ('README.md','Readme.md','readme.md','README') and ${permitted('f.path')} order by path limit 1`,
    source.id,
    excluded,
  )[0]
  if (readme) {
    const outline = documentOutline(readme.body)
    if (outline.text)
      entries.push({
        key: 'overview',
        group: 'Overview',
        title: outline.title || source.label,
        text: outline.text,
        refs: [ref(readme)],
      })
  }
  const manifest = p.rows(
    `select path,hash,body from kit_files f where source=? and path='package.json' and ${permitted('f.path')}`,
    source.id,
    excluded,
  )[0]
  if (manifest) {
    let pkg
    try {
      pkg = JSON.parse(manifest.body)
    } catch {}
    if (pkg) {
      if (
        !entries.length &&
        typeof pkg.description === 'string' &&
        pkg.description.trim()
      )
        entries.push({
          key: 'overview',
          group: 'Overview',
          title: scrub(String(pkg.name || source.label)),
          text: shortIntro(pkg.description),
          refs: [ref(manifest)],
        })
      const scripts = [
        'dev',
        'start',
        'build',
        'check',
        'typecheck',
        'lint',
        'test',
      ].filter((k) => typeof pkg.scripts?.[k] === 'string')
      if (scripts.length) {
        const manager = /^(npm|pnpm|yarn|bun)@/.exec(
          String(pkg.packageManager),
        )?.[1]
        entries.push({
          key: 'development',
          group: 'Overview',
          title: 'Development commands',
          text: manager
            ? scripts.map((k) => manager + ' run ' + k).join('\n')
            : 'Scripts in the root package.json: ' + scripts.join(', ') + '.',
          refs: [ref(manifest)],
        })
      }
    }
  }
  const areas = p.rows(
    `with paths as (
    select path,hash,case when instr(path,'/')=0 then '.' else substr(path,1,instr(path,'/')-1) end area
    from kit_files f where source=? and ${permitted('f.path')}), ranked as (
    select *,count(*) over(partition by area) n,row_number() over(partition by area order by
      case when lower(path) like '%readme.md' then 0 when lower(path) like '%package.json' then 1 else 2 end,
      length(path),path) pos from paths)
    select path,hash,area,n from ranked where pos=1 order by n desc,area limit 5`,
    source.id,
    excluded,
  )
  if (areas.length)
    entries.push({
      key: 'layout',
      group: 'Overview',
      title: 'Workspace layout',
      text: areas
        .map(
          (a) =>
            (a.area === '.' ? 'Repository root' : a.area + '/') +
            ' · ' +
            a.n.toLocaleString() +
            ' indexed ' +
            (a.n === 1 ? 'file' : 'files'),
        )
        .join('\n'),
      refs: areas.map(ref),
    })
  // Pick entry points for different jobs before filling the remaining reading list.
  const candidates = p
    .rows(
      `select path,hash from kit_files f where source=? and ${permitted('f.path')} and lower(path) like '%.md'
    and (lower(path) like 'docs/%' or instr(path,'/')=0) order by length(path),path`,
      source.id,
      excluded,
    )
    .filter((f) => f.path !== readme?.path)
  const topics = [
    /architecture|design.overview/i,
    /runbook.*readme|operations|troubleshoot/i,
    /contributing|development|getting.started/i,
    /testing|test.guide/i,
    /deploy|release/i,
  ]
  const ranked = new Set<Row>()
  for (const topic of topics) {
    const f = candidates.find((f) => topic.test(f.path))
    if (f) ranked.add(f)
  }
  for (const f of candidates) {
    if (ranked.size >= 6) break
    ranked.add(f)
  }
  for (const f of ranked) {
    const row = p.one(
      'select substr(body,1,5000) body from kit_files where source=? and path=?',
      source.id,
      f.path,
    )
    const outline = documentOutline(row.body)
    entries.push({
      key: 'doc/' + f.path,
      group: 'Reading list',
      title: outline.title || basename(f.path, '.md'),
      text: outline.text || f.path,
      refs: [ref(f)],
    })
  }
  let imports: number | null = null
  if (graphCurrent) {
    imports = p.one(
      `select count(*) n from kit_graph_edges where source=? and origin='source' and relation='imports' and ${permitted('a')} and ${permitted('b')}`,
      source.id,excluded,excluded,
    ).n
    const hubs = p.rows(
      `select e.b path,count(distinct e.a) consumers,min(e.a) example from kit_graph_edges e
      where e.source=? and e.origin='source' and e.relation='imports' and e.a!=e.b and ${permitted('e.a')} and ${permitted('e.b')} group by e.b
      order by consumers desc,e.b limit 4`,
      source.id,excluded,excluded,
    )
    for (const h of hubs) {
      const refs = [h.path, h.example].flatMap((path) =>
        p
          .rows(
            'select path,hash from kit_files where source=? and path=?',
            source.id,
            path,
          )
          .map(ref),
      )
      if (refs.length !== 2) continue
      entries.push({
        key: 'module/' + h.path,
        group: 'Code map',
        title: h.path,
        text:
          h.consumers +
          ' indexed ' +
          (h.consumers === 1 ? 'file imports' : 'files import') +
          ' this module, including ' +
          h.example +
          '.',
        refs,
      })
    }
  }
  return { entries, files, imports, resources }
}

// The guide is a shared projection. Personal sources and per-agent exceptions never become Pack-wide entries.
export function packGuide(p: Pack) {
  const home = storedWorkspace(p).homebase
  const restricted = new Set(
    p
      .rows(
        `select tool resource from kit_disabled union select d.resource from kit_denials d
    join active_agents a on a.id=d.member`,
      )
      .map((r) => r.resource),
  )
  const mount = p.rows(
    'select excluded,issue from kit_homebase_index where path=?',
    home || '',
  )[0]
  const source = p.rows(
    "select id,label,kind,location,state,revision,indexed,issue from kit_sources where kind='disk' and location=? and owner is null",
    home || '',
  )[0]
  const hidden =
    !!source &&
    [source.id, 'knowledge.search', 'source.read'].some((r) =>
      restricted.has(r),
    )
  let state: string = !home
    ? 'unconfigured'
    : mount?.excluded
      ? 'excluded'
      : hidden
        ? 'restricted'
        : source?.state || (mount?.issue ? 'failed' : 'queued')
  const usable =
    source &&
    !hidden &&
    !mount?.excluded &&
    source.indexed &&
    currentStates.includes(state)
  const denied = source ? sharedDeniedSourcePaths(p,source) : []
  const scope = JSON.stringify([denied,source ? nestedSourceMounts(p,source) : []])
  let repo: Repository = { entries: [], files: 0, imports: null, resources: [] }
  if (usable) {
    const graph = p.rows(
      `select g.signature,g.revision from kit_graph_snapshot g where g.source=?
      and not exists(select 1 from kit_graph_failures where source=g.source)`,
      source.id,
    )[0]
    const current =
      !!graph &&
      graph.revision === source.revision &&
      currentStates.includes(state)
    const signature = JSON.stringify([
      source.id,
      source.label,
      state,
      source.indexed,
      source.revision,
      current && graph.signature,
      scope,
    ])
    const hit = cache.get(p)
    if (hit?.signature === signature) repo = hit.repo
    else {
      repo = buildRepository(p, source, current, denied)
      cache.set(p, {
        signature,
        source: source.id,
        revision: source.revision,
        scope,
        repo,
      })
    }
  }
  const previous = cache.get(p)
  if (
    !usable &&
    source &&
    !hidden &&
    !mount?.excluded &&
    ['indexing', 'queued'].includes(state) &&
    previous?.source === source.id &&
    previous?.revision === source.revision &&
    previous?.scope === scope
  )
    repo = previous!.repo
  if (state === 'degraded' && usable) state = 'indexed'
  const memorySources = p
    .rows("select id from kit_sources where kind='memory'")
    .map((s) => String(s.id))
  const memories: GuideEntry[] =
    restricted.has('memory.search') ||
    memorySources.some((s) => restricted.has(s))
      ? []
      : p
          .rows(
            `select m.id,m.head,v.title,v.body,v.at,a.name from kit_memory m join kit_versions v on v.memory=m.id and v.version=m.head
      left join agents a on a.id=m.author where m.visibility='shared' and v.state='active' and not exists
      (select 1 from kit_denials d join active_agents member on member.id=d.member where d.resource='memory/'||m.id)
      order by v.at desc,m.id limit 24`,
          )
          .map((m) => ({
            key: 'memory/' + m.id,
            title: scrub(m.title),
            text: scrub(m.body).slice(0, 6000),
            group: 'Team memory',
            refs: [],
            by: m.name || 'Pack member',
            version: m.head,
            at: m.at,
          }))
  return {
    home: home && !hidden ? basename(home) : null,
    state,
    indexed: usable ? (source.indexed as number) : null,
    files: repo.files,
    imports: repo.imports,
    resources: repo.resources,
    entries: [...repo.entries, ...memories].map((entry) => ({
      ...entry,
      stamp: createHash('sha256')
        .update(
          JSON.stringify([
            entry.key,
            entry.title,
            entry.text,
            entry.refs,
            entry.version,
          ]),
        )
        .digest('hex'),
    })),
  }
}

export function guideSource(p: Pack, input: unknown) {
  const { source, path, hash, line } = z
    .object({
      source: z.string().max(100),
      path: z.string().max(1024),
      hash: z.string().max(80),
      line: z.number().int().positive().max(1000000).default(1),
    })
    .parse(input)
  const allowed = packGuide(p).entries.some((e) =>
    e.refs.some(
      (r) => r.source === source && r.path === path && r.hash === hash,
    ),
  )
  const row =
    allowed &&
    p.rows(
      'select body from kit_files where source=? and path=? and hash=?',
      source,
      path,
      hash,
    )[0]
  if (!row)
    throw Error(
      'This indexed source changed or is no longer shared. Reopen it from the guide.',
    )
  const lines = row.body.split('\n')
  return {
    text: scrub(lines.slice(line - 1, line + 29).join('\n')).slice(0, 12000),
    line,
    total: lines.length,
    next: line + 30 <= lines.length ? line + 30 : null,
  }
}
