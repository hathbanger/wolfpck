import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { forkRuntime } from './fixtures/headless.ts'
import { Pack } from '../runtime/store.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { mayRun } from '../server/roles.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'

test('history reads are runtime commands a viewer may send', () => {
  for (const action of ['history', 'messageSearch', 'taskHistory']) {
    assert.ok(runtimeCommands.has(action))
    assert.equal(mayRun('viewer', action), true)
  }
})

test('a windowed snapshot carries each conversation\'s recent window, open work, and pages older history on demand', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-snapshot-window-'))
  const pack = randomUUID()
  const p = new Pack(root, pack, 'Window Pack')
  const thread = p.agent('Ada', 'test', 'A', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  p.message(thread, 'The first finished request about walnut pricing.')
  const finished = p.claim()!
  p.event(thread, finished.id, member, 'text', { text: 'Walnut pricing answered.' })
  p.finish(finished, 'completed')
  p.message(thread, 'A question that is still open.')
  const open = p.one("select id from tasks where state='queued'").id
  p.event(thread, open, member, 'card', { id: randomUUID() })
  for (let n = 0; n < 146; n++) p.event(thread, null, n % 2 ? member : 'owner', 'text', { text: 'Filler message ' + n })
  const seeded: string[] = p.rows('select id from events where thread=? order by rowid', thread).map(row => row.id)
  assert.equal(seeded.length, 150)
  p.run('update pack set paused=1')
  p.db.close()
  const runtime = forkRuntime(root, {})
  t.after(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }) })
  await runtime.ready

  const snapshot = await runtime.call('snapshot', { pack, history: 'window' })
  const shown: string[] = snapshot.events.filter((e: { thread: string }) => e.thread === thread).map((e: { id: string }) => e.id)
  assert.deepEqual(shown, [seeded[3], ...seeded.slice(90)])
  assert.equal(snapshot.eventHistory[thread], seeded[90])
  assert.ok(snapshot.tasks.some((task: { id: string }) => task.id === open))
  assert.ok(!snapshot.tasks.some((task: { id: string }) => task.id === finished.id))

  const page = await runtime.call('history', { pack, thread, before: snapshot.eventHistory[thread], limit: 60 })
  assert.deepEqual(page.events.map((e: { id: string }) => e.id), seeded.slice(30, 90))
  assert.equal(page.historyBefore, seeded[30])
  const last = await runtime.call('history', { pack, thread, before: page.historyBefore, limit: 60 })
  assert.deepEqual(last.events.map((e: { id: string }) => e.id), seeded.slice(0, 30))
  assert.equal(last.historyBefore, null)
  assert.equal(last.events[1].body.text, 'Walnut pricing answered.')
  assert.ok(last.tasks.some((task: { id: string }) => task.id === finished.id))
  assert.ok(last.roots.some((r: { id: string }) => r.id === last.tasks.find((task: { id: string }) => task.id === finished.id).root))

  const through = await runtime.call('history', { pack, thread, before: seeded[90], through: seeded[5], limit: 10 })
  assert.deepEqual(through.events.map((e: { id: string }) => e.id), seeded.slice(5, 90))
  await assert.rejects(runtime.call('history', { pack, thread, before: randomUUID() }), /no longer available/)

  const full = await runtime.call('snapshot', { pack })
  assert.equal(full.rev, snapshot.rev)
  assert.equal(full.events.filter((e: { thread: string }) => e.thread === thread).length, 150)
  assert.ok(full.tasks.some((task: { id: string }) => task.id === finished.id))
  assert.deepEqual(full.eventHistory, {})
  assert.deepEqual(await runtime.call('snapshot', { pack, rev: snapshot.rev }), { unchanged: true, rev: snapshot.rev })
  assert.deepEqual(await runtime.call('snapshot', { pack, history: 'window', rev: snapshot.rev }), { unchanged: true, rev: snapshot.rev })
  assert.deepEqual((await runtime.call('snapshot', { pack, history: 'full' })).rev, snapshot.rev)

  const search = await runtime.call('messageSearch', { pack, query: 'walnut PRICING' })
  assert.deepEqual(search.matches.map((m: { id: string }) => m.id), [seeded[1], seeded[0]])
  assert.deepEqual(search.matches.map((m: { author: string }) => m.author), [member, 'owner'])
  const tasks = await runtime.call('taskHistory', { pack })
  assert.ok(tasks.tasks.some((task: { id: string }) => task.id === finished.id))
  assert.ok(tasks.replied.includes(finished.id + '/' + member))
})

