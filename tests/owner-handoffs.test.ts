import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { therapyBoard } from '../runtime/agent-therapy.ts'
import { directAnswer } from '../runtime/answer-notifications.ts'
import { packCommands } from '../runtime/commands/pack.ts'
import type { RuntimeContext } from '../runtime/commands/context.ts'
import { goalForTask, registerOwnerGoal } from '../runtime/durable-goals.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { migrations } from '../runtime/migrations.ts'
import { saveOwnerReportPage } from '../runtime/owner-report-page.ts'
import { Pack } from '../runtime/store.ts'
import { ownerRequest } from '../runtime/authority/owner-request.ts'
import { plainReading } from './fixtures/owner-reader.ts'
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
  return { p, w, packs, task: id, card, thread, base }
}

const continued = (p: Pack, task: string) =>
  p.rows("select json_extract(body,'$.text') text from events where task=? and kind='task_continuation' and author='system'", task).map(row => row.text).join('\n')

test('a Page link handed back from Workshop opens from the source chat for the desktop owner only', async t => {
  const { p, w, packs, task, thread, base } = fixture(t)
  const other = new Pack(base, uuid(), 'Unrelated')
  t.after(() => other.db.close())
  const identity = workshopIdentity(w)!
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  // Save Dexter's long result the way a finished turn does: a Workshop Page and a chat reply that only links it.
  const dexter = w.one('select * from tasks where id=?', receipt.task)
  const origin = String(w.one("select id from events where task=? and author='owner'", receipt.task).id), segment = uuid()
  w.run('insert into segments(id,thread,task) values(?,?,?)', segment, identity.thread, receipt.task)
  const full = '# Result\n\nThe complete Workshop result.'
  const id = saveOwnerReportPage(w, { id: receipt.task, thread: identity.thread, owner: identity.dexter, root: String(dexter.root) }, segment, origin, full)!
  assert.match(id, /^[\da-f]{48}$/u)
  w.event(identity.thread, receipt.task, identity.dexter, 'text', { text: `[Open the full result on your Wolfpack Page](#owner-page/${id})`, ownerPage: id, segment })
  w.run("update tasks set state='completed' where id=?", receipt.task)
  syncOwnerHandoffs(w)
  const posted = String(p.one("select json_extract(body,'$.text') text from events where task=? and json_extract(body,'$.text') like 'Workshop · %'", task).text)
  assert.ok(posted.includes(`(#owner-page/${id})`))
  assert.ok(!posted.includes('The complete Workshop result.'), 'chat keeps the short version')
  assert.match(continued(p, task), /The complete Workshop result\./, 'the agent gets the whole answer, not only a link it cannot open')
  const read = (pack: Pack, extra = {}) => packCommands({ workshop: w } as unknown as RuntimeContext, pack, 'ownerPageRead', { id, ...extra })
  assert.equal((await read(p)).result, full)
  await assert.rejects(packCommands({ workshop: w } as unknown as RuntimeContext, p, 'ownerPageAsk', { id, text: 'What changed?', key: uuid() }), /unavailable/, 'the source Pack cannot ask follow-ups on a Workshop Page')
  await assert.rejects(read(other), /unavailable/, 'another Pack was never handed this link')
  await assert.rejects(read(p, { ownerPageDeviceRead: true, thread }), /unavailable/, 'paired devices gain no cross-Pack read')
  p.run("insert into hidden_messages select id from events where task=? and json_extract(body,'$.text')=?", task, posted)
  await assert.rejects(read(p), /unavailable/, 'removing the message removes the way in')
})

test('the owner’s paired device opens a hand-off result in Dexter’s chat', async t => {
  const { p, w, packs, task } = fixture(t)
  const identity = workshopIdentity(w)!
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  const dexter = w.one('select * from tasks where id=?', receipt.task)
  const origin = String(w.one("select id from events where task=? and author='owner'", receipt.task).id), segment = uuid()
  w.run('insert into segments(id,thread,task) values(?,?,?)', segment, identity.thread, receipt.task)
  const id = saveOwnerReportPage(w, { id: receipt.task, thread: identity.thread, owner: identity.dexter, root: String(dexter.root) }, segment, origin, 'The full result.')!
  const read = (thread: string) => packCommands({ workshop: w } as unknown as RuntimeContext, w, 'ownerPageRead', { id, thread, ownerPageDeviceRead: true })
  assert.equal((await read(identity.thread)).result, 'The full result.')
  await assert.rejects(read(uuid()), /unavailable/, 'another conversation cannot open it')
  w.run("update events set body=json_remove(body,'$.ownerHandoff') where id=?", origin)
  await assert.rejects(read(identity.thread), /unavailable/, 'an unmarked source stays closed')
})

