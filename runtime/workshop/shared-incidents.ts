// What delays or breaks checks can hit every watch of a Pack at once. Each cause has one incident and one repair job.
import { createHash, randomUUID } from 'node:crypto'
import { githubReadProblem } from '../apps/github-read.ts'
import type { Pack } from '../store.ts'
import type { Row } from '../toolkit/contracts.ts'

const failing = 'Repeated poll failures',
  hanging = 'Watch poll stalled'
const waiting = 'Watch polls waiting in line',
  overdue = 'Watch overdue for a poll'
const kinds = [failing, hanging, waiting, overdue]

type Affected = Map<string, { kind: string; rows: Row[]; report: boolean }>

const causeKey = (kind: string, cause = '') =>
  createHash('sha256')
    .update(JSON.stringify([kind, cause]))
    .digest('hex')

function causes(row: Row, now: number, since: number): { kind: string; cause?: string }[] {
  const found: { kind: string; cause?: string }[] = []
  if (row.errors >= 3 && row.error) found.push({ kind: failing, cause: githubReadProblem(row.error) })
  const grace = Math.max(15 * 60_000, (row.minutes ?? 1) * 120_000)
  const late = (from: number) => from > 0 && now - Math.max(since, from) > grace
  // A check that hasn't started is waiting its turn: that says something about the Pack, not about this watch.
  const kind = row.runningSince
    ? late(row.runningSince) && hanging
    : row.queuedSince
      ? late(row.queuedSince) && waiting
      : late(row.next_at) && overdue
  if (kind) found.push({ kind })
  return found
}

/** The watches each cause holds up now. Time the app was closed or the Pack paused never starts an incident, nor ends one. */
export function affectedBy(rows: Row[], now: number, since: number): Affected {
  const affected: Affected = new Map()
  for (const row of rows) {
    const reported = new Set(causes(row, now, since).map(({ kind }) => kind))
    for (const { kind, cause } of causes(row, now, 0)) {
      const key = causeKey(kind, cause)
      const entry = affected.get(key) ?? { kind, rows: [], report: false }
      entry.rows.push(row)
      entry.report ||= reported.has(kind)
      affected.set(key, entry)
    }
  }
  return affected
}

const openJob = "('queued','running','blocked','interrupted')"
const repairing = `exists(select 1 from dexter_engineering e join tasks t on t.id=e.task
  where e.incident=i.id and e.state='assigned' and t.state in ${openJob})`
const reviewing = `exists(select 1 from improvement_reviews r join tasks t on t.id=r.task where r.id=i.review and r.status='submitted' and t.state in ${openJob})`
/** A cause that is still there this long after its review or repair ended is looked at again. */
const lookAgainAfter = 6 * 3_600_000
const lookAgainAtMost = 24 * 3_600_000
/**
 * Twice as long each time it is still there, up to a day, and a day at once when a review found nothing to change. An
 * incident that took over from another starts the moment that one ends, so those in a row are the times it never cleared.
 */
function lookAgainWait(w: Pack, i: Row, cause: string) {
  if (i.verdict === 'no-change') return lookAgainAtMost
  let wait = lookAgainAfter
  for (let start = i.detected; wait < lookAgainAtMost; wait *= 2) {
    const before = w.rows(
      `select detected from dexter_watch_incidents where pack=? and resolved=? and detected<resolved
        and json_extract(facts,'$.cause')=? order by detected limit 1`,
      i.pack,
      start,
      cause,
    )[0]
    if (!before) break
    start = before.detected
  }
  return wait
}
/** SQL: when the last work on this incident ended. */
const workEnded = `max(i.detected,coalesce((select max(checked) from dexter_engineering where incident=i.id),0),
  coalesce((select max(at) from events where task in (select task from improvement_reviews where id=i.review
    union select task from dexter_engineering where incident=i.id)),0))`
/** SQL: whether somebody still has to look at this incident or is working on it. */
const inHand = `(i.resolved is null and i.review is null or ${repairing}
  or ${reviewing}
  or exists(select 1 from improvement_reviews r where r.id=i.review and r.status='engineering'
    and not exists(select 1 from dexter_engineering e where e.incident=i.id)))`

const covered = (w: Pack, incident: string): string[] =>
  w.rows('select watch from dexter_incident_watches where incident=?', incident).map((row) => row.watch)
const cover = (w: Pack, incident: string, watches: string[]) => {
  for (const watch of watches) w.run('insert or ignore into dexter_incident_watches values(?,?)', incident, watch)
}
const resolve = (w: Pack, now: number, incident: string) =>
  w.run('update dexter_watch_incidents set resolved=? where id=?', now, incident)

