import assert from 'node:assert/strict'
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

async function fixture(t: test.TestContext) {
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
  const state = { reply: ok as Reply, allowed: true, listening: 0 }
  t.mock.method(globalThis, 'WebSocket', function () {
    state.listening++
    return Object.assign(new EventTarget(), { send() {}, close() {} })
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    const method = new URL(url).pathname.split('/').at(-1)
    if (method === 'auth.test') return Response.json({ ok: true, team_id: 'T123', user_id: 'UBOT00001' })
    if (method === 'apps.connections.open') return Response.json({ ok: true, url: 'wss://fixture.slack.com' })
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
