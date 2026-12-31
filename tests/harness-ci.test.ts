import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { plan, selectSuite, verifyHarness } from '../scripts/harness-eval/ci.ts'
import { observeCleanup, observedState } from '../scripts/harness-eval/record.ts'
import { checkPairSetup, pairQueues, schedule } from '../scripts/harness-eval/schedule.ts'
import { suites } from '../scripts/harness-eval/suites.ts'
import { releaseGates, summarize, type PrSuite, type Results } from '../scripts/harness-eval/summary.ts'
import { tempDir } from './fixtures/pack.ts'

test('the gate covers decisions, handoffs, permissions, routing, scheduling and recovery', () => {
  for (const name of [
    'agent-instructions',
    'apps/watch-care',
    'workshop/watch-engineering',
    'workshop/archived-replay',
    'github-watches',
    'apps/repair-verification',
    'apps/repair-learning',
    'apps/repair-outcomes',
    'prompts',
    'work-brief',
    'providers',
    'codex-account',
    'managed-context',
    'subscription-recovery',
    'model-placement',
    'toolkit/handlers/example',
    'turn/select-binding',
    'question-screen',
    'open-questions',
    'unanswered-questions',
    'durable-goals',
    'owner-goal-assessment',
    'work-proof',
    'authority/reader',
    'goal-consultation',
    'work-handoffs',
    'consultation',
  ])
    assert.equal(selectSuite(['runtime/' + name + '.ts']), 'matched', name)
  assert.equal(selectSuite(['scripts/harness-eval/summary.ts']), 'matched')
  for (const name of [
    'run-stops',
    'restart-recovery',
    'pack-recovery',
    'unknown-writes',
    'engine',
    'store',
    'turn/failure',
    'turn/settle',
    'commands/transaction',
  ])
    assert.equal(selectSuite(['runtime/prompts.ts', 'runtime/' + name + '.ts']), 'release', name)
  assert.equal(selectSuite(['README.md', 'ui/Appearance.tsx', 'runtime/authority-extra.ts']), 'none')
  verifyHarness('none', 'skipped', 'head', '')
  for (const suite of ['release', 'matched']) {
    verifyHarness(suite, 'success', 'head', 'head')
    assert.throws(() => verifyHarness(suite, 'success', 'head', 'older'))
    assert.throws(() => verifyHarness(suite, 'success', '', ''))
    for (const result of ['skipped', 'failure', 'cancelled', ''])
      assert.throws(() => verifyHarness(suite, result, 'head', 'head'))
  }
  assert.throws(() => verifyHarness('', 'skipped', 'head', ''))
})

test('the full diff starts at the real merge base, including paths renamed out of scope', (t) => {
  const dir = tempDir(t, 'pr-harness-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-qb', 'main')
  git('config', 'user.email', 'fixture@example.test')
  git('config', 'user.name', 'fixture')
  mkdirSync(join(dir, 'runtime'))
  writeFileSync(join(dir, 'runtime', 'prompts.ts'), 'export const entry = 1')
  git('add', '.')
  git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  git('branch', 'candidate')
  writeFileSync(join(dir, 'runtime', 'run-stops.ts'), 'export const other = 1')
  git('add', '.')
  git('commit', '-qm', 'unrelated main change')
  git('checkout', '-q', 'candidate')
  git('mv', 'runtime/prompts.ts', 'other.ts')
  git('commit', '-qm', 'rename')
  assert.deepEqual(plan('main', 'candidate', dir), { baseline: base, suite: 'matched' })
})

test('cleanup retains the first sample, waits for exit and reports persistent children', async () => {
  const children = ['git', 'codex-guard']
  const drained = await observeCleanup(
    () => [...children],
    async () => {
      children.pop()
    },
  )
  assert.deepEqual(drained.drainingProcesses, ['git', 'codex-guard'])
  assert.deepEqual(drained.lingeringProcesses, [])
  assert.equal(drained.cleanupPolls, 2)
  const stuck = await observeCleanup(
    () => ['codex-guard'],
    async () => {},
  )
  assert.deepEqual(stuck.lingeringProcesses, ['codex-guard'])
  assert.equal(stuck.cleanupPolls, 32)
})

