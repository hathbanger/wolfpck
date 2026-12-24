import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { forkRuntime } from './fixtures/headless.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { slackBridge, slackInbox } from '../server/slack.ts'
import { linkedOwnerContext, slackConversation } from '../runtime/slack-dm.ts'
import { Pack } from '../runtime/store.ts'

async function slackQuestionRoundTrip(t: TestContext, delegate: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-question-'))
  const id = crypto.randomUUID()
  const pack = new Pack(dir, id, 'Fixture Pack')
  const home = pack.agent('DomBot', 'Engineer', 'D', { provider: 'ollama', model: 'fixture' })
  const peer = delegate && pack.agent('Vox', 'Verifier', 'V', { provider: 'ollama', model: 'fixture' })
  const vox = peer && pack.one('select owner from threads where id=?', peer).owner
  const dbFile = join(pack.dir, 'state.sqlite')
  pack.db.close()
  const pairing = '1234ABCD5678EF90'
  const config = {
    team: 'T123',
    pack: id,
    thread: home,
    pairingHash: createHash('sha256').update(pairing).digest('hex'),
    pairingExpires: Date.now() + 60_000,
  }
  writeFileSync(join(dir, 'slack.json'), JSON.stringify(config), { mode: 0o600 })
  writeFileSync(join(dir, 'slack-bot-token'), 'xoxb-fixture', { mode: 0o600 })
  writeFileSync(join(dir, 'slack-app-token'), 'xapp-fixture', { mode: 0o600 })
  const inbox = slackInbox(join(dir, 'server.sqlite'), config)
  inbox.receive({ channel: 'D123', user: 'U123', ts: '100.100', root: '100.100', text: 'link ' + pairing })
  inbox.close()

  const answer = 'Use the preview build.'
  const runtime = forkRuntime(
    dir,
    {
      provider(args, reply) {
        const request = JSON.parse(args.body)
        const messages = JSON.stringify(request.messages)
        if (request.stream === false) {
          const input = JSON.parse(request.messages.at(-1).content)
          if (input.request === 'Try the preview instead') {
            assert.equal(input.quote.text, '/goal Simulate a worker failure')
            reply({
              result: {
                content: JSON.stringify({
                  choices: [
                    {
                      message: {
                        content: JSON.stringify({
                          action: 'reply',
                          text: 'I have the original request and the preview instruction.',
                        }),
                      },
                    },
                  ],
                }),
              },
            })
            return
          }
        }
        if (messages.includes('Simulate a worker failure') || messages.includes('Simulate a chat failure')) {
          reply({ error: 'Private upstream diagnostics' })
          return
        }
        const continuing = messages.includes(answer) || messages.includes('Preview build verified.')
        const tool =
          !delegate || args.member === vox
            ? {
                name: 'pack_team_ask_owner',
                arguments: JSON.stringify({
                  question: 'Which build should I verify?',
                  nextStep: 'I’ll check the selected build.',
                }),
              }
            : {
                name: 'pack_team_consult',
                arguments: JSON.stringify({
                  member: 'Vox',
                  topic: 'verify the right build',
                  focus: 'recommendation',
                  mode: 'assign',
                }),
              }
        const delegated = !continuing && request.messages.some((message: { role: string }) => message.role === 'tool')
        const delta =
          continuing || delegated
            ? { role: 'assistant', content: continuing ? 'Preview build verified.' : 'Vox is checking the build.' }
            : { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture-action', type: 'function', function: tool }] }
        const chunk = (delta: object, reason: unknown) =>
          'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: reason }] }) + '\n\n'
        reply({
          result: {
            type: 'text/event-stream',
            content: chunk(delta, null) + chunk({}, 'tool_calls' in delta ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',
          },
        })
      },
    },
    { env: { WOLFPACK_FAST_CONVERSATION: '1' } },
  )
  let bridge: ReturnType<typeof slackBridge> | undefined
  t.after(async () => {
    bridge?.close()
    await runtime.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await runtime.ready

  class Socket extends EventTarget {
    send() {}
    close() {
      this.dispatchEvent(new Event('close'))
    }
  }
  let socket: Socket | undefined
  t.mock.method(globalThis, 'WebSocket', function () {
    return (socket = new Socket())
  })
  const posts: Record<string, any>[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('auth.test')) return Response.json({ ok: true, team_id: config.team })
    if (url.endsWith('apps.connections.open')) return Response.json({ ok: true, url: 'wss://fixture.slack.com' })
    if (url.endsWith('reactions.add')) return Response.json({ ok: true })
    assert.ok(url.endsWith('chat.postMessage'))
    posts.push(JSON.parse(String(init?.body)))
    return Response.json({ ok: true })
  })

  const call = (action: string, args: Record<string, unknown>) => runtime.call(action, args)
  const waitFor = async (condition: () => unknown) => {
    for (let i = 0; i < 240; i++) {
      const result = condition()
      if (result) return result
      bridge?.changed(id)
      await delay(50)
    }
    assert.fail('Timed out waiting for the Slack thread: ' + JSON.stringify(posts.map((post) => post.text)))
  }
  const receive = (ts: string, text: string, thread_ts?: string) => {
    socket!.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify({
          type: 'events_api',
          envelope_id: ts,
          payload: {
            team_id: config.team,
            event: {
              type: 'message',
              channel_type: 'im',
              channel: 'D123',
              user: 'U123',
              ts,
              text,
              thread_ts,
            },
          },
        }),
      }),
    )
  }
  bridge = slackBridge(dir, call, () => true)
  await waitFor(() => socket)
  receive('120.100', delegate ? '/goal Ask Vox to verify the right build' : '/goal Verify the right build')
  await waitFor(() => posts.some((post) => post.text.includes('Which build should I verify?')))
  const question = posts.find((post) => post.text.includes('Which build should I verify?'))!
  assert.equal(question.thread_ts, '120.100')
  assert.match(question.text, delegate ? /Vox asks/ : /DomBot asks/)
  const reference = /answer ([a-f0-9]{8}-1):/.exec(question.text)?.[1]
  assert.ok(reference)
  const db = new DatabaseSync(dbFile, { readOnly: true })
  t.after(() => db.close())
  const card = db.prepare("select id,task from cards where kind='input' and state='pending'").get()!
  assert.ok(card)

  bridge.close()
  socket = undefined
  bridge = slackBridge(dir, call, () => true)
  await waitFor(() => socket)
  receive('121.100', 'answer ' + reference + ': ' + answer, '110.100')
  await waitFor(() => posts.some((post) => post.thread_ts === '110.100' && post.text.includes('no longer open')))
  assert.equal(db.prepare('select state from cards where id=?').get(card.id)?.state, 'pending')

  receive('122.100', answer, '120.100')
  receive('122.100', answer, '120.100')
  await waitFor(() => posts.some((post) => post.thread_ts === '120.100' && post.text === 'Preview build verified.'))
  assert.equal(db.prepare('select state from cards where id=?').get(card.id)?.state, 'submitted')
  assert.equal(db.prepare('select state from tasks where id=?').get(card.task)?.state, 'completed')
  assert.equal(
    db
      .prepare("select count(*) n from events where task=? and json_extract(body,'$.request')=?")
      .get(card.task, card.id)?.n,
    1,
  )
  assert.equal(posts.filter((post) => post.text.includes('Which build should I verify?')).length, 1)
  assert.equal(posts.filter((post) => post.text.includes('Answer saved.')).length, 1)
  assert.equal(runtimeCommands.has('slackDMAnswer'), false)

  if (delegate) return
  receive('130.100', '/goal Simulate a worker failure')
  await waitFor(() => posts.some((post) => post.thread_ts === '130.100' && post.text.includes('The task stopped')))
  receive('140.100', 'Simulate a chat failure')
  await waitFor(() =>
    posts.some((post) => post.thread_ts === '140.100' && post.text.includes('The conversation model could not answer')),
  )
  assert.ok(posts.every((post) => !post.text.includes('Private upstream diagnostics')))
  assert.equal(posts.filter((post) => post.text.includes('Couldn’t finish')).length, 2)
  receive('141.100', 'Try the preview instead', '130.100')
  await waitFor(() =>
    posts.some((post) => post.thread_ts === '130.100' && post.text.includes('the preview instruction')),
  )
}

