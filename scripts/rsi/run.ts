import { mkdirSync, writeFileSync, renameSync, realpathSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { evaluate } from './evaluate.ts'
import { record, type Evidence } from './ledger.ts'
import { render } from './render.ts'

function publish(path: string, body: string) {
  const temp = path + '.' + randomUUID()
  try {
    writeFileSync(temp, body, { mode: 0o600, flag: 'wx' })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

const { values } = parseArgs({ options: { packs: { type: 'string' }, out: { type: 'string' } } })
if (!values.packs) throw Error('Supply --packs with the directory containing the Pack folders.')
const packs = realpathSync(values.packs)
const out = resolve(values.out ?? join(homedir(), '.wolfpack/harness-eval/rsi'))
process.umask(0o077)
mkdirSync(out, { mode: 0o700, recursive: true })
const evidence: Evidence = { proposals: [], observations: [] }
const report = evaluate(packs, Date.now(), evidence)
const id = createHash('sha256').update(packs).digest('hex').slice(0, 20)
const db = new DatabaseSync(join(out, 'history-' + id + '.sqlite'), { timeout: 5000 })
try {
  const at = Date.now()
  const journal = record(db, evidence, at)
  const html = render(report, journal)
  db.exec('create table if not exists snapshots(bucket integer primary key, at integer, report text)')
  const data = JSON.stringify({ ...report, journal })
  db.prepare('insert or ignore into snapshots values(?,?,?)').run(Math.floor(at / 900000), at, data)
  publish(join(out, 'latest.json'), data + '\n')
  publish(join(out, 'index.html'), html)
  console.log(
    new Date(at).toISOString(),
    report.sources,
    'Packs,',
    journal.pending,
    'pending forecasts,',
    journal.hits + journal.cleared,
    'scored.',
  )
} finally {
  db.close()
}
