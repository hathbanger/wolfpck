import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { createOracle, oracleRow } from '../runtime/oracle/create.ts'
import { hasOracle, openOracles, oracleBase, oracleId } from '../runtime/oracle/store.ts'
import { sideById, sideTask, startSide } from '../runtime/side-sessions.ts'
import { limits, type Pack } from '../runtime/store.ts'
import { until, workerReply } from './fixtures/fast-conversation.ts'
import { fixtureBinding, tempPack } from './fixtures/pack.ts'

function withOracle(t: TestContext) {
  const { p: host } = tempPack(t, { agents: ['Bolt'] })
  const store = createOracle(host, 'Sage', fixtureBinding)
  return { host, store, thread: oracleRow(store)!.thread }
}

/** An engine whose model answers when `answer` resolves. */
function engineFor(host: Pack, store: Pack, answer: () => Promise<unknown> = async () => {}) {
  const engine = new Engine(new Set([host]), async (operation) => {
    assert.equal(operation, 'provider')
    await answer()
    return workerReply('ORACLE-ANSWER')
  })
  engine.oracles.set(host, store)
  return engine
}

const state = (p: Pack, task: string) => p.one('select state from tasks where id=?', task).state

const settle = (engine: Engine, p: Pack, task: string) =>
  until(async () => {
    engine.tick()
    return !['queued', 'running'].includes(state(p, task))
  })

test('an Oracle runs chats and side sessions, survives a restart and leaves nothing in the Pack', async (t) => {
  const { host, store, thread } = withOracle(t)
  let engine = engineFor(host, store)
  const task = store.message(thread, 'What should we build next? ORACLE-QUESTION', true)
  await settle(engine, store, task)
  assert.equal(state(store, task), 'completed')

  const { side } = startSide(store, store.one('select * from tasks where id=?', task) as never, {
    goal: 'An idea',
    kind: 'idea',
  })
  await settle(engine, store, sideTask(store, side).id)
  assert.ok(
    store.rows("select 1 from events where thread=? and kind='text' and body like '%ORACLE-ANSWER%'", side.thread)
      .length,
  )
  assert.equal(host.rows("select 1 from events where body like '%ORACLE%'").length, 0)
  assert.equal(host.rows('select 1 from tasks').length, 0)

  await until(async () => engine.inFlight === 0)
  store.db.close()
  const again = openOracles([host], (_, error) => assert.fail(String(error))).get(host)!
  t.after(() => again.db.close())
  engine = engineFor(host, again)
  const next = again.message(thread, 'Still there?', true)
  await settle(engine, again, next)
  assert.equal(state(again, next), 'completed')
  assert.ok(sideById(again, side.id))
})

test('a Pack and its Oracle share the Pack’s places', async (t) => {
  const { host, store, thread } = withOracle(t)
  t.after(() => store.db.close())
  const gate = Promise.withResolvers<void>()
  const engine = engineFor(host, store, () => gate.promise)
  const running = (p: Pack) => p.rows("select 1 from tasks where state='running'").length
  const fill = (p: Pack, name: string) => p.message(p.agent(name, 'Works', 'W', fixtureBinding), 'Go', true)

  const free = limits.pack - limits.ownerPlaces
  for (let i = 0; i < free - 1; i++) fill(host, `Wolf ${i}`)
  engine.tick()
  assert.equal(running(host), free - 1)

  store.message(thread, 'One', true)
  for (const name of ['Second', 'Third']) fill(store, name)
  engine.tick()
  assert.equal(running(store), 1, 'the Oracle leaves the owner’s places free')

  for (let i = 0; i < limits.pack; i++) fill(host, `Late ${i}`)
  engine.tick()
  assert.equal(running(host) + running(store), limits.pack, 'the Pack’s own jobs count the Oracle’s')

  gate.resolve()
  const all = () =>
    [host, store].every((p) => !p.rows("select 1 from tasks where state in ('queued','running')").length)
  await until(async () => {
    engine.tick()
    assert.ok(running(store) <= limits.oracle)
    assert.ok(running(host) + running(store) <= limits.pack)
    return all()
  })
})

test('an Oracle that will not open leaves its Pack running', async (t) => {
  const { host, store } = withOracle(t)
  store.db.close()
  assert.ok(hasOracle(host))
  assert.notEqual(oracleId(host), host.id)
  for (const end of ['-wal', '-shm', ''])
    writeFileSync(join(oracleBase(host), oracleId(host), 'state.sqlite' + end), 'not a database')
  const failed: Pack[] = []
  const stores = openOracles([host], (p) => failed.push(p))
  assert.deepEqual([stores.size, failed], [0, [host]])
  const engine = new Engine(new Set([host]), async () => workerReply('Fine'))
  const task = host.message(host.rows('select id from threads')[0].id, 'Hello', true)
  await settle(engine, host, task)
  assert.equal(state(host, task), 'completed')
  await until(async () => engine.inFlight === 0)
})
