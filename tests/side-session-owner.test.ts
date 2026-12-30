import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { attachFiles, readAttachment } from '../runtime/chat-uploads.ts'
import { mergeAuthority } from '../runtime/authority/merge.ts'
import { chatCommands } from '../runtime/chat-commands.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import { requestFiles } from '../runtime/request-files.ts'
import { newSideMessages } from '../runtime/side-news.ts'
import { listSides, showSide } from '../runtime/side-owner.ts'
import { endSide, wakeSides } from '../runtime/side-work.ts'
import { setSideSessions } from '../runtime/side-sessions.ts'
import { limits } from '../runtime/store.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { readPlainly } from './fixtures/owner-reader.ts'
import { sideFixture, type Call } from './fixtures/side-session.ts'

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

test('a stuck session offers a message only when one starts it again', async (t) => {
  const f = app(t)
  await f.type('/side Move the index')
  const [{ id, thread }] = f.open()
  const task = f.p.one('select id from tasks where thread=?', thread).id
  const status = () => {
    const { state, restart } = showSide(f.p, id)
    assert.equal(f.open()[0].restart, restart)
    return [state, restart]
  }
  const say = () => f.command('message', { thread, key: crypto.randomUUID(), text: 'Go on' })
  const block = () => f.p.run("update tasks set state='blocked' where id=?", task)
  block()
  assert.deepEqual(status(), ['stuck', 'message'])
  await say()
  assert.equal(f.task(task).state, 'queued')
  block()
  f.p.run('update roots set requests=budget_windows*coalesce(request_limit,1),request_limit=coalesce(request_limit,1)')
  assert.deepEqual(status(), ['stuck', 'allowance'])
  await say()
  assert.equal(f.task(task).state, 'blocked')
  f.p.run('update pack set paused=1')
  assert.deepEqual(status(), ['stuck', 'pack-paused'])
})

test('a sleeping session says what it waits for in facts, with its own note apart', async (t) => {
  const f = app(t)
  await f.type('/side The importer is fast')
  await f.sleep('Head 0a1b2c has to pass')
  const { id } = f.open()[0]
  const { waits, note, since } = showSide(f.p, id)
  assert.deepEqual(
    waits?.map(({ on }) => on),
    ['time'],
  )
  assert.equal(note, 'Head 0a1b2c has to pass')
  assert.ok(since)
})

test('a question asked in a side session comes with what its card needs', async (t) => {
  const f = app(t)
  await f.type('/side Pick a region')
  const [{ id, thread }] = f.open()
  const task = f.p.one('select * from tasks where thread=?', thread)
  const card = f.p.askOwner(task, 'Which region?')
  const { entries, task: working } = showSide(f.p, id)
  assert.equal(working, task.id)
  const { event } = entries.find(({ type }) => type === 'card')!
  assert.deepEqual([event.kind, event.author, event.task, event.body.id], ['card', task.owner, task.id, card])
  assert.equal(entries.filter(({ goal }) => goal).length, 1)
  assert.ok(entries.every((entry) => !('details' in entry)))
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

test('bringing back and stopping work with the setting off, and an ended one starts again only with it on', async (t) => {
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
    /are off in this Pack/,
  )
  setSideSessions(f.p, true)
  await f.command('message', { thread: one.thread, key: crypto.randomUUID(), text: 'Go on', ...owner })
  assert.equal(showSide(f.p, one.id).open, true)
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

const fast = 'The importer is fast again'
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const notes = { name: 'notes.txt', bytes: Buffer.from('The slow part is the parser.').toString('base64') }
const picture = { name: 'graph.png', bytes: pixel.toString('base64') }
const sleep = (call: Call) =>
  call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 600 }], missing: 'More from the owner' })

