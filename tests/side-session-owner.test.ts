import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { attachFiles } from '../runtime/chat-uploads.ts'
import { mergeAuthority } from '../runtime/authority/merge.ts'
import { chatCommands } from '../runtime/chat-commands.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import { listSides, showSide } from '../runtime/side-owner.ts'
import { wakeSides } from '../runtime/side-work.ts'
import { setSideSessions } from '../runtime/side-sessions.ts'
import { limits } from '../runtime/store.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { readPlainly } from './fixtures/owner-reader.ts'
import { sideFixture } from './fixtures/side-session.ts'

const owner = { peopleOwner: true, connectedOwner: true }
// What server/api.ts sets for somebody who may write here and is not the owner.
const member = { peopleOwner: false, connectedOwner: false }

function app(t: TestContext) {
  const f = sideFixture(t)
  const rt = { str: (value: unknown) => String(value), conversation: { tick() {} }, engine: { stop() {} } }
  const command = (action: string, input: Row) => transactionCommands(rt as never, f.p, action, input)
  const type = (text: string, from: Row = owner, more: Row = {}) =>
    command('message', {
      thread: f.thread,
      key: crypto.randomUUID(),
      text,
      composerSendReceipt: true,
      ...from,
      ...more,
    })
  const open = () => listSides(f.p, f.thread).sides.filter((side) => !side.ended)
  return { ...f, p: f.p, command, type, open }
}

const pull = { repo: 'org/repo', number: 42, base: 'main', head: 'a'.repeat(40), title: 'Example' }

test('/side starts a session from the typed message, once per send, without a model in the main chat', async (t) => {
  const f = app(t)
  const key = crypto.randomUUID()
  const goal = 'Get https://github.com/org/repo/pull/42 merged.'
  const task = await f.type('/side ' + goal, owner, { key })
  assert.equal(await f.type('/side ' + goal, owner, { key }), task)
  const [side, ...more] = f.open()
  assert.deepEqual(more, [])
  assert.equal(side.goal, goal)
  assert.equal(side.subject, 'https://github.com/org/repo/pull/42')
  assert.equal(f.task(task).state, 'completed')
  assert.equal((await f.run(() => 'Looking.')).thread, side.thread)
})

test('a merge typed after /side counts as much as the same words in the chat, for the owner and for a member', async (t) => {
  for (const from of [owner, member]) {
    const read = async (text: string) => {
      const f = app(t)
      readPlainly(f.p)
      if (text.startsWith('/side')) await f.type(text, from)
      else f.p.message(f.thread, text, false, undefined, false, undefined, undefined, undefined, from)
      let answer: { merge?: string; execution?: boolean } = {}
      await f.run(async (_, __, c) => {
        const job = f.p.one('select * from tasks where root=?', c.root)
        const merge = await mergeAuthority(f.p, job, pull, AbortSignal.timeout(5000))
        answer = { merge: merge?.authority.state, execution: c.ownerExecution }
        return 'Read.'
      })
      return answer
    }
    const chat = await read('merge #42')
    if (from === owner) assert.equal(chat.merge, 'approved')
    assert.deepEqual(await read('/side merge #42'), chat)
  }
})

test('a refused /side changes nothing and says why, so the app can give the text back', async (t) => {
  const f = app(t)
  const events = () => f.p.one('select count(*) n from events').n
  const refused = async (text: string, why: RegExp, more: Row = {}) => {
    const before = events()
    const answer = await f.type(text, owner, more)
    assert.equal(answer.composerSend, 'rejected-before-acceptance')
    assert.match(answer.message, why)
    assert.equal(events(), before)
  }
  await refused('/side', /Say what it should get done/)
  await refused('/side ' + 'x'.repeat(1001), /under 1,000/)
  await f.type('/side Watch https://github.com/org/repo/pull/42')
  await refused('/side Fix https://github.com/org/repo/pull/42', /already works on this/)
  for (let at = f.open().length; at < limits.openSideSessions; at++) await f.type('/side Goal ' + at)
  await refused('/side One more', /already has 20 open side sessions/)
  setSideSessions(f.p, false)
  await refused('/side One more', /are off in this Pack/)
  assert.equal(
    chatCommands(f.p, f.thread).some(({ id }) => id === 'side'),
    false,
  )
})

