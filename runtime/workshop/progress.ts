import type { Pack } from '../store.ts'
import { scrub } from '../credential-redaction.ts'
import { pendingDecisions } from '../pack-inbox.ts'
import { humanize } from './crew-feed.ts'

const day = 86_400_000
const clean = (value: string | null, length = 200) =>
  scrub(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, length)
const exists = (w: Pack, name: string) => !!w.rows('select 1 from sqlite_master where name=?', name).length
const bucket = () => ({ worked: 0, failed: 0, skipped: 0, unknown: 0, wolves: 0 })

function period(days: number) {
  const points = Array.from({ length: days }, bucket)
  const totals = bucket()
  const wolves = new Set<string>()
  const packs = new Set<string>()
  const lessons = new Set<string>()
  return {
    points,
    totals,
    record(index: number, use: { pack?: string; agent?: string; name: string; outcome?: string }) {
      const field =
        use.outcome === 'applied'
          ? 'worked'
          : use.outcome === 'failed'
            ? 'failed'
            : use.outcome === 'skipped'
              ? 'skipped'
              : 'unknown'
      points[index][field]++
      totals[field]++
      if (field !== 'worked') return
      lessons.add(use.name)
      if (use.pack) packs.add(use.pack)
      if (use.pack && use.agent) {
        const key = use.pack + '/' + use.agent
        if (!wolves.has(key)) points[index].wolves++
        wolves.add(key)
        totals.wolves = wolves.size
      }
    },
    summary: () => ({ ...totals, packs: packs.size, lessons: lessons.size, points }),
  }
}

