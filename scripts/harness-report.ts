import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

type Counts = Record<string, number>
const day = 86_400_000
// Older releases recorded one sentence for every unexpected failure.
const unexplained = /^Provider unavailable\. Inspect|hit an internal Wolfpack error/
const malformed = /^(?:Correct ([\w.]+) input \((.*)\)|Check the input fields)/s

const add = (counts: Counts, key: string, n = 1) => {
  counts[key] = (counts[key] ?? 0) + n
}
const share = (part: number, whole: number) => (whole ? Math.round((1000 * part) / whole) / 10 : 0)

/** Counts how tool calls and model turns ended. Reads outcomes, tool names and field names, never messages or inputs. */
export function harnessReport(root: string, options: { days?: number; now?: number } = {}) {
  const now = options.now ?? Date.now()
  const since = now - (options.days ?? 14) * day
  const jobs = { measured: 0, finished: 0, tokens: 0, unfinishedTokens: 0 }
  const skipped: string[] = []
  const effects: Record<string, { total: number; afterOutside: number; direct: number; sources: Counts }> = {}
  const asks = { actions: 0, alreadyRequested: 0, jobsAsked: 0 }
  const checks = { recorded: 0, passed: 0, rerunByTeammate: 0 }
  const outcomes: Counts = {},
    failedTools: Counts = {},
    unexplainedTools: Counts = {},
    fields: Counts = {},
    edits: Counts = {}
  const calls: Counts = {},
    turns: Record<string, { turns: number; input: number; cached: number; output: number }> = {}
  let packs = 0,
    rejected = 0,
    fingerprinted = 0,
    repeated = 0,
    budgetStops = 0,
    accessDenied = 0,
    githubLimited = 0
  for (const id of readdirSync(join(root, 'packs'))) {
    const file = join(root, 'packs', id, 'state.sqlite')
    if (!existsSync(file)) {
      skipped.push('no Pack database')
      continue
    }
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
      const tables = new Set(
        db
          .prepare("select name from sqlite_master where type='table'")
          .all()
          .map((row) => row.name),
      )
      if (!tables.has('kit_activity') || !tables.has('toolkit_failures')) {
        skipped.push('no tool history')
        continue
      }
      const scoped = tables.has('dexter_scopes')
      const seen = new Set<string>()
      const rows = db
        .prepare(
          `select a.run,a.tool,a.outcome,f.detail,${scoped ? 's.scope' : 'null'} scope from kit_activity a
        left join toolkit_failures f on f.invocation=a.id ${scoped ? 'left join dexter_scopes s on s.invocation=a.id' : ''}
        where a.at>=? and a.at<? order by a.at`,
        )
        .iterate(since, now) as Iterable<Record<string, string | null>>
      for (const { run, tool, outcome, detail, scope } of rows) {
        add(outcomes, outcome!)
        add(calls, tool!)
        if (tool === 'workspace.edit') add(edits, outcome!)
        if (outcome === 'ok' || outcome === 'cancelled') continue
        add(failedTools, tool!)
        const text = detail ?? ''
        if (unexplained.test(text)) add(unexplainedTools, tool!)
        if (/^GitHub denied this read/.test(text)) accessDenied++
        if (/reached its request limit/.test(text)) githubLimited++
        const input = malformed.exec(text)
        if (input) {
          rejected++
          for (const part of (input[2] ?? '').split('. ').filter(Boolean)) {
            const field = /^([\w.[\]]+) (.*)$/.exec(part)
            if (field) add(fields, `${input[1]} ${field[1].replace(/\d+/g, '#')}: ${field[2].split(/[(;]/)[0].trim()}`)
          }
        }
        if (scope) {
          fingerprinted++
          const key = run + '\0' + tool + '\0' + scope
          if (seen.has(key)) repeated++
          seen.add(key)
        }
      }
      budgetStops += Number(
        db
          .prepare(
            `select count(*) n from events where at>=? and at<? and kind='error'
        and body like '%model-call or runtime budget%'`,
          )
          .get(since, now)!.n,
      )
      if (tables.has('outside_effects'))
        for (const row of db
          .prepare(
            `select o.effect,o.sources,o.direct,count(*) n from outside_effects o
          join kit_activity a on a.id=o.invocation where a.at>=? and a.at<? group by 1,2,3`,
          )
          .all(since, now)) {
          const total = (effects[String(row.effect)] ??= { total: 0, afterOutside: 0, direct: 0, sources: {} })
          const sources = JSON.parse(String(row.sources)) as string[]
          total.total += Number(row.n)
          if (sources.length) total.afterOutside += Number(row.n)
          if (row.direct) total.direct += Number(row.n)
          for (const source of sources) add(total.sources, source, Number(row.n))
        }
      if (tables.has('outside_asks')) {
        const row = db
          .prepare(
            `select count(*) actions,coalesce(sum(named),0) named,count(distinct case when named=0 then task end) jobs
          from outside_asks where at>=? and at<?`,
          )
          .get(since, now)!
        asks.actions += Number(row.actions)
        asks.alreadyRequested += Number(row.named)
        asks.jobsAsked += Number(row.jobs)
      }
      if (tables.has('check_receipts')) {
        const row = db
          .prepare(
            `select count(*) checks,sum(c.result='passed') passed,sum(exists(select 1 from check_receipts e
          join kit_activity b on b.id=e.invocation where b.root=a.root and b.member!=a.member and b.finished<=a.at and e.command=c.command
          and e.project=c.project and e.files=c.files and e.result='passed')) rerun
          from check_receipts c join kit_activity a on a.id=c.invocation where a.at>=? and a.at<?`,
          )
          .get(since, now)!
        checks.recorded += Number(row.checks)
        checks.passed += Number(row.passed ?? 0)
        checks.rerunByTeammate += Number(row.rerun ?? 0)
      }
      if (tables.has('model_usage')) {
        // A job is a whole root: its first task's state decides whether it finished. Checks of a watched PR are not jobs.
        for (const row of db
          .prepare(
            `select t.state='completed' done,count(*) jobs,sum(u.tokens) tokens from (
            select root,sum(total) tokens from model_usage where at>=? and at<? and root is not null group by root) u
          join tasks t on t.rowid=(select min(rowid) from tasks where root=u.root)
          where not exists(select 1 from github_watch_checks where task=t.id) group by 1`,
          )
          .all(since, now)) {
          jobs.measured += Number(row.jobs)
          jobs.tokens += Number(row.tokens)
          if (row.done) jobs.finished += Number(row.jobs)
          else jobs.unfinishedTokens += Number(row.tokens)
        }
        for (const row of db
          .prepare(
            `select provider,count(*) turns,sum(input) input,sum(cached) cached,sum(output) output
          from model_usage where at>=? and at<? group by provider`,
          )
          .all(since, now)) {
          const total = (turns[String(row.provider)] ??= { turns: 0, input: 0, cached: 0, output: 0 })
          for (const key of ['turns', 'input', 'cached', 'output'] as const) total[key] += Number(row[key] ?? 0)
        }
      }
      packs++
    } catch (error) {
      if ((error as { code?: string }).code !== 'ERR_SQLITE_ERROR') throw error
      skipped.push((error as Error).message)
    } finally {
      db?.close()
    }
  }
  const total = Object.values(calls).reduce((sum, n) => sum + n, 0)
  const failed = Object.values(failedTools).reduce((sum, n) => sum + n, 0)
  const vague = Object.values(unexplainedTools).reduce((sum, n) => sum + n, 0)
  const editTotal = Object.values(edits).reduce((sum, n) => sum + n, 0)
  return {
    from: new Date(since).toISOString(),
    to: new Date(now).toISOString(),
    packs,
    skipped,
    calls: total,
    failed,
    failedPercent: share(failed, total),
    outcomes,
    unexplained: { total: vague, tools: unexplainedTools },
    rejectedInputs: { total: rejected, percent: share(rejected, total), fields },
    edits: { total: editTotal, ok: edits.ok ?? 0, notOkPercent: share(editTotal - (edits.ok ?? 0), editTotal) },
    repeatedFailures: { fingerprinted, repeated, percent: share(repeated, fingerprinted) },
    github: { limited: githubLimited, accessDenied },
    budgetStops,
    asks,
    checks,
    effects,
    tools: Object.fromEntries(
      Object.entries(failedTools).map(([tool, n]) => [tool, { failed: n, calls: calls[tool] }]),
    ),
    jobs: { ...jobs, tokensPerFinished: jobs.finished ? Math.round(jobs.tokens / jobs.finished) : null },
    models: turns,
  }
}

