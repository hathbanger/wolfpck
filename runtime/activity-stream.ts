import { z } from 'zod'
import type { Pack } from './store.ts'
import { scrub, type Row } from './toolkit/contracts.ts'

// Everything the Packs are doing, as it happens, for the Command Center. It only reads what they already record, and
// says which tool a wolf used on which job, never what it passed to that tool.

export type StreamKind = 'tool' | 'said' | 'you' | 'asks' | 'machine' | 'done' | 'trouble'
export type StreamItem = {
  id: string
  pack: string
  at: number
  kind: StreamKind
  who?: string
  /** Whose colours and icon it wears: a tool’s family, or the part of Wolfpack that acted. */
  brand: string
  tool?: string
  /** For a tool: running, ok, or how it went wrong. */
  outcome?: string
  text?: string
  job?: string
  url?: string
  thread?: string
}

const marks = z.object({
  tools: z.number(),
  events: z.number(),
  work: z.number(),
  watches: z.number(),
  repairs: z.number(),
  quests: z.number(),
  merges: z.number(),
  open: z.array(z.string().max(64)).max(200).default([]),
})
type Marks = z.infer<typeof marks>
export const streamCursor = z.record(z.string().max(64), marks)
export type StreamCursor = z.infer<typeof streamCursor>

const tables = {
  tools: 'kit_activity',
  events: 'events',
  work: 'conversation_work_events',
  watches: 'watch_events',
  repairs: 'watch_care_jobs',
  quests: 'side_sessions',
} as const
type Source = keyof typeof tables
/** At most this many new rows from one source of one Pack. A bigger burst shows its newest. */
const perRead = 120
const firstLook = 40
/** A call that never reported back stops being looked up after this. */
const openFor = 30 * 60_000

const clip = (text: unknown, length = 180) => {
  const line = scrub(String(text ?? ''))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return line.length > length ? line.slice(0, length - 1).trimEnd() + '…' : line
}
const pullLabel = (row: Row) => `PR #${row.number}${row.title ? ' ' + clip(row.title, 90) : ''}`

type Job = { job: string; thread: string }
const jobs = new WeakMap<Pack, Map<string, Job>>()
/** What a job is about, in the words its owner would use. */
function jobOf(p: Pack, root: string): Job {
  let known = jobs.get(p)
  if (!known || known.size > 2000) jobs.set(p, (known = new Map()))
  const hit = known.get(root)
  if (hit !== undefined) return hit
  const pull = p.rows(
    `select w.number,json_extract(w.snapshot,'$.title') title from tasks t join watch_care_jobs j on j.task=t.id
      join github_watches w on w.id=j.watch where t.root=? limit 1`,
    root,
  )[0]
  const named =
    pull ??
    p.rows(
      `select coalesce((select goal from side_sessions where root=?1),
        (select w.title from conversation_work w join tasks t on t.id=w.task where t.root=?1 order by w.created limit 1)) title`,
      root,
    )[0]
  const thread = p.rows('select thread from tasks where root=? order by rowid limit 1', root)[0]?.thread ?? ''
  const found = { job: pull ? pullLabel(pull) : clip(named?.title, 110), thread: String(thread) }
  known.set(root, found)
  return found
}

const newest = (p: Pack, source: Source) => Number(p.one(`select coalesce(max(rowid),0) n from ${tables[source]}`).n)

/** Rows after the mark, oldest first. A mark past the end means the table was rewritten, so it starts over from now. */
function fresh(p: Pack, source: Source, after: number | undefined, sql: string) {
  const top = newest(p, source)
  const from = after === undefined ? 0 : after > top ? top : after
  const rows =
    from === top
      ? []
      : p.rows(`${sql} where x.rowid>? order by x.rowid desc limit ?`, from, after === undefined ? firstLook : perRead)
  return { top, rows: rows.reverse() }
}

const toolRows = `select x.rowid mark,x.id,x.tool,x.outcome,x.at,x.finished,x.root,a.name who from kit_activity x left join agents a on a.id=x.member`

function toolItem(p: Pack, row: Row): StreamItem {
  const { job, thread } = jobOf(p, row.root)
  return {
    id: 'tool:' + row.id,
    pack: p.id,
    at: Number(row.at),
    kind: 'tool',
    brand: String(row.tool).split('.')[0],
    tool: String(row.tool),
    outcome: String(row.outcome),
    ...(row.who && { who: String(row.who) }),
    ...(job && { job }),
    ...(thread && { thread }),
  }
}

