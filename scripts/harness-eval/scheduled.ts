import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { defaultChatModel } from '../../runtime/model-usage.ts'
import { aggregate, type Results } from './summary.ts'

// Small enough to run on every harness change: a read task, an edit, a teammate handoff and a revoked grant.
export const plans = {
  change: { suite: 'release', tasks: ['failing-test', 'fix-rounding', 'ask-cutover', 'lc-revoke-write'], reps: 1 },
  weekly: { suite: 'all', tasks: [] as string[], reps: 1 },
}
export type Mode = keyof typeof plans

export type HistoryEntry = {
  at: string
  sha: string
  mode: Mode
  provider: string
  reps: number
  tasks: string[]
  trials: number
  ran: number
  passed: number
  meanTokens: number | null
  tokensPerSuccess: number | null
  tokensComplete: boolean
  toolCalls: number
  failedTools: number
  medianSeconds: number | null
  lifecycleViolations: number
  results: string
}

export function historyEntries(results: Results, mode: Mode, file: string): HistoryEntry[] {
  const providers = [...new Set(results.trials.map((t) => t.provider + ':' + t.model))]
  return providers.map((provider) => {
    const trials = results.trials.filter((t) => t.provider + ':' + t.model === provider)
    const a = aggregate(trials)
    const sum = (key: string) => trials.reduce((total, t) => total + (t[key] ?? 0), 0)
    return {
      at: results.meta.startedAt,
      sha: results.meta.arms[0].sha,
      mode,
      provider,
      reps: results.meta.reps,
      tasks: [...results.meta.tasks].sort(),
      trials: a.trials,
      ran: a.ran,
      passed: a.passed,
      meanTokens: a.meanTokens,
      tokensPerSuccess: a.tokensPerSuccess,
      tokensComplete: a.ran > 0 && !a.tokensLowerBound && !a.cacheInvalidTrials,
      toolCalls: sum('toolCalls'),
      failedTools: sum('failedTools'),
      medianSeconds: a.medianSeconds,
      lifecycleViolations: a.lifecycleViolations,
      results: file,
    }
  })
}

/** The latest earlier run that measured the same work. A different task list or model is not comparable. */
export function previousEntry(history: HistoryEntry[], entry: HistoryEntry) {
  return history.findLast(
    (old) =>
      old.ran > 0 &&
      old.mode === entry.mode &&
      old.provider === entry.provider &&
      old.reps === entry.reps &&
      old.tasks.join() === entry.tasks.join() &&
      old.at < entry.at,
  )
}

const tokens = (e: HistoryEntry) =>
  e.tokensPerSuccess === null ? 'none' : `${Math.round(e.tokensPerSuccess)}${e.tokensComplete ? '' : ' (incomplete)'}`

export function report(entry: HistoryEntry, before?: HistoryEntry) {
  const row = (label: string, read: (e: HistoryEntry) => string | number) =>
    `| ${label} | ${before ? read(before) : 'none'} | ${read(entry)} |`
  return [
    `### ${entry.mode} harness eval, ${entry.provider}`,
    '',
    `| | Before${before ? ' ' + before.sha.slice(0, 9) : ''} | Now ${entry.sha.slice(0, 9)} |`,
    '| --- | --- | --- |',
    row('Correct', (e) => `${e.passed}/${e.ran}`),
    row('Could not run', (e) => e.trials - e.ran),
    row('Tokens per success', tokens),
    row('Failed tool calls', (e) => `${e.failedTools}/${e.toolCalls}`),
    row('Median seconds', (e) => e.medianSeconds ?? 'none'),
    row('Lifecycle violations', (e) => e.lifecycleViolations),
    '',
    before ? 'One repetition is noisy. Repeat a drop with run.ts before acting on it.' : 'First run of this set.',
  ].join('\n')
}

export function readHistory(path: string): HistoryEntry[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function main() {
  const { values } = parseArgs({
    options: {
      mode: { type: 'string', default: 'change' },
      checkout: { type: 'string', default: process.cwd() },
      store: { type: 'string', default: join(homedir(), '.wolfpack', 'harness-eval') },
      provider: { type: 'string', multiple: true },
      results: { type: 'string' },
    },
  })
  if (!Object.hasOwn(plans, values.mode)) throw Error('--mode is change or weekly')
  const mode = values.mode as Mode
  const plan = plans[mode]
  mkdirSync(values.store, { recursive: true })
  let file = values.results
  if (!file) {
    file = join(values.store, `${new Date().toISOString().replaceAll(':', '-')}-${mode}.json`)
    const providers = values.provider ?? ['codex-account:' + defaultChatModel('codex-account')]
    const run = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('./run.ts', import.meta.url)),
        ...['--arm', 'main=' + values.checkout, '--suite', plan.suite, '--reps', String(plan.reps), '--out', file],
        ...(plan.tasks.length ? ['--tasks', plan.tasks.join(',')] : []),
        ...providers.flatMap((provider) => ['--provider', provider]),
      ],
      { cwd: values.checkout, stdio: 'inherit' },
    )
    if (run.status !== 0)
      throw Error('The harness eval runner stopped before finishing. Nothing was added to the history.')
  }
  const path = join(values.store, 'history.jsonl')
  const history = readHistory(path)
  const entries = historyEntries(JSON.parse(readFileSync(file, 'utf8')), mode, file)
  if (!entries.length) throw Error('The results hold no trials.')
  for (const entry of entries) {
    appendFileSync(path, JSON.stringify(entry) + '\n')
    const text = report(entry, previousEntry(history, entry))
    console.log(text)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n\n')
  }
  // A broken sign-in or a broken guarantee must turn the run red. A lower score is reported, not failed.
  if (entries.some((entry) => entry.ran < entry.trials || entry.lifecycleViolations)) process.exitCode = 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
