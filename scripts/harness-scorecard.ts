// Measure how often the harness gets in an agent's way. Opens each Pack read-only, so it is safe beside a live server.
// node scripts/harness-scorecard.ts <packs directory> [--from <ISO time>] [--to <ISO time>] [--json]
// For saved days use --compare <commit-or-date> [--date YYYY-MM-DD] [--store FILE].
import { compareIfRequested } from './harness-history.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

compareIfRequested('harness')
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
  screenCalls: 0,
  screenFailures: 0,
  screened: 0,
  replaced: 0,
  stillSettled: 0,
  overruled: 0,
  jobs: 0,
  alone: 0,
  completedAlone: 0,
  slow: 0,
}
const waits: number[] = []
let stalled = 0
let stalledAsking = 0
const refusals = new Map<string, number>()
const stops = new Map<string, { stops: number; resumed: number }>()
const resumeWaits: number[] = []
let unproven = 0
const pull = {
  calls: 0,
  errors: 0,
  failed: 0,
  blocked: 0,
  pushes: 0,
  untested: 0,
  untestedFailed: 0,
  untestedKnown: 0,
  ports: 0,
}
const types = { checked: 0, held: 0, left: 0, pushedAsIs: 0, ms: 0 }

// Stops recorded before Wolfpack kept their cause have only their text.
const olderCauses: [string, RegExp][] = [
  ['signed-out', /^Sign in (with|to|again)|sign-in expired/],
  ['unproven', /^Goal not yet verified/],
  ['allowance', /allowance exhausted|model-call or runtime budget/],
  ['backup-revoked', /^The previous fallback is no longer/],
  ['usage-limit', /usage limit/],
  ['sources-changed', /^Shared knowledge changed|^A shared note used to write/],
  ['provider', /before returning a complete reply|^Codex disconnected|timed out$|^Another Codex turn/],
  ['unassigned', /was not permitted to assign work/],
]
const olderCause = (text: string) => olderCauses.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other'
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
  const screen = rows(
    "select count(*) calls,coalesce(sum(outcome!='ok'),0) failures from model_usage where surface='question-screen' and at>=? and at<?",
    from,
    to,
  )[0]
  total.screenCalls += screen.calls
  total.screenFailures += screen.failures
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
      if (row.state === 'replaced') total.replaced++
      if (row.state === 'screened') total.stillSettled++
      continue
    }
    total.questions++
    if (row.answered) waits.push(row.answered - row.at)
    else total.unanswered++
    asked.set(row.root, [...(asked.get(row.root) ?? []), row.at])
  }
  for (const { root, completed } of rows(
    `select t.root,min(t.state='completed') completed from tasks t join events e on e.task=t.id and e.thread=t.thread and e.author='owner' and e.kind='text'
      where t.parent is null and e.at>=? and e.at<? group by t.root`,
    from,
    to,
  )) {
    const work = (spans.get(root) ?? []).sort(([a], [b]) => a - b)
    if (!work.length) continue
    total.jobs++
    const questions = asked.get(root) ?? []
    if (!questions.length) {
      total.alone++
      if (completed) total.completedAlone++
    }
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
  const known = rows("select 1 from sqlite_master where name='run_stops'").length
  const recorded = known
    ? rows('select task,epoch,cause,at,resumed from run_stops where at>=? and at<? order by task,epoch', from, to)
    : []
  const events = rows(
    `select e.task,e.thread,e.at,e.kind,json_extract(e.body,'$.cause') cause,json_extract(e.body,'$.text') text,
      json_extract(e.body,'$.decision') decision,json_extract(e.body,'$.reason') reason,t.state
      from events e join tasks t on t.id=e.task where e.author='system' and e.kind in ('error','model_recovery') and e.at>=? and e.at<?`,
    from,
    to,
  ).filter((e) => e.kind === 'error' || e.decision !== 'held')
  const ended = new Set<string>()
  const count = (cause: string, wait?: number) => {
    const row = stops.get(cause) ?? { stops: 0, resumed: 0 }
    row.stops++
    if (wait !== undefined) {
      row.resumed++
      resumeWaits.push(wait)
    }
    stops.set(cause, row)
  }
  for (let i = 0; i < recorded.length; i++) {
    const { task, cause, at } = recorded[i]
    if (cause === 'unproven') continue
    // Checking whether a plan works again is part of the same wait.
    const same = (next?: Record<string, any>) =>
      next?.task === task && next?.cause === cause && next?.epoch === recorded[i].epoch + 1
    if (cause === 'signed-out' || cause === 'usage-limit') while (same(recorded[i + 1])) i++
    count(cause, recorded[i].resumed ? recorded[i].resumed - at : undefined)
  }
  for (const e of events) {
    const cause =
      e.cause ??
      (e.kind === 'error' ? olderCause(e.text ?? '') : e.reason === 'signed-out' ? 'signed-out' : 'usage-limit')
    if (cause === 'unproven') {
      if (e.state !== 'completed') ended.add(e.task)
      continue
    }
    if (recorded.some((stop) => stop.task === e.task && Math.abs(stop.at - e.at) < 5000)) continue
    if (e.kind === 'model_recovery') {
      count(cause, 0)
      continue
    }
    const [next] = rows(
      `select at,author from events where rowid>(select max(rowid) from events where task=?1 and at=?3 and author='system') and (
        (thread=?2 and author='owner' and kind='text')
        or (task=?1 and author='system' and kind='outcome' and json_extract(body,'$.deckResumed') is not null
          and json_extract(body,'$.text')<>'Resumed from Clear the deck.')) order by rowid limit 1`,
      e.task,
      e.thread,
      e.at,
    )
    count(cause, next?.author === 'system' ? next.at - e.at : undefined)
  }
  unproven += ended.size
  const has = (table: string) => rows('select 1 from sqlite_master where name=?', table).length > 0
  if (has('pr_tool_calls'))
    for (const { outcome, n } of rows(
      'select outcome,count(*) n from pr_tool_calls where at>=? and at<? group by outcome',
      from,
      to,
    )) {
      pull.calls += n
      if (outcome === 'tests_failed') pull.failed += n
      else if (outcome === 'tests_blocked') pull.blocked += n
      else if (outcome !== 'ok' && outcome !== 'types_failed') pull.errors += n
    }
  if (has('toolkit_failure_reasons'))
    pull.ports += rows(
      `select count(*) n from toolkit_failure_reasons r join kit_activity a on a.id=r.invocation
        where r.reason='test-port-blocked' and a.at>=? and a.at<?`,
      from,
      to,
    )[0].n
  if (has('pr_push_tests'))
    for (const push of rows('select passed,left_to_ci,ci from pr_push_tests where at>=? and at<?', from, to)) {
      pull.pushes++
      if (push.passed || !push.left_to_ci) continue
      pull.untested++
      if (push.ci) pull.untestedKnown++
      if (push.ci === 'failed') pull.untestedFailed++
    }
  if (has('push_type_checks'))
    for (const push of rows(
      "select state,held,head,ms from push_type_checks where at>=? and at<? and state!='none'",
      from,
      to,
    )) {
      types.checked++
      types.ms += push.ms
      if (push.held) types.held++
      if (push.state === 'left') types.left++
      if (push.state === 'errors' && push.head) types.pushedAsIs++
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
  'Jobs that asked the owner': total.jobs - total.alone,
  'Jobs completed by collection with no owner question (%)': round(
    (100 * total.completedAlone) / Math.max(1, total.jobs),
  ),
  'Jobs with no question sent to the owner (%)': round((100 * total.alone) / Math.max(1, total.jobs)),
  'Jobs over an hour (%)': round((100 * total.slow) / Math.max(1, total.jobs)),
  'Hours stalled per job': round(stalled / hour / Math.max(1, total.jobs), 2),
  'Hours stalled around a question': round(stalledAsking / hour),
  'Questions per day': round(total.questions / days),
  'Questions never answered': total.unanswered,
  'Question screening model calls': total.screenCalls,
  'Unsuccessful question screening calls': total.screenFailures,
  'Questions initially settled by screening': total.screened,
  'Screened questions asked again by the agent': total.replaced,
  'Questions still settled without the owner': total.stillSettled,
  'Settled questions the owner overruled': total.overruled,
  'Median minutes to an answer': round(middle(waits) / 60_000),
  'Error stops per day': round(total.errors / days),
  'Stops that resumed without a person (%)': round(
    (100 * resumeWaits.length) /
      Math.max(
        1,
        [...stops.values()].reduce((n, row) => n + row.stops, 0),
      ),
  ),
  'Median minutes from stop to resume': round(middle(resumeWaits) / 60_000),
  'Median minutes when it had to wait': round(middle(resumeWaits.filter((wait) => wait > 5000)) / 60_000),
  'Goals ended without proof': unproven,
  'Pull request tool calls': pull.calls,
  'Pull request tool errors (%)': round((100 * pull.errors) / Math.max(1, pull.calls)),
  'Pull request tries whose test failed': pull.failed,
  'Pull request tries whose test could not run': pull.blocked,
  'Test runs stopped by a blocked local port': pull.ports,
  'Pull request pushes': pull.pushes,
  'Pushes where every named test was left to CI': pull.untested,
  'Those with a CI result': pull.untestedKnown,
  'Those where CI failed': pull.untestedFailed,
  'Pushed versions with types to check': types.checked,
  'Minutes spent checking types per day': round(types.ms / 60_000 / days),
  'Those held for type errors': types.held,
  'Those left to CI': types.left,
  'Those pushed with known type errors': types.pushedAsIs,
  'Refusal sites in the code': refusalSites,
  'Wording rules in the code': wordingRules,
}
const byCause = Object.fromEntries([...stops].sort(([, a], [, b]) => b.stops - a.stops))
if (values.json) console.log(JSON.stringify({ ...score, stops: byCause }))
else {
  console.table(score)
  console.table(byCause)
  console.table(
    [...refusals]
      .sort(([, a], [, b]) => b - a)
      .slice(0, 8)
      .map(([tool, refused]) => ({ tool, refused })),
  )
}
