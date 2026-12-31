// Measure whether the Workshop is helping. Opens each Pack read-only, so it is safe to run beside a live server.
// node scripts/workshop-scorecard.ts <packs directory> [--from <ISO time>] [--to <ISO time>] [--json]
// For saved days use --compare <commit-or-date> [--date YYYY-MM-DD] [--store FILE].
import { compareIfRequested } from './harness-history.ts'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { terminalDenials } from '../runtime/workshop/terminal-denials.ts'
import { habitResults } from '../runtime/workshop/home.ts'
import type { Pack } from '../runtime/store.ts'

compareIfRequested('workshop')
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { from: { type: 'string' }, to: { type: 'string' }, json: { type: 'boolean' } },
})
const [base] = positionals
if (!base) throw Error('Give the directory that holds the Packs.')
const to = values.to ? Date.parse(values.to) : Date.now()
const from = values.from ? Date.parse(values.from) : to - 7 * 86_400_000
if (!(from < to)) throw Error('Choose a --from time earlier than --to.')

const entries = readdirSync(base, { withFileTypes: true }).filter(
  (entry) => entry.isDirectory() && existsSync(join(base, entry.name, 'state.sqlite')),
)

const open = entries.map(
  (entry) => new DatabaseSync(join(base, entry.name, 'state.sqlite'), { readOnly: true, timeout: 5000 }),
)
const db = open.find((d) => d.prepare("select 1 from sqlite_master where name='workshop_identity'").get())
if (!db) throw Error('No Workshop in that directory.')
const rows = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as Record<string, any>[]
const one = (sql: string, ...args: (string | number)[]) => rows(sql, ...args)[0]
const share = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) + '%' : 'none yet')

const uses = one(
  `select count(*) used,coalesce(sum(outcome='applied'),0) worked,coalesce(sum(outcome='failed'),0) failed from skill_uses where at>=? and at<?`,
  from,
  to,
)
const { totals } = habitResults({ rows } as unknown as Pack, to)
const blocks = rows(
  `select coalesce(target_resource,reported_resource) resource,count(*) n from workshop_permission_cases
  where mode='repair' and created>=? and created<? group by 1 order by n desc`,
  from,
  to,
)
const cases = blocks.reduce((sum, row) => sum + row.n, 0)
const byId = new Map(open.map((d, i) => [entries[i].name, d]))
const terminal = terminalDenials({ rows } as Pick<Pack, 'rows'>, from, to, (id) => {
  const target = byId.get(id)
  return target && { rows: (sql, ...args) => target.prepare(sql).all(...args) }
})
const repeated = blocks.filter(
  (row) => row.resource && (row.resource === 'computer.terminal' ? terminal.distinct : row.n) >= 3,
)
const handoffs = one(
  `select count(*) returned,coalesce(sum(resumed=1),0) resumed from workshop_owner_handoffs where returned>=? and returned<?`,
  from,
  to,
)
const waiting = rows(
  `select min(e.at) asked from cards c join tasks t on t.id=c.task join roots r on r.id=t.root
  left join events e on e.task=t.id and e.kind='card' and json_extract(e.body,'$.id')=c.id
  where c.kind='input' and c.state='pending' and t.state='waiting_for_input' and r.cancelled=0 group by c.id`,
)
const oldest = Math.min(...waiting.map((row) => row.asked ?? Infinity))

const score = {
  'Habits switched on': totals.active,
  'Habits working': `${totals.working} (${share(totals.working, totals.active)})`,
  'Habits not helping': totals.struggling,
  'Habits never used': `${totals.unused} (${share(totals.unused, totals.active)})`,
  'Habit uses reported as working': `${uses.worked} of ${uses.worked + uses.failed} (${share(uses.worked, uses.worked + uses.failed)})`,
  'Repair cases': cases,
  'Terminal repair cases': terminal.cases,
  'Distinct confirmed terminal denials': terminal.distinct,
  'Terminal cases without matching denial in window': terminal.unconfirmed,
  'Cases for tools meeting repeat threshold': `${repeated.reduce((sum, row) => sum + row.n, 0)} (${share(
    repeated.reduce((sum, row) => sum + row.n, 0),
    cases,
  )})`,
  'Most repair cases above threshold': repeated[0] ? `${repeated[0].resource} (${repeated[0].n})` : 'none',
  'Handoffs picked back up': `${handoffs.resumed} of ${handoffs.returned} (${share(handoffs.resumed, handoffs.returned)})`,
  'Questions waiting on you now': waiting.length,
  'Oldest question, hours': Number.isFinite(oldest) ? Math.round((Date.now() - oldest) / 3_600_000) : 'none',
}
if (values.json)
  console.log(JSON.stringify({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), ...score }))
else {
  console.log(`Workshop scorecard, ${new Date(from).toISOString()} to ${new Date(to).toISOString()}`)
  console.table(score)
}
for (const d of open) d.close()
