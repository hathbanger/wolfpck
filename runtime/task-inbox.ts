import { leadWording } from './lead-brief.ts'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'
import { scrub, type Row } from './toolkit/contracts.ts'

export const taskInboxSchema = `
  create table if not exists task_inbox_observations(
    watch text primary key references github_watches(id),
    event integer not null references watch_events(id),
    head_event integer references watch_events(id),
    generation integer not null,
    homebase text,
    head text not null,
    previous_head text,
    files text not null,
    resources text not null
  );
  create table if not exists task_inbox_deliveries(
    task text not null references tasks(id),
    event integer not null references watch_events(id),
    at integer not null,
    outcome text not null check(outcome in ('context','superseded')),
    primary key(task,event)
  );
  create table if not exists task_inbox_head_changes(
    watch text not null references github_watches(id),
    event integer not null references watch_events(id),
    generation integer not null,
    previous_head text not null,
    primary key(watch,event)
  );
`

type Observation = {
  kind: string
  head: string
  openThreads?: {path: string}[]
}
type Target = {url: string; head: string; receipt?: string | null}
export type TaskUpdate = {
  watch: string
  event: number
  headEvent: number | null
  task: string
  member: string
  thread: string
  url: string
  title: string
  head: string
  previousHead: string | null
  detail: string
  reason: string
  at: number
  priority: boolean
  deliveredAt: number | null
  outcome: 'context' | 'superseded' | null
}

// Called inside the transaction accepting the observation. A quiet check creates
// no inbox item, and subsequent checks on the same head keep its revision change.
export function observeTaskInbox(p: Pack, watch: Row, event: number, homebase: string, run: string, current: Observation, previous: Observation) {
  if (current.kind !== 'pull_request' || !/^[a-f0-9]{40}$/i.test(current.head)) return
  const changed = /^[a-f0-9]{40}$/i.test(previous.head) && previous.head !== current.head
  const files = [...new Set([...(current.openThreads ?? []), ...(previous.openThreads ?? [])].map(thread => thread.path))].slice(0,100)
  const resources = new Set<string>(JSON.parse(watch.resources))
  for (const row of p.rows('select distinct resource from kit_exposure where context=?',run)) resources.add(row.resource)
  p.run(`
    insert into task_inbox_observations values(?,?,?,?,?,?,?,?,?)
    on conflict(watch) do update set event=excluded.event,generation=excluded.generation,homebase=excluded.homebase,
      head_event=case when excluded.head_event is not null then excluded.head_event
        when excluded.head=task_inbox_observations.head and excluded.generation=task_inbox_observations.generation
          and excluded.homebase is task_inbox_observations.homebase then task_inbox_observations.head_event end,
      previous_head=case when excluded.head_event is not null then excluded.previous_head
        when excluded.head=task_inbox_observations.head and excluded.generation=task_inbox_observations.generation
          and excluded.homebase is task_inbox_observations.homebase then task_inbox_observations.previous_head end,
      head=excluded.head,files=excluded.files,resources=excluded.resources
  `, watch.id, event, changed ? event : null, watch.generation, homebase,
  current.head, changed ? previous.head : null, JSON.stringify(files), JSON.stringify([...resources]))
  if (changed) p.run('insert into task_inbox_head_changes values(?,?,?,?)',watch.id,event,watch.generation,previous.head)
}

function observations(p: Pack, url?: string) {
  const scope = storedWorkspace(p).homebase
  return p.rows(`
    select w.id watch,w.generation,w.member watchedBy,w.url,w.repository,w.number,w.resources currentResources,o.homebase,
      json_extract(w.snapshot,'$.title') title,o.event,o.head_event headEvent,o.head,o.previous_head previousHead,
      o.files,o.resources,e.detail,e.at
    from task_inbox_observations o join github_watches w on w.id=o.watch and w.generation=o.generation
    join watch_events e on e.id=o.event
    join active_agents a on a.id=w.member
    where o.homebase is ? and w.status in ('watching','finished')
      and json_extract(w.snapshot,'$.head')=o.head
      and (? is null or lower(w.url)=lower(?))
    order by e.id desc
  `, scope, url ?? null, url ?? null)
}