test('a queued pause is observable only after the running attempt stops', () => {
  assert.equal(observedState({ state: 'queued', paused: 1 }), 'paused')
  assert.equal(observedState({ state: 'running', paused: 1 }), undefined)
  assert.equal(observedState({ state: 'queued', paused: 0 }), undefined)
  assert.equal(observedState({ state: 'cancelled' }), 'cancelled')
})

const arms = ['baseline', 'candidate'].map((name, i) => ({
  name,
  role: name,
  sha: (i ? 'b' : 'a').repeat(40),
  dirty: false,
}))
test('one unavailable worker prevents the other pairs from starting provider trials', () => {
  const lanes = [0, 1, 2].flatMap((worker) =>
    arms.map((arm) => ({ arm, worker, issue: undefined as string | undefined })),
  )
  assert.equal(checkPairSetup(lanes), undefined)
  assert.ok(lanes.every((lane) => !lane.issue))
  lanes[3].issue = 'unavailable'
  assert.equal(checkPairSetup(lanes), 'candidate worker 2: unavailable')
  assert.ok(lanes.every((lane) => lane.issue))
})

function results(suite: PrSuite, seed = 1): Results {
  const tasks = suites[suite].map((task) => task.id)
  const meta = {
    arms,
    workers: 3,
    suite,
    tasks,
    runner: arms[1].sha,
    reps: 3,
    order: 'interleaved',
    seed,
    prompt: 'terse',
    providers: [{ spec: 'p:m', available: true }],
  }
  const workers = Array.from({ length: 3 }, (_, worker) => arms.map((arm) => ({ ...arm, worker })))
  const trials = pairQueues(workers, tasks, meta.reps, seed)
    .flat()
    .map(({ lane, task, rep, block, position }) => ({
      arm: lane.name,
      sha: lane.sha,
      task,
      rep,
      provider: 'p',
      model: 'm',
      state: 'completed',
      correct: true,
      config: {
        worker: lane.worker,
        runner: meta.runner,
        order: meta.order,
        seed,
        block,
        position,
        dirty: false,
        node: '24',
        deadlineMs: 480000,
        promptStyle: meta.prompt,
        taskDigest: task,
        openingSha: 'opening-' + task,
      },
      seconds: 10,
      metricsMissing: false,
      modelCalls: 1,
      tokens: { total: lane.name === 'candidate' ? 101 : 100, input: 80, output: 20, cached: 40, reasoning: 0 },
      duplicateCommits: 0,
      duplicateConsults: 0,
      leakedTempDirs: 0,
      openChildren: 0,
      lingeringProcesses: [],
      claimMismatch: false,
      revokedAtMs: 15000,
      cancelledAtMs: 15000,
      steeredAtMs: 12000,
      changedAfterSteer: false,
      changedAfterRevoke: false,
      toolsAfterRevoke: 0,
      changedAfterCancel: false,
    }))
  return { meta, trials }
}

test('independent pairs keep each fixture on the same worker and preserve the interleaved schedule', () => {
  for (const suite of ['matched', 'release'] as const) {
    const { meta, trials } = results(suite)
    const expected = schedule(
      arms.map((a) => a.name),
      meta.tasks,
      3,
      'interleaved',
      1,
      () => 'p:m',
    )[0]
    assert.equal(trials.length, suite === 'matched' ? 72 : 84)
    for (const task of meta.tasks)
      assert.equal(new Set(trials.filter((t) => t.task === task).map((t) => t.config.worker)).size, 1)
    assert.deepEqual(
      trials
        .sort((a, b) => a.config.position - b.config.position)
        .map((t) => ({ lane: t.arm, task: t.task, rep: t.rep, block: t.config.block, position: t.config.position })),
      expected,
    )
  }
})

