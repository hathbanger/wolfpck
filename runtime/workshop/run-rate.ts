// How fast every Pack on this server uses models. Read on each refresh: the index on `at` keeps it to a few milliseconds.
import { spendReport, type Pricing } from '../model-usage.ts'
import type { Pack } from '../store.ts'

const day = 86_400_000
const most = 7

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

/**
 * Average use a day over the last week, or since the first use when that is more recent, and the last 24 hours beside it.
 * An Oracle keeps its own store and counts toward its Pack.
 */
export function runRate(packs: Iterable<Pack>, oracles: ReadonlyMap<Pack, Pack>, pricing: Pricing, now = Date.now()) {
  const stores = [...new Set(packs)].map((p) => {
    const oracle = oracles.get(p)
    return { name: String(p.one('select name from pack').name), all: oracle ? [p, oracle] : [p] }
  })
  const first = Math.min(
    ...stores.flatMap(({ all }) => all.map((p) => Number(p.one('select min(at) at from model_usage').at ?? now))),
  )
  const since = Math.max(first - 1, now - most * day)
  const days = Math.max(1, (now - since) / day)
  let week = none
  let today = none
  let billed = 0
  let estimated = 0
  const rows = stores.map(({ name, all }) => {
    let pack = none
    for (const p of all) {
      pack = add(pack, used(p, since, now))
      today = add(today, used(p, now - day, now))
      const { spend } = spendReport(p, { spend: since }, now, pricing)
      billed += spend.billed
      estimated += spend.estimatedMeteredUsd
    }
    week = add(week, pack)
    return { name, perDay: pack.total / days }
  })
  return {
    days,
    perDay: week.total / days,
    cached: week.total ? week.cached / week.total : 0,
    care: week.total ? week.care / week.total : 0,
    today: today.total,
    packs: rows.filter((row) => row.perDay > 0).sort((a, b) => b.perDay - a.perDay),
    // Only models paid for by use. A subscription costs the same however much runs on it.
    ...(billed > 0 && { money: { perDay: billed / days, estimated: estimated > 0 } }),
  }
}
export type RunRate = ReturnType<typeof runRate>
