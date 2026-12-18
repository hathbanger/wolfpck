import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID as uuid } from 'node:crypto'
import { Pack, limits } from '../runtime/store.ts'
import { awakeNow, awakeTimeout, observeSleep } from '../runtime/awake-clock.ts'
import { resourceBudget, resourceBudgetText } from '../runtime/resource-budget.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }
const hours = (n: number) => n * 3_600_000

function hostClock(t: TestContext) {
  const wall = Date.now.bind(Date)
  const monotonic = performance.now.bind(performance)
  let shift = 0
  t.mock.method(Date, 'now', () => wall() + shift)
  t.mock.method(performance, 'now', () => monotonic() + shift)
  return {
    sleep(ms: number) { observeSleep(); shift += ms },
    awake(ms: number) {
      for (let left = ms; left > 0; left -= 500) {
        shift += Math.min(500, left)
        observeSleep()
      }
    },
  }
}

function pack(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-budget-sleep-'))
  const id = uuid()
  let p = new Pack(dir, id)
  t.after(() => { if (p.db.isOpen) p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Bolt', 'Builder', 'B', binding)
  return {
    get p() { return p },
    start() { p.message(thread, 'Implement the issue.'); return p.claim()! },
    reopen() { p.db.close(); p = new Pack(dir, id); return p },
  }
}

test('resource samples refresh shared compute and distinguish native turns from managed requests', (t) => {
  const clock = hostClock(t)
  const f = pack(t)
  const task = f.start()
  f.p.run('update roots set request_limit = ? where id = ?', limits.requests, task.root)
  const deadline = awakeNow() + 10_000
  f.p.reserve(task)
  const before = resourceBudget(f.p, task.root, deadline)
  clock.awake(2_000)
  f.p.reserve(task, true)
  const after = resourceBudget(f.p, task.root, deadline)
  assert.equal(after.managedRequestsUsed, 1)
  assert.equal(after.nativeTurnsUsed, 1)
  assert.equal(after.requestRemaining, before.requestRemaining! - 1)
  assert.ok(after.computeUsedMs >= before.computeUsedMs + 1_900)
  assert.ok(after.deadlineRemainingMs <= before.deadlineRemainingMs - 1_900)
  clock.sleep(hours(8))
  const onWake = resourceBudget(f.p, task.root, deadline)
  assert.ok(onWake.deadlineRemainingMs > 0)
  assert.ok(onWake.computeUsedMs < after.computeUsedMs + 2_000)
})

test('resource samples distinguish uncapped requests from exhausted headroom', (t) => {
  const f = pack(t)
  const task = f.start()
  f.p.run('update roots set request_limit = null where id = ?', task.root)
  const uncapped = resourceBudget(f.p, task.root, awakeNow() - 1)
  assert.equal(uncapped.requestRemaining, null)
  assert.equal(uncapped.deadlineRemainingMs, 0)
  assert.match(resourceBudgetText(uncapped), /has no finite cap/)
  assert.match(resourceBudgetText(uncapped), /provider quota unavailable/)
  f.p.run('insert into model_rate_limits values(?,?,?)', 'antigravity', JSON.stringify({windows:[{name:'5h', usedPercent:70}]}), Date.now())
  const observed = resourceBudget(f.p, task.root, awakeNow(), 'antigravity')
  assert.match(resourceBudgetText(observed), /Provider quota last observed.*5h 70% used/)
  assert.equal(resourceBudget(f.p, task.root, awakeNow(), 'claude-code').quota, undefined)
  f.p.run('update roots set request_limit = 0 where id = ?', task.root)
  const exhausted = resourceBudget(f.p, task.root, awakeNow())
  assert.equal(exhausted.requestRemaining, 0)
  assert.match(resourceBudgetText(exhausted), /headroom: 0 units/)
})

test('a build that sleeps through its compute window can still call the model on wake', async (t) => {
  const clock = hostClock(t)
  const f = pack(t)
  const task = f.start()
  clock.awake(2_000)
  clock.sleep(hours(8))
  clock.awake(3_000)
  assert.doesNotThrow(() => f.p.reserve(task))
  f.p.finish(task, 'completed')
  const charged = f.p.one('select ms from roots where id=?', task.root).ms
  assert.ok(charged >= 5_000 && charged < 15_000, 'charged ' + charged + ' ms')
  assert.ok(charged < limits.computeMs)
})

test('sleep already observed stays excluded when a restart interrupts the build', async (t) => {
  const clock = hostClock(t)
  const f = pack(t)
  const task = f.start()
  clock.awake(1_000)
  clock.sleep(hours(3))
  clock.awake(1_000)
  f.p.reserve(task)
  const p = f.reopen()
  assert.equal(p.one('select state from tasks where id=?', task.id).state, 'interrupted')
  const charged = p.one('select ms from roots where id=?', task.root).ms
  assert.ok(charged >= 2_000 && charged < 10_000, 'charged ' + charged + ' ms')
})

test('the run deadline timer waits for awake time instead of firing on wake', async (t) => {
  const clock = hostClock(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let fired = 0
  const before = awakeNow()
  const timer = awakeTimeout(() => fired++, 5_000)
  t.after(() => timer.clear())
  clock.sleep(hours(2))
  t.mock.timers.tick(hours(2))
  assert.equal(fired, 0)
  assert.ok(awakeNow() - before < 2_000)
  clock.awake(5_000)
  t.mock.timers.tick(5_000)
  assert.equal(fired, 1)
})