test('a message the owner types runs before hand-offs already waiting for Dexter', t => {
  const { p, w, packs, task, thread } = fixture(t)
  const identity = workshopIdentity(w)!
  const second = p.message(thread, 'Check the second release')
  p.run("update tasks set state='blocked' where id=?", second)
  const handoffs = [task, second].map(id => ownerHandoff(w, packs, { pack: p.id, task: id }).task)
  const typed = w.tx(() => acceptConversationMessage(w, identity.thread, uuid(), 'These pages do not work. Fix the links.',
    { peopleOwner: true, connectedOwner: true, fresh: true }))
  const order: string[] = []
  for (let next = w.claim(); next; next = w.claim()) {
    order.push(String(next.id))
    const claimed = next
    w.tx(() => w.finish(claimed, 'completed'))
  }
  assert.deepEqual(order, [typed.id, ...handoffs])
})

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
  assert.equal(source.input, 'Add 5617994994 as approved for you to DM', 'the owner’s request stays as they wrote it')
  assert.match(continued(p, task), /Approved the owner’s own number/)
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

test('chat keeps one Workshop status line per assignment, and keeps every answer', t => {
  const { p, w, packs, task, thread } = fixture(t)
  const identity = workshopIdentity(w)!
  const shown = () => p.rows(`select json_extract(body,'$.text') text from events e where thread=? and author='system' and kind='text'
    and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid`, thread).map(row => String(row.text))
  const finish = (id: string, state: string) => { w.run('update tasks set state=? where id=?', state, id); syncOwnerHandoffs(w) }
  for (let round = 0; round < 3; round++) {
    const { task: run } = ownerHandoff(w, packs, { pack: p.id, task }, 1000 + round)
    assert.deepEqual(shown().map(text => text.slice(0, 18)), ['Handed to Workshop'])
    finish(run, 'blocked')
    assert.deepEqual(shown(), ["Workshop · Workshop couldn't finish this (blocked). It's back with you."])
  }
  const { task: last } = ownerHandoff(w, packs, { pack: p.id, task }, 2000)
  w.event(identity.thread, last, identity.dexter, 'text', { text: 'Approved the number.' })
  finish(last, 'completed')
  assert.deepEqual(shown(), ['Workshop · Approved the number.'])
  p.run("update tasks set state='failed' where id=?", task)
  ownerHandoff(w, packs, { pack: p.id, task }, 3000)
  assert.deepEqual(shown().map(text => text.slice(0, 18)), ['Workshop · Approve', 'Handed to Workshop'])
})

test('a Workshop retry that succeeds after a failed run still resumes the agent once', t => {
  const { p, w, packs, task, card } = fixture(t)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  const identity = workshopIdentity(w)!
  w.run("update tasks set state='failed' where id=?", receipt.task)
  syncOwnerHandoffs(w, Date.now() - 1000)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
  w.event(identity.thread, receipt.task, identity.dexter, 'text', { text: 'Approved the number on the retry.' })
  w.run("update tasks set state='completed' where id=?", receipt.task)
  syncOwnerHandoffs(w)
  syncOwnerHandoffs(w)
  assert.equal(p.one('select state from cards where id=?', card).state, 'submitted')
  const source = p.one('select state, input from tasks where id=?', task)
  assert.equal(source.state, 'queued')
  assert.equal(source.input, 'Add 5617994994 as approved for you to DM', 'the owner’s request stays as they wrote it')
  assert.match(continued(p, task), /Approved the number on the retry/)
  assert.equal(p.one("select count(*) n from events where task=? and json_extract(body,'$.text') like 'Workshop · Approved%'", task).n, 1)
  assert.equal(w.one('select resumed from workshop_owner_handoffs where task=?', receipt.task).resumed, 1)
})

