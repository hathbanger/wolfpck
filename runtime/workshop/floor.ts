import type { Pack } from '../store.ts'
import { crewFeed, type CrewFeedOptions } from './crew-feed.ts'

export const stations = [
  'reviews',
  'engineering',
  'cleanup',
  'memory',
  'dependencies',
  'plugins',
  'setup',
  'permissions',
  'models',
  'health',
] as const
export type Station = (typeof stations)[number]
export type FloorJobState = 'needs you' | 'not picked up' | 'working' | 'waiting'
type JobKind = 'permission' | 'handoff' | 'review' | 'cause' | 'task'
type JobSource = { pack: string; packId: string; agent?: string }
type FloorJob = {
  id: string
  kind: JobKind
  title: string
  from: JobSource | null
  member: string
  thread: string
  state: FloorJobState
  since: number | null
  retry?: { pack: string; task: string }
  answered?: boolean
}
export type HabitResult = {
  state: 'working' | 'struggling' | 'unused' | 'early' | 'removed'
  used: number
  worked: number
  failed: number
  rewritten: number
}

const hasTable = (p: Pack, name: string) =>
  p.rows("select 1 from sqlite_master where type='table' and name=?", name).length > 0

const stationSources: [Station, string, string][] = [
  ['reviews', 'workshop_identity', 'select dexter member from workshop_identity'],
  ['engineering', 'workshop_engineer', 'select member from workshop_engineer'],
  ['cleanup', 'homebase_auditor', 'select h.owner member from homebase_auditor s join threads h on h.id=s.thread'],
  ['memory', 'workshop_memory_agent', 'select member from workshop_memory_agent'],
  ['dependencies', 'workshop_aegis', 'select h.owner member from workshop_aegis s join threads h on h.id=s.thread'],
  ['setup', 'workshop_alpha', 'select member from workshop_alpha'],
  ['permissions', 'workshop_permissions_resident', 'select member from workshop_permissions_resident'],
  ['models', 'workshop_model_advisor', 'select member from workshop_model_advisor'],
  ['health', 'workshop_steward', 'select member from workshop_steward'],
]

function stationMembers(w: Pack) {
  const members = new Map<string, Station>()
  for (const [station, table, sql] of stationSources)
    if (hasTable(w, table))
      for (const row of w.rows(sql)) if (!members.has(row.member)) members.set(row.member, station)
  return members
}

