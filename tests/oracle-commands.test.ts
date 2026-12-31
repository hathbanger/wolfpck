import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { commandNames, commandSpec } from '../runtime/command-surface.ts'
import { oracleCommands } from '../runtime/commands/oracle.ts'
import type { RuntimeContext } from '../runtime/commands/index.ts'
import { Engine } from '../runtime/engine.ts'
import { createOracle, oracleRow } from '../runtime/oracle/create.ts'
import { openOracles } from '../runtime/oracle/store.ts'
import { until, workerReply } from './fixtures/fast-conversation.ts'
import { tempPack } from './fixtures/pack.ts'

function start(t: TestContext, answer = 'ANSWER') {
  const { p: host } = tempPack(t, { agents: ['Bolt'] })
  const sent: string[] = []
  const engine = new Engine(new Set([host]), async (operation, args) => {
    assert.equal(operation, 'provider')
    sent.push(JSON.stringify(args.body))
    return workerReply(answer)
  })
  const rt = { engine, str: (value: unknown) => String(value) } as unknown as RuntimeContext
  const call = (action: string, args: Record<string, unknown> = {}) =>
    oracleCommands(rt, host, action, args) as Promise<any>
  const quiet = () =>
    until(async () => {
      engine.tick()
      const store = engine.oracles.get(host)!
      return engine.inFlight === 0 && !store.rows("select 1 from tasks where state in ('queued','running')").length
    })
  t.after(() => engine.oracles.get(host)?.db.close())
  return { host, engine, call, sent, quiet }
}

test('every Oracle command is for admin devices only', () => {
  const names = [...commandNames(() => true)].filter((name) => name.startsWith('oracle'))
  assert.equal(names.length, 9)
  for (const name of names) assert.equal(commandSpec(name)?.role, 'admin', name)
})

test('it is off until the owner switches it on, and keeps its map while off', async (t) => {
  const f = start(t)
  assert.deepEqual(await f.call('oracleSetting'), { on: false, exists: false })
  await assert.rejects(f.call('oracleMap'), /is off/)
  const { lastWeek, ...set } = await f.call('oracleSetting', { on: true, name: 'Sage' })
  assert.deepEqual([set, lastWeek.calls], [{ on: true, exists: true, backdrop: 'plain', name: 'Sage' }, 0])
  await f.call('oracleChange', { change: { do: 'add', name: 'Undo', summary: 'Take back any action' } })
  assert.deepEqual(await f.call('oracleSetting', { on: false }), { on: false, exists: true })
  assert.equal(openOracles([f.host], () => assert.fail()).size, 0, 'a restart leaves it off')
  await f.call('oracleSetting', { on: true })
  assert.deepEqual(
    (await f.call('oracleMap')).ideas.map((idea: any) => idea.name),
    ['Undo'],
  )
})

test('each room keeps the background picked for it', async (t) => {
  const [one, other] = [start(t), start(t)]
  await assert.rejects(one.call('oracleSetting', { backdrop: 'night' }), /is off/)
  for (const f of [one, other]) await f.call('oracleSetting', { on: true })
  assert.equal((await one.call('oracleSetting', { backdrop: 'night' })).backdrop, 'night')
  assert.equal((await one.call('oracleSetting', { backdrop: 'ink' })).backdrop, 'ink', 'the last one counts')
  await assert.rejects(one.call('oracleSetting', { backdrop: 'https://example.com/a.png' }))
  await one.call('oracleSetting', { on: false })
  await one.call('oracleSetting', { on: true })
  assert.equal((await one.call('oracleMap')).backdrop, 'ink')
  assert.equal((await other.call('oracleMap')).backdrop, 'plain')
})

