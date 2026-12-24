import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { forkRuntime } from './fixtures/headless.ts'
import { slackBridge, slackInbox } from '../server/slack.ts'
import { slackDMReplies } from '../runtime/slack-dm.ts'
import { Pack } from '../runtime/store.ts'

const prSummary = [
  '[Example #42](https://github.com/example/project/pull/42) is **ready for review**.',
  '',
  '- **CI** passed for `@example/cli`.',
  '- _Approval_ is still pending.',
  '',
  '| Check | Result |',
  '| --- | --- |',
  '| Build | [Passed](https://github.com/example/project/actions/runs/123) |',
].join('\n')

test('Slack posts blocks in the original DM thread and retries only a rejected continuation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-post-'))
  const pairing = '1234ABCD5678EF90'
  const config = {
    team: 'T123',
    pack: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    pairingHash: createHash('sha256').update(pairing).digest('hex'),
    pairingExpires: Date.now() + 60_000,
  }
  const event = { channel: 'D123', ts: '123.456', root: '120.456', user: 'U123', text: 'Get PR status' }
  writeFileSync(join(dir, 'slack.json'), JSON.stringify(config), { mode: 0o600 })
  writeFileSync(join(dir, 'slack-bot-token'), 'xoxb-fixture', { mode: 0o600 })
  writeFileSync(join(dir, 'slack-app-token'), 'xapp-fixture', { mode: 0o600 })
  const inbox = slackInbox(join(dir, 'server.sqlite'), config)
  inbox.receive({ ...event, text: 'link ' + pairing })
  inbox.receive(event)
  const origin = crypto.randomUUID()
  inbox.accepted(inbox.queued()[0].key, origin)
  inbox.close()

  const socket = new EventTarget()
  t.mock.method(globalThis, 'WebSocket', function () {
    return Object.assign(socket, {
      close() {
        socket.dispatchEvent(new Event('close'))
      },
    })
  })
  const posts: Record<string, any>[] = []
  let reactionCalls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('auth.test')) return Response.json({ ok: true, team_id: config.team })
    if (url.endsWith('apps.connections.open')) return Response.json({ ok: true, url: 'wss://fixture.slack.com' })
    if (url.endsWith('reactions.add')) {
      reactionCalls++
      return Response.json({ ok: false, error: 'missing_scope' })
    }
    assert.ok(url.endsWith('chat.postMessage'))
    posts.push(JSON.parse(String(init?.body)))
    if (posts.length === 2) return Response.json({ ok: false, error: 'ratelimited' }, { status: 429 })
    if (posts.length === 3) return Response.json({ ok: false, error: 'invalid_blocks' })
    return Response.json({ ok: true })
  })
  const reply = {
    id: crypto.randomUUID(),
    origin,
    text: prSummary + '\n\n' + 'Extra summary. '.repeat(30) + '\n\n' + 'X'.repeat(3000),
  }
  const bridge = slackBridge(
    dir,
    async (action, args) => {
      assert.equal(action, 'slackDMReplies')
      assert.deepEqual(args.origins, [origin])
      return [reply]
    },
    () => true,
  )
  t.after(() => {
    bridge.close()
    rmSync(dir, { recursive: true, force: true })
  })
  for (let i = 0; i < 120 && posts.length < 4; i++) await delay(50)
  assert.equal(posts.length, 4)
  assert.ok(
    posts.every(
      (post) => post.channel === event.channel && post.thread_ts === event.root && post.unfurl_links === false,
    ),
  )
  assert.deepEqual(
    posts[0].blocks.map((block: any) => block.type),
    ['rich_text', 'table', 'rich_text'],
  )
  assert.deepEqual(posts[1], posts[2])
  assert.equal(posts[3].blocks, undefined)
  assert.equal(posts[3].text, 'X'.repeat(3000))
  bridge.changed(config.pack)
  await delay(2100)
  assert.equal(posts.length, 4)
  assert.equal(reactionCalls, 1)
})