// Attribute an outcome to the author of the version the wolf actually opened.
// A newer version, a bundled skill or an automatic garden edit is not evidence for that author.
export function workshopProgress(w: Pack, packs: Map<string, Pack>, now: number, days: number) {
  const from = now - days * day
  const start = from - days * day
  const series = () => Array<number>(days).fill(0)
  const index = (at: number) => Math.ceil((at - from) / day) - 1
  const member = (id: string, name: string, thread: string) => ({
    id,
    name,
    thread,
    jobs: series(),
    previous: 0,
    helpful: 0,
    failed: 0,
    saved: 0,
    repairs: 0,
    resumed: 0,
    released: 0,
    evaluations: 0,
    activity: [] as string[],
    updates: 0,
    packs: new Set<string>(),
    wolves: new Set<string>(),
  })
  const crew = new Map(
    w
      .rows(
        `select a.id,a.name,h.id thread from active_agents a join app_threads h on h.owner=a.id
    where h.peer is null and not exists(select 1 from groups g where g.id=h.id) order by h.id`,
      )
      .map((r) => [String(r.id), member(r.id, r.name, r.thread)]),
  )
  // Time a completed job by its last visible reply. Multiple replies are one job.
  for (const r of w.rows(
    `select t.owner,max(e.at) at from events e join tasks t on e.task=t.id
    where e.kind='text' and e.author=t.owner and t.state='completed' and e.at>? and e.at<=?
    and not exists(select 1 from hidden_messages m where m.event=e.id) group by t.id`,
    start,
    now,
  )) {
    const a = crew.get(r.owner)
    if (!a) continue
    if (r.at > from) a.jobs[index(r.at)]++
    else a.previous++
  }
  const packNames = new Map<string, string>()
  function packName(id: string) {
    if (!packNames.has(id)) packNames.set(id, packs.get(id)?.one('select name from pack').name ?? 'Earlier Pack')
    return packNames.get(id)!
  }
  const reach = (id: string) => ({
    id,
    name: packName(id),
    helpful: 0,
    failed: 0,
    previous: 0,
    uses: series(),
    saved: 0,
    resumed: 0,
    repairs: 0,
    wolves: new Set<string>(),
  })
  const reached = new Map<string, ReturnType<typeof reach>>()
  function target(id: string) {
    if (!reached.has(id)) reached.set(id, reach(id))
    return reached.get(id)!
  }
  const current = period(days),
    prior = period(days)
  const winners = new Map<
    string,
    { author: string; pack: string; name: string; worked: number; failed: number; wolves: Set<string>; at: number }
  >()
  let earliest: number | undefined
  if (exists(w, 'skill_uses') && exists(w, 'skill_versions')) {
    const source = `from skill_uses u join skill_versions v using(scope,owner,name,version)
      join agents a on a.id=v.author`
    earliest = w.one(`select min(u.at) at ${source} where u.at<=?`, now).at ?? undefined
    for (const use of w.rows(
      `select u.at,u.pack,u.agent,u.name,u.outcome,v.author ${source}
      where u.at>? and u.at<=? order by u.at`,
      start,
      now,
    )) {
      const n = index(use.at)
      const row = { pack: use.pack, agent: use.agent, name: use.name, outcome: use.outcome }
      if (n < 0) {
        prior.record(n + days, row)
        if (use.pack && use.outcome === 'applied') target(use.pack).previous++
        continue
      }
      current.record(n, row)
      if (use.outcome !== 'applied' && use.outcome !== 'failed') continue
      const a = crew.get(use.author)
      const helpful = use.outcome === 'applied'
      if (a) {
        if (helpful) {
          a.helpful++
          if (use.pack) a.packs.add(use.pack)
          if (use.agent && use.pack) a.wolves.add(use.pack + '/' + use.agent)
        } else a.failed++
      }
      if (!use.pack) continue
      const recipient = target(use.pack)
      const key = JSON.stringify([use.author, use.pack, use.name])
      let win = winners.get(key)
      if (!win) {
        win = {
          author: use.author,
          pack: use.pack,
          name: humanize(use.name),
          worked: 0,
          failed: 0,
          wolves: new Set(),
          at: 0,
        }
        winners.set(key, win)
      }
      if (helpful) {
        recipient.helpful++
        recipient.uses[n]++
        win.worked++
        win.at = use.at
        if (use.agent) {
          recipient.wolves.add(use.agent)
          win.wolves.add(use.agent)
        }
      } else {
        recipient.failed++
        win.failed++
      }
    }
  }
  if (exists(w, 'model_evaluation_records')) {
    for (const row of w.rows(
      `select evaluator,count(*) n from model_evaluation_records
        where updated>? and updated<=? and provenance='gauge_recorded' group by evaluator`,
      from,
      now,
    )) {
      const a = crew.get(row.evaluator)
      if (a) a.evaluations = row.n
    }
  }
  // These are activities, not claims that a change shipped or a repair succeeded.
  const tools: Record<string, string> = {
    'workshop.wolf_health': 'wolf health',
    'workshop.model_metrics': 'model performance',
    'workshop.permissions': 'permissions',
    'workshop.onboard': 'onboarding',
    'pages.publish': 'page publishing',
    'workshop.plugin_inventory': 'plugin inventory',
  }
  if (exists(w, 'kit_activity'))
    for (const row of w.rows(
      `select member,tool,count(distinct root) n from kit_activity
    where at>? and at<=? and outcome='ok' and tool in (${Object.keys(tools)
      .map(() => '?')
      .join(',')})
    group by member,tool having n>0 order by n desc,tool`,
      from,
      now,
      ...Object.keys(tools),
    )) {
      crew.get(row.member)?.activity.push(`${row.n} ${row.n === 1 ? 'job' : 'jobs'} involving ${tools[row.tool]}`)
    }
  type Credit = 'saved' | 'resumed' | 'repairs' | 'released'
  function credit(kind: Credit, query: string) {
    for (const r of w.rows(query, from, now)) {
      const a = crew.get(r.author)
      if (!a) continue
      a[kind]++
      if (r.pack) {
        a.packs.add(r.pack)
        if (kind !== 'released') target(r.pack)[kind]++
      }
    }
  }
  if (exists(w, 'workshop_memory_news'))
    credit(
      'saved',
      `select e.author,m.pack from workshop_memory_news n
    join events e on e.id=n.event join workshop_memory_versions m on m.task=n.task
    where e.at>? and e.at<=? and m.dismissed=0 and not exists(select 1 from workshop_feedback_cases c where c.version=m.id) and not exists(select 1 from hidden_messages h where h.event=e.id)`,
    )
  if (exists(w, 'workshop_owner_handoffs'))
    credit(
      'resumed',
      `select t.owner author,h.source_pack pack
    from workshop_owner_handoffs h join tasks t on t.id=h.task where h.resumed=1 and h.returned>? and h.returned<=?`,
    )
  // The Pack and member switches can share one receipt. A grant readback
  // alone says nothing about whether the original operation succeeded.
  if (exists(w, 'workshop_permission_repairs'))
    credit(
      'repairs',
      `select distinct t.owner author,r.pack,json_extract(r.verification,'$.receipt') receipt
    from workshop_permission_repairs r join workshop_permission_cases c on c.id=r.case_id
    join tasks t on t.id=c.task where r.state='verified' and r.created>? and r.created<=?
    and json_extract(r.verification,'$.state')='operation_verified'
    and length(json_extract(r.verification,'$.receipt'))>0`,
    )
  if (exists(w, 'improvement_proposals'))
    credit(
      'released',
      `select t.owner author from improvement_proposals p
    join improvement_reviews r on p.review=r.id join tasks t on t.id=r.task
    where p.status in ('published','approved') and p.resolved>? and p.resolved<=?`,
    )
  if (exists(w, 'workshop_inbox_updates'))
    for (const r of w.rows(
      `select e.author,count(*) n from workshop_inbox_updates u
    join events e on e.id=u.event where e.at>? and e.at<=? and not exists(select 1 from hidden_messages h where h.event=e.id) group by e.author`,
      from,
      now,
    )) {
      const a = crew.get(r.author)
      if (a) a.updates = r.n
    }
  const people = [...crew.values()]
    .map(({ packs, wolves, ...a }) => ({
      ...a,
      total: a.jobs.reduce((x, y) => x + y, 0),
      packs: [...packs].map(packName),
      wolves: wolves.size,
    }))
    .sort(
      (a, b) =>
        b.helpful - a.helpful ||
        b.saved - a.saved ||
        b.repairs - a.repairs ||
        b.resumed - a.resumed ||
        b.evaluations - a.evaluations ||
        b.total - a.total ||
        a.name.localeCompare(b.name),
    )
  const recipients = [...reached.values()]
    .map(({ wolves, ...r }) => ({ ...r, wolves: wolves.size }))
    .sort((a, b) => b.helpful - a.helpful || b.saved - a.saved || a.name.localeCompare(b.name))
  const wins = [...winners.values()]
    .filter((r) => r.worked >= 3 && r.worked >= r.failed * 3 && crew.has(r.author))
    .sort((a, b) => b.worked - a.worked || b.at - a.at)
    .slice(0, 12)
    .map(({ wolves, pack, ...r }) => {
      const source = packs.get(pack)
      const names = source
        ? [...wolves]
            .slice(0, 4)
            .flatMap((id) =>
              source.rows('select name from active_agents where id=?', id).map((row) => String(row.name)),
            )
        : []
      return { ...r, packId: pack, pack: packName(pack), wolves: wolves.size, names }
    })
  return { days, now, current: current.summary(), prior: prior.summary(), earliest, people, recipients, wins }
}

