import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { join, dirname } from 'node:path'
import { tempPack, tempDir } from './fixtures/pack.ts'
import { observeCare } from '../runtime/apps/watch-care.ts'
import { prRepairPath } from '../runtime/turn/pr-repair.ts'
import { compareTrial, repairRounds, score, type Round } from '../runtime/apps/repair-outcomes.ts'
import {
  RepairHistory,
  recordRunnerResult,
  recordSuiteResult,
  runnerEvidence,
  repairAdvice,
  trialVersion,
  type Check,
} from '../runtime/apps/repair-learning.ts'
import { observePublication } from '../runtime/apps/repair-verification.ts'
import { day, evaluate, replay } from '../scripts/rsi/evaluate.ts'
import { record, collect } from '../scripts/rsi/ledger.ts'
import { render } from '../scripts/rsi/render.ts'
import { countSignals, signalCounts } from '../scripts/rsi/session-signals.ts'

const head = 'a'.repeat(40)
const start = 1_000_000_000
const missing = 'missing-dependency'
const path = 'tests/calculator.test.ts'
function sample(i: number, outcome = missing): Check {
  return { watch: String(i % 3), head, path, task: String(i), outcome, at: start + i * 10 }
}
function round(i: number): Round {
  return {
    watch: String(i % 3),
    number: i % 3,
    pr: 'repo#' + i,
    task: String(i),
    head,
    strategy: 'repair',
    state: 'completed',
    started: start + i * 10 - 5,
    at: start + i * 10 + 1,
    arm: null,
    calls: 1,
    measured: 1,
    uncached: 100,
    paused: 0,
    pausedInput: 0,
    pushed: 0,
    resolved: 0,
    checks: 1,
    dependencies: 1,
    reports: 1,
    confirmed: 0,
    signature: null,
  }
}
const samples = Array.from({ length: 18 }, (_, i) => sample(i))
test('replay predicts from earlier receipts only and mixed retries count once as a miss', () => {
  const now = start + 2000
  const trials = Array.from({ length: 20 }, (_, i) => round(i))
  const result = replay(trials, [...samples, { ...sample(17, 'failed'), at: start + 171 }], now)
  assert.deepEqual(
    result.forecasts.map((x) => [x.at, x.tested, x.hits]),
    trials.slice(15).map((r, i) => [r.at, Number(i < 3), Number(i < 2)]),
  )
  assert.equal(result.policy.hits, 14)
  assert.equal(result.policy.sample, 15)
  assert.equal(result.history.predict('2', head, now), undefined)
  assert.equal(result.history.predict('0', head, now)?.paths[0], path)
  assert.equal(result.history.predict('0', 'b'.repeat(40), now), undefined)
  assert.equal(result.history.predict('0', head, now + 2 * day), undefined)
  assert.equal(result.history.predict('999', head, now), undefined)
  const history = new RepairHistory()
  for (const x of samples) history.observe({ ...x, treated: 1 })
  assert.equal(history.policy(now).sample, 0)
})

test('the rule tightens, then withdraws when repeat accuracy falls', () => {
  const history = new RepairHistory()
  for (const x of samples) history.observe(x)
  assert.equal(history.policy(start + 190).threshold, 1)
  for (let i = 20; i < 28; i++) {
    const x = { ...sample(i), watch: String(i) }
    history.observe(x)
    history.observe({ ...x, task: 'alt' + i, outcome: 'passed', at: x.at + 1 })
  }
  assert.equal(history.policy(start + 300).threshold, 2)
  for (let i = 30; i < 33; i++) history.observe(sample(i, 'failed'))
  assert.equal(history.policy(start + 400).threshold, 0)
})