test('a list snapshot carries each conversation\'s latest message and open work only', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-snapshot-list-'))
  const pack = randomUUID()
  const p = new Pack(root, pack, 'List Pack')
  const thread = p.agent('Ada', 'test', 'A', { provider: 'ollama', model: 'fixture' })
  const other = p.agent('Bo', 'test', 'B', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  p.message(thread, 'A finished request.')
  const finished = p.claim()!
  p.event(thread, finished.id, member, 'text', { text: 'Finished.' })
  p.finish(finished, 'completed')
  p.message(thread, 'A question that is still open.')
  const open = p.one("select id from tasks where state='queued'").id
  const card = p.event(thread, open, member, 'card', { id: randomUUID() })
  for (let n = 0; n < 20; n++) p.event(thread, null, 'owner', 'text', { text: 'Filler ' + n })
  p.event(other, null, 'owner', 'text', { text: 'Hello Bo' })
  const latest = p.rows('select thread,id from events where rowid in (select max(rowid) from events group by thread)')
  p.run('update pack set paused=1')
  p.db.close()
  const runtime = forkRuntime(root, {})
  t.after(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }) })
  await runtime.ready

  const window = await runtime.call('snapshot', { pack, history: 'window' })
  const list = await runtime.call('snapshot', { pack, history: 'list' })
  assert.equal(list.history, 'list')
  assert.equal(list.rev, window.rev)
  assert.deepEqual(new Set(list.events.map((e: { id: string }) => e.id)), new Set([...latest.map(row => row.id), card]))
  assert.ok(list.tasks.some((task: { id: string }) => task.id === open))
  assert.ok(!list.tasks.some((task: { id: string }) => task.id === finished.id))
  assert.deepEqual(list.threads, window.threads)
  assert.deepEqual(list.agents, window.agents)
  assert.ok(JSON.stringify(list).length < JSON.stringify(window).length)
  assert.deepEqual(await runtime.call('snapshot', { pack, history: 'list', rev: list.rev }), { unchanged: true, rev: list.rev })
})

test('a windowed snapshot carries open work and the work its events belong to, and an older page carries its own', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-snapshot-work-'))
  const pack = randomUUID()
  const p = new Pack(root, pack, 'Work Pack')
  const thread = p.agent('Ada', 'test', 'A', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  p.message(thread, 'Price the walnut order.')
  const settled = p.claim()!
  trackConversationWork(p, thread, settled.id, 'Price the walnut order.')
  p.event(thread, settled.id, member, 'text', { text: 'Walnut order priced.' })
  p.finish(settled, 'completed')
  for (let n = 0; n < 80; n++) p.event(thread, null, n % 2 ? member : 'owner', 'text', { text: 'Filler message ' + n })
  p.message(thread, 'Price the oak order.')
  const recent = p.claim()!
  trackConversationWork(p, thread, recent.id, 'Price the oak order.')
  p.event(thread, recent.id, member, 'text', { text: 'Oak order priced.' })
  p.finish(recent, 'completed')
  p.message(thread, 'Price the maple order.')
  const open = p.one("select id from tasks where state='queued'").id
  trackConversationWork(p, thread, open, 'Price the maple order.')
  p.run('update pack set paused=1')
  p.db.close()
  const runtime = forkRuntime(root, {})
  t.after(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }) })
  await runtime.ready
  const work = (value: { conversationWork: { id: string }[] }) => value.conversationWork.map(row => row.id).sort()

  const snapshot = await runtime.call('snapshot', { pack, history: 'window' })
  assert.deepEqual(work(snapshot), [recent.id, open].sort())
  const older = await runtime.call('history', { pack, thread, before: snapshot.eventHistory[thread], limit: 100 })
  assert.deepEqual(work(older), [settled.id])
  assert.equal(older.conversationWork[0].state, 'completed')
  assert.deepEqual(work(await runtime.call('snapshot', { pack })), [settled.id, recent.id, open].sort())
})
