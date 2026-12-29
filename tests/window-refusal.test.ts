import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { agentPrincipal, bindDiagnostics, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import type { Pack } from '../runtime/store.ts'
import { tempPack } from './fixtures/pack.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'

const start = (p: Pack, task: Row, members: { name: string; id: string }[] = []) => {
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  return agentPrincipal(p, task, run, members)
}

const assertRefused = (result: { outcome: string; summary: string }) => {
  assert.equal(result.outcome, 'denied', result.summary)
  assert.match(result.summary, /Stop retrying/)
  assert.match(result.summary, /ask the owner to initiate the request in Wolfpack desktop chat/)
  assert.doesNotMatch(result.summary, /Send the request from/)
}

const setup = (t: Parameters<typeof tempPack>[0]) => {
  const { p, threads } = tempPack(t, { agents: ['Lead', 'Probe'] })
  const operations: string[] = []
  bindDiagnostics(async (_operation, args) => {
    operations.push(String(args.action))
    return { outcome: 'denied', message: 'The owner did not approve this window.' }
  })
  t.after(() => bindDiagnostics(async () => []))
  const probe = String(p.one('select owner from threads where id=?', threads.Probe!).owner)
  return { p, threads, operations, probe }
}

test('a teammate’s background assignment is refused a Mac window before any access', async (t) => {
  const { p, threads, operations, probe } = setup(t)
  ownerLimit(p)
  p.message(threads.Lead!, 'Have Probe check the open TextEdit window.')
  const lead = start(p, p.claim()!, [{ name: 'Probe', id: probe }])
  const sent = await invoke(p, lead, 'team.consult', {
    member: 'Probe',
    focus: 'fact',
    mode: 'assign',
    topic: 'Check the open TextEdit window.',
  })
  assert.equal(sent.outcome, 'ok', sent.summary)
  const id = String((sent.data as Row).child)
  p.run("update tasks set state='running' where id=?", id)
  const child = p.one('select * from tasks where id=?', id)
  assertRefused(await invoke(p, start(p, child), 'computer.window', { action: 'observe' }))
  assert.deepEqual(operations, [])
})

test('a job no owner message started is refused a Mac window before any access', async (t) => {
  const { p, threads, operations, probe } = setup(t)
  p.message(threads.Lead!, 'Check the launch notes.')
  const lead = p.claim()!
  const task = randomUUID()
  p.run(
    "insert into tasks(id,root,owner,thread,input,state) values(?,?,?,?,'Check the open window.','running')",
    task,
    lead.root,
    probe,
    threads.Probe!,
  )
  const agent = start(p, p.one('select * from tasks where id=?', task))
  assertRefused(await invoke(p, agent, 'computer.window', { action: 'observe' }))
  assert.deepEqual(operations, [])
})

test('an owner’s own window request still goes to the Mac for approval', async (t) => {
  const { p, threads, operations } = setup(t)
  p.message(threads.Lead!, 'Check the open TextEdit window.')
  const result = await invoke(p, start(p, p.claim()!), 'computer.window', { action: 'observe' })
  assert.deepEqual(operations, ['observe'])
  assert.equal(result.outcome, 'denied')
  assert.match(result.summary, /did not approve this window/)
})
