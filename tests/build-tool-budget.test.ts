import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { createGroupThread, roundTick } from '../runtime/group-room.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { tempPack } from './fixtures/pack.ts'

function build(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Bolt', 'Dibs'] })
  const members = ['Bolt', 'Dibs'].map((name) =>
    String(p.one('select owner from threads where id=?', threads[name]).owner),
  )
  const thread = createGroupThread(p, members, 'Crew', 'build')
  p.run('update kit_settings set budget=1')
  p.message(thread, 'Build the importer')
  const turn = () => {
    const task = p.claim()
    assert.ok(task, 'the Build has a next turn')
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
    const principal = agentPrincipal(p, task, run)
    const read = async () =>
      (await invoke(p, principal, 'pack.query', { sql: 'select count(*) as n from tasks' })).outcome
    return { task, run, read }
  }
  // What settleTurn records for a turn whose manifest says the tool limit was hit.
  const stopAtLimit = async ({ task, run, read }: ReturnType<typeof turn>) => {
    assert.equal(await read(), 'ok', 'each turn starts with its own tool-call allowance')
    assert.equal(await read(), 'limited')
    assert.equal(p.one("select json_extract(manifest,'$.jobToolkitLimit') hit from segments where id=?", run).hit, 1)
    p.event(thread, task.id, 'system', 'error', { toolBudgetLimit: true, text: 'Toolkit allowance exhausted.' })
    p.finish(task, 'blocked')
    roundTick(p)
  }
  const notes = () =>
    p
      .rows("select body from events where thread=? and author='system' order by rowid", thread)
      .map((e) => String(JSON.parse(e.body).text))
      .join('\n')
  return { p, thread, members, turn, stopAtLimit, notes }
}

test('a Build turn that uses up its tool calls does not stop or starve the later turns', async (t) => {
  const f = build(t)
  await f.stopAtLimit(f.turn()) // plan
  await f.stopAtLimit(f.turn()) // first member builds
  const second = f.turn()
  assert.equal(second.task.owner, f.members[1])
  await f.stopAtLimit(second)
  const checkpoint = f.turn()
  // A checkpoint cut off by the limit cannot declare the Build complete.
  f.p.event(f.thread, checkpoint.task.id, checkpoint.task.owner, 'text', { text: 'Build complete.' })
  await f.stopAtLimit(checkpoint)
  assert.equal(await f.turn().read(), 'ok')
  assert.match(f.notes(), /reached the tool-call limit \(1 per Build turn\).*The Build continues with the next turn\./)
  assert.doesNotMatch(f.notes(), /Build stopped/)
})

test('a Build turn blocked for any other reason still stops the Build', (t) => {
  const f = build(t)
  const { task } = f.turn()
  f.p.event(f.thread, task.id, 'system', 'error', { text: 'GitHub denied this push.' })
  f.p.finish(task, 'blocked')
  roundTick(f.p)
  assert.equal(f.p.claim(), undefined)
  assert.match(f.notes(), /Build stopped/)
})