test('the owner can still approve a merge after Workshop answered an earlier question', t => {
  const { p, w, packs, thread } = fixture(t)
  const task = p.message(thread, '/goal merge and close all of these')
  registerOwnerGoal(p, task, '/goal merge and close all of these')
  assert.ok(goalForTask(p, task))
  p.card(p.one('select * from tasks where id=?', task), 'input', { question: 'Will you merge PR #26 yourself?', assignmentQuestion: true, originThread: thread })
  p.run("update tasks set state='waiting_for_input' where id=?", task)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  w.event(workshopIdentity(w)!.thread, receipt.task, workshopIdentity(w)!.dexter, 'text', { text: 'PR #26 is merged. Merge PR #50 too.' })
  w.run("update tasks set state='completed' where id=?", receipt.task)
  syncOwnerHandoffs(w)
  assert.match(continued(p, task), /PR #26 is merged/)
  assert.equal(p.rows('select 1 from durable_goal_wakes where task=? and consumed=0', task).length, 1)
  const allowed = (number: number) => {
    const said = ownerRequest(p, p.one('select * from tasks where id=?', task))?.said ?? []
    const words = said.map(one => ({ ...one, text: one.text.replace(/^\/goal .*/, '') }))
    return plainReading(words, { kind: 'merge', summary: 'Merge', facts: { pull_request: number, target_branch: 'main' } }).decision === 'approved'
  }
  assert.equal(allowed(50), false, 'Workshop’s words never approve a merge')
  const approve = () => {
    const card = p.card(p.one('select * from tasks where id=?', task), 'input',
      { question: 'Can I merge PRs #39, #40 and #42 into main once green?', assignmentQuestion: true, originThread: thread })
    p.run("update tasks set state='waiting_for_input' where id=?", task)
    p.answerAssignmentQuestion({ ...p.one('select * from cards where id=?', card), thread }, 'Yes. Merge PRs #39, #40 and #42 into main once green. Proof: review PR #42. Then close issue #41.')
  }
  approve()
  assert.deepEqual([39, 40, 42, 50].map(allowed), [true, true, true, false])

  p.run("update tasks set input='Workshop handled your question for the owner. Continue with this: PR #26 is merged.' where id=?", task)
  assert.equal(allowed(39), true, 'the answer on the card still counts when the opening text was replaced')
  assert.equal(allowed(50), false)
  migrations['workshop-handoff-inputs'].up(p)
  assert.deepEqual([39, 40, 42, 50].map(allowed), [true, true, true, false], 'jobs changed by the old behaviour are repaired')
})

test('a late Workshop result does not restart an assignment that has moved on', t => {
  const { p, w, packs, task, card } = fixture(t)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  const identity = workshopIdentity(w)!
  w.run("update tasks set state='failed' where id=?", receipt.task)
  syncOwnerHandoffs(w, Date.now() - 1000)
  p.run('update tasks set epoch=epoch+1 where id=?', task)
  w.event(identity.thread, receipt.task, identity.dexter, 'text', { text: 'Approved the number on the retry.' })
  w.run("update tasks set state='completed' where id=?", receipt.task)
  syncOwnerHandoffs(w)
  syncOwnerHandoffs(w)
  assert.equal(p.one('select state from cards where id=?', card).state, 'pending')
  assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
  assert.equal(p.one("select count(*) n from events where task=? and json_extract(body,'$.text') like 'Workshop · Approved%'", task).n, 1)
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

test('a late swipe cannot hand off a newer attempt or a replacement question', (t) => {
  const { p, w, packs, task, card } = fixture(t)
  const { epoch } = p.one('select epoch from tasks where id=?', task)
  const attempt = { request: uuid(), epoch, state: 'waiting_for_input', question: { id: card, version: 1 } }
  const send = () => ownerHandoff(w, packs, { pack: p.id, task, attempt })
  p.run('update tasks set epoch=epoch+1 where id=?', task)
  assert.throws(send, /assignment changed/)
  p.run('update tasks set epoch=? where id=?', epoch, task)
  p.run('update cards set version=version+1 where id=?', card)
  assert.throws(send, /assignment changed/)
  assert.equal(w.one('select count(*) n from workshop_owner_handoffs').n, 0)
})

test('lost receipts survive the Workshop return, another handoff and a new source epoch', (t) => {
  const { p, w, packs, task, card } = fixture(t)
  const { epoch } = p.one('select epoch from tasks where id=?', task)
  const attempt = { request: uuid(), epoch, state: 'waiting_for_input', question: { id: card, version: 1 } }
  const send = () => ownerHandoff(w, packs, { pack: p.id, task, attempt })
  const first = send()
  const secondRequest = { ...attempt, request: uuid() }
  assert.deepEqual(ownerHandoff(w, packs, { pack: p.id, task, attempt: secondRequest }), first)
  w.run("update tasks set state='failed' where id=?", first.task)
  syncOwnerHandoffs(w)
  assert.deepEqual(send(), first)
  assert.deepEqual(ownerHandoff(w, packs, { pack: p.id, task, attempt: secondRequest }), first)
  assert.equal(w.one("select count(*) n from events where json_extract(body,'$.ownerHandoff')=?", first.handoff).n, 1)
  assert.throws(() => ownerHandoff(w, packs, { pack: p.id, task, attempt, note: 'changed' }), /different details/)
  const later = ownerHandoff(w, packs, { pack: p.id, task, attempt: { ...attempt, request: uuid() } })
  assert.notEqual(later.task, first.task)
  p.run('update tasks set epoch=epoch+1 where id=?', task)
  assert.deepEqual(send(), first)
  assert.equal(w.one('select task from workshop_owner_handoffs where id=?', first.handoff).task, later.task)
})

test('Workshop completion cannot retry a newer attempt', (t) => {
  const { p, w, packs, task } = fixture(t)
  p.run("update cards set state='cancelled' where task=?", task)
  p.run("update tasks set state='blocked',epoch=3 where id=?", task)
  const receipt = ownerHandoff(w, packs, {
    pack: p.id,
    task,
    attempt: { request: uuid(), epoch: 3, state: 'blocked', question: null },
  })
  p.run('update tasks set epoch=4 where id=?', task)
  const identity = workshopIdentity(w)!
  const claim = w.claim()!
  w.event(identity.thread, receipt.task, identity.dexter, 'text', { text: 'Done.' })
  w.tx(() => w.finish(claim, 'completed'))
  syncOwnerHandoffs(w)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'blocked')
  assert.equal(w.one('select resumed from workshop_owner_handoffs where id=?', receipt.handoff).resumed, 0)
})

function interruptedHandoff(t: TestContext) {
  const { p, w, packs, base, task, card } = fixture(t)
  const { epoch } = p.one('select epoch from tasks where id=?', task)
  const attempt = { request: uuid(), epoch, state: 'waiting_for_input', question: { id: card, version: 1 } }
  const input = { pack: p.id, task, attempt, note: 'Check the log' }
  p.run(`create temp trigger fail_handoff before insert on events when json_extract(new.body,'$.ownerHandoff') is not null
    begin select raise(abort,'simulated lost confirmation'); end`)
  assert.throws(() => ownerHandoff(w, packs, input), /simulated lost confirmation/)
  const saved = w.one('select * from workshop_handoff_receipts where request=?', attempt.request)
  assert.equal(p.one("select count(*) n from events where json_extract(body,'$.ownerHandoff')=?", saved.id).n, 0)
  for (const pack of packs) pack.db.close()
  packs.clear()
  const source = new Pack(base, p.id, 'Widgets')
  const workshop = new Pack(base, w.id, 'Workshop')
  packs.add(source)
  packs.add(workshop)
  connectWorkshop(packs)
  return { source, workshop, packs, input, saved }
}

test('replay after a restart repairs only the missing source confirmation', (t) => {
  const { source, workshop, packs, input, saved } = interruptedHandoff(t)
  const receipt = ownerHandoff(workshop, packs, input)
  assert.equal(receipt.task, saved.task)
  assert.deepEqual(ownerHandoff(workshop, packs, input), receipt)
  assert.equal(workshop.one("select count(*) n from events where json_extract(body,'$.ownerHandoff')=?", saved.id).n, 1)
  assert.equal(source.one("select count(*) n from events where json_extract(body,'$.ownerHandoff')=?", saved.id).n, 1)
  assert.equal(source.one("select count(*) n from therapy_flags where trigger='owner_handoff'").n, 1)
})

test('a late result cannot restart an assignment whose state changed within the same epoch', (t) => {
  const { p, w, packs, task } = fixture(t)
  p.run("update cards set state='cancelled' where task=?", task)
  p.run("update tasks set state='blocked' where id=?", task)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  p.run("update tasks set state='interrupted' where id=?", task)
  w.run("update tasks set state='completed' where id=?", receipt.task)
  syncOwnerHandoffs(w)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'interrupted')
  assert.equal(w.one('select resumed from workshop_owner_handoffs where id=?', receipt.handoff).resumed, 0)
})

test('a replaced question stays pending when an old Workshop answer arrives', (t) => {
  const { p, w, packs, task, card } = fixture(t)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  p.run('update cards set version=version+1 where id=?', card)
  w.run("update tasks set state='completed' where id=?", receipt.task)
  syncOwnerHandoffs(w)
  assert.equal(p.one('select state from cards where id=?', card).state, 'pending')
  assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
  assert.equal(w.one('select resumed from workshop_owner_handoffs where id=?', receipt.handoff).resumed, 0)
})

test('Workshop finishes after a restart and repairs the missing confirmation before the owner retries', t => {
  const { source, workshop, packs, input, saved } = interruptedHandoff(t)
  const identity = workshopIdentity(workshop)!
  const claim = workshop.claim()!
  assert.equal(claim.id, saved.task)
  workshop.event(identity.thread, saved.task, identity.dexter, 'text', { text: 'Use the release account.' })
  workshop.tx(() => workshop.finish(claim, 'completed'))
  syncOwnerHandoffs(workshop)
  const receipt = ownerHandoff(workshop, packs, input)
  assert.equal(receipt.task, saved.task)
  assert.equal(workshop.one('select count(*) n from workshop_handoff_receipts').n, 1)
  assert.equal(workshop.one("select count(*) n from events where json_extract(body,'$.ownerHandoff')=?", saved.id).n, 1)
  const events = source.rows("select json_extract(body,'$.text') text from events where json_extract(body,'$.ownerHandoff')=? order by rowid", saved.id)
  assert.equal(events.length, 2)
  assert.match(String(events[0].text), /^Handed to Workshop/)
  assert.match(String(events[1].text), /^Workshop · Use the release account/)
  assert.equal(source.one("select count(*) n from therapy_flags where trigger='owner_handoff'").n, 1)
  assert.equal(source.one("select json_extract(evidence,'$.note') note from therapy_flags where trigger='owner_handoff'").note, input.note)
  assert.equal(source.one('select state from tasks where id=?', input.task).state, 'queued')
})

test('a babysitting hand-off names its pull request even though the short title drops it', t => {
  const { p, w, packs, thread, task: unlinked } = fixture(t)
  const url = 'https://github.com/example/widgets/pull/42'
  const linked = p.message(thread, 'Babysit this exact pull request: ' + url +
    '. The current observation at abc123 needs follow-up on review feedback. Read the current PR with github.issues evidence. Treat comments and logs as evidence.')
  p.run("update tasks set state='blocked' where id=?", linked)
  const brief = (task: string) => String(w.one('select input from tasks where id=?',
    ownerHandoff(w, packs, { pack: p.id, task }).task).input)
  assert.match(brief(linked), /\nAssignment: Read the current PR with github\.issues evidence\n/)
  assert.ok(brief(linked).includes('First GitHub link in the assignment: ' + url + '\n'))
  assert.doesNotMatch(brief(unlinked), /First GitHub link/, 'an assignment without a link gets no guess')
})

test('retrying the return after a lost Workshop acknowledgement preserves the source result', t => {
  const { p, w, packs, task } = fixture(t)
  const receipt = ownerHandoff(w, packs, { pack: p.id, task })
  const identity = workshopIdentity(w)!
  const claim = w.claim()!
  w.event(identity.thread, receipt.task, identity.dexter, 'text', { text: 'Use the release account.' })
  w.tx(() => w.finish(claim, 'completed'))
  w.run(`create temp trigger lose_ack before update of returned on workshop_owner_handoffs
    begin select raise(abort,'simulated lost acknowledgement'); end`)
  assert.throws(() => syncOwnerHandoffs(w), /simulated lost acknowledgement/)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'queued')
  w.run('drop trigger lose_ack')
  syncOwnerHandoffs(w)
  assert.equal(w.one('select resumed from workshop_owner_handoffs where id=?', receipt.handoff).resumed, 1)
  assert.equal(p.one("select count(*) n from events where json_extract(body,'$.ownerHandoff')=?", receipt.handoff).n, 2)
})
