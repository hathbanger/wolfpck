import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { mobileWork } from '../runtime/mobile-work.ts'

test('a stopped assignment opens where it stopped, even without an owner message', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-mobile-stopped-'))
  const id = randomUUID()
  const pack = new Pack(dir, id, 'North')
  t.after(() => {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = pack.agent('Harbor', 'Coordinates delivery', 'H', { provider: 'ollama', model: 'fixture' })
  const owner = String(pack.one('select owner from threads where id=?', thread).owner)
  const task = pack.message(thread, 'Evaluate the models')
  pack.run("update tasks set state='blocked' where id=?", task)
  const request = String(pack.one("select id from events where task=? and author='owner' and kind='text'", task).id)
  const item = {
    root: task,
    task,
    thread,
    agent: { id: owner, name: 'Harbor' },
    state: 'blocked',
    kind: 'decide',
    ask: 'Evaluate the models',
    reason: 'The task stopped.',
    at: 1,
    epoch: Number(pack.one('select epoch from tasks where id=?', task).epoch),
    pack: id,
    packName: 'North',
  } as Parameters<typeof mobileWork>[1][number]
  const target = () => mobileWork([pack], [item]).decisions[0]?.event
  const error = pack.event(thread, task, 'system', 'error', { text: 'This task reached its budget.' })
  const handback = pack.event(thread, task, 'system', 'text', { text: 'It is back with you.' })
  pack.event(thread, task, owner, 'text', { text: 'Operator-only details.', lane: 'operator' })
  assert.equal(target(), handback)
  pack.run('insert into hidden_messages(event) values(?)', handback)
  assert.equal(target(), error)
  pack.run('insert into hidden_messages(event) values(?)', request)
  assert.equal(target(), error)
  pack.run('insert into hidden_messages(event) values(?)', error)
  assert.equal(target(), null)
})
