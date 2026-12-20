import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { DeploymentSteering, ownerTasks, steerNativeTurn } from '../runtime/deployment-steering.ts'
import { runtimeCommands, shellCommands } from '../runtime/command-surface.ts'
import { runPackCommand } from '../server/pack-cli.ts'

const legacy = async () => { assert.fail('must not fall back to ordinary steering') }

test('CLI task recovery uses local control and acknowledges only the exact existing build attempt', async t => {
  const dir = mkdtempSync(tmpdir() + '/wp-drain-steering-')
  const p = new Pack(dir, uuid(), 'Disposable')
  const wrongPack = new Pack(dir, uuid(), 'Other Pack')
  t.after(() => { p.db.close(); wrongPack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Bolt', 'Builder', 'B', { provider: 'ollama', model: 'fixture' })
  const other = p.agent('Other', 'Reviewer', 'O', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const root = uuid()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Build fixture')
  const id = p.task(root, member, thread, 'Build fixture')
  const queued = p.task(root, member, thread, 'Not running')
  for (const key of [id, queued]) p.run('insert into issue_build_tasks values(?)', key)
  p.run("update tasks set state='running',epoch=2,started=? where id=?", Date.now(), id)
  p.run('insert into pr_job_drafts values(?,?,?,?,?,?,?)', id, 'example/repo', '', 'fixture/branch', 'a'.repeat(40), '', '[{}]')
  const live = new DeploymentSteering()
  let draining = false
  const cli = (args: string[], text?: string, request?: string) => runPackCommand({
    events: async () => { throw Error('No socket needed') },
    call: async (method, path, body) => {
      assert.equal(method, 'POST')
      const { action, args } = body as { action: string; args: Record<string, unknown> }
      if (action === 'packs') return { result: [{ id: p.id, name: 'Disposable' }] }
      if (action === 'snapshot') return { result: { agents: [], groups: [] } }
      assert.equal(path, '/v1/desktop/command')
      assert.equal(shellCommands.has(action), true)
      assert.equal(runtimeCommands.has(action), false)
      assert.equal(args.pack, p.id)
      assert.equal(args.thread, thread)
      return { result: await ownerTasks(p, thread, args.operation, draining, live, legacy) }
    },
  }, 'tasks', args, { pack: p.id, thread, json: true, text, request })
  const output = t.mock.method(console, 'log', () => {})
  assert.equal(await cli([]), 0)
  assert.ok(JSON.parse(output.mock.calls.at(-1)!.arguments[0]).some((row: { id: string; hasSavedDraft: boolean; state: string }) =>
    row.id === id && row.hasSavedDraft && row.state === 'running'))
  const turn = uuid()
  const result = Promise.withResolvers<{ turnId: string }>()
  const dispatched = Promise.withResolvers<void>()
  let calls = 0
  const unbind = live.bind(p, id, 2, text => steerNativeTurn(async (method, args) => {
    calls++
    dispatched.resolve()
    assert.equal(method, 'turn/steer')
    assert.equal((args as { expectedTurnId: string }).expectedTurnId, turn)
    assert.match(JSON.stringify(args), /verified PR receipt/)
    return result.promise
  }, 'native-thread', turn, text))
  const op = { action: 'steer', ref: id.slice(0, 8), text: 'Read this verified PR receipt and finish.', request: uuid() }
  draining = true
  await assert.rejects(ownerTasks(p, other, op, true, live, legacy), /No single task/)
  await assert.rejects(ownerTasks(wrongPack, thread, op, true, live, legacy), /No single task/)
  await assert.rejects(ownerTasks(p, thread, { ...op, ref: queued }, true, live, legacy), /no steerable active turn/)
  await assert.rejects(ownerTasks(p, thread, { ...op, text: 'x'.repeat(16001) }, true, live, legacy))
  const sent = cli(['steer', op.ref], op.text, op.request)
  // Let the first CLI invocation reach its pending receiving RPC before retrying.
  await Promise.race([dispatched.promise, sent.then(() => assert.fail('CLI finished before dispatch'))])
  assert.equal(calls, 1)
  assert.equal(await cli(['steer', op.ref], op.text, op.request), 6)
  result.resolve({ turnId: turn })
  assert.equal(await sent, 0)
  const received = { task: id, attempt: 2, request: op.request, status: 'received', turn }
  assert.deepEqual(JSON.parse(output.mock.calls.at(-1)!.arguments[0]), { pack: p.id, thread, ...received })
  await assert.rejects(ownerTasks(p, thread, { ...op, text: 'different' }, true, live, legacy), /different instruction/)
  assert.deepEqual(await ownerTasks(p, thread, { ...op, request: undefined }, true, live, legacy), received)
  assert.deepEqual(await ownerTasks(p, thread, { ...op, request: uuid() }, true, live, legacy), received)
  await assert.rejects(ownerTasks(p, thread, { ...op, request: uuid(), text: 'a second instruction' }, true, live, legacy), /already has a recovery instruction/)
  unbind()
  // Simulate the original attempt settling normally; readback needs no live turn.
  p.run("update tasks set state='completed' where id=?", id)
  assert.deepEqual(await ownerTasks(p, thread, op, true, new DeploymentSteering(), legacy), received)
  assert.equal(calls, 1)
  assert.equal(p.one('select count(*) n from tasks').n, 2)
  assert.equal(p.one('select state from tasks where id=?', queued).state, 'queued')
  assert.equal(p.one('select cancelled from roots where id=?', root).cancelled, 0)
  assert.equal(p.one('select revision from pr_job_drafts where task=?', id).revision, 'a'.repeat(40))
})

test('native transport refuses an acknowledgement for a different turn', async () => {
  await assert.rejects(steerNativeTurn(async () => ({ turnId: 'other' }), 'thread', 'turn', 'receipt'), /did not acknowledge/)
})
