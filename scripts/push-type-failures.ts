// Of the versions agents pushed, how many then failed CI on a type error? Before the check at push time: 24 of 800 in 14 days.
// node scripts/push-type-failures.ts <packs directory> [--from <ISO time>]
// Reads the Packs without writing, and GitHub through gh. Pushes made with git push in a command are not recorded, so not counted.
import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs, promisify } from 'node:util'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { from: { type: 'string' } } })
const [base] = positionals
if (!base) throw Error('Give the directory that holds the Packs.')
const from = values.from ? Date.parse(values.from) : Date.now() - 7 * 86_400_000
const gh = async (...args: string[]) =>
  (await promisify(execFile)('gh', ['api', ...args], { maxBuffer: 256 * 1024 * 1024 })).stdout

type Push = { repository: string; head: string; state: string }
const pushes = new Map<string, Push>()
for (const pack of readdirSync(base)) {
  const file = join(base, pack, 'state.sqlite')
  if (!existsSync(file)) continue
  const db = new DatabaseSync(file, { readOnly: true })
  if (db.prepare("select 1 from sqlite_master where name='push_type_checks'").get())
    for (const row of db
      .prepare('select repository,head,state from push_type_checks where head is not null and pushed>=?')
      .all(from) as Push[])
      pushes.set(row.repository + row.head, row)
  db.close()
}

type Job = { id: number; name: string; conclusion: string | null; app: { slug: string } }
const typeError = /\berror TS\d{4,5}\b|\bType error:/
const score: Record<string, { pushed: number; 'failed on types': number; 'log unreadable': number }> = {}
for (const { repository, head, state } of pushes.values()) {
  const row = (score[state] ??= { pushed: 0, 'failed on types': 0, 'log unreadable': 0 })
  row.pushed++
  let unread = false
  let failed = false
  const checks = await gh(`repos/${repository}/commits/${head}/check-runs?per_page=100`).then(
    (text) => JSON.parse(text).check_runs as Job[],
    () => ((unread = true), []),
  )
  for (const job of checks) {
    if (failed || job.conclusion !== 'failure' || job.app.slug !== 'github-actions') continue
    await gh('--allow-escape-sequences', `repos/${repository}/actions/jobs/${job.id}/logs`).then(
      (log) => (failed = typeError.test(log)),
      () => (unread = true),
    )
  }
  if (failed) row['failed on types']++
  else if (unread) row['log unreadable']++
}
console.table(score)