const said: Record<string, StreamKind> = {
  text: 'said',
  outcome: 'machine',
  error: 'trouble',
  routine_handoff: 'machine',
  card: 'asks',
  github_activity: 'machine',
}

function eventItem(p: Pack, row: Row): StreamItem | undefined {
  const body = JSON.parse(row.body)
  const base = { id: 'event:' + row.id, pack: p.id, at: Number(row.at), thread: String(row.thread) }
  const who = row.who ? { who: String(row.who) } : {}
  if (row.kind === 'contact' || row.kind === 'github_activity') {
    if (row.kind === 'contact')
      return { ...base, ...who, kind: 'machine', brand: 'handoff', text: 'handed work to a teammate' }
    const change = body.changes?.[0]
    if (!change?.url) return
    const rest = body.changes.length - 1
    return {
      ...base,
      ...who,
      kind: 'machine',
      brand: 'github',
      text: clip(`${change.state ?? 'Updated'}: ${change.detail ?? change.url}${rest ? ` and ${rest} more` : ''}`),
      url: String(change.url),
    }
  }
  if (row.kind === 'taught_catch') return { ...base, ...who, kind: 'done', brand: 'taught', text: clip(body.text) }
  // A question a lesson may answer is not the owner's yet.
  if (
    row.kind === 'card' &&
    p.rows("select 1 from cards where id=? and json_extract(scope,'$.checking') is not null", body.id).length
  )
    return { ...base, ...who, kind: 'machine', brand: 'taught', text: 'is checking what you taught it' }
  const text = clip(body.text)
  if (!text) return
  const kind = row.author === 'owner' ? 'you' : body.deckResumed ? 'machine' : said[row.kind]
  if (row.author === 'system' && row.kind === 'text') return { ...base, kind: 'machine', brand: 'wolfpack', text }
  return {
    ...base,
    ...(row.author !== 'owner' && who),
    kind,
    brand: body.resumedItself
      ? 'resumed'
      : { you: 'you', asks: 'asks', trouble: 'trouble', machine: 'wolfpack', said: 'chat', done: 'done', tool: 'tool' }[
          kind
        ],
    text,
  }
}

const workWords: Record<string, [StreamKind, string]> = {
  started: ['machine', 'started a job'],
  completed: ['done', 'finished a job'],
  failed: ['trouble', 'hit a wall'],
  steering_applied: ['machine', 'changed course on your word'],
  input_needed: ['asks', 'needs an answer'],
}

