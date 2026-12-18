import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import {
  agentPrincipal,
  discover,
  invoke,
  ownerPrincipal,
} from '../runtime/toolkit/host.ts'
import {
  liveMessagesCommand,
  liveMessageView,
  runLiveMessageAction,
} from '../runtime/live-messages.ts'

const model = { provider: 'ollama', model: 'fixture' } as const
function claim(p: Pack, thread: string) {
  const task = p.tx(() => p.claim())!
  const segment = uuid()
  p.run(
    'insert into segments values(?,?,?,?,?,?,NULL,?)',
    segment,
    thread,
    task.id,
    '{}',
    segment,
    null,
    '{}',
  )
  return agentPrincipal(p, task, segment)
}

test('normal toolkit cards keep identity, scope layouts and deduplicate unchanged actions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rich-live-'))
  const p = new Pack(dir, uuid(), 'Rich cards')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Tally', 'Lead', 'T', model)
  const other = p.agent('Bolt', 'Build', 'B', model)
  const principal = (session: string) => ({
    ...ownerPrincipal(
      p,
      p.one('select owner from threads where id=?', session).owner,
    ),
    actor: 'agent' as const,
    session,
  })
  p.tx(() => p.message(thread, 'Compose a queue card', true))
  const c = claim(p, thread)
  assert(
    discover(p, c).some(
      (entry) => entry.id === 'chat.live_message' && entry.allowed,
    ),
  )
  const call = (operation: unknown, who = c) =>
    invoke(p, who, 'chat.live_message', { operation })
  const ok = async (op: unknown) => {
    const r = await call(op)
    assert.equal(r.outcome, 'ok', r.summary)
    return r.data as any
  }
  const body = {
    title: 'Queue',
    status: 'working',
    blocks: [
      {
        key: 'count',
        kind: 'metric',
        label: 'Builds',
        value: 'private fixture',
      },
    ],
    actions: [
      {
        kind: 'ask_agent',
        id: 'verify',
        label: 'Verify',
        thread: other,
        instruction: 'Verify report',
      },
    ],
  }
  const card = await ok({ action: 'create', requestId: uuid(), body })
  assert.notEqual(
    (await call({ action: 'get', id: card.id }, principal(other))).outcome,
    'ok',
  )
  assert.notEqual(
    (
      await call(
        {
          action: 'update',
          id: card.id,
          requestId: uuid(),
          expectedRevision: 1,
          body,
        },
        principal(other),
      )
    ).outcome,
    'ok',
  )
  const hidden = liveMessagesCommand(p, { action: 'changes' })
  assert('events' in hidden)
  assert.deepEqual(hidden.events, [])
  assert.throws(() => liveMessagesCommand(p, { action: 'get', id: card.id }))
  await ok({ action: 'save_layout', name: 'Queue layout', id: card.id })
  assert.deepEqual(await ok({ action: 'get_layout', name: 'Queue layout' }), {
    layout: [{ key: 'count', kind: 'metric' }],
  })
  assert.notEqual(
    (
      await call(
        { action: 'get_layout', name: 'Queue layout' },
        principal(other),
      )
    ).outcome,
    'ok',
  )
  const changed = { ...body, blocks: [{ ...body.blocks[0], value: '2' }] }
  const updated = await ok({
    action: 'update_block',
    requestId: uuid(),
    id: card.id,
    expectedRevision: 1,
    block: changed.blocks[0],
  })
  assert.equal(updated.id, card.id)
  assert.equal(updated.revision, 2)
  const receipt = runLiveMessageAction(p, card.id, 1, 'verify')
  assert.deepEqual(runLiveMessageAction(p, card.id, 2, 'verify'), receipt)
  assert.equal(
    p.one('select count(*) as count from tasks where thread=?', other).count,
    1,
  )
  await ok({
    action: 'update',
    requestId: uuid(),
    id: card.id,
    expectedRevision: 2,
    body: {
      ...changed,
      actions: [{ ...body.actions[0], instruction: 'Verify something else' }],
    },
  })
  assert.throws(() => runLiveMessageAction(p, card.id, 1, 'verify'), /changed/)
  const reused = await ok({
    action: 'create',
    requestId: uuid(),
    template: 'Queue layout',
    body: changed,
  })
  assert.notEqual(reused.id, card.id)
  assert.equal(
    liveMessageView(p).find((m) => m.id === reused.id)?.body.blocks?.length,
    1,
  )
})