test('the owner talks with the strategist, who remembers the talk', async (t) => {
  const f = start(t)
  await f.call('oracleSetting', { on: true, name: 'Sage' })
  const key = randomUUID()
  const first = await f.call('oracleMessage', { key, text: 'I want fewer interruptions' })
  assert.deepEqual(
    await f.call('oracleMessage', { key, text: 'I want fewer interruptions' }),
    first,
    'a repeated send is one message',
  )
  assert.equal((await f.call('oracleChat')).working, true)
  await f.quiet()
  await f.call('oracleMessage', { key: randomUUID(), text: 'Go on' })
  await f.quiet()
  const chat = await f.call('oracleChat')
  assert.deepEqual(
    chat.entries.map((entry: any) => [entry.author, entry.text]),
    [
      ['owner', 'I want fewer interruptions'],
      ['oracle', 'ANSWER'],
      ['owner', 'Go on'],
      ['oracle', 'ANSWER'],
    ],
  )
  assert.match(f.sent.at(-1)!, /fewer interruptions/)
  assert.match(f.sent[0], /You are this Pack's Oracle/)
})

test('a long answer stays in the chat instead of moving to a Page', async (t) => {
  const long = '## My view\n\n' + 'Every one of these claims has a reason behind it. '.repeat(200)
  const f = start(t, long)
  await f.call('oracleSetting', { on: true, name: 'Sage' })
  await f.call('oracleMessage', { key: randomUUID(), text: 'Write me a report on where we stand' })
  await f.quiet()
  assert.equal((await f.call('oracleChat')).entries.at(-1).text.trim(), long.trim())
})

test('an idea answers the owner, then costs nothing', async (t) => {
  const f = start(t)
  await f.call('oracleSetting', { on: true })
  const idea = await f.call('oracleChange', { change: { do: 'add', name: 'Undo', summary: 'Take back any action' } })
  for (let i = 0; i < 25; i++)
    await f.call('oracleChange', { change: { do: 'add', name: `Idea ${i}`, summary: 'Another' } })
  await f.quiet()
  assert.equal(f.sent.length, 0, 'ideas on the map start nothing')

  await f.call('oracleMessage', { idea: idea.id, key: randomUUID(), text: 'What could kill this?' })
  assert.deepEqual((await f.call('oracleMap')).working, [idea.id])
  await f.quiet()
  const { working, talking } = await f.call('oracleMap')
  assert.deepEqual([working, talking], [[], false])
  const answered = f.sent.length
  assert.equal(answered, 1)
  assert.equal((await f.call('oracleSetting')).lastWeek.calls, 1)
  assert.match(f.sent[0], /You are the session of one idea/)
  assert.match(f.sent[0], /What could kill this\?/)
  const chat = await f.call('oracleChat', { idea: idea.id })
  assert.equal(chat.state, 'resting')
  assert.match(JSON.stringify(chat.entries), /ANSWER/)

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  for (let hour = 0; hour < 200; hour++) {
    t.mock.timers.tick(3_600_000)
    f.engine.tick()
  }
  assert.equal(f.engine.inFlight, 0)
  assert.equal(f.sent.length, answered)
})

test('the owner undoes what the strategist killed in one step', async (t) => {
  const f = start(t)
  await f.call('oracleSetting', { on: true })
  const change = (input: object) => f.call('oracleChange', { change: input })
  const { id } = await change({ do: 'add', name: 'Undo', summary: 'Take back any action' })
  await assert.rejects(change({ do: 'kill', id }), /Say why/)
  assert.equal((await change({ do: 'kill', id, why: 'Too slow' })).state, 'killed')
  assert.equal((await change({ do: 'bring_back', id })).state, 'open')
  const { changes } = await f.call('oracleHistory', { idea: id })
  assert.deepEqual(
    changes.map((c: any) => [c.author, c.what]),
    [
      ['owner', 'brought back'],
      ['owner', 'killed'],
      ['owner', 'added'],
    ],
  )
})

test('a ChatGPT turn is told to keep no session, and each turn starts anew from the saved chat', async (t) => {
  const { p: host } = tempPack(t, {})
  const store = createOracle(host, 'Sage', { provider: 'codex-account', model: 'gpt-6.2-sol' })
  t.after(() => store.db.close())
  const turns: { ephemeral?: boolean; prior?: string; prompt: string }[] = []
  const engine = new Engine(new Set([host]), async () => assert.fail('no broker call'), undefined, {
    available: () => true,
    turn: async (input) => {
      turns.push(input)
      const id = randomUUID()
      input.opened(id)
      input.reserve()
      return {
        id,
        text: 'ANSWER ' + turns.length,
        draft: undefined,
        usage: undefined,
        context: undefined,
        rateLimits: undefined,
      }
    },
  })
  engine.oracles.set(host, store)
  for (const text of ['First thought', 'Second thought']) {
    const task = store.message(oracleRow(store)!.thread, text, false)
    await until(async () => {
      engine.tick()
      return !['queued', 'running'].includes(store.one('select state from tasks where id=?', task).state)
    })
    assert.equal(
      store.one('select state from tasks where id=?', task).state,
      'completed',
      JSON.stringify(store.rows("select body from events where kind='error'")),
    )
  }
  assert.deepEqual(
    turns.map((turn) => [turn.ephemeral, turn.prior]),
    [
      [true, undefined],
      [true, undefined],
    ],
  )
  assert.match(turns[1].prompt, /First thought/)
  assert.match(turns[1].prompt, /ANSWER 1/)
})

test('without a lead wolf it starts with another wolf’s model, or the one the owner picks', async (t) => {
  const f = start(t)
  f.host.run("update agents set name='Someone'")
  const model = () => JSON.parse(f.engine.oracles.get(f.host)!.one('select binding from agents').binding).model
  await f.call('oracleSetting', { on: true })
  assert.equal(model(), JSON.parse(f.host.one('select binding from agents').binding).model)
  const picked = start(t)
  await picked.call('oracleSetting', { on: true, binding: { provider: 'openai', model: 'picked' } })
  assert.equal(
    JSON.parse(picked.engine.oracles.get(picked.host)!.one('select binding from agents').binding).model,
    'picked',
  )
})

test('a job that waits when the Oracle is switched off runs once it is on again', async (t) => {
  const f = start(t)
  await f.call('oracleSetting', { on: true })
  const idea = await f.call('oracleChange', { change: { do: 'add', name: 'Undo', summary: 'Take back any action' } })
  await f.call('oracleMessage', { key: randomUUID(), text: 'What next?' })
  await f.call('oracleMessage', { idea: idea.id, key: randomUUID(), text: 'What could kill this?' })
  const store = f.engine.oracles.get(f.host)!
  assert.equal(store.rows("select 1 from tasks where state='queued'").length, 2)
  await f.call('oracleSetting', { on: false })
  assert.throws(() => store.db.exec('select 1'), /not open/)
  for (let i = 0; i < 5; i++) f.engine.tick()
  assert.equal(f.engine.inFlight, 0)
  assert.equal(f.sent.length, 0)

  await f.call('oracleSetting', { on: true })
  await f.quiet()
  assert.equal(f.sent.length, 2)
  assert.equal((await f.call('oracleChat')).entries.at(-1).text, 'ANSWER')
})

test('it is not switched off while it answers', async (t) => {
  const f = start(t)
  await f.call('oracleSetting', { on: true })
  await f.call('oracleMessage', { key: randomUUID(), text: 'What next?' })
  f.engine.tick()
  assert.equal(f.engine.inFlight, 1)
  await assert.rejects(f.call('oracleSetting', { on: false }), /is answering/)
  await f.quiet()
  assert.equal((await f.call('oracleChat')).entries.at(-1).text, 'ANSWER')
  await f.call('oracleSetting', { on: false })
  f.engine.tick()
})
