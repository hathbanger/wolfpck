import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import test from 'node:test'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { tempPack } from './fixtures/pack.ts'

test('the third similar failure in a run says to change approach, and a new run starts again', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Ash'] })
  p.message(threads.Ash, 'Look something up.')
  const task = p.tx(() => p.claim())!
  const start = () => {
    const run = uuid()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
    return agentPrincipal(p, task, run)
  }
  const agent = start()
  const read = async (caller = agent, source = uuid()) =>
    (await invoke(p, caller, 'source.read', { source, path: 'a.ts' })).summary
  const first = await read()
  assert.equal(await read(), first)
  const third = await read()
  assert.ok(third.startsWith(first.slice(0, 60)))
  assert.match(third, /at least three times in this run\. Stop retrying/)
  assert.equal((await invoke(p, agent, 'pack.schema', {})).outcome, 'ok')
  assert.equal(await read(start()), first)
  assert.equal(p.rows("select 1 from toolkit_failures where detail like '%three times%'").length, 0)
})