const headline = (value: unknown) => {
  const text =
    String(value ?? '')
      .split('\n')
      .map((line) => line.replace(/^#+\s*/, '').trim())
      .find(Boolean) ?? ''
  const characters = Array.from(text)
  return characters.length <= 220 ? text : characters.slice(0, 219).join('').trimEnd() + '…'
}

const jobSources: ['permission' | 'handoff' | 'review', string, string][] = [
  [
    'permission',
    'workshop_permission_cases',
    'select source_pack pack,source_member member,request title,created from workshop_permission_cases where task=?',
  ],
  [
    'handoff',
    'workshop_owner_handoffs',
    'select source_pack pack,source_member member,source_note title,created from workshop_owner_handoffs where task=?',
  ],
  [
    'review',
    'improvement_reviews',
    "select pack,member,null title,created from improvement_reviews where task=? and status='submitted'",
  ],
]

const day = 86_400_000
const pickUpWindow = 3 * day
const settleIn = 3 * day
export const stuckStates = ['waiting_for_input', 'failed', 'blocked', 'interrupted']

type HabitCounts = {
  status: string
  created: number
  used: number
  worked: number
  failed: number
  rewritten: number
}

/** Agents report whether each use of a habit held up. That does not prove the original mistake is gone. */
export function habitResult(row: HabitCounts, now = Date.now()): HabitResult {
  const { used, worked, failed, rewritten } = row
  const judged = worked + failed
  const state =
    row.status !== 'active'
      ? 'removed'
      : judged >= 3 && failed / judged > 0.3
        ? 'struggling'
        : worked >= 3
          ? 'working'
          : !used && now - row.created >= settleIn
            ? 'unused'
            : 'early'
  return { state, used, worked, failed, rewritten }
}

export function habitResults(w: Pack, now = Date.now()) {
  const results = new Map<string, HabitResult>()
  const totals = { active: 0, working: 0, struggling: 0, unused: 0, early: 0 }
  if (!hasTable(w, 'skill_uses') || !hasTable(w, 'skill_heads')) return { results, totals }
  const keyOf = (row: { scope?: string; owner?: string; name?: string }) =>
    JSON.stringify([row.scope, row.owner, row.name])
  const uses = new Map(
    w
      .rows(
        `select scope,owner,name,count(*) used,sum(outcome='applied') worked,sum(outcome='failed') failed
        from skill_uses group by scope,owner,name`,
      )
      .map((row) => [keyOf(row), row]),
  )
  const published = new Map<string, string[]>()
  if (hasTable(w, 'improvement_proposals'))
    for (const row of w.rows("select id,scope,owner,name from improvement_proposals where status='published'"))
      published.set(keyOf(row), [...(published.get(keyOf(row)) ?? []), row.id])
  for (const head of w.rows(`select h.scope,h.owner,h.name,h.status,v.created from skill_heads h
    join skill_versions v using(scope,owner,name,version) where h.status!='draft'`)) {
    const use = uses.get(keyOf(head))
    const versions = published.get(keyOf(head)) ?? []
    const result = habitResult(
      {
        status: head.status,
        created: head.created,
        used: use?.used ?? 0,
        worked: use?.worked ?? 0,
        failed: use?.failed ?? 0,
        rewritten: Math.max(0, versions.length - 1),
      },
      now,
    )
    if (result.state !== 'removed') {
      totals.active++
      totals[result.state]++
    }
    for (const id of versions) results.set('lesson:' + id, result)
  }
  return { results, totals }
}

export function workshopFloor(w: Pack, packs: Iterable<Pack>, options: CrewFeedOptions = {}, now = Date.now()) {
  const known = [...packs]
  const byId = new Map([w, ...known].map((p) => [p.id, p]))
  const assigned = stationMembers(w)
  const tasks = w.rows(`select t.id,t.root,t.owner,t.thread,t.state,t.started,coalesce(t.display_title,t.input) title,
      r.objective like 'Check GitHub #%' routine,
      (select json_extract(c.scope,'$.question') from cards c where c.task=t.id and c.kind='input' and c.state='pending'
        order by c.rowid desc limit 1) question
    from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread
    where r.cancelled=0 and t.state in ('running','queued','awaiting_delivery','waiting_for_input','waiting_for_approval',
      'review_pending','waiting_for_teammate','waiting_for_event') order by t.rowid desc`)
  const sources = jobSources.filter(([, table]) => hasTable(w, table))
  const rank: Record<FloorJobState, number> = { 'needs you': 0, working: 1, 'not picked up': 2, waiting: 3 }
  const jobs = new Map<string, FloorJob>()
  const sourceOf = (pack: string, member: string): JobSource | null => {
    const p = byId.get(pack)
    if (!p) return null
    const agent: string | undefined = p.rows('select name from agents where id=?', member)[0]?.name
    return { pack: p === w ? 'Workshop' : p.one('select name from pack').name, packId: p.id, ...(agent && { agent }) }
  }
  const causes = new Map(
    hasTable(w, 'workshop_repeat_blocks')
      ? w.rows('select task,resource,cases,opened from workshop_repeat_blocks').map((row) => [row.task as string, row])
      : [],
  )
  for (const task of tasks) {
    const state: FloorJobState =
      task.state === 'running'
        ? 'working'
        : task.state === 'waiting_for_input' || task.state === 'waiting_for_approval'
          ? 'needs you'
          : 'waiting'
    if (task.routine && state !== 'needs you') continue
    const key = task.root + '/' + task.owner
    const prior = jobs.get(key)
    if (prior && rank[prior.state] <= rank[state]) continue
    let kind: JobKind = 'task'
    let title = headline(task.title)
    let from: JobSource | null = null
    let since: number | null = task.started
    for (const [source, , sql] of sources) {
      const row = w.rows(sql, task.id)[0]
      if (!row) continue
      kind = source
      from = sourceOf(row.pack, row.member)
      title =
        source === 'review' ? `Review what ${from?.agent ?? 'an agent'} just finished` : headline(row.title) || title
      since = row.created
      break
    }
    const cause = causes.get(task.id)
    if (cause) {
      kind = 'cause'
      title = `Find out why agents keep getting blocked on ${cause.resource} (${cause.cases} times)`
      since = cause.opened
    }
    if (state === 'needs you' && task.question) title = headline(task.question)
    jobs.set(key, { id: task.id, kind, title, from, member: task.owner, thread: task.thread, state, since })
  }
  // A finished answer stays on the bench until the agent who asked starts again.
  if (hasTable(w, 'workshop_owner_handoffs'))
    for (const row of w.rows(
      `select h.*,t.owner,t.state worked from workshop_owner_handoffs h join tasks t on t.id=h.task
      where h.resumed=0 and h.returned>=? order by h.returned desc`,
      now - pickUpWindow,
    )) {
      const p = byId.get(row.source_pack)
      const source = p?.rows(
        `select t.state,t.epoch,coalesce(t.display_title,t.input) title from tasks t join roots r on r.id=t.root
        join active_threads h on h.id=t.thread where t.id=? and r.cancelled=0`,
        row.source_task,
      )[0]
      if (!p || !source || !stuckStates.includes(source.state)) continue
      if (row.source_epoch != null && row.source_epoch !== source.epoch) continue
      jobs.set('handoff/' + row.id, {
        id: row.id,
        kind: 'handoff',
        title: headline(source.title),
        from: sourceOf(row.source_pack, row.source_member),
        member: row.owner,
        thread: row.source_thread,
        state: 'not picked up',
        since: row.returned,
        answered: row.worked === 'completed',
        ...(source.state !== 'waiting_for_input' && { retry: { pack: p.id, task: row.source_task } }),
      })
    }
  const watching = hasTable(w, 'github_watches')
    ? w
        .rows(
          `select number,repository,url,json_extract(snapshot,'$.title') title from github_watches
          where status='watching' order by rowid desc`,
        )
        .map((row) => ({
          number: row.number as number,
          repository: row.repository as string,
          url: row.url as string,
          title: headline(row.title),
        }))
    : []
  const crew = w
    .rows(
      `select a.id,a.name,
      (select h.id from app_threads h where h.owner=a.id and h.peer is null
        and not exists(select 1 from groups g where g.id=h.id) limit 1) thread
    from roster_agents a order by a.portrait_index`,
    )
    .map((row) => ({
      id: row.id as string,
      name: row.name as string,
      thread: row.thread as string | null,
      station: assigned.get(row.id) ?? (row.name === 'Scout' ? ('plugins' as const) : null),
      working: tasks.some((task) => task.owner === row.id && task.state === 'running'),
    }))
  const bench = [...jobs.values()].sort((a, b) => rank[a.state] - rank[b.state] || (b.since ?? 0) - (a.since ?? 0))
  const { items, next, matching, totals } = crewFeed(w, known, options)
  const habits = habitResults(w, now)
  return {
    crew,
    jobs: bench.slice(0, 12),
    counts: {
      working: bench.filter((job) => job.state === 'working').length,
      waiting: bench.filter((job) => job.state === 'waiting').length,
      notPickedUp: bench.filter((job) => job.state === 'not picked up').length,
      needsYou: bench.filter((job) => job.state === 'needs you').length,
    },
    watching,
    sent: {
      items: items.map((item) => ({ ...item, result: habits.results.get(item.id) })),
      next,
      matching,
      totals,
      habits: habits.totals,
    },
    paused: !!w.one('select paused from pack').paused,
    checked: now,
  }
}
