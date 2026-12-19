import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID as uuid } from 'node:crypto'
import { Engine } from '../runtime/engine.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { Pack } from '../runtime/store.ts'
import type { Binding } from '../runtime/providers.ts'

const initial = { provider: 'ollama', model: 'fixture' } as const
const replacement = { provider: 'openai', model: 'gpt-5.4' } as const
const unexpectedBroker = async () => { throw Error('Unexpected broker call') }

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-provider-continuity-'))
  const p = new Pack(dir, uuid())
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Keeper', 'Coordinator', 'K', initial)
  const select = (binding: Binding) => p.tx(() =>
    p.applySwitch(p.one('select * from threads where id=?', thread), JSON.stringify(binding)))
  const enqueue = (text: string) => trackConversationWork(p, thread, p.message(thread, text), text)
  const start = () => {
    const task = enqueue('Summarize the verification results for ORCHID-157.')
    const attempt = p.claim()!
    assert.equal(attempt.id, task)
    return attempt
  }
  return { p, thread, dir, start, select, enqueue }
}

test('Retry delivers the same stopped work to a new provider with only authorized history', async t => {
  const { p, thread, dir, start, select } = fixture(t)
  const prior = start()
  const task = prior.id
  const oldFile = join(dir, 'old-provider.jsonl')
  writeFileSync(oldFile, 'old provider checkpoint')
  const old = new Engine(new Set([p]), unexpectedBroker, async input => {
    input.opened?.(oldFile, uuid())
    throw Error('Old provider unavailable')
  })
  await old.run(p, prior, new AbortController())
  assert.equal(p.one('select state from tasks where id=?', task).state, 'blocked')
  assert.equal(p.one('select file from segments where task=?', task).file, oldFile)
  p.run('update threads set file=? where id=?', oldFile, thread)
  p.event(thread, task, prior.owner, 'text', { text: 'Authorized verification ORCHID-VERIFIED' })
  p.event(thread, task, prior.owner, 'text', { text: 'Expired private ORCHID-PRIVATE', privateRevision: uuid() })
  const revoked = p.task(prior.root, prior.owner, thread, 'Prior source read', 'completed')
  p.event(thread, revoked, prior.owner, 'text', { text: 'Revoked source ORCHID-DENIED' })
  p.run('insert into source_context values(?,?,?,?)', revoked, uuid(), uuid(), 'Revoked test source')
  const operation = uuid()
  p.run("insert into operations values(?,?,'note.create','{}','unknown')", operation, task)
  select(replacement)
  assert.throws(() => p.tx(() => p.retry(task)), /Reconcile unconfirmed actions/)
  assert.equal(p.claim(), undefined)
  p.run("update operations set state='completed' where id=?", operation)
  p.tx(() => p.retry(task))
  const retry = p.claim()!
  assert.deepEqual([retry.id, retry.root, retry.thread, retry.epoch], [task, prior.root, thread, prior.epoch + 1])
  const received: { binding: Binding; file?: string; text: string }[] = []
  const next = new Engine(new Set([p]), unexpectedBroker, async input => {
    received.push({ binding: input.binding, file: input.file, text: input.prompt })
    const id = uuid(), file = join(dir, 'new-provider.jsonl')
    input.opened?.(file, id)
    return { text: 'Verified result delivered', file, id, leaf: null, usage: undefined }
  })
  await next.run(p, retry, new AbortController())
  assert.equal(received.length, 1)
  assert.deepEqual(received[0].binding, replacement)
  assert.equal(received[0].file, undefined)
  assert.match(received[0].text, /ORCHID-157/)
  assert.match(received[0].text, /ORCHID-VERIFIED/)
  assert.doesNotMatch(received[0].text, /ORCHID-PRIVATE|ORCHID-DENIED/)
  assert.equal(p.one('select state from tasks where id=?', task).state, 'completed')
  assert.deepEqual(p.rows('select id,state from operations where task=?', task).map(row => [row.id, row.state]), [[operation, 'completed']])
  assert.equal(p.one('select count(*) n from roots').n, 1)
})

for (const switchBack of [false, true]) {
  test(`a late old-model failure preserves the latest selection (switch back: ${switchBack})`, async t => {
    const { p, thread, start, select } = fixture(t)
    const oldSelection = { ...initial, model: 'target' }
    select(oldSelection)
    const attempt = start()
    const entered = Promise.withResolvers<void>()
    const fail = Promise.withResolvers<void>()
    const engine = new Engine(new Set([p]), unexpectedBroker, async () => {
      entered.resolve()
      await fail.promise
      throw Error('Late old-model failure')
    })
    const running = engine.run(p, attempt, new AbortController())
    await Promise.race([entered.promise, running.then(() => assert.fail('Provider attempt did not start'))])
    select(replacement)
    if (switchBack) select(oldSelection)
    fail.resolve()
    await running
    const selected = switchBack ? oldSelection : replacement
    const current = p.one('select binding,previous_binding from threads where id=?', thread)
    assert.equal(current.binding, JSON.stringify(selected))
    assert.equal(current.previous_binding, JSON.stringify(initial))
    assert.equal(p.one('select state from tasks where id=?', attempt.id).state, 'blocked')
    const failure = p.one("select body from events where task=? and kind='error'", attempt.id).body
    assert.match(failure, /Late old-model failure/)
    assert.doesNotMatch(failure, /Restored/)
    p.tx(() => p.retry(attempt.id))
    const retry = p.claim()!
    assert.equal(retry.id, attempt.id)
    assert.equal(retry.executionBinding, JSON.stringify(selected))
  })
}

test('a deferred switch migrates a queued Retry but not unrelated queued work', async t => {
  const { p, thread, start, select, enqueue } = fixture(t)
  const prior = start()
  const old = new Engine(new Set([p]), unexpectedBroker, async () => { throw Error('Old provider unavailable') })
  await old.run(p, prior, new AbortController())
  assert.equal(p.one('select state from tasks where id=?', prior.id).state, 'blocked')
  p.run('insert into switches values(?,?,NULL)', thread, JSON.stringify(replacement))
  p.tx(() => p.retry(prior.id))
  assert.equal(p.claim(), undefined)
  const ordinary = enqueue('Summarize results for a separate experiment.')
  select(replacement)
  const retry = p.claim()!
  assert.equal(retry.id, prior.id)
  assert.equal(retry.executionBinding, JSON.stringify(replacement))
  assert.equal(p.one('select binding from conversation_work where task=?', ordinary).binding, JSON.stringify(initial))
})
