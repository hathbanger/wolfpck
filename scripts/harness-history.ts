// One immutable snapshot per server and completed UTC day. Never rescore the reference day on comparison.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { installedRoot } from '../profile-fence/supervisor.mts'

const day = 86400000
type Deployment = { at: number; commit: string | null; dirty: boolean; source: 'ready' | 'requested' }
type Metrics = Record<string, number | string | null>
type Snapshot = {
  from: number
  to: number
  collected: number
  builds: Deployment[]
  cards: { harness: Metrics; permission: Metrics; care: { score: Metrics }; workshop: Metrics }
}

function lines(file: string) {
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []
}

export function deployments(root: string, from: number, to: number) {
  const starts: Deployment[] = lines(join(root, 'server', 'deployments.jsonl')).map(({ at, commit, dirty }) => ({
    at,
    commit,
    dirty,
    source: 'ready',
  }))
  const first = Math.min(...starts.map((row) => row.at))
  for (const { at, to: commit } of lines(join(root, 'console', 'engineer', 'deploys.jsonl'))) {
    if (at < first) starts.push({ at, commit, dirty: false, source: 'requested' })
  }
  const earlier = starts.filter((row) => row.at < to).sort((a, b) => a.at - b.at)
  const active = earlier.findLastIndex((row) => row.at <= from)
  return earlier.slice(Math.max(active, 0))
}

function tag(row: Snapshot) {
  const tags = row.builds.map(
    (b) => (b.commit ?? 'unknown') + (b.dirty ? ' (dirty)' : '') + (b.source === 'requested' ? ' (requested)' : ''),
  )
  if (!row.builds.length || row.builds[0].at > row.from) tags.unshift('unknown')
  return { date: new Date(row.from).toISOString().slice(0, 10), builds: [...new Set(tags)] }
}

function dateStart(date: string) {
  const time = Date.parse(date + 'T00:00:00Z')
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date)
    throw Error('Use a UTC date YYYY-MM-DD.')
  return time
}

export function reference(rows: Snapshot[], key: string, current: Snapshot) {
  if (key.includes('-')) return rows.find((row) => row.from === dateStart(key))
  if (!/^[0-9a-f]{7,40}$/.test(key)) throw Error('Use a date or at least seven hex digits of a deployed commit.')
  const matches = (b: Deployment) =>
    b.source === 'ready' && !b.dirty && b.commit && (b.commit.startsWith(key) || key.startsWith(b.commit))
  const older = rows.filter((row) => row.to <= current.from && row.builds.some(matches)).sort((a, b) => b.from - a.from)
  const ids = older
    .flatMap((row) => row.builds.filter(matches).map((b) => b.commit!))
    .sort((a, b) => b.length - a.length)
  if (ids.some((id) => !ids[0].startsWith(id))) throw Error('Ambiguous commit. Select a date.')
  return older[0]
}

export function compare(before: Snapshot, after: Snapshot) {
  if (before.to - before.from !== after.to - after.from || before.from >= before.to)
    throw Error('Choose equal-length windows.')
  if (before.to > after.from) throw Error('Choose an earlier, non-overlapping window.')
  const rows = []
  for (const card of ['harness', 'permission', 'care', 'workshop'] as const) {
    const metrics = (s: Snapshot) => (card === 'care' ? s.cards.care.score : s.cards[card])
    const left = metrics(before),
      right = metrics(after)
    for (const metric of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (
        [
          'from',
          'to',
          'stops',
          'Pull requests under care now',
          'Questions waiting on you now',
          'Oldest question, hours',
          'Refusal sites in the code',
          'Wording rules in the code',
        ].includes(metric) ||
        metric.startsWith('Habits ')
      )
        continue
      rows.push({
        card,
        metric,
        before: left[metric] ?? null,
        beforeOwnerJobs: before.cards.harness['Jobs the owner started'],
        after: right[metric] ?? null,
        afterOwnerJobs: after.cards.harness['Jobs the owner started'],
        ...(card === 'care' && { beforeCareJobs: left['Care jobs'], afterCareJobs: right['Care jobs'] }),
        ...(card === 'permission' && { beforeCases: left.cases, afterCases: right.cases }),
      })
    }
  }
  return { before: tag(before), after: tag(after), rows }
}