export function reportMarkdown(report: ReturnType<typeof harnessReport>) {
  const top = (counts: Counts, n = 10) =>
    Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([key, value]) => `| ${key} | ${value.toLocaleString('en-US')} |`)
      .join('\n') || '| None | 0 |'
  const n = (value: number) => value.toLocaleString('en-US')
  return `# Harness report

${report.from.slice(0, 10)} to ${report.to.slice(0, 10)}, ${report.packs} Packs${report.skipped.length ? `, ${report.skipped.length} skipped (${[...new Set(report.skipped)].join('; ')})` : ''}.

| Measure | Value |
| --- | --- |
| Tool calls | ${n(report.calls)} |
| Not completed, excluding cancelled | ${n(report.failed)} (${report.failedPercent}%) |
| Rejected inputs | ${n(report.rejectedInputs.total)} (${report.rejectedInputs.percent}%) |
| Unexplained failures | ${n(report.unexplained.total)} |
| Homebase edits not applied | ${n(report.edits.total - report.edits.ok)} of ${n(report.edits.total)} (${report.edits.notOkPercent}%) |
| Same call failing again in one run | ${n(report.repeatedFailures.repeated)} of ${n(report.repeatedFailures.fingerprinted)} (${report.repeatedFailures.percent}%) |
| Jobs finished | ${n(report.jobs.finished)} of ${n(report.jobs.measured)} |
| Tokens per finished job, counting unfinished work | ${report.jobs.tokensPerFinished === null ? 'None finished' : n(report.jobs.tokensPerFinished)} |
| GitHub request limit reached | ${n(report.github.limited)} |
| GitHub access denied | ${n(report.github.accessDenied)} |
| Jobs stopped by their budget | ${n(report.budgetStops)} |
| Risky actions after outside text | ${n(report.asks.actions)}, ${n(report.asks.alreadyRequested)} already requested by the owner |
| Jobs that would have asked the owner first | ${n(report.asks.jobsAsked)} |
| Checks recorded | ${n(report.checks.recorded)}, ${n(report.checks.passed)} passed |
| Checks a teammate had already passed on the same files | ${n(report.checks.rerunByTeammate)} |

## Rejected input fields

| Field and rule | Count |
| --- | --- |
${top(report.rejectedInputs.fields)}

## Unexplained failures by tool

| Tool | Count |
| --- | --- |
${top(report.unexplained.tools)}

## Tools with the most failures

| Tool | Failed | Calls |
| --- | --- | --- |
${Object.entries(report.tools)
  .sort((a, b) => b[1].failed - a[1].failed)
  .slice(0, 12)
  .map(([tool, row]) => `| ${tool} | ${n(row.failed)} | ${n(row.calls)} |`)
  .join('\n')}

## Actions after reading outside content

Observed only. Nothing is blocked.

| Action | Total | After outside content | Read by the same agent | Sources |
| --- | --- | --- | --- | --- |
${
  Object.entries(report.effects)
    .sort((a, b) => b[1].afterOutside - a[1].afterOutside)
    .map(
      ([effect, row]) =>
        `| ${effect} | ${n(row.total)} | ${n(row.afterOutside)} (${share(row.afterOutside, row.total)}%) | ${n(row.direct)} | ${
          Object.entries(row.sources)
            .sort((a, b) => b[1] - a[1])
            .map(([source, count]) => `${source} ${n(count)}`)
            .join(', ') || 'None'
        } |`,
    )
    .join('\n') || '| None | 0 | 0 | 0 | None |'
}

## Model turns

| Provider | Turns | Input tokens | Cached | Output tokens |
| --- | --- | --- | --- | --- |
${Object.entries(report.models)
  .sort((a, b) => b[1].input - a[1].input)
  .map(
    ([provider, row]) =>
      `| ${provider} | ${n(row.turns)} | ${n(row.input)} | ${share(row.cached, row.input)}% | ${n(row.output)} |`,
  )
  .join('\n')}
`
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' },
      days: { type: 'string', default: '14' },
      json: { type: 'boolean', default: false },
    },
  })
  const days = Number(values.days)
  if (!values.root || !(days > 0)) {
    console.error('Usage: node scripts/harness-report.ts --root <profile folder> [--days 14] [--json]')
    process.exit(2)
  }
  const report = harnessReport(values.root, { days })
  console.log(values.json ? JSON.stringify(report, null, 2) : reportMarkdown(report))
}
