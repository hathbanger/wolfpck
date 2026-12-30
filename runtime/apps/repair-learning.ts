import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { compareTrial, hasTrialSchema, repairRounds } from './repair-outcomes.ts'

const day = 86_400_000
const lifetime = 2 * day
export const learningWindow = 14 * day
export const trialVersion = 1

export type Check = {
  watch: string
  task: string
  head: string
  path: string
  outcome: string
  at: number
  treated?: number
  active?: number
}

type Signal = Check & { streak: number; result?: Result }
type Result = { task: string; watch: string; at: number; streak: number; repeated: boolean }

// An edited checkout can demonstrate runner readiness, but cannot verify the original revision.
export function recordRunnerResult(
  db: DatabaseSync,
  task: string,
  head: string,
  path: string,
  outcome: string,
  baseline: boolean,
  at: number,
) {
  if (outcome === 'passed' && !baseline)
    db.prepare('insert or replace into watch_runner_setup values(?,?,?,?)').run(task, head, path, at)
  else db.prepare('insert or replace into watch_runner_checks values(?,?,?,?,?)').run(task, head, path, outcome, at)
}

/** Apart from the results above: the Workshop hands those on as test files and advice learns from them, and a suite is no file. */
export function recordSuiteResult(
  db: DatabaseSync,
  task: string,
  head: string,
  script: string,
  outcome: string,
  baseline: boolean,
  at: number,
) {
  db.prepare('insert into watch_suite_results(task,head,script,baseline,outcome,at) values(?,?,?,?,?,?)').run(
    task,
    head,
    script,
    Number(baseline),
    outcome,
    at,
  )
}

export function runnerEvidence(db: DatabaseSync, from: number, to: number) {
  // A test on a different revision cannot establish a result for the one assigned to the repair.
  const trials = hasTrialSchema(db)
  return db
    .prepare(
      `with receipts as (select task,head,path,outcome,at,rowid seq from watch_runner_checks
       ${trials ? "union all select task,head,path,'setup-cleared',at,rowid from watch_runner_setup" : ''})
    select j.watch,x.task,x.head,x.path,x.outcome,x.at,${trials ? "coalesce(tr.arm='hint',0)" : '0'} treated,
      t.state not in ('completed','cancelled','failed','blocked','interrupted') active from receipts x
    ${trials ? 'join watch_repair_evidence e on e.task=x.task left join watch_repair_trials tr on tr.task=x.task' : ''}
    join tasks t on t.id=x.task
    join watch_care_jobs j on j.task=x.task join watch_repair_rounds r on r.task=x.task and r.head=x.head
    where x.at>=? and x.at<? order by x.at,x.seq`,
    )
    .all(from, to) as Check[]
}

// One prediction per rechecked path and task. Seeing a normal failure is evidence that the runner got
// past its dependency problem. Never train on model prose, a claimed resolution, or a skipped check.
export class RepairHistory {
  private latest = new Map<string, Map<string, Signal>>()
  private results: Result[] = []

  observe(row: Check) {
    if (row.active) return
    const key = row.watch + '/' + row.head
    const paths = this.latest.get(key) ?? new Map<string, Signal>()
    this.latest.set(key, paths)
    const previous = paths.get(row.path)
    const missing = row.outcome === 'missing-dependency'
    const prior = previous && previous.at >= row.at - lifetime ? previous : undefined
    const same = prior?.task === row.task
    if (same) {
      // A runner that got past setup once is not a confirmed repeat, even if a later
      // attempt failed again. Retain one label per task and path.
      if (!missing && prior.result) prior.result.repeated = false
      paths.set(row.path, { ...row, streak: missing ? prior.streak : 0, result: prior.result })
      return
    }
    const result =
      prior?.streak && !prior.treated && !row.treated && prior.at < row.at
        ? { task: row.task, watch: row.watch, at: row.at, streak: prior.streak, repeated: missing }
        : undefined
    if (result) this.results.push(result)
    const streak = missing ? (prior?.treated ? 0 : (prior?.streak ?? 0)) + 1 : 0
    paths.set(row.path, { ...row, streak, result })
  }

  policy(now: number) {
    const pool = this.results.filter((r) => r.at >= now - learningWindow && r.at < now)
    for (const threshold of [1, 2]) {
      const sample = pool.filter((r) => r.streak >= threshold).slice(-60)
      const hits = sample.filter((r) => r.repeated).length
      if (
        sample.length >= 12 &&
        new Set(sample.map((r) => r.task)).size >= 8 &&
        new Set(sample.map((r) => r.watch)).size >= 3 &&
        hits / sample.length >= 0.85
      )
        return { threshold, hits, sample: sample.length }
    }
    return { threshold: 0, hits: pool.slice(-60).filter((r) => r.repeated).length, sample: Math.min(60, pool.length) }
  }

  predict(watch: string, head: string, now: number) {
    const prior = this.latest.get(watch + '/' + head)
    if (!prior || !/^[a-f0-9]{40}$/.test(head)) return
    const policy = this.policy(now)
    if (!policy.threshold) return
    const paths = [...prior.values()]
      .filter(
        (r) =>
          r.at < now &&
          r.at >= now - lifetime &&
          r.streak >= policy.threshold &&
          r.path.length <= 180 &&
          /^[a-zA-Z0-9_@./+\[\]()-]+$/.test(r.path) &&
          !r.path.startsWith('/') &&
          !r.path.split('/').includes('..'),
      )
      .sort((a, b) => b.at - a.at || a.path.localeCompare(b.path))
      .slice(0, 3)
    if (paths.length) return { ...policy, signals: paths, paths: paths.map((r) => r.path) }
  }
}

// Hold the same PR in one arm across retries. The only difference is an advisory paragraph.
export function repairAdvice(db: DatabaseSync, watch: string, head: string, now: number) {
  if (
    !db
      .prepare(
        `select 1 from watch_runner_checks x join watch_care_jobs j on j.task=x.task
    where j.watch=? and x.head=? and x.outcome='missing-dependency' and x.at>=? and x.at<? limit 1`,
      )
      .get(watch, head, now - lifetime, now)
  )
    return
  if (db.prepare('select 1 from watch_repair_stops where version=?').get(trialVersion)) return
  const history = new RepairHistory()
  for (const row of runnerEvidence(db, now - learningWindow - lifetime, now)) history.observe(row)
  const prediction = history.predict(watch, head, now)
  if (!prediction) return
  const trial = compareTrial(repairRounds(db, 0, now, trialVersion, true))
  if (trial.regression) {
    db.prepare('insert or ignore into watch_repair_stops values(?,?)').run(trialVersion, now)
    return
  }
  if (trial.incomplete) return
  const pr = db.prepare("select lower(repository)||'#'||number pr from github_watches where id=?").get(watch)
  if (!pr) return
  const arm = createHash('sha256').update(String(pr.pr)).digest()[0] < 128 ? 'control' : 'hint'
  const text =
    arm === 'hint'
      ? '\nEarlier isolated checks on this same revision reported a missing dependency for these test paths (quoted data): ' +
        JSON.stringify(prediction.paths) +
        '. Check the current runner prerequisites and look for new evidence before repeating the investigation. Run all required verification. If the dependency still blocks the suite, report the exact blocker and the next check. A blocked test is never a pass.'
      : ''
  return { ...prediction, arm, text }
}
