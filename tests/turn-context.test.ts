import assert from 'node:assert/strict'
import test from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { buildContext } from '../runtime/turn/context.ts'
import { selectBinding } from '../runtime/turn/select-binding.ts'
import { runSpecialJob } from '../runtime/turn/special-job.ts'
import { tempPack } from './fixtures/pack.ts'

test('a turn assembles its prompt and permissions without opening a model', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Ada', 'Bram'] })
  const unreachable = async (): Promise<never> => assert.fail('building context must not reach a provider')
  const engine = new Engine(new Set([p]), unreachable, unreachable)
  const first = p.message(threads.Ada, 'The launch codename is Juniper.')
  p.run("update tasks set state='completed' where id=?", first)
  p.event(threads.Ada, first, 'Ada', 'text', { text: 'Noted: Juniper.' })
  p.message(threads.Ada, 'What codename did we choose?')
  const task = p.claim()!
  const turn = { engine, p, t: task, controller: new AbortController() }
  const selection = selectBinding(turn)
  t.after(() => selection.timeout.clear())
  const job = await runSpecialJob(turn, selection)
  assert.ok(job)
  const context = await buildContext(turn, { ...selection, ...job })
  assert.ok(context)
  assert.match(context.prompt, /What codename did we choose\?/)
  assert.match(context.prompt, /The launch codename is Juniper\./)
  assert.match(context.sys, /Ada/)
  assert.equal(context.principal.member, task.owner)
  assert.equal(context.capacity.recoveringContext, false)
  assert.equal(selection.live.suspended, false)
  assert.equal(p.rows('select 1 from segments where task=?', task.id).length, 0)
  assert.equal(p.one('select state from tasks where id=?', task.id).state, 'running')
})
