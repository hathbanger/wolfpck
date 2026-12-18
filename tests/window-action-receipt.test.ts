import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, bindDiagnostics, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

test('a missed window expectation is unconfirmed until a later receiving read proves it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-window-receipt-'))
  const pack = new Pack(dir, randomUUID(), 'Window receipt')
  t.after(() => {
    bindDiagnostics(async () => [])
    pack.db.close()
    rmSync(dir, {recursive:true, force:true})
  })
  const target = randomUUID()
  const view = (text: string) => ({outcome:'ok', observation:randomUUID(), target,
    application:'TextEdit', window:'Fixture', buttons:['Save'], text:[text]})
  let visible = 'Not saved'
  let presses = 0
  bindDiagnostics(async (_operation, args) => {
    if (args.action === 'observe') return view(visible)
    presses++
    return visible === 'Saved'
      ? {outcome:'dispatched', after:view(visible)}
      : {outcome:'dispatched', readback:'expected_missing', after:view('Still saving')}
  })
  const thread = pack.agent('Scout', 'Verify forms', 'S', {provider:'ollama', model:'fixture'})
  pack.message(thread, 'Use TextEdit to save a fixture.')
  const task = pack.claim()!
  const run = randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task.id, '{}')
  const agent = agentPrincipal(pack, task, run)
  const observe = () => invoke(pack, agent, 'computer.window', {action:'observe'})
  const press = (observation: string) => invoke(pack, agent, 'computer.window', {
    action:'press', observation, label:'Save', expect:'Saved',
  })
  const first = await observe()
  const action = await press((first.data as Row).observation)
  assert.equal(action.outcome, 'unknown', action.summary)
  assert.equal(pack.one('select outcome from kit_activity where id=?', action.id).outcome, 'unknown')
  const pending = action.data as Row
  assert.equal(pending.dispatched, true)
  assert.equal(pending.readback, 'expected_missing')
  assert.deepEqual(pending.after.text, ['Still saving'])
  assert.notEqual(pending.after.id, action.id)
  assert.equal(pack.one('select outcome from kit_activity where id=?', pending.after.id).outcome, 'ok')
  const blocked = await press(pending.after.observation)
  assert.equal(blocked.outcome, 'conflict', blocked.summary)
  assert.match(blocked.summary, new RegExp(action.id))
  assert.equal(presses, 1)

  visible = 'Saved'
  const received = await observe()
  const proof = await invoke(pack, agent, 'work.proof', {target:'Fixture form', attempt:action.id,
    status:'confirmed', observation:'Saved was visible without another press.', evidence:[received.id]})
  assert.equal(proof.outcome, 'ok', proof.summary)
  assert.equal(presses, 1)
  const next = await press((received.data as Row).observation)
  assert.equal(next.outcome, 'ok', next.summary)
  assert.equal(presses, 2)
})
