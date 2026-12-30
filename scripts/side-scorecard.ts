// Measure whether long work runs beside the chat. Opens each Pack read-only, so it is safe beside a live server.
// node scripts/side-scorecard.ts <packs directory> [--from <ISO time>] [--to <ISO time>] [--json]
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { longJobMs } from '../runtime/side-sessions.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { from: { type: 'string' }, to: { type: 'string' }, json: { type: 'boolean' } },
})
const [base] = positionals
if (!base) throw Error('Give the directory that holds the Packs.')
const to = values.to ? Date.parse(values.to) : Date.now()
const from = values.from ? Date.parse(values.from) : to - 86_400_000
if (!(from < to)) throw Error('Choose a --from time earlier than --to.')

type Row = Record<string, any>
const at = (list: number[], part: number) =>
  list.length ? list.sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * part))]! : null
const seconds = (ms: number | null) => (ms === null ? null : Math.round(ms / 100) / 10)

function score(jobs: Row[], waits: Row[], sides: Row[], tokens: number) {
  const long = jobs.filter((job) => job.ms > longJobMs)
  const delay = waits.map((row) => row.started - row.sent)
  const calls = jobs.reduce((sum, job) => sum + job.calls, 0)
  const met = sides.filter((side) => side.met === 1).length
  return {
    'long jobs': long.length,
    'ran aside': long.filter((job) => job.aside).length,
    'median wait s': seconds(at(delay, 0.5)),
    'p90 wait s': seconds(at(delay, 0.9)),
    messages: delay.length,
    'goals met': met,
    'ended unmet': sides.filter((side) => side.met === 0).length,
    'failed calls %': calls ? Math.round((1000 * jobs.reduce((sum, job) => sum + job.failed, 0)) / calls) / 10 : null,
    'tokens per met goal': met ? Math.round(tokens / met) : null,
  }
}

const result: Row[] = []
for (const entry of readdirSync(base, { withFileTypes: true })) {
  const file = join(base, entry.name, 'state.sqlite')
  if (!entry.isDirectory() || !existsSync(file)) continue
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
  const rows = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as Row[]
  const has = (table: string) => rows("select 1 from sqlite_master where type='table' and name=?", table).length > 0
  const pack = rows('select name from pack')[0]!.name
  if (has('side_sessions')) {
    const names = new Map(rows('select id,name from agents').map(({ id, name }) => [id, name]))
    // A job counts as aside when it is a side session's own or an issue build, which both leave the chat free.
    const jobs = rows(
      `select t.owner member,max(coalesce(k.finished,k.at))-min(k.at) ms,count(*) calls,
          sum(k.outcome not in ('ok','running')) failed,
          exists(select 1 from side_sessions s where s.thread=t.thread and s.root=t.root) or
          exists(select 1 from issue_build_tasks b where b.task=t.id) aside
        from kit_activity k join segments g on g.id=k.run join tasks t on t.id=g.task where k.at>=? and k.at<? group by t.id`,
      from,
      to,
    )
    const waits = has('message_starts')
      ? rows('select * from message_starts where started is not null and sent>=? and sent<?', from, to)
      : []
    const met = rows("select count(*) n from pragma_table_info('side_sessions') where name='met'")[0]!.n
    const sides = rows(
      `select member,root,${met ? 'met' : 'null met'} from side_sessions where closed>=? and closed<?`,
      from,
      to,
    )
    const used = new Map(
      rows(
        'select root,sum(total) total from model_usage where root in (select root from side_sessions) group by root',
      ).map(({ root, total }) => [root, total]),
    )
    for (const member of new Set([...jobs, ...waits, ...sides].map((row) => row.member))) {
      const of = (list: Row[]) => list.filter((row) => row.member === member)
      const own = of(sides)
      const tokens = own.reduce((sum, side) => sum + (used.get(side.root) ?? 0), 0)
      result.push({ pack, agent: names.get(member) ?? member, ...score(of(jobs), of(waits), own, tokens) })
    }
  }
  db.close()
}
result.sort((a, b) => b['long jobs'] - a['long jobs'])
if (values.json) console.log(JSON.stringify({ from, to, agents: result }, null, 2))
else {
  console.table(result.filter((row) => row['long jobs'] || row.messages || row['goals met'] || row['ended unmet']))
  const sum = (key: string) => result.reduce((total, row) => total + row[key], 0)
  console.log(`${sum('ran aside')} of ${sum('long jobs')} jobs over ${longJobMs / 60_000} minutes ran beside the chat.`)
}