function updateResources(row: Row) {
  return new Set<string>(['github.issues','github.watch',...JSON.parse(row.resources),...JSON.parse(row.currentResources)])
}

function canReceive(p: Pack, members: readonly string[], resources: Set<string>) {
  const mounts = [...resources].filter(resource => !['github.issues', 'github.watch'].includes(resource))
  return !p.rows(`
    select 1 from kit_disabled where tool in ('github.issues','github.watch')
    union all select 1 from kit_denials where member in (select value from json_each(?))
      and (resource in ('github.issues','github.watch') or resource in (select value from json_each(?)))
    union all select 1 from json_each(?) where value not in (select id from kit_sources where owner is null)
  `, JSON.stringify([...new Set(members)]), JSON.stringify(mounts), JSON.stringify(mounts)).length
}

function references(text: string) {
  return Array.from(text.matchAll(/(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/|\b([\w.-]+\/[\w.-]+)#|(?:^|[\s(])#)([1-9]\d*)\b/gi),
    ([, urlRepo, namedRepo, number]) => ({ number: Number(number), repository: (urlRepo || namedRepo)?.toLowerCase() }))
}

function matchesReference(refs: ReturnType<typeof references>, number: number, repository: string) {
  return refs.some(ref => ref.number === number && (!ref.repository || ref.repository === repository))
}

function pathsNamed(text: string) {
  return new Set(text.match(/[\w.-]+(?:\/[\w.-]+)+/g))
}

type Route = { order: number; row: Row; url: string; repository: string; files: string[] }

// Most tasks concern one or two of the watched pull requests, so look those up instead of testing every one.
function routeRows(rows: Row[]) {
  const all: Route[] = rows.map((row, order) => ({
    order,
    row,
    url: row.url.toLowerCase(),
    repository: row.repository.toLowerCase(),
    files: JSON.parse(row.files),
  }))
  const byFile = new Map<string, Route[]>()
  for (const route of all) for (const file of route.files) {
    const routes = byFile.get(file)
    if (routes) routes.push(route)
    else byFile.set(file, [route])
  }
  return {
    byUrl: Map.groupBy(all, route => route.url),
    byNumber: Map.groupBy(all, route => Number(route.row.number)),
    byRepository: Map.groupBy(all, route => route.repository),
    byFile,
  }
}

// Read what every task targets and has already received in two queries, not two per task.
function routeFacts(p: Pack, tasks: string[]) {
  const ids = JSON.stringify(tasks)
  const targets = Map.groupBy(p.rows(`
    with ids as materialized (select value id from json_each(?))
    select c.child task,c.url,c.head from ids join consultation_pr_reviews c on c.child=ids.id
    union all select r.task,w.url,r.head from ids join issue_batch_reviews r on r.task=ids.id join github_watches w on w.id=r.watch
    union all select t.task,t.url,t.head from ids join consultation_pr_targets t on t.task=ids.id
    union all select j.task,w.url,json_extract(w.snapshot,'$.head') from ids join watch_care_jobs j on j.task=ids.id join github_watches w on w.id=j.watch
  `, ids), row => row.task as string)
  const delivered = Map.groupBy(p.rows(`select d.task,d.event,d.at,d.outcome from task_inbox_deliveries d
    where d.task in (select value from json_each(?))`, ids), row => row.task as string)
  return { targets, delivered }
}

function route(p: Pack, task: Row, rows: ReturnType<typeof routeRows>, facts = routeFacts(p,[task.id])) {
  const targets = (facts.targets.get(task.id) ?? []) as unknown as Target[]
  const parent = task.parent ? p.rows('select input from tasks where id=?', task.parent)[0]?.input ?? '' : ''
  const ownership = p.rows('select ownership from teammate_profiles where member=?', task.owner)[0]?.ownership ?? ''
  const ownedRepositories = new Set(String(ownership).toLowerCase().match(/[\w.-]+\/[\w.-]+/g))
  const delivered = new Map((facts.delivered.get(task.id) ?? []).map(row => [row.event,row]))

  const assignment = task.input + '\n' + leadWording(p, task.id)
  const ownRefs = references(assignment)
  const canInherit = !ownRefs.length && !targets.length
  const parentRefs = canInherit ? references(parent) : []
  const ownPaths = canInherit ? pathsNamed(assignment) : new Set<string>()
  const canMatchOwner = canInherit && !parentRefs.length && /\b(?:PR|pull requests?|review|CI|checks?)\b/i.test(assignment)
  const ownedPaths = canMatchOwner ? pathsNamed(ownership) : new Set<string>()

  const candidates = new Set<Route>()
  const consider = (routes?: Route[]) => routes?.forEach(candidate => candidates.add(candidate))
  for (const target of targets) consider(rows.byUrl.get(target.url.toLowerCase()))
  for (const ref of [...ownRefs,...parentRefs]) consider(rows.byNumber.get(ref.number))
  for (const file of [...ownPaths,...ownedPaths]) consider(rows.byFile.get(file))
  if (canMatchOwner) for (const name of ownedRepositories) consider(rows.byRepository.get(name))

  return [...candidates].sort((a,b) => a.order-b.order).flatMap(({row, url, repository, files}) => {
    const pinned = targets.find(target => target.url.toLowerCase() === url)
    const ownMatch = matchesReference(ownRefs,row.number,repository)
    const inherited = canInherit && matchesReference(parentRefs,row.number,repository)
    const path = canInherit && files.some(file => ownPaths.has(file))
    const fallback = canMatchOwner && !path && (ownedRepositories.has(repository) || files.some(file => ownedPaths.has(file)))
    if (!pinned && !ownMatch && !inherited && !path && !fallback) return []
    const revision = delivered.get(row.headEvent)
    const delivery = delivered.get(row.event)
    const superseded = revision?.outcome === 'superseded'
    const priority = !!row.headEvent && !!(pinned || ownMatch || inherited || path) &&
      (superseded || !revision && (!pinned?.head || pinned.head !== row.head))
    const reason = pinned || ownMatch ? 'This task is working on this pull request.'
      : inherited ? 'The parent task references this pull request.'
      : path ? 'A review thread touches a file named in this task.'
      : 'This pull request matches the agent’s areas of ownership.'
    return [{
      watch: row.watch, event: row.event, headEvent: row.headEvent, task: task.id,
      member: task.owner, thread: task.thread, url: row.url, title: scrub(row.title || 'Pull request').slice(0,140),
      head: row.head, previousHead: superseded && pinned ? pinned.head : row.previousHead, detail: scrub(row.detail).slice(0,300),
      reason, at: row.at, priority, deliveredAt: (superseded ? revision : delivery)?.at ?? null,
      outcome: (superseded ? revision : delivery)?.outcome ?? null,
    } satisfies TaskUpdate]
  })
}

export function taskInboxForTurn(p: Pack, task: Row, audience: readonly string[], fresh = false) {
  const rows = observations(p).filter(row => canReceive(p,[...audience,row.watchedBy],updateResources(row)))
  const byWatch = new Map(rows.map(row => [row.watch,row]))
  const ordered = route(p, task, routeRows(rows))
    .filter(update => update.outcome === null || fresh && update.outcome === 'context')
    .sort((a,b) => Number(b.priority)-Number(a.priority) || b.event-a.event)
  return ordered.filter((update,index) => ordered.findIndex(first => first.url === update.url) === index)
    .slice(0,3)
    .map(update => {
      const row = byWatch.get(update.watch)!
      return {...update,watchedBy:row.watchedBy as string,homebase:row.homebase as string,resources:updateResources(row)}
    })
}

export function taskInboxAccess(p: Pack, updates: ReturnType<typeof taskInboxForTurn>, audience: readonly string[]) {
  if (!updates.length) return true
  const homebase = storedWorkspace(p).homebase
  return updates.every(update => update.homebase === homebase &&
    canReceive(p,[...audience,update.watchedBy],update.resources))
}

export function taskInboxView(p: Pack): TaskUpdate[] {
  const rows = observations(p)
  if (!rows.length) return []
  const routes = routeRows(rows)
  const byWatch = new Map(rows.map(row => {
    const resources = updateResources(row)
    return [row.watch,{member:row.watchedBy,resources,key:[...resources].sort()}]
  }))
  // Reuse identical access checks only inside this single synchronous snapshot.
  const permissions = new Map<string,boolean>()
  // Select task IDs first to keep the wider joins scoped to inbox candidates.
  const tasks = p.rows(`
    select t.*,h.peer audience,g.members groupMembers from tasks t join active_threads h on h.id=t.thread
    join roots r on r.id=t.root left join groups g on g.id=t.thread
    where t.id in (
      select candidate.id from tasks candidate join roots root on root.id=candidate.root
      where root.cancelled=0 and candidate.state in ('queued','running','waiting_for_teammate','waiting_for_input','waiting_for_approval','review_pending')
        and not exists(select 1 from github_watch_checks where task=candidate.id)
      union all
      select d.task from task_inbox_deliveries d where d.event in (
        select event from task_inbox_observations
        union all select head_event from task_inbox_observations where head_event is not null
      )
    )
    order by t.rowid desc
  `)
  const facts = routeFacts(p,tasks.map(task => task.id))
  return tasks.flatMap(task => {
    const members = [task.owner,...(task.audience ? [task.audience] : []),...JSON.parse(task.groupMembers ?? '[]')]
    const deliveredOnly = ['completed','failed','blocked','cancelled','interrupted'].includes(task.state)
    const matching = route(p,task,routes,facts).filter(update => {
      const {member,resources,key:resourceKey} = byWatch.get(update.watch)!
      const recipients = [...new Set([...members,member])].sort()
      const key = JSON.stringify([recipients,resourceKey])
      let allowed = permissions.get(key)
      if (allowed === undefined) {
        allowed = canReceive(p,recipients,resources)
        permissions.set(key,allowed)
      }
      return allowed
    })
    return matching.filter((update,index) => matching.findIndex(first => first.url === update.url) === index)
      .filter(update => update.outcome || !deliveredOnly)
  }).sort((a,b) => Number(b.priority)-Number(a.priority) || b.event-a.event).slice(0,100)
}

export function recordTaskInbox(p: Pack, task: string, events: Iterable<number>, outcome: 'context' | 'superseded') {
  for (const event of events)
    p.run('insert or ignore into task_inbox_deliveries values(?,?,?,?)', task, event, Date.now(), outcome)
}

// A pinned review is invalidated only by a verified transition away from its
// authorized head. Other work sees notifications at the next model turn.
export function supersededReview(p: Pack, task: Row) {
  const pinned = p.rows('select url,head,receipt from consultation_pr_reviews where child=?',task.id)[0] as Target | undefined
  if (!pinned || pinned.receipt) return
  if (p.rows(`
    select 1 from kit_activity a join segments s on s.id=a.run
    where s.task=? and (a.outcome in ('queued','running') or
      a.tool='github.issue_update' and a.outcome in ('unknown','interrupted'))
  `,task.id).length) return
  const peer = p.rows('select peer from threads where id=?',task.thread)[0]?.peer
  const row = observations(p,pinned.url).find(row => row.headEvent && row.head !== pinned.head &&
    (row.previousHead === pinned.head || p.rows(`
      select 1 from task_inbox_head_changes where watch=? and generation=? and previous_head=?
    `,row.watch,row.generation,pinned.head).length) &&
    canReceive(p,[task.owner,row.watchedBy,...(peer ? [peer] : [])],updateResources(row)))
  if (row) return {event:row.headEvent as number,url:pinned.url,head:row.head as string,pinned:pinned.head}
}
