import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { packCommands } from '../runtime/commands/pack.ts'
import type { RuntimeContext } from '../runtime/commands/context.ts'
import { Pack } from '../runtime/store.ts'
import { Engine } from '../runtime/engine.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { recordRateLimits, taskTier } from '../runtime/model-usage.ts'

function watchFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-paced-watch-'))
  const p = new Pack(dir, randomUUID(), 'Watch pacing proof')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const binding = { provider: 'ollama', model: 'watch-fixture' } as const
  const addWatch = async (name: string) => {
    const thread = p.agent(name, 'Watch operations', name[0], binding)
    p.message(thread, 'Watch for the release to be verified.')
    const task = p.claim()!
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task.id, '{}')
    const result = await invoke(p, agentPrincipal(p, task, run), 'work.watch', {
      action: 'start',
      title: name,
      condition: 'Release verified',
    })
    assert.equal(result.outcome, 'ok', result.summary)
    p.finish(task, 'completed')
    return { id: (result.data as Row).watches[0].id as string, thread }
  }
  const engine = new Engine(new Set([p]), async () => {
    throw Error('Unexpected broker call')
  })
  const admitted: string[] = []
  t.mock.method(engine, 'run', async (_p: Pack, task: Row) => {
    admitted.push(task.id)
  })
  const usage = (usedPercent: number) =>
    recordRateLimits(p, 'ollama', {
      windows: [{ name: 'primary', usedPercent, resetsAt: Math.floor(Date.now() / 1000) + 3600 }],
    })
  const due = (id: string, now: number) => p.run('update chat_routines set next_at=? where id=?', now, id)
  const enqueue = (id: string) => {
    const now = Date.now()
    due(id, now)
    const tick = dispatchChatRoutine(p, now)
    assert.ok(tick)
    return tick
  }
  return { p, engine, admitted, addWatch, usage, due, enqueue }
}

test('Engine queues a second light-tier work-watch check under near-quota pressure', async (t) => {
  const { p, engine, admitted, addWatch, usage, enqueue } = watchFixture(t)
  const first = await addWatch('First')
  const second = await addWatch('Second')
  const firstTick = enqueue(first.id)
  const secondTick = enqueue(second.id)
  assert.equal(taskTier(p, firstTick, 'ollama'), 'light')
  assert.equal(taskTier(p, secondTick, 'ollama'), 'light')
  usage(95)
  engine.tick()
  assert.deepEqual(admitted, [firstTick])
  const deferred = p.one('select state,epoch from tasks where id=?', secondTick)
  assert.equal(deferred.state, 'queued')
  assert.equal(deferred.epoch, 0)

  // A healthier provider reading releases the original queued check early.
  usage(50)
  engine.tick()
  assert.deepEqual(admitted, [firstTick, secondTick])
})

test('Check now admits new and queued work-watch checks on the next Engine tick at 95%', async (t) => {
  const { p, engine, admitted, addWatch, usage, due, enqueue } = watchFixture(t)
  const first = await addWatch('First')
  const queued = await addWatch('Queued')
  const fresh = await addWatch('Fresh')
  const automatic = await addWatch('Automatic')
  const firstTick = enqueue(first.id)
  const queuedTick = enqueue(queued.id)
  usage(95)
  engine.tick()
  assert.deepEqual(admitted, [firstTick])
  assert.equal(p.one('select epoch from tasks where id=?', queuedTick).epoch, 0)

  // A fresh click must dispatch its own watch rather than this already due routine.
  due(automatic.id, Date.now() - 1000)
  const checkNow = (watch: { id: string; thread: string }) =>
    packCommands({} as RuntimeContext, p, 'workWatchCheckNow', watch)
  const ticks = (id: string) => p.rows('select task from chat_routine_ticks where routine=?', id).map((row) => row.task)
  await checkNow(fresh)
  const [freshTick] = ticks(fresh.id)
  assert.ok(freshTick)
  assert.deepEqual(ticks(automatic.id), [])
  engine.tick()
  assert.deepEqual(admitted, [firstTick, freshTick])

  const automaticTick = dispatchChatRoutine(p)!
  assert.ok(automaticTick)
  await checkNow(queued)
  await checkNow(queued)
  assert.deepEqual(ticks(queued.id), [queuedTick])
  engine.tick()
  assert.deepEqual(admitted, [firstTick, freshTick, queuedTick])
  assert.equal(p.one('select state from tasks where id=?', automaticTick).state, 'queued')
  assert.equal(taskTier(p, queuedTick, 'ollama'), 'light')
})