test('the list and the record show what happened and wake nobody', async (t) => {
  const f = app(t)
  await f.type('/side The importer is fast')
  await f.sleep('The nightly run')
  const [{ id, thread, state, missing }] = f.open()
  assert.deepEqual({ state, missing }, { state: 'sleeping', missing: 'The nightly run' })
  const before = f.p.one('select * from side_sessions where id=?', id)
  const { entries } = showSide(f.p, id)
  assert.ok(entries.some(({ type, tool }) => type === 'call' && tool === 'work.side'))
  assert.ok(entries.every((entry) => !('input' in entry) && !('result' in entry)))
  assert.deepEqual(f.p.one('select * from side_sessions where id=?', id), before)
  assert.equal(f.p.claim(), undefined)
  await f.command('message', { thread, key: crypto.randomUUID(), text: 'Look at the parser first', ...member })
  assert.ok(showSide(f.p, id).entries.some(({ text, from }) => text === 'Look at the parser first' && from === 'owner'))
})

test('a long record opens at its end, and an app that reads on misses nothing', async (t) => {
  const f = app(t)
  await f.type('/side Count')
  const [{ id, thread }] = f.open()
  const note = (text: string) => f.p.event(thread, null, 'owner', 'text', { text })
  for (let at = 0; at < 130; at++) note('Note ' + at)
  const { from, entries } = showSide(f.p, id)
  assert.equal(entries.at(-1)?.text, 'Note 129')
  assert.ok(from > 0)
  note('Later')
  assert.deepEqual(
    showSide(f.p, id, from).entries.map(({ text }) => text),
    [...entries.map(({ text }) => text), 'Later'],
  )
  assert.equal(showSide(f.p, id, 0).entries.filter(({ from }) => from === 'owner').length, 131)
})

test('bringing back and stopping work with the setting off, and an ended one takes no more messages', async (t) => {
  const f = app(t)
  await f.type('/side One')
  await f.type('/side Two')
  setSideSessions(f.p, false)
  const [one, two] = f.open()
  assert.deepEqual(await f.command('sideEnd', { id: one.id, how: 'bring_back' }), { state: 'returned' })
  assert.deepEqual(await f.command('sideEnd', { id: two.id, how: 'stop' }), { state: 'stopped' })
  assert.deepEqual(await f.command('sideEnd', { id: two.id, how: 'stop' }), { state: 'stopped' })
  assert.deepEqual(f.open(), [])
  assert.equal(showSide(f.p, one.id).open, false)
  await assert.rejects(
    f.command('message', { thread: one.thread, key: crypto.randomUUID(), text: 'Go on', ...owner }),
    /has ended/,
  )
})

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const files = [
  { name: 'notes.txt', bytes: Buffer.from('The parser drops the last row.').toString('base64') },
  { name: 'shot.png', bytes: png },
]

test('files sent with /side reach every step of the session, until the owner hides them', async (t) => {
  const f = app(t)
  const input = {
    thread: f.thread,
    key: crypto.randomUUID(),
    caption: '/side Fix the parser',
    files,
    send: true,
    ...owner,
  }
  assert.equal(attachFiles(f.p, input), input.key)
  assert.equal(attachFiles(f.p, input), input.key)
  assert.equal(f.open().length, 1)
  const step = (seen: boolean) =>
    f.run(async (call, prompt, _, images) => {
      assert.equal(prompt.includes('The parser drops the last row.'), seen)
      assert.equal(images.length, Number(seen))
      await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 5 }], missing: 'The nightly run' })
      return 'Waiting.'
    })
  await step(true)
  const [{ thread }] = f.open()
  const say = async () => {
    await f.command('message', { thread, key: crypto.randomUUID(), text: 'Go on', ...owner })
    wakeSides(f.p)
  }
  await say()
  await step(true)
  f.p.run('insert into hidden_messages(event) values(?)', input.key)
  await say()
  await step(false)
})

test('files with a /side that cannot start are refused together with their text', (t) => {
  const f = app(t)
  setSideSessions(f.p, false)
  const input = {
    thread: f.thread,
    key: crypto.randomUUID(),
    caption: '/side Fix the parser',
    files,
    send: true,
    ...owner,
  }
  assert.throws(() => attachFiles(f.p, input), /are off in this Pack/)
  assert.deepEqual(f.p.rows("select 1 from events where kind='upload'"), [])
  assert.equal(f.p.claim(), undefined)
})

test('two quick sends about one pull request give one session and one refusal', async (t) => {
  const f = app(t)
  const url = 'https://github.com/org/repo/pull/42'
  const answers = await Promise.all([f.type('/side Get ' + url + ' merged'), f.type('/side Get ' + url + ' merged')])
  assert.equal(f.open().length, 1)
  const refused = answers.filter((answer) => answer?.composerSend === 'rejected-before-acceptance')
  assert.equal(refused.length, 1)
  assert.match(refused[0].message, /already works on this/)
  assert.equal(f.p.one("select count(*) n from events where author='owner'").n, 1)
})