test(
  'Slack reacts to the original message once its Pack accepts it and recovers a lost reaction response',
  { timeout: 15_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-receipt-'))
    const pairing = '1234ABCD5678EF90'
    const config = {
      team: 'T123',
      pack: crypto.randomUUID(),
      thread: crypto.randomUUID(),
      pairingHash: createHash('sha256').update(pairing).digest('hex'),
      pairingExpires: Date.now() + 60_000,
    }
    const event = { channel: 'D123', ts: '123.456', root: '120.456', user: 'U123', text: 'Get PR status' }
    writeFileSync(join(dir, 'slack.json'), JSON.stringify(config), { mode: 0o600 })
    writeFileSync(join(dir, 'slack-bot-token'), 'xoxb-fixture', { mode: 0o600 })
    writeFileSync(join(dir, 'slack-app-token'), 'xapp-fixture', { mode: 0o600 })
    const inbox = slackInbox(join(dir, 'server.sqlite'), config)
    inbox.receive({ ...event, text: 'link ' + pairing })
    inbox.receive(event)
    const origin = crypto.randomUUID()
    const started = Promise.withResolvers<void>()
    const accepted = Promise.withResolvers<string>()
    const reactions: Record<string, unknown>[] = []
    const posts: Record<string, unknown>[] = []
    const socket = new EventTarget()
    t.mock.method(globalThis, 'WebSocket', function () {
      return Object.assign(socket, {
        close() {
          socket.dispatchEvent(new Event('close'))
        },
      })
    })
    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('auth.test')) return Response.json({ ok: true, team_id: config.team })
      if (url.endsWith('apps.connections.open')) return Response.json({ ok: true, url: 'wss://fixture.slack.com' })
      if (url.endsWith('reactions.add')) {
        reactions.push(JSON.parse(String(init?.body)))
        if (reactions.length === 1) throw Error('Lost Slack reaction response')
        return Response.json({ ok: false, error: 'already_reacted' })
      }
      assert.ok(url.endsWith('chat.postMessage'))
      posts.push(JSON.parse(String(init?.body)))
      return Response.json({ ok: true })
    })
    const bridge = slackBridge(
      dir,
      async (action, args) => {
        if (action === 'slackDMMessage') {
          started.resolve()
          return accepted.promise
        }
        assert.equal(action, 'slackDMReplies')
        assert.deepEqual(args.origins, [origin])
        return [{ id: 'reply', origin, text: 'Here is the brief.' }]
      },
      () => true,
    )
    t.after(() => {
      bridge.close()
      inbox.close()
      rmSync(dir, { recursive: true, force: true })
    })
    await started.promise
    assert.deepEqual(reactions, [])
    accepted.resolve(origin)
    for (let i = 0; i < 100 && !posts.length; i++) await delay(50)
    assert.equal(posts[0]?.thread_ts, event.root)
    for (let i = 0; i < 120 && inbox.pendingReactions().length; i++) await delay(50)
    assert.deepEqual(reactions, Array(2).fill({ channel: event.channel, timestamp: event.ts, name: 'eyes' }))
    assert.deepEqual(inbox.pendingReactions(), [])
  },
)