function chat(t: TestContext) {
  const f = sideFixture(t, ['Proof'])
  const proof = f.p.one("select id from agents where name='Proof'").id as string
  const rt = { str: (text: unknown) => String(text), workshop: undefined, packs: [f.p] } as never
  const to = (id: string) => ({ pack: f.p.id, thread: f.side(id).thread, peopleOwner: true })
  return {
    ...f,
    p: f.p,
    proof,
    send: (id: string, input: Row) =>
      transactionCommands(rt, f.p, 'message', { ...to(id), key: crypto.randomUUID(), connectedOwner: true, ...input }),
    attach: (id: string, input: Row) => attachFiles(f.p, { ...to(id), key: crypto.randomUUID(), send: true, ...input }),
    async asleep() {
      const id = await f.start(fast)
      await f.run(async (call) => {
        await sleep(call)
        return ''
      })
      return id
    },
    bodies: (id: string, kind: string) =>
      f.p
        .rows(
          "select body from events where thread=? and author='owner' and kind=? order by rowid",
          f.side(id).thread,
          kind,
        )
        .map(({ body }) => JSON.parse(body)),
  }
}

test('files with a message wake a side session, which opens them at every step', async (t) => {
  const f = chat(t)
  const id = await f.asleep()
  const key = crypto.randomUUID()
  const sent = f.attach(id, { key, files: [notes, picture], caption: 'Here is what I measured' })
  assert.equal(f.attach(id, { key, files: [notes, picture], caption: 'Here is what I measured' }), sent)
  assert.equal(f.bodies(id, 'text').length, 1, 'a repeated send is one message')
  const shown = showSide(f.p, id).entries.find(({ type }) => type === 'upload')!
  const [{ name, hash }] = shown.event.body.files
  assert.deepEqual([shown.event.id, name], [sent, 'notes.txt'])
  const opened = readAttachment(f.p, { thread: f.side(id).thread, event: shown.event.id, hash })
  assert.equal(opened.bytes, notes.bytes)
  assert.equal(wakeSides(f.p), 1)
  for (const first of [true, false]) {
    await f.run(async (call, prompt, _, images) => {
      assert.match(prompt, /The slow part is the parser/)
      assert.match(prompt, /"text":"Here is what I measured","files":\["notes.txt","graph.png"\]/)
      assert.equal(images.length, 1)
      await sleep(call)
      return ''
    })
    assert.equal(wakeSides(f.p), 0, 'opened files do not wake it again')
    if (first) assert.equal(wakeSides(f.p, Date.now() + 11 * 3600_000), 1)
  }
  assert.equal(f.p.rows('select 1 from tasks where thread=?', f.side(id).thread).length, 1, 'it stays one job')
})

test('files alone are a message too, and nothing puts words in the owner’s mouth', async (t) => {
  const f = chat(t)
  const id = await f.asleep()
  f.attach(id, { files: [notes] })
  assert.deepEqual(f.bodies(id, 'text'), [])
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /"from":"owner","files":\["notes.txt"\]/)
    assert.match(prompt, /The slow part is the parser/)
    await sleep(call)
    return ''
  })
  assert.equal(f.state(id), 'sleeping')
  assert.equal(wakeSides(f.p), 0)
})

test('a file that comes while it works is opened in a step right after, before it can report', async (t) => {
  const f = chat(t)
  const id = await f.asleep()
  await f.send(id, { text: 'Go on' })
  wakeSides(f.p)
  await f.run(async (call, _, c) => {
    f.attach(id, { files: [notes], caption: 'Read this first' })
    const news = newSideMessages(f.p, c)
    assert.match(JSON.stringify(news), /Read this first/)
    assert.match(JSON.stringify(news), /open in your next step/)
    await call('work.side', { action: 'return', report: { outcome: 'Done without the file.' } })
    return 'Done.'
  })
  assert.notEqual(f.state(id), 'returned')
  assert.equal(f.side(id).met, null, 'the check of that report no longer counts')
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /The slow part is the parser/)
    await sleep(call)
    return ''
  })
  assert.equal(wakeSides(f.p), 0)
})