/** Older versions opened one incident for each watch. Those with one cause become one, so they get one repair job. */
export function foldEarlierIncidents(w: Pack, p: Pack, now: number, affected: Affected) {
  const touched = new Set<string>()
  for (const i of w.rows(
    `select id,watch,facts from dexter_watch_incidents where pack=? and resolved is null
      and json_extract(facts,'$.cause') is null and json_extract(facts,'$.kind') in (select value from json_each(?))`,
    p.id,
    JSON.stringify(kinds),
  )) {
    const facts = JSON.parse(i.facts)
    // What was called stalled was often only waiting in line.
    const [key, current] = [...affected].find(
      ([, entry]) =>
        (entry.kind === failing) === (facts.kind === failing) && entry.rows.some((row) => row.id === i.watch),
    ) ?? [causeKey(facts.kind)]
    w.run(
      'update dexter_watch_incidents set facts=? where id=?',
      JSON.stringify({ ...facts, kind: current?.kind ?? facts.kind, cause: key, watchesAffected: 1 }),
      i.id,
    )
    cover(w, i.id, [i.watch])
    touched.add(key)
  }
  for (const key of touched) {
    // Work in progress and its verdict go on. One that was decided against comes last.
    const [kept, ...others] = w.rows(
      `select i.id,i.facts from dexter_watch_incidents i left join improvement_reviews r on r.id=i.review
      where i.pack=? and i.resolved is null and json_extract(i.facts,'$.cause')=?
      order by ${repairing} desc,coalesce(r.status='engineering',0) desc,${reviewing} desc,i.review is null desc,i.detected,i.rowid`,
      p.id,
      key,
    )
    for (const other of others) {
      cover(w, kept!.id, covered(w, other.id))
      resolve(w, now, other.id)
    }
    w.run(
      "update dexter_watch_incidents set facts=json_set(facts,'$.watchesAffected',?) where id=?",
      covered(w, kept!.id).length,
      kept!.id,
    )
  }
}

/** An incident ends once no watch has its cause any more and one of them was read since, or none of them is watched. */
export function settleSharedIncidents(w: Pack, p: Pack, now: number, affected: Affected) {
  for (const i of w.rows(
    `select id,detected,json_extract(facts,'$.cause') cause from dexter_watch_incidents
      where pack=? and resolved is null and json_extract(facts,'$.cause') is not null`,
    p.id,
  )) {
    if (affected.has(i.cause)) continue
    const watches = p.rows(
      `select status,checked from github_watches where id in (select value from json_each(?))`,
      JSON.stringify(covered(w, i.id)),
    )
    if (watches.some((x) => x.checked > i.detected) || !watches.some((x) => x.status === 'watching'))
      resolve(w, now, i.id)
  }
}

export function noteSharedIncidents(
  w: Pack,
  p: Pack,
  now: number,
  affected: Affected,
  factsOf: (row: Row, kind: string) => object,
) {
  for (const [key, { kind, rows, report }] of affected) {
    const ids = rows.map((row) => row.id as string)
    // One that cleared for a moment goes on while it is still in hand.
    const i = w.rows(
      `select i.id,i.pack,i.watch,i.facts,i.detected,i.resolved,
        (select status from improvement_reviews where id=i.review) verdict,${inHand} in_hand,${workEnded} ended from dexter_watch_incidents i
      where i.pack=? and json_extract(i.facts,'$.cause')=? and (i.resolved is null or ${inHand})
      order by i.resolved is null desc,i.detected desc limit 1`,
      p.id,
      key,
    )[0]
    const known = i ? covered(w, i.id) : []
    const fresh = ids.filter((id) => !known.includes(id))
    // After the review and repair are done nobody looks at it again, so a problem that returned or grew is a new one. A
    // line changes all the time and has to double. Few checks run at once, so any other one that hangs counts. One that
    // just stays is looked at again, each time later.
    const isNew =
      !i ||
      (!i.in_hand &&
        (now - i.ended >= lookAgainWait(w, i, key) ||
          fresh.length === ids.length ||
          (kind === hanging ? fresh.length > 0 : ids.length >= 2 * known.length)))
    if (isNew) {
      if (!report) continue
      if (i) resolve(w, now, i.id)
      const id = randomUUID(),
        first = rows.find((row) => row.id === fresh[0]) ?? rows[0]!
      w.run(
        'insert into dexter_watch_incidents(id,pack,episode,watch,version,facts,detected) values(?,?,?,?,?,?,?)',
        id,
        p.id,
        createHash('sha256')
          .update(JSON.stringify([key, now]))
          .digest('hex'),
        first.id,
        '',
        JSON.stringify({ ...factsOf(first, kind), cause: key, watchesAffected: ids.length }),
        now,
      )
      cover(w, id, ids)
      continue
    }
    if (i.resolved && !report) continue
    if (i.in_hand) cover(w, i.id, fresh)
    const facts = JSON.parse(i.facts)
    // The watch it started with can close while others still wait.
    const next = p.rows("select 1 from github_watches where id=? and status='watching'", i.watch).length
      ? undefined
      : rows[0]
    const watchesAffected = Math.max(facts.watchesAffected, ids.length)
    if (!i.resolved && !next && watchesAffected === facts.watchesAffected) continue
    w.run(
      'update dexter_watch_incidents set resolved=null,watch=?,facts=? where id=?',
      next?.id ?? i.watch,
      JSON.stringify({ ...facts, ...(next && { watchNumber: next.number }), watchesAffected }),
      i.id,
    )
  }
}
