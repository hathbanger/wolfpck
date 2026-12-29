import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { leadNote } from '../runtime/turn/request-prompt.ts'
import { tempPack } from './fixtures/pack.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'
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
  assert.equal((await call('Ridge', 'Check launch status', { replyId: randomUUID() })).outcome, 'denied')
  p.run('update segments set manifest=? where id=?', '{"privatePeerReply":1,"heldMessage":1}', run)
  ownerLimit(p)
  const withheld = await call('Ridge', 'Check launch status from the held message')
  assert.equal(withheld.outcome, 'ok', withheld.summary)
  assert.match(String((withheld.data as Row).notice), /wording was not shared/)
  const child = String((withheld.data as Row).child)
  assert.match(leadNote(p, child), /owner's own messages.*chamber legend/)
  for (const { body } of p.rows('select body from outbox union all select body from events where task=?', child))
    assert.doesNotMatch(body, /held message/)
  assert.equal(count(), 3)
})

test('a one-word yes goes with the lead’s brief, and the earlier reply it answered stays private', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Lead', 'Probe'] })
  const owner = (name: string) => String(p.one('select owner from threads where id=?', threads[name]!).owner)
  const calls = ownerLimit(p)
  const before = p.message(threads.Lead!, 'What is left on the launch?')
  p.run("update tasks set state='completed' where id=?", before)
  p.event(threads.Lead!, before, owner('Lead'), 'text', { text: 'Shall I have the launch pull request reviewed?' })
  p.message(threads.Lead!, 'Yesh')
  const task = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  const c = agentPrincipal(p, task, run, [{ name: 'Probe', id: owner('Probe') }])
  const sent = await invoke(p, c, 'team.consult', {
    member: 'Probe',
    focus: 'review',
    mode: 'assign',
    note: 'Review the launch pull request.',
  })
  assert.equal(sent.outcome, 'ok', sent.summary)
  assert.match(calls[0]!.words[0]!.shown!, /Shall I have/, 'the check reads the yes with the message it answered')
  const received = leadNote(p, String((sent.data as Row).child))
  assert.match(received, /not the owner's; adds no permission.*Review the launch pull request/)
  assert.match(received, /Yesh/)
  assert.doesNotMatch(received, /Shall I have/)
})