test('tags and replies are saved as in the main chat', async (t) => {
  const f = chat(t)
  const id = await f.start(fast)
  await f.run(async (call) => {
    await sleep(call)
    return 'The parser reads each line twice.'
  })
  const said = f.p.one(
    "select id from events where thread=? and kind='text' and author!='owner' and json_extract(body,'$.text') like 'The parser%'",
    f.side(id).thread,
  ).id
  const mentions = [{ member: f.proof, name: 'Proof', start: 4 }]
  await f.send(id, { text: 'Ask @Proof about it', mentions, replyTo: said })
  const [{ mentions: saved, quote, ownerReportAuthorized }] = f.bodies(id, 'text')
  assert.deepEqual(saved, mentions)
  assert.deepEqual([quote.id, quote.text], [said, 'The parser reads each line twice.'])
  assert.equal(ownerReportAuthorized, undefined, 'a reply quotes other words')
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /"text":"Ask @Proof about it","inReplyTo":"The parser reads each line twice\."/)
    await sleep(call)
    return ''
  })
  const gone = await f.send(id, {
    text: 'Ask @Rigel',
    mentions: [{ member: crypto.randomUUID(), name: 'Rigel', start: 4 }],
    composerSendReceipt: true,
  })
  assert.equal(gone.composerSend, 'rejected-before-acceptance')
  f.attach(id, { files: [notes], caption: 'Show @Proof', mentions: [{ member: f.proof, name: 'Proof', start: 5 }] })
  assert.equal(f.bodies(id, 'text').at(-1).mentions[0].member, f.proof)
})

test('what a side session cannot take is refused with nothing saved', async (t) => {
  const f = chat(t)
  const id = await f.asleep()
  const receipt = { composerSendReceipt: true }
  for (const more of [{ recipient: f.proof }, { draft: true }, { appSelection: {} }, { den: 'x' }]) {
    const refused = await f.send(id, { text: 'Hello', ...more, ...receipt }).catch((error) => error)
    assert.ok(refused instanceof Error || refused.composerSend === 'rejected-before-acceptance', JSON.stringify(more))
  }
  assert.throws(() => f.attach(id, { files: [notes], appSelection: {} }), /side session/)
  assert.deepEqual([f.bodies(id, 'text'), f.bodies(id, 'upload')], [[], []])
  f.p.tx(() => endSide(f.p, f.side(id)))
  f.p.run('update roots set cancelled=1 where id=(select root from tasks where id=?)', f.side(id).origin)
  assert.match((await f.send(id, { text: 'Hello', ...receipt })).message, /was cancelled/)
  assert.throws(() => f.attach(id, { files: [notes] }), /was cancelled/)
  assert.deepEqual(f.bodies(id, 'upload'), [])
})

test('a teammate it assigns gets the owner’s files from both chats, and hiding one withdraws it', async (t) => {
  const f = chat(t)
  attachFiles(f.p, {
    thread: f.thread,
    key: crypto.randomUUID(),
    files: [notes],
    caption: 'Make the importer fast',
    peopleOwner: true,
  })
  let id = ''
  await f.run(async (call) => {
    id = (await call('work.side', { action: 'start', goal: fast })).data.id
    return ''
  })
  f.attach(id, { files: [picture], caption: 'And this graph' })
  let child = ''
  await f.run(async (call) => {
    const sent = await call('team.consult', {
      member: 'Proof',
      focus: 'review',
      mode: 'assign',
      note: 'Check the files',
    })
    assert.equal(sent.outcome, 'ok', sent.summary)
    child = sent.data.child
    await sleep(call)
    return ''
  })
  const names = () => requestFiles(f.p, child).files.flatMap((file) => file.names)
  assert.deepEqual(names(), ['notes.txt', 'graph.png'])
  const upload = f.p.one("select id from events where thread=? and kind='upload'", f.side(id).thread).id
  f.p.run('insert into hidden_messages(event) values(?)', upload)
  assert.deepEqual(names(), ['notes.txt'])
})
