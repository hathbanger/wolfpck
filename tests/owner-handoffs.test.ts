import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { therapyBoard } from '../runtime/agent-therapy.ts'
import { directAnswer } from '../runtime/answer-notifications.ts'
import { Pack } from '../runtime/store.ts'
import { ownerHandoff, syncOwnerHandoffs } from '../runtime/workshop/owner-handoffs.ts'
import { connectWorkshop, createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'

const binding = { provider: 'ollama', model: 'fixture' } as const

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-owner-handoff-')), base = join(dir, 'packs')
  const p = new Pack(base, uuid(), 'Widgets')
  const thread = p.agent('Rook', 'Release checker', 'R', binding)
  const packs = new Set([p])
  const w = createWorkshop(base, packs, developmentCheckout)
  connectWorkshop(packs)
  t.after(() => { for (const pack of packs) pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const id = p.message(thread, 'Add 5617994994 as approved for you to DM')
  const task = p.one('select * from tasks where id=?', id)
  const card = p.card(task, 'input', { question: 'Which Telegram account should I approve?' })
  p.run("update tasks set state='waiting_for_input' where id=?", id)
  return { p, w, packs, task: id, card, thread }
}

test('handing off a stuck assignment gives Workshop the question and note, flags therapy, and is idempotent', t => {
  const { p, w, packs, task, thread } = fixture(t)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task, note: 'It is my own number.' })
  const identity = workshopIdentity(w)!
  const dexter = w.one('select * from tasks where id=?', receipt.task)
  assert.equal(dexter.owner, identity.dexter)
  assert.match(String(dexter.input), /Which Telegram account should I approve\?/)
  assert.match(String(dexter.input), /Owner's note: It is my own number\./)
  assert.match(String(dexter.input), /Add 5617994994 as approved/)
  assert.ok(p.rows("select 1 from events where thread=? and task=? and json_extract(body,'$.text') like 'Handed to Workshop%'", thread, task).length)
  const flag = therapyBoard(p).flags.find((f: { trigger: string }) => f.trigger === 'owner_handoff')
  assert.ok(flag, 'the stuck agent gets an owner_handoff therapy flag')
  assert.deepEqual(ownerHandoff(w, packs, { pack: p.id, task }), receipt, 'a second tap returns the same hand-off')
  assert.equal(w.one('select count(*) n from workshop_owner_handoffs').n, 1)
  assert.equal(p.one("select state from tasks where id=?", task).state, 'waiting_for_input', 'the source waits until Workshop reports back')
})

test('Workshop’s result answers the pending question and resumes the agent once', t => {
  const { p, w, packs, task, card, thread } = fixture(t)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  const identity = workshopIdentity(w)!
  syncOwnerHandoffs(w)
  assert.equal(p.one('select state from cards where id=?', card).state, 'pending', 'nothing returns while Workshop is still working')
  w.event(identity.thread, receipt.task, identity.dexter, 'text', { text: 'Approved the owner’s own number; continue the DM setup.' })
  w.run("update tasks set state='completed' where id=?", receipt.task)
  syncOwnerHandoffs(w)
  syncOwnerHandoffs(w)
  assert.equal(p.one('select state from cards where id=?', card).state, 'submitted')
  const source = p.one('select state, input from tasks where id=?', task)
  assert.equal(source.state, 'queued')
  assert.match(String(source.input), /Approved the owner’s own number/)
  assert.equal(p.one("select count(*) n from events where thread=? and json_extract(body,'$.text') like 'Workshop · %'", thread).n, 1)
})

test('a failed Workshop run reports back without answering for the owner', t => {
  const { p, w, packs, task, card } = fixture(t)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  w.run("update tasks set state='failed' where id=?", receipt.task)
  syncOwnerHandoffs(w)
  assert.equal(p.one('select state from cards where id=?', card).state, 'pending')
  assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
  assert.ok(p.rows("select 1 from events where task=? and json_extract(body,'$.text') like 'Workshop · Workshop couldn''t finish%'", task).length)
})

test('finished or unknown assignments cannot be handed off', t => {
  const { p, w, packs, task } = fixture(t)
  p.run("update tasks set state='completed' where id=?", task)
  assert.throws(() => ownerHandoff(w, packs, { pack: p.id, task }), /already finished/)
  assert.throws(() => ownerHandoff(w, packs, { pack: p.id, task: uuid() }), /no longer active/)
  assert.throws(() => ownerHandoff(w, packs, { pack: uuid(), task }), /one of your Packs/)
})

test('a hand-off without a question resumes the stuck agent, which sends the resolved alert', t => {
  const { p, w, packs, task, thread } = fixture(t)
  p.run("update cards set state='cancelled' where task=?", task)
  p.run("update tasks set state='blocked' where id=?", task)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  assert.match(String(w.one('select input from tasks where id=?', receipt.task).input), /A plan or status summary does not count/)
  const identity = workshopIdentity(w)!
  const claim = w.claim()!
  const reply = w.event(identity.thread, receipt.task, identity.dexter, 'text', { text: 'Approved the number and recorded it.' })
  w.tx(() => w.finish(claim, 'completed'))
  syncOwnerHandoffs(w)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'queued', 'Workshop’s result restarts the stuck work')
  assert.equal(directAnswer(w, identity.thread, reply), undefined, 'Workshop stays quiet; the resumed agent reports')
  const rook = p.claim()!
  const done = p.event(thread, rook.id, rook.owner, 'text', { text: 'DMs to that number are on.' })
  p.tx(() => p.finish(rook, 'completed'))
  const alert = directAnswer(p, thread, done)
  assert.equal(alert?.title, 'Rook · Resolved')
  assert.match(String(alert?.body), /^Add 5617994994 as approved for you to DM · DMs to that number are on\./)
})

