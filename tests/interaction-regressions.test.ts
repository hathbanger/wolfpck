import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { readAccountPacket } from '../runtime/account-packet.ts'
import { attachFiles, readAttachment, sendStoredAttachment, turnAttachments } from '../runtime/chat-uploads.ts'

const binding = { provider: 'codex-account' as const, model: 'sample' }
test('the Codex boundary decodes one frame, keeps requested JSON as content and rejects ambiguous tool frames', () => {
  const source = JSON.stringify({
    reply: 'a literal example',
    tool: '',
    arguments: '',
  })
  assert.deepEqual(
    readAccountPacket(
      JSON.stringify({ reply: source, tool: '', arguments: '' }),
    ),
    { kind: 'answer', text: source },
  )
  assert.deepEqual(
    readAccountPacket(
      JSON.stringify({
        reply: '',
        tool: 'memory.search',
        arguments: '{"query":"brief"}',
      }),
    ),
    { kind: 'call', tool: 'memory.search', args: { query: 'brief' } },
  )
  for (const raw of [
    'ordinary text',
    '{}',
    '{"reply":"ok","tool":"","arguments":"{}"}',
    '{"reply":"","tool":"memory.search","arguments":"[]"}',
  ])
    assert.throws(() => readAccountPacket(raw))
})

