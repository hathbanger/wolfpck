import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'

test('a stale decision retry preserves one durable answer and receipt', t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-task-decision-'))
  const id = crypto.randomUUID()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const first = new Pack(root, id, 'Task decision proof')
  const thread = first.agent('Fixture agent', 'Fixture', 'F', { provider: 'ollama', model: 'fixture' })
  const owner = first.one('select owner from threads where id=?', thread).owner
  const taskRoot = crypto.randomUUID()
  first.run('insert into roots(id,objective) values(?,?)', taskRoot, 'Choose a build')
  const task = first.task(taskRoot, owner, thread, 'Check the build', 'waiting_for_input')
  const card = first.askOwner(first.one('select * from tasks where id=?', task), 'Which build?')
  const pending = first.one('select c.*,t.thread from cards c join tasks t on c.task=t.id where c.id=?', card)
  assert.equal(pending.state, 'pending')
  first.db.close()

  const answeringClient = new Pack(root, id)
  try {
    answeringClient.tx(() => answeringClient.answerAssignmentQuestion(pending, 'Build 12'))
  } finally { answeringClient.db.close() }

  const reopened = new Pack(root, id)
  try {
    assert.throws(() => reopened.tx(() => reopened.answerAssignmentQuestion(pending, 'Build 99')), /already closed/)
    const stored = reopened.one('select state,answer from cards where id=?', card)
    assert.equal(stored.state, 'submitted')
    assert.deepEqual(JSON.parse(stored.answer), { answer: 'Build 12' })
    const receipts = reopened.rows("select body from events where task=? and author='owner' and kind='text' and json_extract(body,'$.request')=?", task, card)
    assert.deepEqual(receipts.map(row => JSON.parse(row.body)), [{ text: 'Build 12', request: card }])
    assert.equal(reopened.one('select state from tasks where id=?', task).state, 'queued')
  } finally { reopened.db.close() }
})
