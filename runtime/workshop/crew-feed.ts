import type { Pack } from '../store.ts'
import { ensureTherapy } from '../agent-therapy.ts'

export const crewKinds = ['lesson', 'fix', 'watch', 'app', 'auto', 'skill', 'garden', 'therapy'] as const
export type CrewKind = (typeof crewKinds)[number]
export type CrewItem = {
  id: string
  kind: CrewKind
  at: number
  title: string
  what: string
  why?: string
  steps?: string
  check?: string
  pack: string
  agent?: string
  link?: string
}
export type CrewFeedOptions = {
  before?: number
  since?: number
  limit?: number
  kind?: string
  pack?: string
  q?: string
  offset?: number
}

const earlierPack = 'An earlier Pack'
const everyPack = 'Every Pack'
const special: Record<string, string> = { pr: 'PR', ci: 'CI', ios: 'iOS', api: 'API', ui: 'UI', url: 'URL', mcp: 'MCP' }
const dayMs = 86_400_000

export function humanize(name: string) {
  const words = name.split('-').filter(Boolean).map(word => special[word.toLowerCase()] ?? word)
  const text = words.join(' ')
  return special[words[0]?.toLowerCase() ?? ''] ? text : text.charAt(0).toUpperCase() + text.slice(1)
}
export const stripFrontmatter = (markdown: string) => markdown.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, '').trim()
const plainMarkdown = (markdown: string) => markdown.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '').replace(/`([^`]+)`/g, '$1')

const hasTable = (p: Pack, name: string) =>
  p.rows("select 1 from sqlite_master where type='table' and name=?", name).length > 0
const parse = (text: string) => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
const sentence = (text: string) => {
  const trimmed = text.trim()
  return !trimmed || /[.!?”"]$/.test(trimmed) ? trimmed : trimmed + '.'
}

function directory(w: Pack, packs: Iterable<Pack>) {
  const byId = new Map<string, Pack>()
  for (const p of [w, ...packs]) byId.set(p.id, p)
  const names = new Map<string, string>()
  const packName = (id: string) => {
    if (id === w.id) return 'Workshop'
    const p = byId.get(id)
    if (!p) return earlierPack
    if (!names.has(id)) names.set(id, p.one('select name from pack').name)
    return names.get(id)!
  }
  const agentName = (packId: string, agentId: string) => {
    const p = byId.get(packId)
    return p?.rows('select name from agents where id=?', agentId)[0]?.name as string | undefined
  }
  const owner = (scope: string, value: string) => {
    if (scope === 'global') return { pack: everyPack }
    const [packId, agentId] = value.split('/')
    const pack = packName(packId)
    const agent = scope === 'agent' && agentId ? agentName(packId, agentId) : undefined
    return agent ? { pack, agent } : { pack }
  }
  return { byId, packName, agentName, owner }
}

function lessons(w: Pack, names: ReturnType<typeof directory>): CrewItem[] {
  if (!hasTable(w, 'improvement_proposals')) return []
  return w
    .rows("select id,name,benefit,problem,package,verification,created,scope,owner from improvement_proposals where status='published'")
    .map(row => {
      const pkg = parse(row.package)
      const steps = typeof pkg?.markdown === 'string' ? plainMarkdown(stripFrontmatter(pkg.markdown)) : ''
      return {
        id: 'lesson:' + row.id,
        kind: 'lesson' as const,
        at: row.created,
        title: humanize(row.name),
        what: row.benefit,
        ...(row.problem && { why: row.problem }),
        ...(steps && { steps }),
        ...(row.verification && { check: row.verification }),
        ...names.owner(row.scope, row.owner),
      }
    })
}

function reviewFacts(w: Pack, names: ReturnType<typeof directory>, review: string) {
  if (!hasTable(w, 'improvement_reviews')) return {}
  const row = w.rows("select pack,json_extract(snapshot,'$.incident.watchNumber') number from improvement_reviews where id=?", review)[0]
  return row ? { pack: names.packName(row.pack), number: row.number as number | null } : {}
}

function logItems(w: Pack, names: ReturnType<typeof directory>): CrewItem[] {
  if (!hasTable(w, 'improvement_log')) return []
  const rows = w.rows(
    `select id,kind,subject,detail,at from improvement_log where kind in
    ('app-published','babysitting-recovered','engineering-requested','engineering-verifying','scout-draft','autonomy-enabled',
     'garden-retired','garden-slipped','garden-promoted','garden-folded') order by id`,
  )
  const verifying = new Map<string, string>()
  for (const row of rows) if (row.kind === 'engineering-verifying') verifying.set(row.subject, row.detail)
  const items: CrewItem[] = []
  for (const row of rows) {
    const base = { at: row.at as number }
    const [head, ...rest] = String(row.detail).split(' · ')
    const tail = rest.join(' · ')
    if (row.kind === 'app-published') {
      const preview = tail.match(/^([\s\S]*?)\s*Verified new preview text “([\s\S]*)”\.?$/)
      const fixture = tail.match(/^([\s\S]*?)\s*Fixture test passed for (\S+?)\.?$/)
      const what = (preview?.[1] ?? fixture?.[1] ?? tail).trim()
      items.push({
        ...base,
        id: 'log:' + row.id,
        kind: 'app',
        title: 'Shipped an app update',
        what: sentence(what) || 'A Workshop app got a tested update.',
        ...(preview ? { why: `Checked: the preview now shows “${preview[2]}”.` }
          : fixture ? { why: `Checked: a test of the ${fixture[2]} tool passed.` } : {}),
        pack: head || 'Workshop',
      })
    } else if (row.kind === 'babysitting-recovered') {
      const observations = [...tail.matchAll(/PR #(\d+) · ([\s\S]*?)(?=\s*PR #\d+ · |$)/g)]
      if (!observations.length) {
        items.push({ ...base, id: 'log:' + row.id, kind: 'watch', title: 'Saw a watched PR through to the end', what: sentence(tail), pack: head })
        continue
      }
      observations.forEach(([, number, text], n) => {
        const closed = !/CI passed/.test(text)
        items.push({
          ...base,
          id: 'log:' + row.id + ':' + n,
          kind: 'watch',
          title: closed ? `Saw PR #${number} through to the end` : `Got PR #${number} passing again`,
          what: sentence(text),
          pack: head,
        })
      })
    } else if (row.kind === 'engineering-requested') {
      const reason = parse(row.detail)?.reason as string | undefined
      const facts = reviewFacts(w, names, row.subject)
      const status = verifying.get(row.subject)
      const number = facts.number ?? status?.match(/PR #(\d+)/)?.[1]
      items.push({
        ...base,
        id: 'log:' + row.id,
        kind: 'fix',
        title: number ? `Asked engineering to fix a stuck watch on PR #${number}` : 'Asked engineering to fix a stuck watch',
        what: status ? sentence(status.replace(/^PR #\d+ · /, '')) : 'An engineer is working on the repair.',
        ...(reason && { why: reason }),
        pack: facts.pack ?? 'Workshop',
      })
    } else if (row.kind === 'scout-draft') {
      const parts = String(row.detail).split(' · ')
      const source = parts[1] ?? ''
      const check = parts.slice(2).join(' · ')
      const link = /^https?:\/\//.test(source) ? source : undefined
      items.push({
        ...base,
        id: 'log:' + row.id,
        kind: 'skill',
        title: 'Drafted a new skill: ' + humanize(row.subject),
        what: source ? 'Adapted from ' + source.replace(/^https?:\/\/(www\.)?github\.com\//, '') : 'A new skill draft is ready to try.',
        ...(check && { check }),
        pack: 'Workshop',
        ...(link && { link }),
      })
    } else if (row.kind === 'autonomy-enabled') {
      const pack = row.detail || names.packName(row.subject)
      items.push({
        ...base,
        id: 'log:' + row.id,
        kind: 'auto',
        title: 'Turned on autopilot reviews for ' + pack,
        what: `Dexter now reviews every finished owner task in ${pack} and writes down what worked.`,
        pack,
      })
    } else {
      const garden = parse(row.detail)
      if (!garden?.name) continue
      const habit = humanize(garden.name)
      const who = names.owner(garden.scope ?? 'global', garden.owner ?? '')
      const action = row.kind.slice('garden-'.length)
      const title =
        action === 'retired' ? 'Retired an unused habit: ' + habit
        : action === 'slipped' ? 'Turned off a failing habit: ' + habit
        : action === 'promoted' ? garden.to === 'global' ? 'Every Pack now starts with: ' + habit : `Gave every agent in ${who.pack} the habit: ${habit}`
        : `Folded habit ${habit} into ${who.agent ?? 'an agent'}’s notebook`
      items.push({
        ...base,
        id: 'log:' + row.id,
        kind: 'garden',
        title,
        what: sentence(String(garden.detail ?? '')) || title + '.',
        ...(action !== 'promoted' ? who : { pack: garden.to === 'global' ? everyPack : who.pack }),
      })
    }
  }
  return items
}

function therapy(names: ReturnType<typeof directory>): CrewItem[] {
  const items: CrewItem[] = []
  for (const p of names.byId.values()) {
    ensureTherapy(p)
    const pack = names.packName(p.id)
    for (const row of p.rows(
      `select v.id,v.member,v.reason,v.at,s.summary from agent_role_versions v join therapy_sessions s on s.id=v.session
      where v.session is not null order by v.id`,
    )) {
      const agent = names.agentName(p.id, row.member)
      items.push({
        id: 'therapy:' + p.id + ':' + row.id,
        kind: 'therapy',
        at: row.at,
        title: `Therapy changed how ${agent ?? 'an agent'} works`,
        what: sentence(row.reason),
        ...(row.summary && { why: row.summary }),
        pack,
        ...(agent && { agent }),
      })
    }
  }
  return items
}

export function dayKey(at: number, offset = new Date(at).getTimezoneOffset()) {
  return new Date(at - offset * 60_000).toISOString().slice(0, 10)
}

export function crewFeed(w: Pack, packs: Iterable<Pack>, options: CrewFeedOptions = {}) {
  const names = directory(w, packs)
  const all = [...lessons(w, names), ...logItems(w, names), ...therapy(names)].sort(
    (a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  )
  const kinds = Object.fromEntries(crewKinds.map(kind => [kind, 0])) as Record<CrewKind, number>
  const packTotals: Record<string, number> = {}
  for (const item of all) {
    kinds[item.kind]++
    packTotals[item.pack] = (packTotals[item.pack] ?? 0) + 1
  }
  const now = Date.now()
  const days = Array.from({ length: 15 }, (_, n) => ({
    day: dayKey(now - (14 - n) * dayMs, options.offset),
    total: 0,
    kinds: {} as Partial<Record<CrewKind, number>>,
  }))
  const byDay = new Map(days.map(d => [d.day, d]))
  for (const item of all) {
    const day = byDay.get(dayKey(item.at, options.offset))
    if (!day) continue
    day.total++
    day.kinds[item.kind] = (day.kinds[item.kind] ?? 0) + 1
  }
  const q = options.q?.trim().toLowerCase()
  const matching = all.filter(
    item =>
      (!options.kind || item.kind === options.kind) &&
      (!options.pack || item.pack === options.pack) &&
      (options.since === undefined || item.at >= options.since) &&
      (!q || [item.title, item.what, item.why, item.steps, item.check, item.agent, item.pack].join(' ').toLowerCase().includes(q)),
  )
  const limit = Math.max(1, Math.min(options.limit ?? 60, 500))
  const window = options.before === undefined ? matching : matching.filter(item => item.at < options.before!)
  let end = Math.min(limit, window.length)
  while (end < window.length && window[end].at === window[end - 1].at) end++
  const items = window.slice(0, end)
  return {
    items,
    next: end < window.length ? items[items.length - 1].at : null,
    matching: matching.length,
    remaining: window.length - end,
    totals: { all: all.length, kinds, packs: packTotals },
    days,
  }
}
