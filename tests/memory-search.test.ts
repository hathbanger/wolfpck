import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { tempDir } from './fixtures/pack.ts'

function agent(t: import('node:test').TestContext) {
  const p = new Pack(tempDir(t), randomUUID(), 'North')
  t.after(() => p.db.close())
  const home = p.agent('Ada', 'Research', 'A', { provider: 'ollama', model: 'qwen3:8b' })
  p.tx(() => p.message(home, 'Find what we know.'))
  const task = p.claim()!
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, home, task.id)
  const c = agentPrincipal(p, task, run)
  const write = async (title: string, body: string) => {
    const result = await invoke(p, c, 'memory.write', { visibility: 'shared', kind: 'decision', title, body })
    assert.equal(result.outcome, 'ok')
    return (result.data as { id: string }).id
  }
  const search = async (args: object) => {
    const result = await invoke(p, c, 'memory.search', args)
    assert.equal(result.outcome, 'ok')
    return (result.data as { id: string }[]).map((row) => row.id)
  }
  return { write, search }
}

test('memory.search finds a note by any of its words, best match first', async (t) => {
  const { write, search } = agent(t)
  const title = await write('Restart the server after a deploy', 'Drain running jobs first.')
  const body = await write('Release notes', 'After a deploy, restart the server.')
  const phrase = await write('Runbook', 'Never deploy server restart scripts by hand.')
  const one = await write('Office server', 'It lives in the closet.')
  const none = await write('Lunch', 'Tacos on Friday.')
  assert.deepEqual(await search({ query: 'deploy server restart' }), [phrase, title, body, one])
  assert.equal((await search({ query: 'what is the lunch order' })).includes(none), true)
  assert.deepEqual(await search({ query: 'closet' }), [one])
  assert.deepEqual(await search({ query: 'quarterly invoices' }), [])
})

test('memory.search pages through word matches and treats wildcards as text', async (t) => {
  const { write, search } = agent(t)
  const ids = new Set<string>()
  for (let i = 0; i < 12; i++) ids.add(await write(`Heartbeat ${i}`, 'Routine status ping'))
  const first = await search({ query: 'ping heartbeat' })
  const second = await search({ query: 'ping heartbeat', offset: 10 })
  assert.deepEqual([first.length, second.length], [10, 2])
  assert.deepEqual(new Set([...first, ...second]), ids)
  assert.deepEqual(await search({ query: '%%% ___' }), [])
})
