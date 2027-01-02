// How fast every Pack on this server uses models. Read on each refresh: the index on `at` keeps it to a few milliseconds.
import { spendReport, type Pricing } from '../model-usage.ts'
import type { Pack } from '../store.ts'

const day = 86_400_000
const hour = 3_600_000
const most = 7
/** How many days the graph goes back. */
const graph = 30
/** Packs with a colour of their own in the graph. The rest share one. */
const named = 6

type Use = { total: number; cached: number; care: number }
const add = (a: Use, b: Use): Use => ({ total: a.total + b.total, cached: a.cached + b.cached, care: a.care + b.care })
const none: Use = { total: 0, cached: 0, care: 0 }

// Delegated work shares the care job's root. Some usage records only carry a task ID.
const used = (p: Pack, since: number, until: number) =>
  p.one(
    `select coalesce(sum(total),0) total,coalesce(sum(cached),0) cached,
      coalesce(sum(total) filter(where
        coalesce(u.root, (select root from tasks where id=u.task)) in
          (select t.root from watch_care_jobs j join tasks t on t.id=j.task)
      ),0) care
    from model_usage u where at>? and at<=?`,
    since,
    until,
  ) as Use

/** The last `graph` calendar days where the server runs, oldest first. Noon is never skipped by a clock change. */
function calendar(now: number) {
  const noon = new Date(now).setHours(12, 0, 0, 0)
  return Array.from({ length: graph }, (_, i) => {
    const d = new Date(noon)
    d.setDate(d.getDate() - (graph - 1 - i))
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
  })
}

/** Tokens in each calendar day and 24 rolling hours, with the same (start, end] bounds as the daily total. */
function overTime(all: Pack[], days: string[], hours: number[], now: number) {
  const byDay = new Map<string, number>()
  const byHour = new Map<number, number>()
  const start = new Date(days[0] + 'T00:00').getTime()
  for (const p of all) {
    for (const row of p.rows(
      `select strftime('%Y-%m-%d',at/1000,'unixepoch','localtime') day,sum(total) total
        from model_usage where at>=? and at<=? group by day`,
      start,
      now,
    ))
      byDay.set(String(row.day), (byDay.get(String(row.day)) ?? 0) + Number(row.total))
    for (const row of p.rows(
      `select cast((? - at) / ${hour} as integer) age, sum(total) total
        from model_usage where at>? and at<=? group by age`,
      now,
      now - day,
      now,
    )) {
      const start = hours[hours.length - 1 - Number(row.age)]
      byHour.set(start, (byHour.get(start) ?? 0) + Number(row.total))
    }
  }
  return { days: days.map((d) => byDay.get(d) ?? 0), hours: hours.map((h) => byHour.get(h) ?? 0) }
}

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0)

/**
 * Average use a day over the last week, or since the first use when that is more recent, and the last 24 hours beside it.
 * An Oracle keeps its own store and counts toward its Pack.
 */
export function runRate(packs: Iterable<Pack>, oracles: ReadonlyMap<Pack, Pack>, pricing: Pricing, now = Date.now()) {
  const stores = [...new Set(packs)].map((p) => {
    const oracle = oracles.get(p)
    const all = oracle ? [p, oracle] : [p]
    const first = Math.min(...all.map((s) => Number(s.one('select min(at) at from model_usage').at ?? now)))
    return { id: p.id, name: String(p.one('select name from pack').name), all, first }
  })
  const first = Math.min(...stores.map((store) => store.first))
  const allDays = calendar(now)
  const firstDay = new Date(first)
  const from = allDays.findIndex((d) => new Date(d + 'T23:59:59.999') >= firstDay)
  const days30 = allDays.slice(from)
  const hours = Array.from({ length: 24 }, (_, i) => now - day + i * hour)
  const since = Math.max(first - 1, now - most * day)
  const days = Math.max(1, (now - since) / day)
  let week = none
  let today = none
  let billed = 0
  let estimated = 0
  const rows = stores.map(({ id, name, all, first }) => {
    let pack = none
    for (const p of all) {
      pack = add(pack, used(p, since, now))
      today = add(today, used(p, now - day, now))
      const { spend } = spendReport(p, { spend: since }, now, pricing)
      billed += spend.billed
      estimated += spend.estimatedMeteredUsd
    }
    week = add(week, pack)
    return { id, name, first, perDay: pack.total / days, ...overTime(all, days30, hours, now) }
  })
  const used30 = rows.filter((row) => row.perDay > 0 || sum(row.days) > 0)
  // A Pack keeps its colour as others overtake it: colours go out in the order Packs first used a model.
  const colours = new Map(
    [...used30]
      .sort((a, b) => sum(b.days) - sum(a.days))
      .slice(0, named)
      .sort((a, b) => a.first - b.first || a.id.localeCompare(b.id))
      .map((row, i) => [row.id, i]),
  )
  return {
    days,
    perDay: week.total / days,
    cached: week.total ? week.cached / week.total : 0,
    care: week.total ? week.care / week.total : 0,
    today: today.total,
    graph: { days: days30, hours },
    packs: used30
      .sort((a, b) => b.perDay - a.perDay || sum(b.days) - sum(a.days))
      .map(({ first: _, ...row }) => ({ ...row, colour: colours.get(row.id) ?? null })),
    // Only models paid for by use. A subscription costs the same however much runs on it.
    ...(billed > 0 && { money: { perDay: billed / days, estimated: estimated > 0 } }),
  }
}
export type RunRate = ReturnType<typeof runRate>
