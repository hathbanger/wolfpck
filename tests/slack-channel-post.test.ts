import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { slackBridge } from '../server/slack.ts'

type Reply = () => Response
const ok = (channel = 'C0HATHBOT1', ts = '170.000100') => Response.json({ ok: true, channel, ts })
const refuse = (error: string) => Response.json({ ok: false, error })

async function fixture(t: test.TestContext, scopes = 'chat:write') {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-post-'))
  const channel = {
    id: 'C0OPERATOR1',
    name: 'operators',
    app: 'A0FIXTURE1',
    bot: 'UBOT00001',
    repository: 'example/project',
    councils: [],
    access: 'operator',
    notes: { id: 'C0PRIVATE1', name: 'private-notes' },
  }
  const config = {
    team: 'T123',
    pack: randomUUID(),
    thread: randomUUID(),
    pairingHash: '0'.repeat(64),
    pairingExpires: 1,
    channel,
  }
  for (const [file, body] of [
    ['slack.json', JSON.stringify(config)],
    ['slack-bot-token', 'xoxb-fixture'],
    ['slack-app-token', 'xapp-fixture'],
  ])
    writeFileSync(join(dir, file), body, { mode: 0o600 })
  const posts: Record<string, any>[] = []
  const calls: { method: string; init?: RequestInit; url: URL }[] = []
  const api: Record<string, Reply> = {}
  const state = { reply: ok as Reply, allowed: true, listening: 0 }
  t.mock.method(globalThis, 'WebSocket', function () {
    state.listening++
    return Object.assign(new EventTarget(), { send() {}, close() {} })
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const method = new URL(url).pathname.split('/').at(-1)
    if (method === 'auth.test')
      return Response.json(
        { ok: true, team_id: 'T123', user_id: 'UBOT00001' },
        { headers: { 'x-oauth-scopes': scopes } },
      )
    if (method === 'apps.connections.open') return Response.json({ ok: true, url: 'wss://fixture.slack.com' })
    if (method) {
      calls.push({ method, init, url: new URL(url) })
      if (api[method]) return api[method]()
    }
    if (method !== 'chat.postMessage') return Response.json({ ok: true })
    posts.push(JSON.parse(String(init?.body)))
    return state.reply()
  })
  const open = async () => {
    const before = state.listening
    const bridge = slackBridge(
      dir,
      async () => [],
      () => state.allowed,
    )
    for (let i = 0; state.listening === before && i < 60; i++) await delay(50)
    return bridge
  }
  let bridge = await open()
  t.after(() => {
    bridge.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const request = randomUUID()
  return {
    api,
    calls,
    dir,
    act: (input: Record<string, unknown>, more: Record<string, unknown> = {}) =>
      bridge.messageAction!({ pack: config.pack, request, input, ...more }, new AbortController().signal) as Promise<
        Record<string, any>
      >,
    posts,
    state,
    async restart() {
      bridge.close()
      bridge = await open()
    },
    post: (channel: string, text: string, more: { request?: string; pack?: string } = {}) =>
      bridge.channelPost!(
        { pack: more.pack ?? config.pack, input: { request: more.request ?? request, channel, text } },
        new AbortController().signal,
      ) as Promise<Record<string, any>>,
  }
}

test('a post names any channel the owner used and returns a link', async (t) => {
  const { post, posts, state } = await fixture(t)
  assert.deepEqual(await post('#HathBot', '**Report** https://example.test/a'), {
    channel: 'C0HATHBOT1',
    ts: '170.000100',
    permalink: 'https://app.slack.com/archives/C0HATHBOT1/p170000100',
    duplicate: false,
  })
  assert.equal(posts[0].channel, '#hathbot')
  assert.match(JSON.stringify(posts[0].blocks), /"bold":true/)
  assert.equal(posts[0].mrkdwn, false)
  state.reply = () => ok('C0PRIVATE1')
  await post('private-notes', 'Note')
  assert.equal(posts[1].channel, 'C0PRIVATE1')
  state.reply = () => ok('C0OTHER123')
  assert.equal((await post('C0OTHER123', 'By ID')).channel, 'C0OTHER123')
})

test('the same request posts a message once, even after a restart, and a new request can post it again', async (t) => {
  const f = await fixture(t)
  const first = await f.post('hathbot', 'Hello')
  await f.restart()
  assert.deepEqual(await f.post('hathbot', 'Hello'), { ...first, duplicate: true })
  assert.equal(f.posts.length, 1)
  await f.post('hathbot', 'Hello', { request: randomUUID() })
  assert.equal(f.posts.length, 2)
})

test('an unconfirmed post is reported and never sent twice', async (t) => {
  const f = await fixture(t)
  f.state.reply = () => {
    throw Error('connection lost')
  }
  assert.match((await f.post('hathbot', 'Hello')).failure, /may already be there/)
  f.state.reply = ok
  assert.match((await f.post('hathbot', 'Hello')).failure, /may already be there/)
  assert.equal(f.posts.length, 1)
})

test('a refused post says what to fix and can be tried again', async (t) => {
  const f = await fixture(t)
  for (const [error, reason] of [
    ['not_in_channel', /not in #hathbot.*\/invite/],
    ['channel_not_found', /no channel #hathbot/],
    ['is_archived', /archived/],
  ] as const) {
    f.state.reply = () => refuse(error)
    assert.match((await f.post('hathbot', 'Hello')).failure, reason)
  }
  f.state.reply = ok
  assert.equal((await f.post('hathbot', 'Hello')).duplicate, false)
})

test('another Pack or a revoked connection posts nothing', async (t) => {
  const f = await fixture(t)
  assert.match((await f.post('hathbot', 'Hello', { pack: randomUUID() })).failure, /unavailable/)
  f.state.allowed = false
  assert.match((await f.post('hathbot', 'Hello')).failure, /unavailable/)
  assert.equal(f.posts.length, 0)
})

const channel = 'C0HATHBOT1',
  ts = '1798542902.083789'
const permalink = 'https://app.slack.com/archives/' + channel + '/p1798542902083789'
const edit = { action: 'edit', permalink, text: 'edited test message from HathBot' }
const body = (call: { init?: RequestInit }) => JSON.parse(String(call.init?.body))

test('an earlier channel receipt supports editing in place, confirmation and deletion across restarts', async (t) => {
  const f = await fixture(t, 'chat:write,channels:history')
  const db = new DatabaseSync(join(f.dir, 'server.sqlite'))
  db.prepare('insert into slack_channel_delivery values(?,?,?,?)').run('post/' + randomUUID(), 0, channel, ts)
  db.close()
  let text = 'Test message from HathBot.'
  f.api['conversations.history'] = () => Response.json({ ok: true, messages: [{ ts, user: 'UBOT00001', text }] })
  f.api['chat.update'] = () => {
    const args = body(f.calls.at(-1)!)
    assert.equal(args.ts, ts)
    assert.equal(args.channel, channel)
    text = args.text
    return Response.json({ ok: true, channel, ts, message: { text } })
  }
  const result = await f.act(edit)
  assert.equal(result.verified, true, result.failure)
  assert.equal(result.permalink, permalink)
  assert.equal(text, edit.text)
  await f.restart()
  assert.equal((await f.act(edit)).duplicate, true)
  assert.equal(f.calls.filter((c) => c.method === 'chat.update').length, 1)
  assert.equal(f.posts.length, 0)
  assert.equal((await f.act({ action: 'read', permalink })).messages[0].text, edit.text)
  f.api['chat.delete'] = () => ok(channel, ts)
  assert.equal((await f.act({ action: 'delete', permalink })).ts, ts)
  assert.deepEqual(body(f.calls.at(-1)!), { channel, ts })
  assert.equal((await f.act({ action: 'delete', permalink })).duplicate, true)
  assert.match((await f.act(edit, { request: randomUUID() })).failure, /receipt/)
})

test('an exact bot receipt and the current owner connection are required for changes', async (t) => {
  const f = await fixture(t, 'chat:write,channels:history')
  assert.match((await f.act(edit)).failure, /receipt/)
  f.state.reply = () => ok(channel, ts)
  await f.post('hathbot', 'Old')
  f.api['conversations.history'] = () => Response.json({ ok: true, messages: [{ ts, user: 'UOTHER' }] })
  assert.match((await f.act(edit)).failure, /author/)
  assert.match((await f.act(edit, { pack: randomUUID() })).failure, /unavailable/)
  assert.match(
    (await f.act(edit, { scope: { team: 'T123', home: randomUUID(), key: randomUUID(), origin: randomUUID() } }))
      .failure,
    /unavailable/,
  )
  f.state.allowed = false
  assert.match((await f.act(edit)).failure, /unavailable/)
  assert.equal(
    f.calls.some((c) => c.method === 'chat.update'),
    false,
  )
})

test('write access still works when Slack withholds optional channel history', async (t) => {
  const f = await fixture(t, 'chat:write,channels:history')
  f.state.reply = () => ok(channel, ts)
  await f.post('hathbot', 'Old')
  f.api['conversations.history'] = () => refuse('missing_scope')
  f.api['chat.update'] = () => Response.json({ ok: true, channel, ts, text: edit.text })
  assert.equal((await f.act(edit)).verified, true)
  assert.equal((await f.act({ ...edit, permalink: permalink + '?thread_ts=' + ts })).duplicate, true)
  writeFileSync(join(f.dir, 'slack.json'), '{}', { mode: 0o600 })
  assert.match((await f.act({ action: 'delete', permalink })).failure, /unavailable/)
})

test('a refused update is retryable, an uncertain one cannot post twice', async (t) => {
  const f = await fixture(t)
  f.state.reply = () => ok(channel, ts)
  await f.post('hathbot', 'Old')
  f.api['chat.update'] = () => refuse('cant_update_message')
  assert.match((await f.act(edit)).failure, /cant_update_message/)
  f.api['chat.update'] = () => ok('COTHER', ts)
  assert.match((await f.act(edit)).failure, /did not confirm/)
  await f.restart()
  assert.match((await f.act(edit)).failure, /did not confirm/)
  assert.equal(f.calls.filter((c) => c.method === 'chat.update').length, 2)
  assert.equal(f.posts.length, 1)
})

test('the installed scopes explain missing capabilities without sending a file or a reaction', async (t) => {
  const f = await fixture(t)
  assert.deepEqual((await f.act({ action: 'status' })).scopes, ['chat:write'])
  assert.match(
    (await f.act({ action: 'upload', filename: 'report.txt', channel, content: 'test' })).failure,
    /files:write/,
  )
  assert.match((await f.act({ action: 'react', permalink, emoji: 'eyes' })).failure, /reactions:write/)
  assert.equal(f.calls.length, 0)
})

test('channels, exact thread, reply, and reaction changes share the original target', async (t) => {
  const f = await fixture(t, 'chat:write,channels:read,channels:history,reactions:write')
  f.api['conversations.list'] = () =>
    Response.json({
      ok: true,
      channels: [{ id: channel, name: 'test', topic: 'ignored' }],
      response_metadata: { next_cursor: 'next' },
    })
  const list = await f.act({ action: 'channels' })
  assert.deepEqual(list.channels, [{ id: channel, name: 'test' }])
  assert.equal(list.cursor, 'next')
  f.api['conversations.replies'] = () =>
    Response.json({
      ok: true,
      messages: [
        { ts, user: 'UOWNER', text: 'Hi' },
        { ts: '1798542903.000001', text: 'Yes' },
      ],
    })
  assert.equal((await f.act({ action: 'read', permalink, thread: true })).messages.length, 2)
  assert.equal(f.calls.at(-1)!.url.searchParams.get('ts'), ts)
  const reply = { action: 'reply', permalink, text: 'Hello' }
  assert.equal((await f.act(reply)).ts, '170.000100')
  assert.equal((await f.act(reply)).duplicate, true)
  assert.equal(f.posts[0].thread_ts, ts)
  for (const remove of [false, true]) {
    const result = await f.act({ action: 'react', permalink, emoji: 'eyes', remove })
    assert.equal(result.ts, ts)
    assert.equal(f.calls.at(-1)?.method, remove ? 'reactions.remove' : 'reactions.add')
    assert.deepEqual(body(f.calls.at(-1)!), { channel, timestamp: ts, name: 'eyes' })
  }
})

test('upload checks the destination, exact length, file receipt, and shares just once', async (t) => {
  const f = await fixture(t, 'files:write')
  const input = { action: 'upload', channel, filename: 'report.txt', content: 'Hi ☀' }
  const slot = (url: string) => () => Response.json({ ok: true, upload_url: url, file_id: 'F123' })
  f.api['files.getUploadURLExternal'] = slot('https://example.test/invalid')
  assert.match((await f.act(input)).failure, /destination/)
  f.api['files.getUploadURLExternal'] = slot('https://files.slack.com/upload/v1/test')
  f.api['files.completeUploadExternal'] = () => Response.json({ ok: true, files: [{ id: 'F123' }] })
  const result = await f.act(input)
  assert.equal(result.file, 'F123', result.failure)
  assert.equal((await f.act(input)).duplicate, true)
  assert.equal(f.calls.length, 4)
  assert.equal(
    new URLSearchParams(String(f.calls[1].init?.body)).get('length'),
    String(Buffer.byteLength(input.content)),
  )
  assert.equal(new Headers(f.calls[2].init?.headers).get('authorization'), null)
  assert.equal(Buffer.from(f.calls[2].init?.body as Uint8Array).toString(), input.content)
  assert.deepEqual(body(f.calls[3]), { files: [{ id: 'F123', title: 'report.txt' }], channel_id: channel })
})

test('only the latest edit or emoji state in an owner request is a duplicate', async (t) => {
  const f = await fixture(t, 'chat:write,reactions:write')
  f.state.reply = () => ok(channel, ts)
  await f.post('hathbot', 'Old')
  f.api['chat.update'] = () => Response.json({ ok: true, channel, ts, text: body(f.calls.at(-1)!).text })
  for (const text of ['A', 'B', 'A']) {
    assert.equal((await f.act({ ...edit, text })).verified, true)
    assert.equal((await f.act({ ...edit, text })).duplicate, true)
  }
  assert.deepEqual(
    f.calls.filter((c) => c.method === 'chat.update').map((c) => body(c).text),
    ['A', 'B', 'A'],
  )
  for (const remove of [false, true, false]) {
    const input = { action: 'react', permalink, emoji: 'eyes', remove }
    assert.equal((await f.act(input)).ts, ts)
    assert.equal((await f.act(input)).duplicate, true)
  }
  assert.deepEqual(
    f.calls.filter((c) => c.method.startsWith('reactions.')).map((c) => c.method),
    ['reactions.add', 'reactions.remove', 'reactions.add'],
  )
})
test('links and pre-upgrade multi-part receipts lead back to the original thread', async (t) => {
  const f = await fixture(t, 'chat:write,channels:history')
  const db = new DatabaseSync(join(f.dir, 'server.sqlite'))
  const root = '1798542901.000020'
  const event = 'post/' + randomUUID()
  const save = db.prepare('insert into slack_channel_delivery values(?,?,?,?)')
  save.run(event, 0, channel, root)
  save.run(event, 1, channel, ts)
  db.close()
  f.api['chat.update'] = () => Response.json({ ok: true, channel, ts, text: edit.text })
  f.api['conversations.replies'] = () =>
    Response.json({ ok: true, messages: [{ ts, user: 'UBOT00001', text: edit.text }] })
  assert.equal((await f.act(edit)).verified, true)
  assert.equal(f.calls.at(-1)?.url.searchParams.get('ts'), root)
  await f.act({ action: 'reply', permalink, text: 'In thread' })
  const other = 'https://app.slack.com/archives/' + channel + '/p1798542904000001?thread_ts=' + root
  await f.act({ action: 'reply', permalink: other, text: 'Also here' })
  assert.deepEqual(
    f.posts.map((p) => p.thread_ts),
    [root, root],
  )
})
test('an internal failure after posting or sharing may have delivered the request', async (t) => {
  const f = await fixture(t, 'chat:write,files:write')
  f.state.reply = () => refuse('internal_error')
  f.api['files.getUploadURLExternal'] = () =>
    Response.json({ ok: true, upload_url: 'https://files.slack.com/upload/v1/test', file_id: 'F123' })
  f.api['files.completeUploadExternal'] = () => refuse('fatal_error')
  for (const input of [
    { action: 'reply', permalink, text: 'Hello' },
    { action: 'upload', channel, filename: 'test.txt', content: 'Hi' },
  ]) {
    assert.match((await f.act(input)).failure, /did not confirm/)
    assert.match((await f.act(input)).failure, /did not confirm/)
  }
  assert.equal(f.posts.length, 1)
  assert.equal(f.calls.filter((c) => c.method === 'files.completeUploadExternal').length, 1)
})

test('an uncertain change invalidates earlier successes before retry, including across restart', async (t) => {
  const f = await fixture(t, 'chat:write,reactions:write')
  f.state.reply = () => ok(channel, ts)
  await f.post('hathbot', 'Old')
  f.api['chat.update'] = () => Response.json({ ok: true, channel, ts, text: edit.text })
  assert.equal((await f.act(edit)).verified, true)
  const add = { action: 'react', permalink, emoji: 'eyes' }
  assert.equal((await f.act(add)).ts, ts)
  f.api['chat.update'] = f.api['reactions.remove'] = () => refuse('internal_error')
  assert.match((await f.act({ ...edit, text: 'B' })).failure, /did not confirm/)
  assert.match((await f.act({ ...add, remove: true })).failure, /did not confirm/)
  await f.restart()
  for (const input of [edit, add]) {
    const result = await f.act(input)
    assert.match(result.failure, /did not confirm/)
    assert.equal(result.verified, undefined)
    assert.equal(result.duplicate, undefined)
  }
  assert.equal(f.calls.filter((c) => c.method === 'chat.update').length, 2)
  assert.equal(f.calls.filter((c) => c.method === 'reactions.add').length, 1)
})
