import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { oracleCommands } from '../runtime/commands/oracle.ts'
import type { RuntimeContext } from '../runtime/commands/index.ts'
import { Engine } from '../runtime/engine.ts'
import { until } from './fixtures/fast-conversation.ts'
import { tempPack } from './fixtures/pack.ts'

test('Mind Room adds one optional spark to a selected Oracle reply, without starting more work', async (t) => {
  const { p: host } = tempPack(t, {})
  const question = 'Would a quiet hour help the support team finish difficult tickets?'
  const answer =
    '🌒 Try a quiet hour, but keep one person on call. What if the real cost is switching back into a ticket?'
  const spark =
    '**Idea Collider spark (optional):** Quiet hours × library holds. Hold tickets without losing urgent work. ' +
    'Would one shift with a shared hold queue cut restarts?'
  const random = t.mock.method(Math, 'random', () => 0.1)
  const turns: { prompt: string; system: string }[] = []
  const engine = new Engine(new Set([host]), async () => assert.fail('no broker call'), undefined, {
    available: () => true,
    turn: async (input) => {
      turns.push(input)
      const id = randomUUID()
      input.opened(id)
      input.reserve()
      const sparked = input.system.includes('Append one short **Idea Collider spark**')
      const text = sparked ? `${answer}\n\n${spark}` : answer
      return { id, text, draft: undefined, usage: undefined, context: undefined, rateLimits: undefined }
    },
  })
  const rt = { engine, str: String } as unknown as RuntimeContext
  const call = (action: string, args: Record<string, unknown> = {}) =>
    oracleCommands(rt, host, action, args) as Promise<any>
  t.after(() => engine.oracles.get(host)?.db.close())
  await call('oracleSetting', { on: true, binding: { provider: 'codex-account', model: 'gpt-6.2-sol' } })
  engine.tick()
  assert.equal(engine.inFlight, 0, 'opening the room starts no job')
  assert.equal(turns.length, 0)

  const ask = async (text: string) => {
    await call('oracleMessage', { key: randomUUID(), text })
    await until(async () => {
      engine.tick()
      return engine.inFlight === 0 && !(await call('oracleChat')).working
    })
    return (await call('oracleChat')).entries.at(-1)
  }
  const normal = await ask(question)
  assert.deepEqual([normal.author, normal.text], ['oracle', answer])
  assert.match(turns[0].system, /grounded, mystical voice/)
  assert.match(turns[0].system, /at most one well-placed emoji/)
  assert.match(turns[0].system, /pointed question or counterfactual/)
  assert.ok(turns[0].prompt.includes(question))

  random.mock.mockImplementation(() => 0)
  const selected = await ask('What else could make a quiet hour work?')
  assert.deepEqual([selected.author, selected.text], ['oracle', `${answer}\n\n${spark}`])
  assert.match(turns[1].system, /two distinct concepts/)
  assert.match(turns[1].system, /what combining them could unlock/)
  assert.match(turns[1].system, /one pointed question or small experiment/)
  assert.match(turns[1].system, /do not save it to the map, delegate it, or send it anywhere/)

  random.mock.mockImplementation(() => 0.9)
  assert.equal((await ask('Where should we start?')).text, answer)
  assert.match(turns[2].system, /Do not add an unsolicited Idea Collider spark/)

  engine.tick()
  assert.equal(engine.inFlight, 0, 'the spark starts no idle job')
  assert.equal(turns.length, 3, 'each owner message used exactly one model turn')
  assert.deepEqual((await call('oracleMap')).ideas, [])
  assert.equal(host.rows('select 1 from tasks').length, 0)
})