test('outbound Slack sends use only the paired private DM and verify the provider reference', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-outbound-'))
  const code = '1234ABCD5678EF90'
  const config = {
    team: 'T123',
    pack: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    pairingHash: createHash('sha256').update(code).digest('hex'),
    pairingExpires: Date.now() + 60_000,
  }
  const inbox = slackInbox(join(dir, 'server.sqlite'), config)
  const message = { channel: 'D234', ts: '100.100', root: '100.100', user: 'U123', text: 'link ' + code }
  assert.equal(inbox.receive(message), 'linked')
  inbox.receive({ ...message, ts: '101.100', text: 'A DM from the paired account' })
  inbox.accepted(inbox.queued()[0].key, crypto.randomUUID())
  inbox.close()
  // The same paired owner may also have accepted turns in configured channels.
  // A proactive private delivery must never resolve to those channels.
  const saved = new DatabaseSync(join(dir, 'server.sqlite'))
  saved
    .prepare(
      `insert into slack_dm_turns(key,team,pack,thread,channel,ts,root,user,text,origin,created)
    values(?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      crypto.randomUUID(),
      config.team,
      config.pack,
      config.thread,
      'C345',
      '102.100',
      '102.100',
      'U123',
      'Channel mention',
      crypto.randomUUID(),
      Date.now(),
    )
  saved.close()
  writeFileSync(join(dir, 'slack.json'), JSON.stringify(config), { mode: 0o600 })
  writeFileSync(join(dir, 'slack-bot-token'), 'xoxb-fixture', { mode: 0o600 })
  writeFileSync(join(dir, 'slack-app-token'), 'xapp-fixture', { mode: 0o600 })
  class Socket extends EventTarget {
    close() {
      this.dispatchEvent(new Event('close'))
    }
  }
  t.mock.method(globalThis, 'WebSocket', function () {
    return new Socket()
  })
  const posts: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('auth.test')) return Response.json({ ok: true, team_id: config.team })
    if (url.endsWith('apps.connections.open')) return Response.json({ ok: true, url: 'wss://fixture.slack.com' })
    assert.ok(url.endsWith('chat.postMessage'))
    posts.push(JSON.parse(String(init?.body)))
    return Response.json({ ok: true, channel: 'D234', ts: '123.456' })
  })
  let allowed = true
  const bridge = slackBridge(
    dir,
    async () => [],
    () => allowed,
  )
  t.after(() => {
    bridge.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const signal = new AbortController().signal
  for (let i = 0; i < 50 && !(await bridge.outbound?.resolve('U123', signal))?.length; i++) await delay(20)
  assert.deepEqual(await bridge.outbound?.resolve('U123', signal), [{ id: 'D234' }])
  assert.deepEqual(await bridge.outbound?.resolve('me', signal), [{ id: 'D234' }])
  assert.deepEqual(await bridge.outbound?.resolve('C345', signal), [])
  assert.equal(await bridge.outbound?.send('C345', 'Private content', signal), null)
  assert.deepEqual(await bridge.outbound?.resolve('U999', signal), [])
  assert.equal(await bridge.outbound?.send('D999', 'Wrong conversation', signal), null)
  assert.equal(await bridge.outbound?.send('D234', 'Literal <@U999>', signal), '123.456')
  assert.deepEqual(
    posts.map((post) => [post.channel, post.text]),
    [['D234', 'Literal &lt;@U999&gt;']],
  )
  allowed = false
  assert.equal(await bridge.outbound?.send('D234', 'Revoked', signal), null)
  assert.equal(posts.length, 1)
})

test(
  'a paired owner DM can retry a Slack alert reaction on the original verified message',
  { timeout: 20_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wolfpack-owner-alert-'))
    const pack = new Pack(dir, crypto.randomUUID(), 'Slack fixture')
    const binding = { provider: 'ollama' as const, model: 'fixture' }
    const thread = pack.agent('HathBot', 'Fixture', 'H', binding)
    const member = pack.one('select owner from threads where id=?', thread).owner
    pack.db.close()
    const pairing = '1234ABCD5678EF90'
    const sentry = { id: 'C234', app: 'A567', bot: 'B567', organization: 'example', environment: 'staging' as const }
    const channel = {
      id: 'C123',
      app: 'A123',
      bot: 'U567',
      repository: 'example/repo',
      councils: [],
      access: 'operator' as const,
      sentry,
    }
    const config = {
      team: 'T123',
      pack: pack.id,
      thread,
      channel,
      pairingHash: createHash('sha256').update(pairing).digest('hex'),
      pairingExpires: Date.now() + 60_000,
    }
    for (const [file, body] of [
      ['slack.json', JSON.stringify(config)],
      ['slack-bot-token', 'xoxb-fixture'],
      ['slack-app-token', 'xapp-fixture'],
    ])
      writeFileSync(join(dir, file), body, { mode: 0o600 })
    const request = 'Will you please react a snowflake emoji to most recent alert in alerts-staging'
    const input = { action: 'react_to_latest_alert', channel: 'alerts-staging', emoji: 'snowflake' }
    const dm = { type: 'message', channel_type: 'im', channel: 'D123', user: 'U123', ts: '130.456', text: request }
    const alert = (ts: string, issue: string) => ({
      type: 'message',
      app_id: sentry.app,
      bot_id: sentry.bot,
      ts,
      thread_ts: '100.123',
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '<https://example.sentry.io/issues/123/?environment=staging&alert_type=issue|*Test alert*>',
          },
        },
        {
          type: 'context',
          elements: [
            { type: 'mrkdwn', text: 'Project: <https://example.sentry.io/projects/web|web> · Short ID: ' + issue },
          ],
        },
      ],
    })
    const first = alert('120.123', 'WEB-1'),
      newer = alert('140.123', 'WEB-2')
    const socket = new EventTarget()
    const reactions: string[] = []
    const posted: Record<string, string>[] = []
    let connected = false,
      firstApplied = false,
      failedReadback = false
    let brokerArgs: Record<string, unknown> | undefined
    let received: string | undefined
    let calls = 0
    t.mock.method(globalThis, 'WebSocket', function () {
      connected = true
      return Object.assign(socket, {
        send() {},
        close() {
          socket.dispatchEvent(new Event('close'))
        },
      })
    })
    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      const endpoint = new URL(url)
      if (url.endsWith('auth.test'))
        return Response.json(
          { ok: true, team_id: config.team, user_id: channel.bot },
          { headers: { 'x-oauth-scopes': 'groups:history,reactions:write' } },
        )
      if (url.endsWith('apps.connections.open')) return Response.json({ ok: true, url: 'wss://fixture.slack.com' })
      if (endpoint.pathname.endsWith('conversations.history')) {
        assert.equal(endpoint.searchParams.get('channel'), sentry.id)
        assert.equal(init?.method, 'GET')
        const exact = endpoint.searchParams.get('latest')
        if (!exact)
          return Response.json({
            ok: true,
            messages: [{ ...newer, app_id: 'A999' }, ...(firstApplied ? [newer, first] : [first])],
          })
        assert.equal(exact, first.ts)
        if (firstApplied && !failedReadback) {
          failedReadback = true
          throw Error('Fixture lost the first readback')
        }
        return Response.json({
          ok: true,
          messages: [{ ...first, reactions: firstApplied ? [{ name: 'snowflake', users: [channel.bot] }] : [] }],
        })
      }
      if (url.endsWith('reactions.add')) {
        const value = JSON.parse(String(init?.body))
        if (value.name === 'eyes') return Response.json({ ok: true })
        assert.equal(value.channel, sentry.id)
        reactions.push(value.timestamp)
        firstApplied = true
        throw Error('Fixture Slack accepted the reaction and lost its response')
      }
      assert.ok(url.endsWith('chat.postMessage'))
      posted.push(JSON.parse(String(init?.body)))
      return Response.json({ ok: true })
    })

    const runtime = forkRuntime(
      dir,
      {
        provider(args, reply) {
          assert.equal(args.member, member)
          const request = JSON.parse(args.body)
          if (request.stream === false) {
            assert.match(JSON.stringify(request.messages), /slack\.channel/)
            return reply({
              result: {
                type: 'application/json',
                content: JSON.stringify({ choices: [{ message: { content: '{"action":"work"}' } }] }),
              },
            })
          }
          const chunk = (delta: object, finish_reason: string | null) =>
            'data: ' +
            JSON.stringify({
              id: 'fixture',
              object: 'chat.completion.chunk',
              created: 1,
              model: 'fixture',
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n'
          const final = calls >= 2
          const direct = request.tools.some((tool: any) => tool.function.name === 'pack_slack_channel')
          const delta = final
            ? { role: 'assistant', content: 'Confirmed WEB-1 in Slack.' }
            : {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'slack-call-' + calls,
                    type: 'function',
                    function: {
                      name: direct ? 'pack_slack_channel' : 'pack_tools_call',
                      arguments: JSON.stringify(direct ? input : { tool: 'slack.channel', input }),
                    },
                  },
                ],
              }
          reply({
            result: {
              type: 'text/event-stream',
              content: chunk(delta, null) + chunk({}, final ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n',
            },
          })
        },
        slackOwnerChannel(args, reply) {
          calls++
          brokerArgs = args
          void bridge.ownerChannel!(args, AbortSignal.timeout(5000))
            .then((result) => {
              if (calls === 1) assert.match(result.failure ?? '', /did not confirm/)
              else assert.ok('reacted' in result && result.reacted)
              reply({ result })
            })
            .catch((error) => reply({ error: String(error) }))
        },
      },
      { env: { WOLFPACK_FAST_CONVERSATION: '1', WOLFPACK_CONVERSATION_MODEL: binding.model } },
    )
    const bridge = slackBridge(
      dir,
      async (action, args) => {
        const result = await runtime.call(action, args)
        if (action === 'slackDMMessage') {
          assert.equal(args.slackOwnerDM, true)
          received = result
        }
        return result
      },
      () => true,
    )
    t.after(async () => {
      bridge.close()
      await runtime.close()
      rmSync(dir, { recursive: true, force: true })
    })
    await runtime.ready
    for (let count = 0; !connected && count < 40; count++) await delay(50)
    assert.ok(connected)
    const send = (event: object) =>
      socket.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'events_api',
            payload: { team_id: config.team, event },
          }),
        }),
      )
    send({ ...dm, ts: '129.456', text: 'link ' + pairing })
    send({ ...dm, user: 'U999' })
    assert.equal(received, undefined)
    send(dm)
    send(dm)
    for (
      let count = 0;
      !posted.some((post) => JSON.stringify(post).includes('Confirmed WEB-1 in Slack.')) && count < 200;
      count++
    ) {
      bridge.changed(pack.id)
      await delay(50)
    }
    assert.equal(calls, 2)
    assert.deepEqual(reactions, [first.ts])
    assert.ok(
      posted.some(
        (post) =>
          JSON.stringify(post).includes('Confirmed WEB-1 in Slack.') &&
          post.channel === dm.channel &&
          post.thread_ts === dm.ts,
      ),
      JSON.stringify(posted),
    )
    const db = new DatabaseSync(join(dir, 'server.sqlite'))
    try {
      assert.equal(db.prepare('select count(*) n from slack_dm_turns').get()?.n, 1)
      db.prepare('delete from slack_owners where team=?').run(config.team)
      const revoked = await bridge.ownerChannel!(brokerArgs!, AbortSignal.timeout(1000))
      assert.match(revoked.failure ?? '', /unavailable/)
    } finally {
      db.close()
    }
  },
)

test(
  'Slack backs off a delivery pass that keeps failing instead of retrying every tick',
  { timeout: 20_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-backoff-'))
    const pairing = '1234ABCD5678EF90'
    const config = {
      team: 'T123',
      pack: crypto.randomUUID(),
      thread: crypto.randomUUID(),
      pairingHash: createHash('sha256').update(pairing).digest('hex'),
      pairingExpires: Date.now() + 60_000,
    }
    const event = { channel: 'D123', ts: '123.456', root: '120.456', user: 'U123', text: 'Get PR status' }
    writeFileSync(join(dir, 'slack.json'), JSON.stringify(config), { mode: 0o600 })
    writeFileSync(join(dir, 'slack-bot-token'), 'xoxb-fixture', { mode: 0o600 })
    writeFileSync(join(dir, 'slack-app-token'), 'xapp-fixture', { mode: 0o600 })
    const inbox = slackInbox(join(dir, 'server.sqlite'), config)
    inbox.receive({ ...event, text: 'link ' + pairing })
    inbox.receive(event)
    const socket = new EventTarget()
    t.mock.method(globalThis, 'WebSocket', function () {
      return Object.assign(socket, {
        close() {
          socket.dispatchEvent(new Event('close'))
        },
      })
    })
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url.endsWith('auth.test')) return Response.json({ ok: true, team_id: config.team })
      if (url.endsWith('apps.connections.open')) return Response.json({ ok: true, url: 'wss://fixture.slack.com' })
      return Response.json({ ok: true })
    })
    const failures: number[] = []
    const bridge = slackBridge(
      dir,
      async (action) => {
        if (action === 'slackDMMessage') return crypto.randomUUID()
        if (action === 'slackDMReplies') {
          failures.push(Date.now())
          throw Error('Pack is busy')
        }
        return []
      },
      () => true,
    )
    t.after(() => {
      bridge.close()
      inbox.close()
      rmSync(dir, { recursive: true, force: true })
    })
    for (let i = 0; i < 100 && !failures.length; i++) await delay(50)
    await delay(9_000)
    assert.ok(failures.length >= 2 && failures.length <= 3, 'failed passes: ' + failures.length)
    const gaps = failures.slice(1).map((at, i) => at - failures[i])
    assert.ok(
      gaps.every((gap, i) => gap >= 2_000 * 2 ** i - 100),
      'gaps: ' + gaps,
    )
  },
)
