import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { conversationTask, trackConversationWork } from '../runtime/conversation-work.ts'
import { liveMessageView } from '../runtime/live-messages.ts'
import { actionReceipts } from '../runtime/orchestration-receipts.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { wateringActivity } from '../ui/watering-activity.ts'

test('only the system assignment for this root identifies Pack work and its verification card', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-work-'))
  const p = new Pack(dir, randomUUID(), 'Pack work')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Rook', 'Release verification', 'R', { provider: 'ollama', model: 'fixture' })
  const { owner } = p.one('select owner from threads where id=?', thread)
  const root = randomUUID(),
    text = 'Assignment from Gauge\n\nCheck release notes'
  p.run('insert into roots(id,objective) values(?,?)', root, text)
  const task = p.task(root, owner, thread, text)
  const origin = p.event(thread, task, 'system', 'text', { text, alphaAssignment: { id: root } })
  trackConversationWork(p, thread, task, text, origin)
  const kind = () => conversationTask(p, thread, owner, task)?.assignmentKind
  assert.equal(kind(), 'alpha')
  p.run("insert into pages(token,member,task,title,body,published) values('review',?,?,'Review','body',1)", owner, task)
  const page = () => actionReceipts(p)[thread].receipts.find((receipt) => receipt.kind === 'page')
  assert.equal(page()?.sourceEvent, origin)
  p.run('insert into hidden_messages(event) values(?)', origin)
  assert.equal(page()?.sourceEvent, undefined)
  p.run('delete from hidden_messages where event=?', origin)
  const run = randomUUID(),
    job = p.claim()!
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task, '{}')
  const c = agentPrincipal(p, job, run)
  const observation = await invoke(p, c, 'pack.query', { sql: 'select 1 as release_count' })
  const result = await invoke(p, c, 'work.proof', {
    target: 'Release log',
    observation: 'One release',
    status: 'confirmed',
    evidence: [observation.id],
  })
  assert.equal(result.outcome, 'ok', result.summary)
  const proof = (result.data as Row).proof
  const anchor = () => liveMessageView(p, [proof], null)[0]?.anchor
  assert.equal(anchor(), origin)
  // An old unanchored proof can be shown under its job without rewriting it.
  p.run('update live_messages set anchor=null where id=?', proof)
  assert.equal(anchor(), origin)
  assert.equal(p.one('select anchor from live_messages where id=?', proof).anchor, null)
  p.run("update live_messages set body=json_set(body,'$.title','Other log') where id=?", proof)
  assert.ok(!anchor())
  // An older action card uses the attempt ID as the subject. A tool name
  // or evidence from the same job alone is insufficient to identify it.
  const seen = await invoke(p, c, 'pack.query', { sql: 'select 1 as seen_again' })
  const action = await invoke(p, c, 'work.proof', {
    target: 'Release notes',
    attempt: observation.id,
    status: 'confirmed',
    observation: 'One release',
    evidence: [seen.id],
  })
  assert.equal(action.outcome, 'ok', action.summary)
  const card = (action.data as Row).proof
  p.run('update live_messages set anchor=null where id=?', card)
  assert.equal(liveMessageView(p, [card], null)[0]?.anchor, origin)
  p.run('update live_messages set source=? where id=?', 'work-proof/' + randomUUID(), card)
  assert.ok(!liveMessageView(p, [card], null)[0]?.anchor)
  for (const [author, body, expected] of [
    ['system', { text, chiefAssignment: root }, 'chief'],
    ['system', { text, chiefAssignment: randomUUID() }, null],
    ['system', { text }, null],
    ['owner', { text, alphaAssignment: { id: root } }, null],
  ] as const) {
    p.run('update events set author=?,body=? where id=?', author, JSON.stringify(body), origin)
    assert.equal(kind(), expected)
  }
})

test('the live assignment stays in Pack work across history windows without hiding personal replies or decisions', () => {
  const job = {
    id: 'a',
    origin: 'start',
    owner: 'rook',
    assignmentKind: 'alpha',
    state: 'running',
    title: 'Release checks',
    result: 'reply',
  }
  const event = (id: string, kind = 'text', body: Row = {}, author = 'rook') => ({
    id,
    task: job.id,
    kind,
    body,
    author,
  })
  const timeline = [
    event('tool', 'coding_tool'),
    event('progress', 'live_message'),
    event('receipt', 'live_message'),
    event('unrelated', 'live_message'),
    event('unknown', 'live_message'),
    event('brief', 'upload', { captionEvent: 'start' }, 'owner'),
    event('attachment', 'upload', { captionEvent: 'instruction' }, 'owner'),
    event('interim', 'text', { executionRevision: 1 }),
    event('instruction', 'text', {}, 'owner'),
    event('alert', 'text', { notifyOwner: true, executionRevision: 2 }),
    event('notification', 'text', { ownerNotify: 'done', executionRevision: 2 }),
    event('decision', 'card', { ownerQuestion: true }),
    event('allow', 'approval'),
    event('chat', 'text', { conversationTurn: 'turn' }),
    event('direct'),
    event('answer', 'text', { chiefOwnerReport: 'id', executionRevision: 2 }),
  ]
  const live = new Map([
    ['progress', { source: 'task/a' }],
    ['receipt', { source: 'work-proof/one', anchor: 'start' }],
    ['unrelated', { source: 'work-proof/two', anchor: 'other' }],
  ])
  const jobs = new Map([[job.id, job]])
  const reply = event('reply')
  const events = new Map([[reply.id, reply]])
  const group = () => wateringActivity(timeline, jobs, new Map(), live, events)
  const running = group()
  assert.deepEqual([...running.byEvent.keys()], ['tool', 'progress', 'receipt', 'brief', 'interim'])
  assert.deepEqual([...running.groupedTasks], ['a'])
  assert.equal(running.groups.get('assignment/a')?.state, 'running')
  assert.equal(wateringActivity(timeline, jobs, undefined, live, events).groups.size, 0)
  job.state = 'waiting_for_user'
  assert.ok(!group().byEvent.has('progress'))
  job.state = 'completed'
  assert.ok(group().byEvent.has('progress'))
  reply.body.chiefOwnerReport = 'assignment'
  assert.ok(!group().byEvent.has('progress'))
  assert.equal(group().groupedTasks.size, 0)
  // Pasting a saved assignment back into this DM reuses the original task ID.
  reply.body = { selectedResult: 'original', defaultView: 'full' }
  timeline.push(reply)
  assert.ok(!group().byEvent.has('progress'))
  assert.ok(!group().byEvent.has('reply'))
})