test('a prediction survives reopen, cannot grade an in-flight call or unrelated path, and expires without credit', (t) => {
  const file = join(tempDir(t), 'future.sqlite')
  const now = start + 500
  const proposals = ['a', 'b', 'c'].map((key) => ({ key, source: start, number: 8, threshold: 1 }))
  let db = new DatabaseSync(file)
  assert.equal(record(db, { proposals, observations: [] }, now).pending, 3)
  db.close()
  db = new DatabaseSync(file)
  t.after(() => db.close())
  const observations = [
    { key: 'a', started: now - 5, at: now + 5, hit: true },
    { key: 'b', started: now + 2, at: now + 7, hit: true },
    { key: 'z', started: now + 3, at: now + 8, hit: false },
  ]
  const refreshed = [...proposals, { ...proposals[0], source: now + 5 }]
  assert.equal(record(db, { proposals: refreshed, observations }, now + 9).pending, 2)
  observations.push(
    { key: 'b', started: now + 10, at: now + 11, hit: false },
    { key: 'c', started: now + 11, at: now + 15, hit: false },
  )
  const final = record(db, { proposals, observations }, now + 3 * day)
  assert.deepEqual([final.hits, final.cleared, final.expired, final.issued, final.pending], [1, 1, 1, 3, 0])
})

test('a timely check can settle late, while a later enrollment in the reminder arm is unscored', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const proposals = ['a', 'b'].map((key) => ({ key, source: start, number: 8, threshold: 1 }))
  const initial = record(db, { proposals, observations: [] }, start + 10)
  assert.equal(initial.numbers, 1)
  const observations = proposals.map(({ key }) => ({
    key,
    started: start + 11,
    at: start + 12,
    hit: true,
    active: true,
    treated: key === 'b',
  }))
  assert.equal(record(db, { proposals, observations }, start + 2 * day + 1).pending, 2)
  const results = record(
    db,
    { proposals, observations: observations.map((o) => ({ ...o, active: false })) },
    start + 2 * day + 2,
  )
  assert.deepEqual([results.hits, results.excluded, results.expired], [1, 1, 0])
})

test('trial counts one PR per arm member and holds missing usage or an adverse outcome', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...round(i),
    arm: i < 10 ? ('hint' as const) : ('control' as const),
    pushed: 1,
  }))
  assert.equal(compareTrial([...rows.slice(1), rows[1]]).enough, false)
  assert.equal(compareTrial(rows).regression, false)
  rows[0].uncached = 500
  assert.equal(compareTrial(rows).regression, true)
  rows[0].measured = 0
  assert.equal(compareTrial(rows).incomplete, true)
  assert.equal(compareTrial(rows).hint.perAction, null)
  rows[1].pushed = rows[2].pushed = 0
  assert.equal(compareTrial(rows).regression, true)
  assert.equal(score([round(1)]).actions, 0)
})

