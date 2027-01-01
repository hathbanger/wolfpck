import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activityLines, activityPulse, activityStream, type StreamItem } from '../runtime/activity-stream.ts'
import { resumeStopped } from '../runtime/deck.ts'
import { Pack } from '../runtime/store.ts'
import { land, type StreamRow } from '../ui/activity-rows.ts'

function den(name = 'Den') {
  const p = new Pack(mkdtempSync(join(tmpdir(), 'wolfpack-stream-')), randomUUID(), name)
  const thread = p.agent('Nova', 'Ships things', 'R', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner as string
  const task = p.message(thread, 'Ship it') as string
  const root = p.one('select root from tasks where id=?', task).root as string
  return { p, thread, member, task, root }
}
function call({ p, member, root }: ReturnType<typeof den>, tool: string, outcome = 'ok', at = Date.now()) {
  const id = randomUUID()
  p.run(
    "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome) values(?,'agent',?,'fixture','fixture','fixture',?,?,'Fixture',1,?,?,?)",
    id,
    member,
    root,
    tool,
    at,
    outcome === 'running' ? null : at,
    outcome,
  )
  return id
}

test('each read returns only what is new, and a call again once it finishes', () => {
  const d = den()
  const first = activityStream([d.p])
  assert.ok(first.items.some((item) => item.kind === 'you' && item.text === 'Ship it'))
  assert.deepEqual(activityStream([d.p], first.cursor).items, [])

  const id = call(d, 'computer.run', 'running')
  const running = activityStream([d.p], first.cursor)
  assert.deepEqual(
    running.items.map(({ tool, outcome, who, thread }) => ({ tool, outcome, who, thread })),
    [{ tool: 'computer.run', outcome: 'running', who: 'Nova', thread: d.thread }],
  )
  assert.deepEqual(activityStream([d.p], running.cursor).items, [], 'still running is not news')
  d.p.run("update kit_activity set outcome='failed',finished=? where id=?", Date.now(), id)
  const settled = activityStream([d.p], running.cursor)
  assert.deepEqual(
    settled.items.map(({ id: key, outcome }) => [key, outcome]),
    [['tool:' + id, 'failed']],
  )
  assert.deepEqual(activityStream([d.p], settled.cursor).items, [])
})

test('hidden messages, secrets and tool input stay out of the stream', () => {
  const d = den()
  const hidden = d.p.event(d.thread, d.task, d.member, 'text', { text: 'Taken back' })
  d.p.run('insert into hidden_messages(event) values(?)', hidden)
  d.p.event(d.thread, d.task, d.member, 'text', { text: 'The key is ghp_' + 'a1B2'.repeat(9) })
  const text = JSON.stringify(activityStream([d.p]).items)
  assert.doesNotMatch(text, /Taken back|a1B2a1B2/)
  assert.match(text, /The key is/)
})

test('a Pack that joins later sends its latest, and the pulse counts tools by half minute', () => {
  const a = den('One'),
    b = den('Two')
  const now = Date.now()
  call(a, 'github.issues', 'ok', now - 1_000)
  call(a, 'github.issues', 'ok', now - 2_000)
  call(b, 'slack.post', 'ok', now - 70_000)
  const { cursor } = activityStream([a.p])
  assert.ok(activityStream([a.p, b.p], cursor).items.every((item) => item.pack === b.p.id))
  const pulse = activityPulse([a.p, b.p], 4, 30_000, now)
  assert.deepEqual(pulse, [{}, { 'slack.post': 1 }, {}, { 'github.issues': 2 }])
  const lines = activityLines([a.p, b.p], a.p.id)
  assert.ok(lines.every((line) => line.packName === 'One'))
  assert.ok(lines.some((line) => line.tool === 'github.issues' && line.times === 2))
})

test('a burst counts up in one row and an old answer does not replace the newest call', () => {
  const item = (id: string, outcome: string, at: number, who = 'Nova'): StreamItem => ({
    id,
    pack: 'p',
    at,
    kind: 'tool',
    brand: 'github',
    tool: 'github.issues',
    outcome,
    who,
  })
  const rows = [
    item('a', 'running', 1),
    item('b', 'running', 2),
    item('x', 'ok', 3, 'Bolt'),
    item('a', 'failed', 1),
    item('b', 'ok', 2),
    item('c', 'ok', 60_000),
  ].reduce(land, [] as StreamRow[])
  assert.deepEqual(
    rows.map((row) => [row.item.who, row.ids, row.going, row.wrong, row.item.outcome]),
    [
      ['Nova', ['c'], [], 0, 'ok'],
      ['Bolt', ['x'], [], 0, 'ok'],
      ['Nova', ['a', 'b'], [], 1, 'ok'],
    ],
  )
})

test('a stopped job starts again by itself twice, and never past an open question or an unconfirmed action', () => {
  const old = Date.now() - 20 * 60_000
  const stop = (d: ReturnType<typeof den>) => {
    d.p.event(d.thread, d.task, 'system', 'error', { text: 'The model stopped answering.' })
    d.p.run("update tasks set state='interrupted' where id=?", d.task)
    d.p.run('update events set at=?', old)
  }
  const started: string[] = []
  const retry = (task: string) => void started.push(task)

  const d = den()
  stop(d)
  for (const expected of [1, 1, 0]) {
    assert.equal(resumeStopped(d.p, retry), expected)
    d.p.run('update events set at=?', old)
  }
  assert.deepEqual(started, [d.task, d.task])
  const shown = activityStream([d.p]).items.filter((item) => item.brand === 'resumed')
  assert.equal(shown.length, 2)

  const fresh = den()
  stop(fresh)
  fresh.p.run('update events set at=?', Date.now())
  assert.equal(resumeStopped(fresh.p, retry), 0, 'it gets time to settle first')

  const unsure = den()
  call(unsure, 'github.issue_update', 'unknown', old)
  stop(unsure)
  assert.equal(resumeStopped(unsure.p, retry), 0)

  const asking = den()
  stop(asking)
  asking.p.run(
    "insert into cards(id,task,kind,scope,state) values(?,?,'input','{\"question\":\"Ship?\"}','pending')",
    randomUUID(),
    asking.task,
  )
  assert.equal(resumeStopped(asking.p, retry), 0)
  assert.equal(started.length, 2)
})
