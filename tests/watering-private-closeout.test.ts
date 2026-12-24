import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { leadNote } from '../runtime/turn/request-prompt.ts'
import { workBrief } from '../runtime/work-handoffs.ts'

const success = 'Return a remote test receipt.\nConfirm that the Mac reused it.'
const decisionScope = 'Birch can choose the order of the checks.'
const text = 'Ask Birch to review the synthetic CI migration.\n' + decisionScope + '\n' + success

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'watering-closeout-'))
  const p = new Pack(dir, uuid(), 'Disposable Pack')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const member = (name: string) => {
    const thread = p.agent(name, 'Reviewer', name[0], { provider: 'ollama', model: 'fixture' })
    return { thread, id: String(p.one('select owner from threads where id=?', thread).owner), name }
  }
  const lead = member('Ash')
  const worker = member('Birch')
  setPackAlpha(p, lead.id)
  const device = uuid()
  wateringHoleCommand(p, { action: 'open' }, device)
  wateringHoleCommand(p, { action: 'send', key: uuid(), as: 'Operator', text }, device)
  const task = p.tx(() => p.claim())!
  const run = uuid()
  p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', run, lead.thread, task.id, '{}', run, null, '{}')
  const principal = agentPrincipal(p, task, run, [worker])
  const delegate = (scope: string, closeout = success, background = true) =>
    invoke(p, principal, 'team.consult', {
      mode: background ? 'assign' : 'ask',
      member: worker.id,
      topic: text,
      focus: background ? 'review' : 'implement',
      success: closeout,
      decisionScope: scope,
    })
  return { p, task, lead, worker, delegate }
}

test('private Watering Hole assignment exposes ownership, decisions and closeout criteria to its assignee', async (t) => {
  const { p, task, worker, delegate } = fixture(t)
  const result = await delegate(decisionScope)
  assert.equal(result.outcome, 'ok', result.summary)
  const child = p.one('select id,owner from tasks where parent=?', task.id)
  assert.equal(child.owner, worker.id)
  const criteria = workBrief(p, child.id, worker.id)?.criteria ?? ''
  assert.match(criteria, /Accountable owner: Birch/)
  assert.ok(criteria.includes('Decisions you can make: ' + decisionScope))
  assert.ok(criteria.includes('1. Return a remote test receipt.\n2. Confirm that the Mac reused it.'))
  assert.match(criteria, /Met or Still open/)
  assert.match(criteria, /Attach an evidence reference/)
})

test('private Watering Hole closeout delivers a separate status and evidence for each check', async (t) => {
  const { p, task, lead, worker, delegate } = fixture(t)
  const result = await delegate(decisionScope, success, false)
  assert.equal(result.outcome, 'ok', result.summary)
  const child = p.one('select id from tasks where parent=?', task.id).id
  const question = JSON.parse(
    p.one(
      "select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",
      child,
    ).body,
  )
  const leadPeer = p.one('select peer from agents where id=?', lead.id).peer
  const workerPeer = p.one('select peer from agents where id=?', worker.id).peer
  p.receive(worker.id, leadPeer, question)
  const running = p.tx(() => p.claim())!
  assert.equal(running.id, child)
  const closeout = '1. Met — remote test receipt: fixture-run-123.\n2. Still open — no Mac receipt yet.'
  const answer = {
    ...question,
    id: uuid(),
    kind: 'answer' as const,
    from: worker.id,
    to: lead.id,
    parent: question.id,
    text: closeout,
  }
  p.tx(() => {
    p.finish(running, 'completed')
    p.queue(answer)
  })
  p.run("update outbox set state='attempting',tries=1 where id=?", answer.id)
  p.receive(lead.id, workerPeer, answer)
  const received = p.one(
    "select json_extract(body,'$.text') text from events where task=? and author=? and json_extract(body,'$.message')=?",
    child,
    worker.id,
    answer.id,
  )
  assert.equal(received.text, closeout)
})

test('private Watering Hole assignment rejects unquoted decisions without dispatching', async (t) => {
  const { p, task, delegate } = fixture(t)
  const result = await delegate('Birch can change the release policy.')
  assert.equal(result.outcome, 'denied', result.summary)
  assert.equal(p.rows('select id from tasks where parent=?', task.id).length, 0)
})

test('private Watering Hole assignment does not present the lead wording as the operator finish line', async (t) => {
  const { p, task, worker, delegate } = fixture(t)
  const result = await delegate(decisionScope, 'Close when the release is merged.')
  assert.equal(result.outcome, 'ok', result.summary)
  const child = p.one('select id from tasks where parent=?', task.id)
  const criteria = workBrief(p, child.id, worker.id)?.criteria ?? ''
  assert.match(criteria, /Accountable owner: Birch/)
  assert.match(criteria, /The request states none/)
  assert.doesNotMatch(criteria, /release is merged/)
  assert.match(leadNote(p, child.id), /not the owner's.*release is merged/)
})
