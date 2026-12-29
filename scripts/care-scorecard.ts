// Measure the jobs that look after a pull request. Opens each Pack read-only, so it is safe beside a live server.
// node scripts/care-scorecard.ts <packs directory> [--from <ISO time>] [--to <ISO time>] [--top <count>] [--json]
// For saved days use --compare <commit-or-date> [--date YYYY-MM-DD] [--store FILE].
import { compareIfRequested } from './harness-history.ts'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

compareIfRequested('care')
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    top: { type: 'string', default: '15' },
    json: { type: 'boolean' },
  },
})
const [base] = positionals
if (!base) throw Error('Give the directory that holds the Packs.')
const to = values.to ? Date.parse(values.to) : Date.now()
const from = values.from ? Date.parse(values.from) : to - 10 * 86_400_000
if (!(from < to)) throw Error('Choose a --from time earlier than --to.')

type Cause = { calls: number; jobs: number; last: number; tool: string; outcome: string; detail: string }
const causes = new Map<string, Cause>()
const days = new Map<string, { calls: number; failed: number }>()
const outcomes = new Map<string, number>()
const landing: number[] = []
const jobsPerLanded: number[] = []
let calls = 0
let failed = 0
let jobs = 0
let watches = 0

for (const entry of readdirSync(base, { withFileTypes: true })) {
  const file = join(base, entry.name, 'state.sqlite')
  if (!entry.isDirectory() || !existsSync(file)) continue
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
  const rows = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as Record<string, any>[]
  if (!rows("select 1 from sqlite_master where name='watch_care_jobs'").length) {
    db.close()
    continue
  }
  const care = `with care as (select distinct t.root from watch_care_jobs j join tasks t on t.id=j.task),
    used as (select k.id,k.root,k.tool,k.at,k.outcome from kit_activity k join care on care.root=k.root
      where k.at>=? and k.at<? and k.outcome not in ('queued','running'))`
  for (const row of rows(
    `${care} select strftime('%Y-%m-%d',at/1000,'unixepoch') day,outcome,count(*) n from used group by 1,2`,
    from,
    to,
  )) {
    const day = days.get(row.day) ?? { calls: 0, failed: 0 }
    day.calls += row.n
    calls += row.n
    outcomes.set(row.outcome, (outcomes.get(row.outcome) ?? 0) + row.n)
    if (row.outcome !== 'ok') {
      day.failed += row.n
      failed += row.n
    }
    days.set(row.day, day)
  }
  jobs += rows(`${care} select count(distinct root) n from used`, from, to)[0].n
  for (const row of rows(
    `${care} select used.tool,used.outcome,min(coalesce(f.detail,'No reason was recorded.')) detail,count(*) calls,
      count(distinct used.root) jobs,max(used.at) last from used left join toolkit_failures f on f.invocation=used.id
      where used.outcome!='ok' group by used.tool,used.outcome,substr(f.detail,1,60)`,
    from,
    to,
  )) {
    const key = [row.tool, row.outcome, row.detail.slice(0, 60)].join('\n')
    const known = causes.get(key)
    causes.set(key, {
      tool: row.tool,
      outcome: row.outcome,
      detail: row.detail,
      calls: row.calls + (known?.calls ?? 0),
      jobs: row.jobs + (known?.jobs ?? 0),
      last: Math.max(row.last, known?.last ?? 0),
    })
  }
  // The last check of a merged watch is the poll that saw it land.
  for (const row of rows(
    `select w.checked landed,count(j.task) jobs,min((select min(k.at) from kit_activity k where k.root=t.root)) began
      from github_watches w join watch_care_jobs j on j.watch=w.id join tasks t on t.id=j.task
      where json_extract(w.snapshot,'$.state')='MERGED' group by w.id having w.checked>=? and w.checked<?`,
    from,
    to,
  )) {
    jobsPerLanded.push(row.jobs)
    if (row.began && row.landed > row.began) landing.push((row.landed - row.began) / 3_600_000)
  }
  watches += rows(
    "select count(*) n from watch_care c join github_watches w on w.id=c.watch where w.status='watching'",
  )[0].n
  db.close()
}

const round = (value: number) => Number(value.toFixed(1))
const middle = (list: number[]) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0
const share = (part: number, whole: number) => round((100 * part) / Math.max(1, whole))
const score = {
  from: new Date(from).toISOString(),
  to: new Date(to).toISOString(),
  'Care jobs': jobs,
  'Tool calls': calls,
  'Failed calls': failed,
  'Failed share (%)': share(failed, calls),
  'Calls per job': round(calls / Math.max(1, jobs)),
  'Pull requests landed': jobsPerLanded.length,
  'Care jobs per landed pull request': round(
    jobsPerLanded.reduce((a, b) => a + b, 0) / Math.max(1, jobsPerLanded.length),
  ),
  'Median hours from first job to landing': round(middle(landing)),
  'Pull requests under care now': watches,
}
const top = [...causes.values()]
  .sort((a, b) => b.calls - a.calls)
  .slice(0, Number(values.top))
  .map((cause) => ({ ...cause, last: new Date(cause.last).toISOString().slice(0, 16) }))
if (values.json)
  console.log(JSON.stringify({ score, outcomes: Object.fromEntries(outcomes), days: Object.fromEntries(days), top }))
else {
  console.table(score)
  console.table([...days].sort().map(([day, d]) => ({ day, ...d, 'failed (%)': share(d.failed, d.calls) })))
  console.table(top.map((cause) => ({ ...cause, detail: cause.detail.slice(0, 90) })))
}
