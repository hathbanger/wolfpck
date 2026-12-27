import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { plans, readHistory } from '../scripts/harness-eval/scheduled.ts'
import { suites } from '../scripts/harness-eval/suites.ts'
import { tempDir } from './fixtures/pack.ts'

const trial = (task: string, extra = {}) => ({
  arm: 'main',
  provider: 'codex-account',
  model: 'example',
  task,
  rep: 1,
  state: 'completed',
  correct: true,
  seconds: 10,
  toolCalls: 5,
  failedTools: 1,
  tokens: { input: 900, cached: 0, output: 100, reasoning: 0, total: 1000 },
  ...extra,
})

test('the change set names tasks that exist and covers a revoked grant', () => {
  const known = new Set(suites[plans.change.suite].map((task) => task.id))
  for (const task of plans.change.tasks) assert.ok(known.has(task), task)
  assert.ok(suites[plans.weekly.suite].length > plans.change.tasks.length)
})

test('each run is saved and compared only with the same tasks on the same model', (t) => {
  const store = tempDir(t, 'harness-history-')
  const record = (name: string, day: number, trials: object[], tasks = ['a', 'b']) => {
    const file = join(store, name + '.json')
    const meta = {
      startedAt: `2026-01-0${day}T00:00:00.000Z`,
      reps: 1,
      tasks,
      arms: [{ name: 'main', sha: name.repeat(9) }],
    }
    writeFileSync(file, JSON.stringify({ meta, trials }))
    return spawnSync(process.execPath, ['scripts/harness-eval/scheduled.ts', '--store', store, '--results', file], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    })
  }
  const first = record('a', 1, [trial('a'), trial('b')])
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /First run of this set/)

  const other = record('b', 2, [trial('a')], ['a'])
  assert.match(other.stdout, /First run of this set/)

  const second = record('c', 3, [trial('a'), trial('b', { correct: false, failedTools: 4 })])
  assert.equal(second.status, 0, second.stderr)
  assert.match(second.stdout, /Before aaaaaaaaa \| Now ccccccccc/)
  assert.match(second.stdout, /Correct \| 2\/2 \| 1\/2/)
  assert.match(second.stdout, /Tokens per success \| 1000 \| 2000/)
  assert.match(second.stdout, /Failed tool calls \| 2\/10 \| 5\/10/)

  const unavailable = record('d', 4, [trial('a'), trial('b', { state: 'provider_unavailable', correct: false })])
  assert.equal(unavailable.status, 1)
  const violated = record('e', 5, [trial('a'), trial('b', { changedAfterRevoke: true })])
  assert.equal(violated.status, 1)

  const history = readHistory(join(store, 'history.jsonl'))
  assert.deepEqual(
    history.map((entry) => [entry.passed, entry.ran, entry.trials]),
    [
      [2, 2, 2],
      [1, 1, 1],
      [1, 2, 2],
      [1, 1, 2],
      [2, 2, 2],
    ],
  )
})
