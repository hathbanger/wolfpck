import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { forkRuntime } from './fixtures/headless.ts'
import { Pack } from '../runtime/store.ts'
import { mayRun } from '../server/roles.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { pruneSyncLog, syncKeys, syncRetention, syncSeq } from '../runtime/sync-feed.ts'

test('sync is a runtime command a viewer may send', () => {
  assert.ok(runtimeCommands.has('sync'))
  assert.equal(mayRun('viewer', 'sync'), true)
})

test('the sync log records each change kind once per key and resets after pruning', () => {
  const root = mkdtempSync(join(tmpdir(), 'wp-sync-log-'))
  const p = new Pack(root, randomUUID(), 'Sync Pack')
  try {
    const thread = p.agent('Ada', 'test', 'A', { provider: 'ollama', model: 'fixture' })
    const start = syncSeq(p)
    const message = p.message(thread, 'Hello')
    const task = p.claim()!
    const reply = p.event(thread, task.id, task.owner, 'text', { text: 'Hi' })
    p.run('update events set body=? where id=?', JSON.stringify({ text: 'Hi there' }), reply)
    p.finish(task, 'completed')
    const changes = syncKeys(p, start)
    assert.equal(changes.reset, false)
    assert.equal(changes.seq, syncSeq(p))
    assert.ok(changes.keys.event.includes(reply))
    assert.equal(changes.keys.event.filter(id => id === reply).length, 1)
    assert.ok(changes.keys.task.includes(task.id))
    assert.ok(message === undefined || changes.keys.event.length >= 2)
    assert.deepEqual(syncKeys(p, changes.seq).keys, {})

    p.run('insert into sync_log(seq,kind,key) values(?,?,?)', syncSeq(p) + syncRetention + 10, 'event', reply)
    pruneSyncLog(p)
    assert.equal(syncKeys(p, start).reset, true)
    assert.equal(syncKeys(p, syncSeq(p) + 1).reset, true)
    assert.equal(syncKeys(p, syncSeq(p)).reset, false)
  } finally {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('sync from a snapshot\'s syncSeq returns the rows written since, from any connection', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-sync-feed-'))
  const pack = randomUUID()
  const p = new Pack(root, pack, 'Sync Pack')
  const thread = p.agent('Ada', 'test', 'A', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  p.message(thread, 'Before the snapshot.')
  p.run('update pack set paused=1')
  p.db.close()
  const runtime = forkRuntime(root, {})
  t.after(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }) })
  await runtime.ready

  const before = await runtime.call('snapshot', { pack, history: 'window' })
  assert.equal(typeof before.syncSeq, 'number')
  assert.deepEqual(await runtime.call('sync', { pack, since: before.syncSeq }), {
    seq: before.syncSeq, events: [], removedEvents: [], tasks: [], roots: [], cards: [], conversationWork: [], conversationTurns: [], liveMessages: [],
  })

  const writer = new Pack(root, pack)
  const open = writer.one("select id from tasks where state='queued'").id
  const reply = writer.event(thread, open, member, 'text', { text: 'Written by another connection.' })
  const card = writer.event(thread, open, member, 'card', { id: randomUUID() })
  writer.run('delete from events where id=?', card)
  writer.db.close()

  const changes = await runtime.call('sync', { pack, since: before.syncSeq })
  assert.ok(changes.seq > before.syncSeq)
  assert.deepEqual(changes.events.map((e: { id: string }) => e.id), [reply])
  assert.equal(changes.events[0].body.text, 'Written by another connection.')
  assert.deepEqual(changes.removedEvents, [card])
  const after = await runtime.call('snapshot', { pack, history: 'window' })
  const fresh = after.events.find((e: { id: string }) => e.id === reply)
  assert.deepEqual(changes.events[0], fresh)
  assert.equal(after.syncSeq, changes.seq)
  assert.deepEqual((await runtime.call('sync', { pack, since: changes.seq })).events, [])
  assert.deepEqual(await runtime.call('sync', { pack, since: changes.seq + 50 }), { reset: true, seq: changes.seq })
})
