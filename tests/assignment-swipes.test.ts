import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tempPack } from './fixtures/pack.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import type { RuntimeContext } from '../runtime/commands/context.ts'

for (const state of ['blocked', 'interrupted']) {
  test('a card can retire only the selected ' + state + ' attempt', async (t) => {
    const { p, threads } = tempPack(t, { agents: ['Scout'] })
    const thread = threads.Scout
    const id = p.message(thread, 'Review this')
    if (state === 'blocked') trackConversationWork(p, thread, id, 'Review this')
    p.run('update tasks set state=?, epoch=3 where id=?', state, id)
    const root = p.one('select root from tasks where id=?', id).root
    const request = { thread, id, attempt: 3, expectedState: state }
    const cancel = (overrides = {}) =>
      transactionCommands({} as RuntimeContext, p, 'conversationCancel', { ...request, ...overrides })
    assert.equal(await cancel({ attempt: 2 }), false)
    assert.equal(await cancel({ attempt: undefined }), false)
    assert.equal(await cancel({ expectedState: undefined }), false)
    assert.equal(await cancel({ thread: randomUUID() }), false)
    assert.equal(await cancel({ expectedState: 'running' }), false)
    p.run("update tasks set state='running' where id=?", id)
    assert.equal(await cancel(), false)
    p.run('update tasks set state=? where id=?', state, id)
    assert.equal(p.one('select cancelled from roots where id=?', root).cancelled, 0)
    assert.equal(await cancel(), true)
    assert.equal(p.one('select state from tasks where id=?', id).state, 'cancelled')
    assert.equal(p.one('select cancelled from roots where id=?', root).cancelled, 1)
    assert.equal(await cancel(), false)
  })
}

test('a swipe never cancels a neighboring assignment or hides an unconfirmed external action', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Scout'] })
  const thread = threads.Scout
  const id = p.message(thread, 'Check the delivery')
  const other = p.message(thread, 'Other work')
  const root = p.one('select root from tasks where id=?', id).root
  p.run("update tasks set state='interrupted',epoch=2 where id=?", id)
  const cancel = () =>
    transactionCommands({} as RuntimeContext, p, 'conversationCancel', {
      thread,
      id,
      attempt: 2,
      expectedState: 'interrupted',
    })
  p.run('update tasks set root=? where id=?', root, other)
  assert.equal(await cancel(), false)
  assert.equal(p.one('select state from tasks where id=?', other).state, 'queued')
  p.run('update tasks set parent=?,state=? where id=?', id, 'completed', other)
  p.run("insert into operations(id,task,kind,args,state) values(?,?,'note.create','{}','unknown')", randomUUID(), id)
  await assert.rejects(cancel(), /unconfirmed external action/)
  assert.equal(p.one('select cancelled from roots where id=?', root).cancelled, 0)
  assert.equal(p.one('select state from tasks where id=?', id).state, 'interrupted')
})

test('dismissing a request clears its stopped follow-ups and waits for running ones', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Scout'] })
  const thread = threads.Scout
  const ids = ['Merge the PRs', 'First follow-up', 'Second follow-up', 'Unrelated'].map((text) =>
    p.message(thread, text),
  )
  const [id, finished, stopped, unrelated] = ids
  const root = p.one('select root from tasks where id=?', id).root
  p.run('update tasks set root=? where id in (?,?)', root, finished, stopped)
  p.run("update tasks set state='blocked',epoch=2 where id in (?,?,?)", id, stopped, unrelated)
  p.run("update tasks set state='completed' where id=?", finished)
  const state = (task: string) => p.one('select state from tasks where id=?', task).state
  const cancel = () =>
    transactionCommands({} as RuntimeContext, p, 'conversationCancel', {
      thread,
      id,
      attempt: 2,
      expectedState: 'blocked',
    })
  for (const active of ['queued', 'running', 'waiting_for_input']) {
    p.run('update tasks set state=? where id=?', active, stopped)
    assert.equal(await cancel(), false)
    assert.equal(state(id), 'blocked')
  }
  p.run("update tasks set state='blocked' where id=?", stopped)
  assert.equal(await cancel(), true)
  assert.deepEqual(ids.map(state), ['cancelled', 'completed', 'cancelled', 'blocked'])
})

test('the owner can close a request after checking an action with no result', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Scout'] })
  const thread = threads.Scout
  const id = p.message(thread, 'Remove the old branch')
  const root = p.one('select root from tasks where id=?', id).root
  trackConversationWork(p, thread, id, 'Remove the old branch')
  p.run("update tasks set state='interrupted',epoch=2 where id=?", id)
  const operation = randomUUID()
  p.run("insert into operations(id,task,kind,args,state) values(?,?,'note.create','{}','executing')", operation, id)
  const cancel = (confirmed?: unknown) =>
    transactionCommands({} as RuntimeContext, p, 'conversationCancel', {
      thread,
      id,
      attempt: 2,
      expectedState: 'interrupted',
      confirmed,
    })
  await assert.rejects(cancel(true), /still running/)
  p.run("update operations set state='unknown' where id=?", operation)
  await assert.rejects(cancel(), /unconfirmed external action/)
  await assert.rejects(cancel('true'), /unconfirmed external action/)
  assert.equal(p.one('select state from tasks where id=?', id).state, 'interrupted')
  p.run('update roots set cancelled=1 where id=?', root)
  assert.equal(await cancel(), false)
  assert.equal(await cancel(true), true)
  assert.equal(p.one('select state from tasks where id=?', id).state, 'cancelled')
  assert.equal(p.one('select state from operations where id=?', operation).state, 'unknown')
  const notes = p.rows("select body from events where task=? and kind='outcome'", id)
  assert.deepEqual(
    notes.map((note) => JSON.parse(note.body).text),
    ['You checked this and marked it done.'],
  )
  assert.equal(await cancel(true), false)
})