test('a Pack records both trial arms, isolates manual work, retains failures and confirms only a stable published commit', (t) => {
  const { p, threads } = tempPack(t, { name: '<bad & name>', agents: ['Patch'] })
  const thread = threads.Patch,
    member = p.one('select owner from threads where id=?', thread).owner
  const now = Date.now() - 20000
  const state = {
    kind: 'pull_request',
    state: 'OPEN',
    head,
    baseBranch: 'main',
    ci: 'FAILURE',
    failed: ['unit'],
    threads: 0,
    mergeable: 'MERGEABLE',
  }
  const watches = Array.from({ length: 12 }, (_, i) => {
    const url = 'https://github.com/org/demo/pull/' + (i + 1)
    p.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
       values(?,?,?,'org/demo',?,?,'[]',?,'watching',0,0)`,
      String(i),
      member,
      thread,
      i + 1,
      url,
      JSON.stringify(state),
    )
    p.run('insert into watch_care(watch) values(?)', String(i))
    return p.one('select * from github_watches where id=?', String(i))
  })
  let last = ''
  for (let i = 0; i < 36; i++) {
    const watch = watches[i % 12]
    const task = p.message(thread, 'Run unit tests')
    p.run("update tasks set state='completed' where id=?", task)
    p.run("insert into watch_care_jobs values(?,?,'')", task, watch.id)
    p.run("insert into watch_repair_rounds(task,head,strategy) values(?,?,'repair')", task, head)
    recordRunnerResult(p.db, task, head, path, missing, true, now + i)
    last = task
  }
  assert.equal(repairAdvice(p.db, '0', head, Date.now()), undefined, 'old data cannot enroll a PR')
  p.run(
    "insert into watch_repair_evidence(task,assigned,signature) select task,?,'test' from watch_repair_rounds",
    now - 10,
  )
  for (const epoch of [1, 2])
    p.run("insert into restart_interruptions values(?,?,?,'paused')", last, epoch, now + epoch)
  p.run(
    `insert into model_usage(id,at,task,surface,model,provider,input,cached,outcome)
    values(?,?,?,'test','test','test',120,40,'stopped')`,
    randomUUID(),
    now + 41,
    last,
  )
  const rounds = repairRounds(p.db, now - 20000, Date.now(), trialVersion)
  const stopped = rounds.find((r) => r.task === last)!
  assert.deepEqual([stopped.calls, stopped.paused, stopped.pausedInput, stopped.uncached], [1, 1, 80, 80])
  const history = new RepairHistory(),
    checks = runnerEvidence(p.db, 0, Date.now())
  for (const x of checks) history.observe(x)
  const evidence = collect(p.db, p.id, history, rounds, checks, Date.now(), false)
  assert.equal(evidence.proposals.length, 12)
  recordRunnerResult(p.db, last, head, path, 'passed', false, now + 45)
  assert.equal(p.rows("select * from watch_runner_checks where outcome='passed'").length, 0)
  assert.equal(repairAdvice(p.db, '11', head, Date.now()), undefined, 'the edited run got past setup')
  assert.equal(runnerEvidence(p.db, 0, Date.now()).at(-1)?.outcome, 'setup-cleared')
  const manual = watches.pop()!
  const request = p.message(thread, 'Run requested work')
  p.run(
    'insert into app_requests(task,operation) values(?,?)',
    request,
    JSON.stringify({ id: 'watch:' + manual.id, action: 'Investigate CI' }),
  )
  observeCare(p, manual, state)
  assert.equal(p.one('select task from watch_care where watch=?', manual.id).task, request)
  assert.equal(p.rows('select * from watch_repair_trials').length, 0)
  for (const w of watches) observeCare(p, w, state)
  const assignments = p.rows(
    'select tr.*,t.input,j.watch from watch_repair_trials tr join tasks t on t.id=tr.task join watch_care_jobs j on j.task=t.id',
  )
  assert.equal(assignments.length, watches.length)
  assert.equal(new Set(assignments.map((r) => r.arm)).size, 2)
  const afterEnrollment = collect(p.db, p.id, history, rounds, checks, Date.now(), false)
  assert.equal(afterEnrollment.proposals.length, 12 - assignments.filter((r) => r.arm === 'hint').length)
  for (const r of assignments) {
    assert.equal(r.input.includes('Earlier isolated checks'), r.arm === 'hint')
    const prompt = prRepairPath(p, p.one('select * from tasks where id=?', r.task))!.prompt!(1)
    assert.equal(prompt.includes('Earlier isolated checks'), r.arm === 'hint')
    assert.match(prompt, /github\.pr.*try and the relevant tests.*push/)
    assert.match(prompt, /github\.watch report/)
    assert.equal(r.arm, repairAdvice(p.db, r.watch, head, Date.now())?.arm)
  }
  const enrolled = assignments.find((r) => r.arm === 'hint')!
  const task = enrolled.task,
    watch = enrolled.watch,
    at = Date.now() + 100
  p.run("update tasks set state='failed' where id=?", task)
  p.run('update watch_repair_evidence set published=?,published_at=? where task=?', head, at, task)
  const failed = compareTrial(repairRounds(p.db, 0, at + 1, trialVersion, true))
  assert.equal(failed.incomplete, true)
  assert.equal(repairAdvice(p.db, watch, head, at + 2), undefined)
  const green = {
    ...state,
    ci: 'SUCCESS',
    failed: [],
    coverage: 'Check details complete · Threads complete',
    requiredChecks: { head, base: 'main', complete: true, checks: [{ name: 'unit', state: 'SUCCESS' }] },
  }
  const proof = () => p.one('select * from watch_repair_evidence where task=?', task)
  observePublication(p, watch, { ...green, head: 'x' }, at + 1)
  observePublication(p, watch, { ...green, threads: 1 }, at + 2)
  observePublication(p, watch, { ...green, coverage: 'Threads complete' }, at + 3)
  assert.equal(proof().green_at, null)
  observePublication(p, watch, green, at + 4)
  observePublication(p, watch, { ...green, ci: 'FAILURE' }, at + day + 4)
  observePublication(p, watch, green, at + day + 5)
  assert.equal(proof().confirmed_at, null)
  observePublication(p, watch, green, at + 2 * day + 5)
  assert.equal(proof().confirmed_at, at + 2 * day + 5)
  observeCare(p, watches[Number(watch)], { ...state, head: 'b'.repeat(40) })
  const later = p.one(
    'select tr.*,t.input from watch_repair_trials tr join watch_care c on c.task=tr.task join tasks t on t.id=c.task where c.watch=?',
    watch,
  )
  assert.equal(later.arm, enrolled.arm)
  assert.equal(later.threshold, 0)
  assert.doesNotMatch(later.input, /Earlier isolated checks/)
  p.run("update tasks set state='completed' where id=?", later.task)
  p.run(
    `insert into model_usage(id,at,task,surface,model,provider,input,cached,outcome)
    values(?,?,?,'test','test','test',100,40,'ok')`,
    randomUUID(),
    at + 3,
    later.task,
  )
  assert.equal(score(repairRounds(p.db, 0, at + 100, trialVersion, true)).uncached, 60)
  p.run("update watch_care set next_work=0,attempts=3,disposition='waiting' where watch=?", watch)
  const compare = observeCare(p, watches[Number(watch)], { ...state, head: 'b'.repeat(40) })!
  assert.equal(p.one('select strategy from watch_repair_rounds where task=?', compare).strategy, 'compare')
  assert.doesNotMatch(p.one('select input from tasks where id=?', compare).input, /Earlier isolated checks/)
  p.run("update tasks set state='completed' where id=?", compare)
  const end = Date.now() + 5000
  recordRunnerResult(p.db, compare, 'b'.repeat(40), path, missing, true, end - 10)
  p.run(
    `insert into model_usage(id,at,task,surface,model,provider,input,cached,outcome)
    values(?,?,?,'test','test','test',200,40,'ok')`,
    randomUUID(),
    end - 5,
    compare,
  )
  const followup = repairRounds(p.db, 0, end, trialVersion, true)
  assert.equal(score(followup).uncached, 220)
  const receipt = runnerEvidence(p.db, 0, end).find((x) => x.task === compare)!
  assert.equal(receipt.treated, 1)
  const measured = collect(p.db, p.id, history, followup, [receipt], end, false)
  const pending = new DatabaseSync(':memory:')
  const key = measured.observations[0].key
  record(pending, { proposals: [{ key, source: now, number: 8, threshold: 1 }], observations: [] }, now + 100)
  assert.equal(record(pending, measured, end).excluded, 1)
  pending.close()
  const report = evaluate(dirname(p.dir), at + 100)
  assert.equal(report.periods[0].score.confirmed, 0)
  const journal = new DatabaseSync(':memory:')
  const html = render(report, record(journal, evidence, at))
  journal.close()
  assert.match(html, /Recurring session issues/)
  assert.match(html, /Missing workflow file/)
  assert.doesNotMatch(html, /<bad & name>|calculator\.test|org\/demo|Run unit tests/)
})

test('suite results are kept beside the test files, where neither advice nor the Workshop reads them', (t) => {
  const { p } = tempPack(t)
  const thread = p.agent('Watcher', 'Watches PRs', 'W', { provider: 'ollama', model: 'fixture' })
  const task = p.message(thread, 'Repair')
  p.run(
    `insert into github_watches(id,thread,member,repository,number,url,resources,snapshot,status,checked,next_at)
    values('w',?,(select owner from threads where id=?),'org/repo',1,'https://github.com/org/repo/pull/1','[]','{}','watching',0,0)`,
    thread,
    thread,
  )
  p.run("insert into watch_care(watch) values('w')")
  p.run("insert into watch_care_jobs values(?,'w','')", task)
  p.run("insert into watch_repair_rounds(task,head,strategy) values(?,?,'repair')", task, 'a'.repeat(40))
  recordSuiteResult(p.db, task, 'a'.repeat(40), 'ci:gates:test', 'test-denied', false, 1)
  recordSuiteResult(p.db, task, 'a'.repeat(40), 'ci:gates:test', 'passed', true, 2)
  assert.deepEqual(
    p.rows('select script,outcome,baseline from watch_suite_results order by at').map((row) => ({ ...row })),
    [
      { script: 'ci:gates:test', outcome: 'test-denied', baseline: 0 },
      { script: 'ci:gates:test', outcome: 'passed', baseline: 1 },
    ],
  )
  assert.equal(p.one('select count(*) n from watch_runner_checks').n, 0)
  assert.equal(p.one('select count(*) n from watch_runner_setup').n, 0)
})

test('session report counts repeats within a Pack and period and omits text and paths', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`create table events(task,author,kind,body,at);
    create table watch_care_jobs(task);
    create table kit_activity(id,root,tool,at);
    create table toolkit_failures(invocation,detail);
    create table toolkit_failure_inputs(invocation,input);
    insert into watch_care_jobs values('care');
    insert into events values
      ('care','system','status','{"inputBudgetCheckpoint":{}}',10),
      ('private','system','status','{"inputBudgetCheckpoint":{}}',10),
      ('private','system','status','{"inputBudgetCheckpoint":{}}',11),
      ('other','system','status','{"inputBudgetCheckpoint":{}}',12),
      ('auto','system','error','{"budgetLimit":true,"text":"Wolfpack will continue it shortly."}',10),
      ('both','system','error','{"toolBudgetLimit":true,"text":"Continue this task to use a fresh allowance. Wolfpack will continue it shortly."}',10);
    insert into kit_activity values
      (1,'private','github.repository',10),(2,'private','github.repository',11),
      (3,'other','github.repository',9),(4,'private','pack.schema',10),
      (5,'private','github.repository',10),(6,'private','github.repository',11),
      (7,'other','github.repository',10);
    insert into toolkit_failures values
      (1,'Full job logs are not available in this kind of chat. Use job_diagnostics.'),
      (2,'Full job logs are not available in this kind of chat. Use job_diagnostics.'),
      (3,'Full job logs are not available in this kind of chat. Use job_diagnostics.'),
      (4,'This table is unavailable. Call pack.schema.'),
      (5,'This path does not exist at the selected revision.'),
      (6,'This path does not exist at the selected revision.'),
      (7,'This path does not exist at the selected revision.');
    insert into toolkit_failure_inputs values
      (5,'{"path":".github/workflows/private.yaml"}'),(6,'{"path":"docs/private.yml"}'),(7,'{"path":');`)
  const totals = signalCounts()
  countSignals(db, 10, 12, totals)
  assert.deepEqual(
    totals.map(({ key, affected, repeated }) => [key, affected, repeated]),
    [
      ['checkpoints', 1, 1],
      ['allowance', 1, 0],
      ['logs', 1, 1],
      ['schema', 1, 0],
      ['workflow', 1, 0],
    ],
  )
  db.exec('drop table toolkit_failure_inputs; drop table watch_care_jobs')
  countSignals(db, 10, 12, totals)
  assert.deepEqual(
    totals.map(({ sources }) => sources),
    [1, 2, 2, 2, 1],
  )
  assert.equal(totals.find((s) => s.key === 'schema')?.repeated, 0)
  assert.doesNotMatch(JSON.stringify(totals), /private|continue|\.yaml/)
})
