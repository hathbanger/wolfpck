import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { actionReceipts } from '../runtime/orchestration-receipts.ts'
import { conversationTask, conversationTasks, trackConversationWork } from '../runtime/conversation-work.ts'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hot-query-'))
  const p = new Pack(dir, randomUUID(), 'Fixture')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Ada', 'fixture', 'F', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  return { p, thread, member }
}

test('receipt expiry functions match membership in the expired_context list', t => {
  const { p, thread, member } = fixture(t)
  const tasks = ['direct', 'via-segment', 'via-kit', 'current'].map(() => p.message(thread, 'Work'))
  const [direct, viaSegment, viaKit, current] = tasks
  p.run("insert into segments(id,thread,task) values('seg-old',?,?),('seg-ok',?,?)", thread, viaSegment, thread, current)
  p.run("insert into source_context values(?,'missing','v1','guide.md'),('seg-old','missing','v1','guide.md'),('','missing','v1','guide.md')", direct)
  p.run("insert into kit_epoch values(?,'kit',2)", member)
  p.run("insert into kit_exposure values(?,?,'kit',1)", viaKit, member)
  p.run("insert into kit_exposure values(?,?,'kit',2)", current, member)
  const list = JSON.stringify(p.rows('select distinct context from expired_context where context is not null').map(r => r.context))
  for (const id of [...tasks, 'seg-old', 'seg-ok', '', null, 'never-seen']) {
    const old = p.one(`select coalesce(?1,'') in (select value from json_each(?2)) expired,
      ?1 in (select value from json_each(?2)) or exists(select 1 from segments s where s.task=?1 and s.id in (select value from json_each(?2))) task`, id, list)
    const now = p.one("select context_expired(coalesce(?1,'')) expired,expired_task(?1) task", id)
    assert.equal(now.expired, old.expired, 'context ' + id)
    assert.equal(now.task, old.task === null ? 0 : old.task, 'task ' + id)
  }
  assert.deepEqual(tasks.map(id => p.one('select expired_task(?) e', id).e), [1, 1, 1, 0])
})

test('page receipts disappear when their task context expires', t => {
  const { p, thread, member } = fixture(t)
  const task = p.message(thread, 'Publish the summary')
  p.run("insert into pages(token,member,task,title,body,published) values('tok',?,?,'Summary','body',1)", member, task)
  assert.deepEqual(actionReceipts(p)[thread]?.receipts.map(r => r.id), ['page/tok'])
  p.run("insert into kit_epoch values(?,'kit',2)", member)
  p.run("insert into kit_exposure values(?,?,'kit',1)", task, member)
  assert.equal(actionReceipts(p)[thread]?.receipts.length ?? 0, 0)
})

test('conversation work retry state is identical with the outbox state index and uses it', t => {
  const { p, thread, member } = fixture(t)
  const ids = ['First', 'Second'].map(text => trackConversationWork(p, thread, p.message(thread, text), text))
  p.run("update tasks set state='interrupted' where id in (?,?)", ...ids)
  const root = p.one('select root from tasks where id=?', ids[0]).root
  p.run("insert into outbox(id,body,state) values('pending',?,'attempting'),('done',?,'persisted')",
    JSON.stringify({ root, kind: 'question' }), JSON.stringify({ root: p.one('select root from tasks where id=?', ids[1]).root, kind: 'question' }))
  const withIndex = conversationTasks(p)
  assert.deepEqual(withIndex.map(w => [w.id, w.canRetry]).sort(), ids.map(id => [id, id === ids[0] ? 0 : 1]).sort())
  const plan = p.rows("explain query plan select 1 from outbox o where json_extract(o.body,'$.root')=? and o.state in ('unknown','attempting','awaiting_receipt')", root)
  assert.ok(plan.some(r => /outbox_by_state/.test(r.detail)), JSON.stringify(plan))
  p.db.exec('drop index outbox_by_state')
  assert.deepEqual(conversationTasks(p), withIndex)
  for (const id of [...ids, randomUUID()])
    assert.deepEqual(conversationTask(p, thread, member, id), conversationTasks(p, thread, member).find(w => w.id === id))
  assert.equal(conversationTask(p, thread, randomUUID(), ids[0]), undefined)
})
