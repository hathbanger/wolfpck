import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { forkRuntime } from './fixtures/headless.ts'
import { Pack } from '../runtime/store.ts'

test('find in chat applies the thread and sender before the limit and respects hidden messages', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wp-chat-find-'))
  const pack = randomUUID()
  const p = new Pack(root, pack, 'Chat search')
  const thread = p.agent('Ada', 'Engineer', 'A', { provider: 'ollama', model: 'fixture' })
  const other = p.agent('Eve', 'Reviewer', 'E', { provider: 'ollama', model: 'fixture' })
  const agent = p.one('select owner from threads where id=?', thread).owner
  p.run('update pack set paused=1')
  const first = p.event(thread, null, 'owner', 'text', { text: 'Café release plan' })
  const reply = p.event(thread, null, agent, 'text', { text: 'Release checklist for the café' })
  for (let i = 0; i < 80; i++) p.event(thread, null, 'owner', 'text', { text: 'Follow up ' + i })
  const last = p.event(thread, null, 'owner', 'text', { text: 'Approved café release' })
  const hidden = p.event(thread, null, agent, 'text', { text: 'Hidden café release' })
  p.run('insert into hidden_messages(event) values(?)', hidden)
  p.event(thread, null, agent, 'text', { text: 'Held café release', heldReceipt: true })
  p.event(thread, null, agent, 'text', { text: 'Copied café release', forwardedFrom: other })
  const elsewhere = p.event(other, null, 'owner', 'text', { text: 'Other café release' })
  p.db.close()
  const runtime = forkRuntime(root, {})
  t.after(async () => {
    await runtime.close()
    rmSync(root, { recursive: true, force: true })
  })
  await runtime.ready
  const find = async (args: object) =>
    (await runtime.call('messageSearch', { pack, query: 'release CAFE', ...args })).matches.map(
      (m: { id: string }) => m.id,
    )
  assert.deepEqual(await find({ thread }), [last, reply, first])
  assert.deepEqual(await find({ thread, sender: 'you' }), [last, first])
  assert.deepEqual(await find({ thread, sender: 'wolf', limit: 1 }), [reply])
  assert.deepEqual(await find({ thread, query: '', limit: 1 }), [last])
  assert.deepEqual(await find({ thread, query: '', sender: 'wolf', limit: 1 }), [reply])
  assert.deepEqual(await find({ thread: other }), [elsewhere])
  await assert.rejects(find({ thread: randomUUID() }), /unavailable/)
  assert.deepEqual(await find({ query: '' }), [])
  assert.deepEqual(await find({}), [elsewhere, last, reply, first])
})