test('an archived Alice, a replacement Alice and an Alice in a different Pack have distinct memberships and histories', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-names-'))
  const a = new Pack(dir, uuid(), 'One'),
    b = new Pack(dir, uuid(), 'Two')
  t.after(() => {
    a.db.close()
    b.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const older = a.agent('Alice', 'Research', 'A', binding),
    old = a.one('select owner from threads where id=?', older).owner
  a.event(older, null, old, 'text', { text: 'Older notes' })
  a.removeMember(old)
  const fresh = a.agent('Alice', 'Lead', 'A', binding),
    elsewhere = b.agent('Alice', 'Design', 'A', binding)
  const current = a.one(
      'select owner from active_threads where id=?',
      fresh,
    ).owner,
    other = b.one(
      'select owner from active_threads where id=?',
      elsewhere,
    ).owner
  assert.equal(new Set([old, current, other]).size, 3)
  assert.deepEqual(
    a.rows(
      'select thread from events join active_threads t on t.id=events.thread',
    ),
    [],
  )
  assert.deepEqual(b.rows('select * from events'), [])
  assert.throws(() => b.one('select id from threads where id=?', fresh))
})
test('legacy account return repairs the verified consultation once and leaves ordinary JSON history and existing work intact', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-wire-')),
    id = uuid()
  let p = new Pack(dir, id, 'Wire')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const a = p.agent('Alice', 'Lead', 'A', binding),
    b = p.agent('Bob', 'Editor', 'B', binding)
  const who = (thread: string) =>
    p.one('select owner from threads where id=?', thread).owner
  const source = p.message(a, 'Ask Bob about the design')
  const c = p.one('select * from consultations where child=?', source)
  const pair = p.one('select thread from tasks where id=?', source).thread
  const peer = p.event(pair, source, who(b), 'text', { text: 'Use blue.' })
  p.run('update consultations set answer=? where child=?', peer, source)
  const segment = uuid(),
    reused = uuid()
  p.run(
    'insert into segments values(?,?,?,?,?,?,?,?)',
    segment,
    a,
    c.continuation,
    JSON.stringify(binding),
    reused,
    null,
    null,
    '{}',
  )
  const wrapper = JSON.stringify({
    reply: 'Bob recommends blue.',
    tool: '',
    arguments: '',
  })
  const visible = p.event(a, c.continuation, who(a), 'text', {
    text: wrapper,
    source: peer,
    segment,
  })
  const owner = p.event(a, null, 'owner', 'text', { text: wrapper }),
    literal = p.event(a, null, who(a), 'text', { text: wrapper })
  const before = p.rows('select * from outbox'),
    tasks = p.rows('select * from tasks')
  p.db.exec('pragma user_version=19')
  p.db.close()
  p = new Pack(dir, id)
  const body = (id: string) =>
    JSON.parse(p.one('select body from events where id=?', id).body)
  assert.deepEqual(body(visible), {
    text: 'Bob recommends blue.',
    source: peer,
    segment,
  })
  assert.equal(body(owner).text, wrapper)
  assert.equal(body(literal).text, wrapper)
  assert.deepEqual(p.rows('select * from outbox'), before)
  assert.deepEqual(p.rows('select * from tasks'), tasks)
})
test('file uploads are atomic, scoped, retryable and persist independently of agent turns', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-files-')),
    id = uuid()
  let p = new Pack(dir, id, 'Studio')
  const other = new Pack(dir, uuid(), 'Elsewhere')
  t.after(() => {
    p.db.close()
    other.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Alice', 'Lead', 'A', binding),
    bob = p.agent('Bob', 'Editor', 'B', binding)
  const key = uuid(),
    file = {
      name: 'brief.md',
      bytes: Buffer.from('Plan the launch').toString('base64'),
    }
  assert.throws(() =>
    attachFiles(p, {
      key,
      thread,
      files: [file, { ...file, name: 'bad.png' }],
    }),
  )
  assert.throws(() =>
    attachFiles(p, { key, thread, files: [{ ...file, name: '.env' }] }),
  )
  assert.throws(() =>
    attachFiles(p, {
      key,
      thread,
      files: [
        {
          ...file,
          bytes: Buffer.from('api_key=sample-for-a-test').toString('base64'),
        },
      ],
    }),
  )
  assert.equal(p.one('select count(*) n from chat_file_bytes').n, 0)
  assert.equal(attachFiles(p, { key, thread, files: [file] }), key)
  p.db.close()
  p = new Pack(dir, id)
  assert.equal(attachFiles(p, { key, thread, files: [file] }), key)
  assert.throws(() => attachFiles(p, { key, thread: bob, files: [file] }))
  const { hash } = JSON.parse(
    p.one('select body from events where id=?', key).body,
  ).files[0]
  const args = { event: key, thread, hash }
  assert.equal(readAttachment(p, args).bytes, file.bytes)
  assert.throws(() => readAttachment(p, { ...args, thread: bob }))
  assert.throws(() => readAttachment(other, args))
  assert.equal(p.one('select count(*) n from events').n, 1)
  assert.equal(p.one('select count(*) n from tasks').n, 0)
  const combined = {
    key: uuid(),
    thread,
    files: [file],
    caption: 'Review the layout',
  }
  const failed = { ...combined, caption: 'x'.repeat(16001) }
  assert.throws(() => attachFiles(p, failed))
  assert.equal(p.one('select count(*) n from events').n, 1)
  assert.throws(() => attachFiles(p, combined, () => { throw Error('Fixture: post-upload attribution failed') }), /attribution failed/)
  assert.equal(p.one('select count(*) n from events').n, 1)
  assert.equal(p.one('select count(*) n from tasks').n, 0)
  let accepted = 0
  const onAccept = () => { accepted++ }
  assert.equal(attachFiles(p, combined, onAccept), combined.key)
  assert.equal(attachFiles(p, combined, onAccept), combined.key)
  assert.equal(accepted, 1)
  assert.throws(() =>
    attachFiles(p, { ...combined, caption: 'Different question' }),
  )
  assert.equal(p.one('select count(*) n from tasks').n, 1)
  assert.equal(p.one("select count(*) n from events where kind='upload'").n, 2)
  assert.equal(
    p.one("select count(*) n from events where kind='text' and author='owner'")
      .n,
    1,
  )
  const png = {name:'screen.png',bytes:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbZV8AAAAASUVORK5CYII='}
  const send = { thread, files:[png, file], key:uuid(), send:true }
  assert.equal(attachFiles(p, send), send.key)
  assert.equal(attachFiles(p, send), send.key)
  const task = p.one('select task from events where id=?', send.key).task
  assert(task)
  const attachments = turnAttachments(p,thread,task)
  assert.deepEqual(attachments.images, [{type:'image',mimeType:'image/png',data:png.bytes}])
  assert.match(attachments.context, /"name":"brief\.md","text":"Plan the launch"/)
  assert.deepEqual(turnAttachments(p,bob,task).images, [])
  assert.deepEqual(turnAttachments(other,thread,task).images, [])
  assert.equal(p.one("select count(*) n from events where task=? and kind='text'",task).n,0)
  assert.equal(sendStoredAttachment(p,{event:send.key,thread}), task)
  assert.throws(() => sendStoredAttachment(p,{event:key,thread:bob}))
  const recovered = sendStoredAttachment(p,{event:key,thread})
  assert.equal(sendStoredAttachment(p,{event:key,thread}), recovered)
  assert.match(turnAttachments(p,thread,recovered).context,/Plan the launch/)
  assert.equal(p.one('select count(*) n from tasks').n,3)

})