test('source projections track durable state, hide revocations, and do not leak through MCP history', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rich-source-'))
  const pack = uuid()
  let p = new Pack(dir, pack, 'Bindings')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Tally', 'Lead', 'T', model)
  const author = p.one('select owner from threads where id=?', thread).owner
  const task = p.tx(() => p.message(thread, 'Observe job', true))
  const watch = uuid()
  p.run(
    'insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at,error) values(?,?,?,?,?,?,?,?,?,?,?,?)',
    watch,
    author,
    thread,
    'example/demo',
    1,
    'https://github.com/example/demo/pull/1',
    '[]',
    '{"state":"OPEN"}',
    'watching',
    100,
    100000,
    'offline',
  )
  const c = claim(p, thread)
  const body = {
    title: 'Sources',
    status: 'working',
    blocks: [
      {
        key: 'task',
        kind: 'source',
        label: 'Task',
        source: { kind: 'task', id: task },
      },
      {
        key: 'watch',
        kind: 'source',
        label: 'Watch',
        source: { kind: 'watch', id: watch },
      },
    ],
  }
  const create = await invoke(p, c, 'chat.live_message', {
    operation: { action: 'create', requestId: uuid(), body },
  })
  assert.equal(create.outcome, 'ok', create.summary)
  const card = create.data as any
  const desktop = () =>
    liveMessageView(p).find((message) => message.id === card.id)!
  const values = () =>
    desktop().body.blocks?.map((b) => ('value' in b ? b.value : null))
  assert.deepEqual(values(), ['running', 'OPEN'])
  assert.deepEqual(desktop().body.blocks?.[1], {
    kind: 'source',
    key: 'watch',
    label: 'Watch',
    value: 'OPEN',
    verifiedAt: 100,
    stale: true,
  })
  assert(
    !p
      .one('select body from live_message_revisions where message=?', card.id)
      .body.includes('OPEN'),
  )
  p.run("update tasks set state='completed' where id=?", task)
  assert.deepEqual(values(), ['completed', 'OPEN'])
  assert.equal(desktop().revision, 1)
  p.db.close()
  p = new Pack(dir, pack, 'Bindings')
  assert.deepEqual(values(), ['completed', 'OPEN'])
  p.run(
    'insert into kit_denials(member,resource) values(?,?)',
    author,
    'github.issues',
  )
  assert.deepEqual(values(), ['completed'])
  p.tx(() => p.message(thread, 'Read the card again', true))
  const get = await invoke(p, claim(p, thread), 'chat.live_message', {
    operation: { action: 'get', id: card.id },
  })
  assert.equal((get.data as any).body.blocks.length, 1)
  const external = liveMessagesCommand(p, {
    action: 'create',
    requestId: uuid(),
    app: 'Fixture',
    thread,
    body,
  })
  assert('body' in external)
  assert.deepEqual(external.body.blocks, [])
  const current = liveMessagesCommand(p, { action: 'get', id: external.id })
  assert('body' in current)
  assert.deepEqual(current.body.blocks, [])
  const history = liveMessagesCommand(p, { action: 'changes' })
  assert('events' in history)
  assert.deepEqual(
    history.events.map((event) => event.id),
    [external.id],
  )
  assert.deepEqual(history.events[0].body.blocks, [])
})

test('a second member may read but not mutate a card in a shared chat', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rich-shared-'))
  const p = new Pack(dir, uuid(), 'Shared card')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const member = (name: string) =>
    p.one(
      'select owner from threads where id=?',
      p.agent(name, 'Build', 'W', model),
    ).owner
  const a = member('Tally'),
    b = member('Bolt'),
    thread = uuid()
  p.run('insert into threads(id,owner) values(?,?)', thread, a)
  p.run('insert into groups values(?,?)', thread, JSON.stringify([a, b]))
  const call = (member: string, operation: unknown) =>
    invoke(
      p,
      {
        ...ownerPrincipal(p, member),
        actor: 'agent',
        session: thread,
        audience: [a, b],
      },
      'chat.live_message',
      { operation },
    )
  const body = { title: 'Shared progress', status: 'working' }
  const created = await call(a, { action: 'create', requestId: uuid(), body })
  assert.equal(created.outcome, 'ok', created.summary)
  const { id } = created.data as { id: string }
  assert.equal((await call(b, { action: 'get', id })).outcome, 'ok')
  assert.notEqual(
    (
      await call(b, {
        action: 'update',
        requestId: uuid(),
        id,
        expectedRevision: 1,
        body,
      })
    ).outcome,
    'ok',
  )
})
