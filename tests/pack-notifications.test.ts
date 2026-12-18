import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { pendingDecisions, pendingNotificationItems, pendingNotifications, reviewUpdates } from '../runtime/pack-inbox.ts'
import { reviewInboxBatches } from '../ui/pack-inbox-model.ts'

test('bulk review clears over 99 Pack updates without resolving decisions or touching another Pack', async t => {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-badge-'))
  const p = new Pack(base, uuid(), 'Delivery')
  const other = new Pack(base, uuid(), 'Research')
  t.after(() => {
    p.db.close()
    other.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  const chat = (pack: Pack) => {
    const thread = pack.agent('Scout', 'Monitor', 'S', { provider: 'ollama', model: 'fixture' })
    return { thread, owner: pack.one('select owner from threads where id=?', thread).owner }
  }
  const { thread, owner } = chat(p)
  const elsewhere = chat(other)
  const updates = Array.from({ length: 103 }, (_, n) => p.event(thread, null, owner, 'text', { residentWin: 1, text: `Update ${n}` }))
  const otherEvent = other.event(elsewhere.thread, null, elsewhere.owner, 'text', { residentWin: 1, text: 'Other Pack update' })
  const root = uuid()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Fixture')
  const task = p.task(root, owner, thread, 'Ask about rollout', 'waiting_for_input')
  p.card(p.one('select * from tasks where id=?', task), 'input', { question: 'Which rollout?' })
  const decision = p.one("select id from events where task=? and kind='card'", task).id
  const items = pendingNotificationItems(p)
  assert.equal(pendingNotifications(p), 104)
  assert.deepEqual(new Set(items.filter(item => item.kind === 'update').map(item => item.id)), new Set(updates))
  assert.deepEqual(items.filter(item => item.kind !== 'update'), [{ id: decision, thread, kind: 'card' }])

  const batches: number[] = []
  await reviewInboxBatches([...updates, decision, otherEvent], async batch => {
    batches.push(batch.length)
    reviewUpdates(p, batch, true)
  })
  assert.deepEqual(batches, [25, 25, 25, 25, 5])
  assert.equal(p.rows('select * from inbox_reviewed').length, 103)
  assert.deepEqual(pendingNotificationItems(p), [{ id: decision, thread, kind: 'card' }])
  assert.equal(pendingNotifications(other), 1)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
  p.run("update tasks set state='completed' where id=?", task)
  assert.equal(pendingNotifications(p), 0)
  assert.equal(pendingNotifications(other), 1)
})

test('opening an existing Pack indexes decisions and preserves their event order and window', t => {
  const base = mkdtempSync(join(tmpdir(), 'wolfpack-decisions-'))
  const pack = uuid()
  let p = new Pack(base, pack, 'Delivery')
  t.after(() => {
    p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  p.db.exec('drop index events_notification_decisions')
  const thread = p.agent('Scout', 'Monitor', 'S', { provider: 'ollama', model: 'fixture' })
  const owner = p.one('select owner from threads where id=?', thread).owner
  const createTask = (state: string) => {
    const root = uuid()
    p.run('insert into roots(id,objective) values(?,?)', root, 'Fixture')
    return p.task(root, owner, thread, 'Check release', state)
  }
  const card = createTask('waiting_for_input')
  p.card(p.one('select * from tasks where id=?', card), 'input', { question: 'Which rollout?' })
  const question = p.one("select id,rowid from events where task=? and kind='card'", card)
  const running = createTask('running')
  const operation = uuid()
  p.run("insert into operations values(?,?,'coding.edit','{}','pending')", operation, running)
  const approval = p.event(thread, running, owner, 'approval', { id: operation })
  const reviewing = createTask('review_pending')
  const report = uuid()
  p.run("insert into reports values(?,?,'1','{}','proposed')", report, reviewing)
  const visibleReport = p.event(thread, reviewing, owner, 'report', { id: report })
  const windowEnd = p.one('select rowid from events where id=?', visibleReport).rowid
  const hiddenReport = p.event(thread, reviewing, owner, 'report', { id: report })
  p.run('insert into hidden_messages(event) values(?)', hiddenReport)
  p.event(thread, reviewing, owner, 'text', { id: report, text: 'Regular chat with a report mention' })
  p.db.close()

  p = new Pack(base, pack, 'Delivery')
  assert.equal(p.one("select name from sqlite_schema where name='events_notification_decisions'").name, 'events_notification_decisions')
  assert.deepEqual(pendingDecisions(p), [
    { id: visibleReport, thread, kind: 'report' },
    { id: approval, thread, kind: 'approval' },
    { id: question.id, thread, kind: 'card' },
  ])
  const queries:string[]=[]
  const rows=p.rows.bind(p)
  const capture=t.mock.method(p,'rows',(...args:Parameters<Pack['rows']>)=>{
    queries.push(args[0]); return rows(...args)
  })
  assert.deepEqual(pendingDecisions(p, { after: question.rowid, end: windowEnd }), [
    { id: visibleReport, thread, kind: 'report' },
    { id: approval, thread, kind: 'approval' },
  ])
  const readyQuery=queries.find(sql=>sql.includes('watch_review_ready'))
  assert.ok(readyQuery)
  assert.doesNotMatch(readyQuery,/UNION ALL|routine_runs|residentWin|workshop_inbox_updates/i,'notification windows must not scan the historical Inbox feed')
  capture.mock.restore()
})