test('a Slack owner answers in plain text and gets failures and follow-ups in the original thread', (t) =>
  slackQuestionRoundTrip(t, false))

test('a Slack owner answers a background teammate’s question and gets their result in the original thread', (t) =>
  slackQuestionRoundTrip(t, true))

test('linked context can retrieve a relevant older decision and drops hidden messages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-context-search-'))
  const pack = new Pack(dir, crypto.randomUUID(), 'Fixture Pack')
  try {
    const home = pack.agent('DomBot', 'Engineer', 'D', { provider: 'ollama', model: 'fixture' })
    const slack = pack.tx(() => slackConversation(pack, 'T123', home))
    const decision = 'The billing timeout decision was 12 seconds.'
    const source = pack.event(slack, null, 'owner', 'text', { text: decision })
    for (let i = 0; i < 10; i++) pack.event(slack, null, 'owner', 'text', { text: 'UI layout note ' + i })
    const cutoff = pack.event(home, null, 'owner', 'text', { text: 'What was the billing timeout decision?' })
    pack.event(slack, null, 'owner', 'text', { text: 'Later billing correction' })
    const context = () => linkedOwnerContext(pack, home, 'What was the billing timeout decision?', cutoff)
    assert.deepEqual(context()[0], { source: 'Slack', text: decision })
    assert.ok(context().every((message) => message.text !== 'Later billing correction'))
    pack.showMessage(slack, source, false)
    assert.ok(context().every((message) => message.text !== decision))
  } finally {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