test('when the stuck work cannot restart, Workshop reports back instead of claiming it resolved', t => {
  const { p, w, packs, task } = fixture(t)
  p.run("update cards set state='cancelled' where task=?", task)
  p.run("update tasks set state='failed' where id=?", task)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  const identity = workshopIdentity(w)!
  const claim = w.claim()!
  assert.equal(claim.id, receipt.task)
  const reply = w.event(identity.thread, receipt.task, identity.dexter, 'text', { text: 'The number is approved; Rook needs a new request.' })
  w.tx(() => w.finish(claim, 'completed'))
  assert.equal(directAnswer(w, identity.thread, reply), undefined, 'no alert before Workshop’s result is delivered')
  syncOwnerHandoffs(w)
  const alert = directAnswer(w, identity.thread, reply)
  assert.equal(alert?.title, 'Dexter · Back with you')
  assert.match(String(alert?.body), /^Workshop reported back · The number is approved/)
  assert.ok(p.rows("select 1 from events where task=? and json_extract(body,'$.text') like 'Workshop · % It’s back with you.'", task).length)
})

test('a hand-off brief carries the full assignment, not a clipped display title', t => {
  const { p, w, packs, task } = fixture(t)
  p.run("update tasks set display_title='Add 5617994994', input=? where id=?", '/goal Add 5617994994 as approved for you to DM and confirm the first message lands', task)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  assert.match(String(w.one('select input from tasks where id=?', receipt.task).input), /Assignment: Add 5617994994 as approved for you to DM and confirm the first message lands/)
})

test('Workshop stays quiet when the agent it unblocked will send the resolved alert', t => {
  const { p, w, packs, task } = fixture(t)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  const identity = workshopIdentity(w)!
  const claim = w.claim()!
  const reply = w.event(identity.thread, receipt.task, identity.dexter, 'text', { text: 'Answered Rook.' })
  w.tx(() => w.finish(claim, 'completed'))
  assert.equal(directAnswer(w, identity.thread, reply), undefined)
})
