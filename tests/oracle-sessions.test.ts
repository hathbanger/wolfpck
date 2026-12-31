import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { RuntimeContext } from '../runtime/commands/index.ts'
import { oracleCommands } from '../runtime/commands/oracle.ts'
import { Engine } from '../runtime/engine.ts'
import { until } from './fixtures/fast-conversation.ts'
import { tempPack } from './fixtures/pack.ts'

test('Mind Room starts blank and forks history without changing the source conversation or map', async (t) => {
  const { p: host } = tempPack(t, {})
  const turns: { prompt: string; system: string }[] = []
  const engine = new Engine(new Set([host]), async () => assert.fail('no broker call'), undefined, {
    available: () => true,
    turn: async (input) => {
      turns.push(input)
      const id = randomUUID()
      input.opened(id)
      input.reserve()
      return { id, text: 'Oracle reply', draft: undefined, usage: undefined, context: undefined, rateLimits: undefined }
    },
  })
  const rt = { engine, str: String } as unknown as RuntimeContext
  const call = (action: string, args: Record<string, unknown> = {}) =>
    oracleCommands(rt, host, action, args) as Promise<any>
  t.after(() => engine.oracles.get(host)?.db.close())
  await call('oracleSetting', { on: true, binding: { provider: 'codex-account', model: 'gpt-6.2-sol' } })
  await call('oracleChange', {
    change: { do: 'add_goal', name: 'Keep', meaning: 'Keep the goal', doneWhen: 'Still here' },
  })
  await call('oracleChange', { change: { do: 'add', name: 'Sample idea', summary: 'Keep the idea' } })
  const map = await call('oracleMap')
  const chat = (session?: string) => call('oracleChat', { session })
  const ask = async (text: string, session?: string) => {
    await call('oracleMessage', { key: randomUUID(), text, session })
    await until(async () => {
      engine.tick()
      return engine.inFlight === 0 && !(await chat(session)).working
    })
    return turns.at(-1)!
  }
  const marker = 'ORACLE-ROOM-MARKER-7f4e'
  await ask(marker)
  const original = await chat()
  assert.deepEqual(
    original.entries.map((entry: { text: string }) => entry.text),
    [marker, 'Oracle reply'],
  )

  const { thread: fresh } = await call('oracleSession', { key: randomUUID() })
  assert.notEqual(fresh, original.thread)
  assert.deepEqual((await chat(fresh)).entries, [])
  const freshTurn = await ask('Fresh question', fresh)
  assert.doesNotMatch(freshTurn.prompt + freshTurn.system, new RegExp(marker))
  assert.match(freshTurn.system, /Pack's Oracle/)
  assert.deepEqual((await chat(original.thread)).entries, original.entries)

  const forkArgs = { key: randomUUID(), source: original.thread }
  const { thread: fork } = await call('oracleSession', forkArgs)
  assert.equal((await call('oracleSession', forkArgs)).thread, fork, 'retry does not create another session')
  assert.deepEqual((await chat(fork)).entries, original.entries)
  const forkTurn = await ask('FORK-ONLY', fork)
  assert.match(forkTurn.prompt, new RegExp(marker))
  assert.deepEqual((await chat(original.thread)).entries, original.entries)
  assert.match(JSON.stringify((await chat(fork)).entries), /FORK-ONLY/)
  await ask('ORIGINAL-AFTER-FORK', original.thread)
  assert.doesNotMatch(JSON.stringify((await chat(fork)).entries), /ORIGINAL-AFTER-FORK/)

  await call('oracleSetting', { on: false })
  await call('oracleSetting', { on: true, binding: { provider: 'codex-account', model: 'gpt-6.2-sol' } })
  const reopened = await call('oracleMap')
  assert.deepEqual(
    reopened.sessions.map((session: { thread: string }) => session.thread),
    [original.thread, fresh, fork],
  )
  assert.deepEqual(reopened.goals, map.goals)
  assert.deepEqual(reopened.ideas, map.ideas)
  assert.match(JSON.stringify((await chat(fork)).entries), /FORK-ONLY/)
  await assert.rejects(chat(randomUUID()), /session/i)
})