function collect(base: string, from: number): Snapshot {
  const to = from + day
  const run = (name: string, ...extra: string[]) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          join(import.meta.dirname, name + '-scorecard.ts'),
          base,
          '--from',
          new Date(from).toISOString(),
          '--to',
          new Date(to).toISOString(),
          '--json',
          ...extra,
        ],
        { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' },
      ),
    )
  const cards = {
    harness: run('harness'),
    permission: run('permission'),
    care: run('care', '--top', '0'),
    workshop: run('workshop'),
  }
  return { from, to, collected: Date.now(), builds: deployments(dirname(base), from, to), cards }
}

// The individual scorecard CLIs can compare their own metrics from saved snapshots.
export function compareIfRequested(card: keyof Snapshot['cards']) {
  if (!process.argv.slice(2).some((arg) => arg === '--compare' || arg.startsWith('--compare='))) return
  main(card)
  process.exit(0)
}

function main(card?: keyof Snapshot['cards']) {
  const {
    values,
    positionals: [packs],
  } = parseArgs({
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      store: { type: 'string' },
      date: { type: 'string' },
      compare: { type: 'string' },
      json: { type: 'boolean' },
      quiet: { type: 'boolean' },
    },
  })
  const root = packs ? undefined : installedRoot()
  if (!packs && !root) throw Error('Give the Packs directory or run beside the installed server.')
  const base = realpathSync(packs ?? join(root!, 'packs'))
  if (values.date && (values.from || values.to)) throw Error('Use either --date or a UTC window.')
  const from = values.from
    ? Date.parse(values.from)
    : values.to
      ? Date.parse(values.to) - day
      : values.date
        ? dateStart(values.date)
        : Math.floor(Date.now() / day) * day - day
  if (!Number.isFinite(from) || from % day !== 0 || (values.to && Date.parse(values.to) !== from + day))
    throw Error('Choose a single UTC day for saved comparisons.')
  if (from + day > Date.now()) throw Error('Choose a completed UTC day.')
  const file = resolve(values.store ?? join(homedir(), '.wolfpack', 'harness-eval', 'scorecards.sqlite'))
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file, { readOnly: !!card, timeout: 5000 })
  try {
    if (!card)
      db.exec('create table if not exists scorecards(base text, start integer, snapshot text, primary key(base,start))')
    const get = () =>
      db.prepare('select snapshot from scorecards where base=? and start=?').get(base, from)?.snapshot as
        string | undefined
    if (!get()) {
      if (card) throw Error('Collect this day with harness-history.ts first.')
      const row = collect(base, from)
      db.prepare('insert into scorecards values(?,?,?) on conflict(base,start) do nothing').run(
        base,
        from,
        JSON.stringify(row),
      )
    }
    const current: Snapshot = JSON.parse(get()!)
    if (values.compare !== undefined) {
      const rows = db
        .prepare('select snapshot from scorecards where base=?')
        .all(base)
        .map((row) => JSON.parse(String(row.snapshot)))
      const prior = reference(rows, values.compare, current)
      if (!prior) throw Error('No matching earlier scorecard. Collect the reference date first.')
      const result = compare(prior, current)
      if (card) result.rows = result.rows.filter((row) => row.card === card)
      if (values.json) console.log(JSON.stringify(result))
      else {
        console.log(result.before, result.after)
        console.table(result.rows)
      }
    } else if (!values.quiet) console.log(values.json ? JSON.stringify(current) : tag(current))
  } finally {
    db.close()
  }
}
if (import.meta.main) main()
