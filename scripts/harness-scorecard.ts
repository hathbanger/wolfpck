// Measure how often the harness gets in an agent's way. Opens each Pack read-only, so it is safe beside a live server.
// node scripts/harness-scorecard.ts <packs directory> [--from <ISO time>] [--to <ISO time>] [--json]
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { from: { type: 'string' }, to: { type: 'string' }, json: { type: 'boolean' } },
})
const [base] = positionals
if (!base) throw Error('Give the directory that holds the Packs.')
const to = values.to ? Date.parse(values.to) : Date.now()
const from = values.from ? Date.parse(values.from) : to - 7 * 86_400_000
if (!(from < to)) throw Error('Choose a --from time earlier than --to.')

const hour = 3_600_000
const pause = 3 * 60_000
const total = {
  calls: 0,
  denied: 0,
  errors: 0,
  questions: 0,
  unanswered: 0,
  screened: 0,
  overruled: 0,
  jobs: 0,
  alone: 0,
  slow: 0,
}
const waits: number[] = []
let stalled = 0
let stalledAsking = 0
const refusals = new Map<string, number>()
const middle = (list: number[], at = 0.5) => list.sort((a, b) => a - b)[Math.floor(list.length * at)] ?? 0

for (const entry of readdirSync(base, { withFileTypes: true })) {
  const file = join(base, entry.name, 'state.sqlite')
  if (!entry.isDirectory() || !existsSync(file)) continue
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
  const rows = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as Record<string, any>[]
  const spans = new Map<string, [number, number][]>()
  for (const row of rows('select root,tool,at,finished,outcome from kit_activity where at>=? and at<?', from, to)) {
    total.calls++
    if (row.outcome === 'denied') {
      total.denied++
      refusals.set(row.tool, (refusals.get(row.tool) ?? 0) + 1)
    }
    spans.set(row.root, [...(spans.get(row.root) ?? []), [row.at, Math.min(row.finished ?? row.at, to)]])
  }
  total.errors += rows("select count(*) n from events where kind='error' and at>=? and at<?", from, to)[0].n
  const asked = new Map<string, number[]>()
  for (const row of rows(
    `select t.root,c.state,json_extract(c.scope,'$.screen.decision') screen,min(e.at) at,(select min(a.at) from events a where a.author='owner' and json_extract(a.body,'$.request')=c.id) answered
      from cards c join tasks t on t.id=c.task join events e on e.task=t.id and e.kind='card' and json_extract(e.body,'$.id')=c.id
      where c.kind='input' group by c.id having min(e.at)>=? and min(e.at)<?`,
    from,
    to,
  )) {
    if (row.screen) {
      total.screened++
      if (row.state === 'submitted') total.overruled++
      continue
    }
    total.questions++
    if (row.answered) waits.push(row.answered - row.at)
    else total.unanswered++
    asked.set(row.root, [...(asked.get(row.root) ?? []), row.at])
  }
  for (const { root } of rows(
    `select distinct t.root from tasks t join events e on e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
      where t.parent is null and e.at>=? and e.at<?`,
    from,
    to,
  )) {
    const work = (spans.get(root) ?? []).sort(([a], [b]) => a - b)
    if (!work.length) continue
    total.jobs++
    const questions = asked.get(root) ?? []
    if (!questions.length) total.alone++
    let busyUntil = work[0][1]
    for (const [start, end] of work.slice(1)) {
      if (start - busyUntil > pause) {
        stalled += start - busyUntil
        if (questions.some((at) => at >= busyUntil - pause && at <= start)) stalledAsking += start - busyUntil
      }
      busyUntil = Math.max(busyUntil, end)
    }
    if (busyUntil - work[0][0] > hour) total.slow++
  }
  db.close()
}

const sources = execFileSync('git', ['ls-files', 'runtime/*.ts', 'runtime/**/*.ts'], { encoding: 'utf8' })
  .trim()
  .split('\n')
let refusalSites = 0
let wordingRules = 0
for (const file of new Set(sources)) {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  refusalSites += text.match(/KitError\(\s*'denied'/g)?.length ?? 0
  for (const [pattern] of text.matchAll(/\/(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\n\\[])+\/[a-z]*i[a-z]*/g))
    if (/\\[bs]/.test(pattern) && (pattern.replace(/\\[a-z]/g, '').match(/[a-z]{3,}/g)?.length ?? 0) >= 3)
      wordingRules++
}

const days = (to - from) / 86_400_000
const round = (value: number, places = 1) => Number(value.toFixed(places))
const score = {
  from: new Date(from).toISOString(),
  to: new Date(to).toISOString(),
  'Tool calls': total.calls,
  'Refusals per 1,000 calls': round((1000 * total.denied) / Math.max(1, total.calls)),
  'Jobs the owner started': total.jobs,
  'Finished or running without asking (%)': round((100 * total.alone) / Math.max(1, total.jobs)),
  'Jobs over an hour (%)': round((100 * total.slow) / Math.max(1, total.jobs)),
  'Hours stalled per job': round(stalled / hour / Math.max(1, total.jobs), 2),
  'Hours stalled around a question': round(stalledAsking / hour),
  'Questions per day': round(total.questions / days),
  'Questions never answered': total.unanswered,
  'Questions settled without the owner': total.screened,
  'Settled questions the owner overruled': total.overruled,
  'Median minutes to an answer': round(middle(waits) / 60_000),
  'Error stops per day': round(total.errors / days),
  'Refusal sites in the code': refusalSites,
  'Wording rules in the code': wordingRules,
}
if (values.json) console.log(JSON.stringify(score))
else {
  console.table(score)
  console.table(
    [...refusals]
      .sort(([, a], [, b]) => b - a)
      .slice(0, 8)
      .map(([tool, refused]) => ({ tool, refused })),
  )
}
