import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { leadNote } from '../runtime/turn/request-prompt.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }

test('a paraphrased handoff never carries a different owner quote', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-brief-'))
  const p = new Pack(dir, randomUUID(), 'Product')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Lead', 'Helper', 'L', binding)
  const members = ['Probe', 'Scout', 'Ridge'].map((name) => ({
    name,
    id: String(p.one('select owner from threads where id=?', p.agent(name, 'Helper', name[0], binding)).owner),
  }))
  p.message(thread, 'Stop the chamber legend overlapping. Also, where are we on launch status?')
  const task = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  const c = agentPrincipal(p, task, run, members)
  const call = (member: string, topic: string, extra = {}) =>
    invoke(p, c, 'team.consult', { member, focus: 'fact', mode: 'assign', topic, ...extra })
  const count = () => p.rows('select 1 from consultations').length
  for (const [member, wording] of [
    ['Probe', 'Plan the launch infrastructure and report status'],
    ['Scout', 'Review the launch pull request status'],
  ]) {
    const sent = await call(member, wording)
    assert.equal(sent.outcome, 'ok', sent.summary)
    const child = String((sent.data as Row).child)
    const stored = p.one('select input,criteria from tasks where id=?', child)
    assert.doesNotMatch(stored.input + stored.criteria, /chamber legend|where are we/)
    assert.ok(leadNote(p, child).includes(wording))
  }
  assert.equal((await call('Ridge', 'Paint the fence')).outcome, 'denied')
  assert.equal((await call('Ridge', 'Check launch status', { replyId: randomUUID() })).outcome, 'denied')
  p.run('update segments set manifest=? where id=?', '{"privatePeerReply":1,"heldMessage":1}', run)
  const withheld = await call('Ridge', 'Check launch status')
  assert.notEqual(withheld.outcome, 'ok', withheld.summary)
  assert.equal(count(), 2)
})

test('a one-word yes is never handed to a teammate as the work', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-yes-'))
  const p = new Pack(dir, randomUUID(), 'Product')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Lead', 'Helper', 'L', binding)
  const id = String(p.one('select owner from threads where id=?', p.agent('Probe', 'Helper', 'P', binding)).owner)
  p.message(thread, 'Yesh')
  const task = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  const c = agentPrincipal(p, task, run, [{ name: 'Probe', id }])
  for (const extra of [
    { useOwnerRequest: true },
    { topic: 'Yesh' },
    { topic: 'Yesh, review the launch pull request' },
  ]) {
    const sent = await invoke(p, c, 'team.consult', { member: 'Probe', focus: 'review', mode: 'assign', ...extra })
    assert.equal(sent.outcome, 'denied', sent.summary)
    assert.match(sent.summary, /only a yes/)
    assert.match(sent.summary, /as replyId/)
  }
  assert.equal(p.rows('select 1 from consultations').length, 0)
})