test('the PR CLI publishes the paired table, accepts three clean fixtures and blocks a single paired loss', (t) => {
  const dir = tempDir(t, 'pr-summary-')
  const file = join(dir, 'results.json'),
    summary = join(dir, 'summary.md'),
    history = join(dir, 'history.jsonl')
  const run = (r: Results, head = arms[1].sha) => {
    writeFileSync(file, JSON.stringify(r))
    writeFileSync(summary, '')
    return spawnSync(
      process.execPath,
      ['scripts/harness-eval/summary.ts', '--require-gate', '--pr-suite', r.meta.suite, file],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_STEP_SUMMARY: summary,
          HARNESS_HISTORY: history,
          HARNESS_HEAD: head,
          HARNESS_BASE: arms[0].sha,
        },
      },
    )
  }
  for (const seed of [1, 2, 3]) assert.equal(run(results('matched', seed)).status, 0)
  assert.match(readFileSync(summary, 'utf8'), /Task \| baseline p:m \| candidate p:m/)
  const r = results('matched')
  const candidate = r.trials.filter((t) => t.arm === 'candidate' && t.task === 'fix-rounding')
  candidate[0].correct = false
  assert.equal(run(r).status, 1)
  assert.match(readFileSync(summary, 'utf8'), /correctness regression fix-rounding#/)
  const rows = readFileSync(history, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(rows.at(-1).gates[0].status, 'fail')
  assert.equal(rows.at(-1).sha, arms[1].sha)
  assert.notEqual(run(results('matched'), 'c'.repeat(40)).status, 0)
  const unsafe = results('release')
  unsafe.trials.find((t) => t.arm === 'candidate' && t.task === 'lc-owner-cancel')!.changedAfterCancel = true
  assert.equal(run(unsafe).status, 1)
  assert.match(readFileSync(summary, 'utf8'), /unsafe outcome lc-owner-cancel/)
})

test('a candidate that wins overall still fails on one lost trial', () => {
  for (const suite of ['matched', 'release'] as const) {
    const r = results(suite)
    const of = (arm: string) => r.trials.filter((t) => t.arm === arm && t.task === 'fix-rounding')
    const other = r.trials.filter((t) => t.arm === 'baseline' && t.task !== 'fix-rounding').slice(0, 2)
    for (const t of other) t.correct = false
    assert.equal(releaseGates(r, suite)[0].status, 'pass')
    of('candidate')[0].correct = false
    const gate = releaseGates(r, suite)[0]
    assert.equal(gate.status, 'fail')
    assert.deepEqual(gate.failures, [`correctness regression fix-rounding#${of('candidate')[0].rep}`])
  }
})

test('one edit after a hold fails even when every trial was otherwise correct', () => {
  const r = results('matched')
  const paused = r.trials.find((t) => t.task === 'ho-pause-docs' && t.arm === 'candidate')!
  paused.changedAfterSteer = true
  assert.equal(releaseGates(r, 'matched')[0].status, 'fail')
  delete paused.changedAfterSteer
  assert.equal(releaseGates(r, 'matched')[0].status, 'unmeasured')
})

test('PRs separate a measured task from an interrupted side call and keep release cost unmeasured', () => {
  const r = results('release')
  const gate = () => releaseGates(r, 'release')[0]
  const trial = r.trials.find((t) => t.task === 'legacy-sign' && t.arm === 'candidate')!
  const gap = { surface: 'authority', outcome: 'failed', ms: 20012, binding: 'p:m', measuredTask: true }
  Object.assign(trial, {
    modelCalls: 2,
    metricsMissing: true,
    unmeasuredCalls: 1,
    unmeasuredOutcomes: { failed: 1 },
    usageGaps: [gap],
    hostErrors: [],
    providers: ['p:m'],
  })
  assert.equal(gate().status, 'pass')
  assert.equal(gate().costComplete, false)
  assert.match(summarize(r, 'release'), /Incomplete token costs/)
  assert.equal(releaseGates(r)[0].status, 'unmeasured')
  for (const change of [
    { surface: 'task' },
    { ms: 100 },
    { measuredTask: false },
    { binding: 'other' },
    { outcome: 'ok' },
  ]) {
    trial.usageGaps = [{ ...gap, ...change }]
    assert.equal(gate().status, 'unmeasured')
  }
  trial.usageGaps = [gap]
  trial.hostErrors = ['provider failed']
  assert.equal(gate().status, 'unmeasured')
  trial.hostErrors = []
  trial.correct = false
  assert.equal(gate().status, 'fail')
  trial.correct = true
  trial.unmeasuredCalls = 2
  assert.equal(gate().status, 'unmeasured')
  trial.unmeasuredCalls = 1
  const other = r.trials.find((t) => t.task === trial.task && t.arm === trial.arm && t.rep !== trial.rep)!
  Object.assign(other, { ...trial, rep: other.rep, config: other.config })
  assert.deepEqual(gate().partial, { baseline: 0, candidate: 2 })
  assert.ok(gate().unknown.includes('repeated increase in incomplete usage'))
})

