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
] as const
export type Station = (typeof stations)[number]
export type FloorJobState = 'needs you' | 'working' | 'waiting'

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

export function workshopFloor(w: Pack, packs: Iterable<Pack>, options: CrewFeedOptions = {}) {
  const known = [...packs]
  const byId = new Map([w, ...known].map((p) => [p.id, p]))
  const assigned = stationMembers(w)
  const tasks = w.rows(`select t.id,t.root,t.owner,t.thread,t.state,t.started,coalesce(t.display_title,t.input) title
    from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread
    where r.cancelled=0 and t.state in ('running','queued','awaiting_delivery','waiting_for_input','waiting_for_approval',
      'review_pending','waiting_for_teammate','waiting_for_event') order by t.rowid desc`)
  const sources = jobSources.filter(([, table]) => hasTable(w, table))
  const rank: Record<FloorJobState, number> = { 'needs you': 0, working: 1, waiting: 2 }
  const jobs = new Map<
    string,
    {
      id: string
      kind: 'permission' | 'handoff' | 'review' | 'task'
      title: string
      from: { pack: string; agent?: string } | null
      member: string
      thread: string
      state: FloorJobState
      since: number | null
    }
  >()
  for (const task of tasks) {
    const state: FloorJobState =
      task.state === 'running'
        ? 'working'
        : task.state === 'waiting_for_input' || task.state === 'waiting_for_approval'
          ? 'needs you'
          : 'waiting'
    const key = task.root + '/' + task.owner
    const prior = jobs.get(key)
    if (prior && rank[prior.state] <= rank[state]) continue
    let kind: 'permission' | 'handoff' | 'review' | 'task' = 'task'
    let title = headline(task.title)
    let from: { pack: string; agent?: string } | null = null
    let since: number | null = task.started
    for (const [source, , sql] of sources) {
      const row = w.rows(sql, task.id)[0]
      if (!row) continue
      const p = byId.get(row.pack)
      const agent: string | undefined = p?.rows('select name from agents where id=?', row.member)[0]?.name
      kind = source
      from = p ? { pack: p === w ? 'Workshop' : p.one('select name from pack').name, ...(agent && { agent }) } : null
      title = source === 'review' ? `Review what ${agent ?? 'an agent'} just finished` : headline(row.title) || title
      since = row.created
      break
    }
    jobs.set(key, { id: task.id, kind, title, from, member: task.owner, thread: task.thread, state, since })
  }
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
  return {
    crew,
    jobs: bench.slice(0, 12),
    counts: {
      working: bench.filter((job) => job.state === 'working').length,
      waiting: bench.filter((job) => job.state === 'waiting').length,
      needsYou: bench.filter((job) => job.state === 'needs you').length,
    },
    sent: { items, next, matching, totals },
    paused: !!w.one('select paused from pack').paused,
    checked: Date.now(),
  }
}