export function workshopBrief(w: Pack) {
  const news = exists(w, 'workshop_inbox_updates')
    ? w
        .rows(
          `select e.id,e.thread,e.author,e.at,a.name,
    json_extract(e.body,'$.skillRelease') title,json_extract(e.body,'$.workshopWin') win,coalesce(json_extract(e.body,'$.releaseDetail'),json_extract(e.body,'$.text')) detail,
    r.event is not null reviewed from workshop_inbox_updates u join events e on e.id=u.event
    left join agents a on a.id=e.author left join inbox_reviewed r on r.event=e.id
    where not exists(select 1 from hidden_messages h where h.event=e.id) order by e.at desc,e.rowid desc limit 24`,
        )
        .map((r) => ({
          id: String(r.id),
          thread: String(r.thread),
          author: String(r.author),
          agent: String(r.name ?? 'Workshop'),
          at: Number(r.at),
          win: clean(r.win),
          title: clean(r.title) || 'Workshop update',
          detail: clean(r.detail, 600),
          reviewed: !!r.reviewed,
        }))
    : []
  const proposals = exists(w, 'improvement_proposals')
    ? w
        .rows(
          `select p.id,p.name,p.scope,p.benefit,json_extract(r.snapshot,'$.packName') pack
    from improvement_proposals p join improvement_reviews r on r.id=p.review where p.status='pending' order by p.created`,
        )
        .map((r) => ({
          id: String(r.id),
          name: humanize(r.name),
          pack: clean(r.pack),
          scope: String(r.scope),
          benefit: clean(r.benefit),
        }))
    : []
  const decisions = pendingDecisions(w)
    .filter((d) => d.kind !== 'card')
    .map((d) => {
      const row = w.one(
        `select a.name,t.display_title,t.input from events e left join tasks t on t.id=e.task
      left join agents a on a.id=t.owner where e.id=?`,
        d.id,
      )
      return {
        ...d,
        agent: String(row.name ?? 'Workshop'),
        title: clean(row.display_title, 110) || clean(row.input, 110),
      }
    })
  return { news, proposals, decisions }
}