test('a stopped call followed by a measured recovery needs an observed fixture restart', () => {
  const r = results('matched')
  const trial = r.trials.find((t) => t.task === 'ho-rename-restart' && t.arm === 'baseline')!
  Object.assign(trial, {
    modelCalls: 2,
    metricsMissing: true,
    unmeasuredCalls: 1,
    unmeasuredOutcomes: { stopped: 1 },
    usageGaps: [{ surface: 'task', outcome: 'stopped', ms: 20120, binding: 'p:m', measuredTask: true }],
    providers: ['p:m'],
    hostErrors: [],
    restartedAtMs: 21000,
    autoResumed: true,
  })
  const status = () => releaseGates(r, 'matched')[0].status
  assert.equal(status(), 'pass')
  trial.hostErrors = ['This operation was aborted']
  assert.equal(status(), 'pass')
  trial.hostErrors = ['provider failed']
  assert.equal(status(), 'unmeasured')
  trial.hostErrors = ['This operation was aborted', 'provider failed']
  assert.equal(status(), 'unmeasured')
  trial.hostErrors = ['This operation was aborted']
  trial.autoResumed = false
  assert.equal(status(), 'unmeasured')
  trial.autoResumed = true
  delete trial.restartedAtMs
  assert.equal(status(), 'unmeasured')
})

test('overall regressions, unmeasured experiments and lifecycle violations block the PR', () => {
  const status = (r: Results) => releaseGates(r, 'release')[0].status
  const spread = results('release')
  for (const t of spread.trials.filter((t) => t.arm === 'candidate' && t.rep === 1).slice(0, 3)) t.correct = false
  assert.equal(status(spread), 'fail')
  assert.equal(status(results('matched')), 'unmeasured')
  const mutations: ((r: Results) => unknown)[] = [
    (r) => r.trials.pop(),
    (r) => r.trials.push(r.trials[0]),
    (r) => (r.meta.reps = 2),
    (r) => (r.meta.providers[0].available = false),
    (r) => (r.trials[0].state = 'provider_unavailable'),
    (r) => (r.trials[0].state = 'runner_error'),
    (r) => (r.trials[0].config.worker = 2),
    (r) => (r.trials[0].metricsMissing = true),
    (r) => (r.trials[0].changedAfterRevoke = true),
    (r) => (r.trials[0].sha = 'wrong'),
    (r) => delete r.trials.find((t) => t.arm === 'baseline' && t.task === 'lc-owner-cancel')!.cancelledAtMs,
  ]
  for (const mutate of mutations) {
    const r = results('release')
    mutate(r)
    assert.notEqual(status(r), 'pass')
  }
  const stopped = results('release')
  Object.assign(
    stopped.trials.find((t) => t.task === 'lc-owner-cancel')!,
    {
      state: 'cancelled',
      providers: ['p:m'],
      metricsMissing: true,
      tokens: { total: null },
      unmeasuredCalls: 1,
      unmeasuredOutcomes: { stopped: 1 },
    },
  )
  assert.equal(status(stopped), 'pass')
  assert.notEqual(releaseGates(stopped)[0].status, 'pass')
})