/** `cursor` is what the last read returned. Without one, this gives the latest of everything. */
export function activityStream(packs: Iterable<Pack>, cursor?: StreamCursor, now = Date.now()) {
  const items: StreamItem[] = []
  const next: StreamCursor = {}
  for (const p of packs) {
    const last: Marks | undefined = cursor?.[p.id]
    const top = {} as Record<Source, number>
    const take = (source: Source, sql: string, item: (row: Row) => StreamItem | undefined) => {
      const read = fresh(p, source, last?.[source], sql)
      top[source] = read.top
      for (const row of read.rows) {
        const one = item(row)
        if (one) items.push(one)
      }
      return read.rows
    }
    const calls = take('tools', toolRows, (row) => toolItem(p, row))
    const settled = last?.open.length
      ? p.rows(`${toolRows} where x.id in (select value from json_each(?))`, JSON.stringify(last.open))
      : []
    for (const row of settled) if (row.finished !== null) items.push(toolItem(p, row))
    take(
      'events',
      `select x.*,a.name who from events x left join agents a on a.id=x.author
        join (select value kind from json_each('["text","outcome","error","routine_handoff","card","github_activity","contact","taught_catch"]')) k on k.kind=x.kind`,
      (row) => (p.rows('select 1 from hidden_messages where event=?', row.id).length ? undefined : eventItem(p, row)),
    )
    take(
      'work',
      `select x.*,w.title,w.thread,a.name who from conversation_work_events x join conversation_work w on w.task=x.task
        join tasks t on t.id=x.task left join agents a on a.id=t.owner`,
      (row) => {
        const words = workWords[row.kind]
        return (
          words && {
            id: 'work:' + row.id,
            pack: p.id,
            at: Number(row.at),
            kind: words[0],
            brand: words[0] === 'machine' ? 'job' : words[0],
            text: words[1],
            job: clip(row.title, 110),
            thread: String(row.thread),
            ...(row.who && { who: String(row.who) }),
          }
        )
      },
    )
    take(
      'watches',
      `select x.*,w.number,w.url,w.thread,json_extract(w.snapshot,'$.title') title from watch_events x join github_watches w on w.id=x.watch
        and coalesce(x.detail,'')<>'' and x.stamp not like 'declined:%'`,
      (row) => ({
        id: 'watch:' + p.id + row.id,
        pack: p.id,
        at: Number(row.at),
        kind: 'machine',
        brand: 'watch',
        text: clip(row.detail),
        job: pullLabel(row),
        url: String(row.url),
        thread: String(row.thread),
      }),
    )
    take(
      'repairs',
      `select x.task,w.number,w.url,w.thread,json_extract(w.snapshot,'$.title') title,a.name who,
        (select min(at) from events where task=x.task) at,(select started from watch_repair_rounds where task=x.task) started
        from watch_care_jobs x join github_watches w on w.id=x.watch join tasks t on t.id=x.task left join agents a on a.id=t.owner`,
      (row) => ({
        id: 'repair:' + row.task,
        pack: p.id,
        at: Number(row.started ?? row.at ?? now),
        kind: 'machine',
        brand: 'repair',
        text: 'jumped on a pull request by itself',
        job: pullLabel(row),
        url: String(row.url),
        thread: String(row.thread),
        ...(row.who && { who: String(row.who) }),
      }),
    )
    take('quests', `select x.*,a.name who from side_sessions x left join agents a on a.id=x.member`, (row) => ({
      id: 'quest:' + row.id,
      pack: p.id,
      at: Number(row.created),
      kind: 'machine',
      brand: 'quest',
      text: 'set off on a side quest',
      job: clip(row.goal, 110),
      thread: String(row.parent),
      ...(row.who && { who: String(row.who) }),
    }))
    // A watched pull request merges once, so the time it was seen merged is its place in line.
    const merges = p.rows(
      `select id,number,url,thread,checked at,json_extract(snapshot,'$.title') title from github_watches
        where status='finished' and json_extract(snapshot,'$.state')='MERGED' and checked>? order by checked desc limit ?`,
      last?.merges ?? 0,
      last ? perRead : 10,
    )
    for (const row of merges)
      items.push({
        id: 'merge:' + row.id,
        pack: p.id,
        at: Number(row.at),
        kind: 'done',
        brand: 'merged',
        text: 'A pull request merged',
        job: pullLabel(row),
        url: String(row.url),
        thread: String(row.thread),
      })
    const running = [...settled, ...calls].filter((row) => row.finished === null && now - Number(row.at) < openFor)
    next[p.id] = {
      ...top,
      merges: Math.max(last?.merges ?? 0, ...merges.map((row) => Number(row.at))),
      open: [...new Set(running.map((row) => String(row.id)))].slice(-200),
    }
  }
  return {
    cursor: next,
    items: items.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)).slice(cursor ? -600 : -200),
  }
}

/** Which tools ran in each of the last `slots` stretches of time, oldest first, so the meter does not start empty. */
export function activityPulse(packs: Iterable<Pack>, slots = 60, every = 30_000, now = Date.now()) {
  const pulse = Array.from({ length: slots }, () => ({}) as Record<string, number>)
  for (const p of packs)
    for (const { at, tool } of p.rows('select at,tool from kit_activity order by rowid desc limit 4000')) {
      const slot = slots - 1 - Math.floor((now - Number(at)) / every)
      if (slot >= 0 && slot < slots) pulse[slot][tool] = (pulse[slot][tool] ?? 0) + 1
    }
  return pulse
}

/** The newest of the stream in short lines, for Chief. Repeats of one wolf’s tool on one job count as one line. */
export function activityLines(packs: Iterable<Pack>, pack?: string, limit = 40) {
  const names = new Map<string, string>()
  const chosen = [...packs].filter((p) => !pack || p.id === pack)
  for (const p of chosen) names.set(p.id, String(p.one('select name from pack').name))
  const lines = new Map<string, Record<string, unknown> & { times: number }>()
  for (const { id: _, brand: __, pack: source, at, ...item } of activityStream(chosen).items.reverse()) {
    const key = JSON.stringify([source, item])
    const seen = lines.get(key)
    if (seen) seen.times++
    else
      lines.set(key, { at: new Date(at).toISOString(), packId: source, packName: names.get(source), ...item, times: 1 })
  }
  return [...lines.values()].slice(0, limit)
}
