import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { attachFiles, readAttachment } from '../runtime/chat-uploads.ts'
import { mergeAuthority } from '../runtime/authority/merge.ts'
import { chatCommands } from '../runtime/chat-commands.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import { requestFiles } from '../runtime/request-files.ts'
import { newSideMessages } from '../runtime/side-news.ts'
import { reportNotifications } from '../runtime/report-notifications.ts'
import { listSides, showSide } from '../runtime/side-owner.ts'
import { bringBack } from '../runtime/side-returns.ts'
import { endSide, steerSide, unansweredThere, wakeSides } from '../runtime/side-work.ts'
import { setSideSessions } from '../runtime/side-sessions.ts'
import { limits } from '../runtime/store.ts'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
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

test('a verified answer is readable on the original DM outcome before any later turn, also after restart', async (t) => {
  const f = app(t)
  const answer = 'Four stations. ' + 'Clouds, wind and temperature. '.repeat(15) + 'East 8 °C.'
  await f.type('/quest Get all the station readings')
  const [{ id }] = f.open()
  await f.run(async (call) => {
    const result = await call('work.side', { action: 'return', report: { outcome: answer } })
    assert.deepEqual(result.data, { met: true })
    return 'Done.'
  })
  const check = () => {
    const p = f.pack.p
    const events = p.rows(
      "select body from events where thread=? and kind='outcome' and json_extract(body,'$.side')=? and json_extract(body,'$.sideReturn') is not null",
      f.thread,
      id,
    )
    assert.equal(events.length, 1)
    const event = JSON.parse(events[0].body)
    const [side] = listSides(p, f.thread, true).sides
    assert.ok(event.sideReturn)
    assert.deepEqual(side.chatReturn, { id: event.sideReturn, text: answer })
    assert.ok(!events[0].body.includes('East'), 'the raw event never stores a copy')
    assert.equal(listSides(p, f.thread).sides[0].chatReturn, undefined)
    assert.equal(p.claim(), undefined)
  }
  check()
  f.pack.reopen()
  check()
  f.ask('What came back?')
  await f.run((_, prompt) => {
    assert.match(prompt, /"inlineEligible":true/)
    assert.ok(prompt.includes(answer))
    return 'All four stations reported.'
  })
})

test('a typed quest keeps Pages private and returns the answer once without report-only chat posts', async (t) => {
  const f = app(t)
  const feed = reportNotifications()
  feed.watch(f.p)
  await f.type('/quest Compare two station readings')
  const [{ id }] = f.open()
  let outcome = ''
  await f.run(async (call, prompt) => {
    assert.match(prompt, /Put the direct answer first in report.outcome/)
    const report = {
      title: 'Station readings',
      summary: 'North and South reported.',
      sections: [{ heading: 'Readings', body: 'North: 10 cm; South: 0 cm.' }],
    }
    const first = await call('pages.publish', report)
    const second = await call('pages.publish', report)
    assert.equal(first.outcome, 'ok', JSON.stringify(first))
    assert.equal(second.outcome, 'ok', JSON.stringify(second))
    for (const { data } of [first, second])
      assert.deepEqual(JSON.parse(f.p.one('select access from pages where token=?', data.token).access), {
        mode: 'signed-in',
        allow: [],
      })
    assert.notEqual(first.data.token, second.data.token)
    assert.deepEqual(feed.collect(f.p, Date.now() + 31_000), [])
    outcome = `North reported 10 cm; South reported 0 cm. [Sources](${second.data.url}).`
    assert.deepEqual((await call('work.side', { action: 'return', report: { outcome } })).data, { met: true })
    return 'Done.'
  })
  const p = f.pack.reopen()
  assert.deepEqual(reportNotifications().collect(p, Date.now() + 60_000), [])
  assert.equal(
    p.rows(
      "select 1 from events where thread=? and json_extract(body,'$.pageReportNotification') is not null",
      f.thread,
    ).length,
    0,
  )
  const markers = p.rows(
    "select json_extract(body,'$.questPhase') phase from events where thread=? and json_extract(body,'$.side')=? order by rowid",
    f.thread,
    id,
  )
  assert.deepEqual(
    markers.map((m) => m.phase),
    ['start', 'end'],
  )
  assert.equal(listSides(p, f.thread, true).sides[0].chatReturn?.text, outcome)
})

test('a new DM topic leaves a sleeping quest intact, a steer adds the fourth lookup, and revoked evidence hides the result', async (t) => {
  const f = app(t)
  await f.type('/quest Find three station readings')
  const [{ id }] = f.open()
  await f.sleep('The sensors will post readings soon', 30)
  f.ask('In other news, what do you like about quests?')
  await f.run((_, prompt) => {
    assert.match(prompt, /Find three station readings/)
    return 'We can keep talking.'
  })
  assert.equal(wakeSides(f.p), 0)
  assert.equal(f.state(id), 'sleeping')
  const next = 'Find readings for North, South, West and East'
  assert.equal((await f.steer(id, { goal: next, text: 'Add East to the same lookup.' })).outcome, 'ok')
  wakeSides(f.p)
  f.reads(async ({ goal }) => ({ met: goal === next, missing: goal === next ? [] : ['East'] }))
  const outcome = 'North 5, South 6, West 7 and East 8'
  await f.run(async (call, prompt) => {
    assert.match(prompt, /Add East to the same lookup/)
    assert.equal((await call('pack.schema', {})).outcome, 'ok')
    assert.equal((await call('work.side', { action: 'return', report: { outcome } })).data.met, true)
    return 'Done.'
  })
  const results = () => listSides(f.p, f.thread, true).sides
  assert.equal(results().length, 1)
  assert.equal(results()[0].chatReturn?.text, outcome)
  toolkitCommand(f.p, 'toolkitAccess', { resource: 'pack.schema', member: f.side(id).member, enabled: false })
  assert.equal(results()[0].chatReturn, undefined)
  assert.doesNotMatch(JSON.stringify(results()), /East 8/)
})

test('a late check can reuse the saved reading after a restart and an unrelated owner turn', async (t) => {
  const f = app(t)
  f.p.db.exec("create table stations(name text, reading integer); insert into stations values ('East',8),('West',7)")
  await f.type('/side Return the station with the highest reading')
  const [{ id }] = f.open()
  const outcome = 'East was highest at 8.'
  let receipt = ''
  let reads = 0
  f.reads(async ({ calls }) => {
    const saved = calls.find((call) => call.id === receipt && call.tool === 'pack.query')
    if (++reads === 2) return undefined
    return { met: String(saved?.result).includes('East'), missing: [] }
  })
  await f.run(async (call) => {
    const sql = 'select name,reading from stations order by reading desc limit 1'
    assert.equal((await call('pack.query', { sql })).outcome, 'ok')
    receipt = f.p.one("select invocation from side_calls where side=? and tool='pack.query'", id).invocation
    const report = { outcome, evidence: [receipt] }
    assert.deepEqual((await call('work.side', { action: 'return', report })).data, { met: false })
    return 'Waiting for the check.'
  })
  const results = () => listSides(f.pack.p, f.thread, true).sides
  assert.equal(f.state(id), 'sleeping')
  assert.equal(results()[0].chatReturn, undefined)
  const p = f.pack.reopen()
  f.ask('In other news, what is your favorite feature?')
  await f.run(() => 'Side quests.')
  assert.equal(wakeSides(p, Date.now() + 16 * 60_000), 1)
  await f.run(async (call, prompt) => {
    assert.ok(prompt.includes(receipt) && prompt.includes(outcome))
    const report = { outcome, evidence: [receipt] }
    assert.deepEqual((await call('work.side', { action: 'return', report })).data, { met: true })
    return 'Done.'
  })
  assert.equal(reads, 4)
  assert.equal(results()[0].chatReturn?.text, outcome)
  assert.equal(p.rows("select 1 from side_calls where side=? and tool='pack.query'", id).length, 1)
  assert.equal(
    p.rows("select 1 from events where thread=? and json_extract(body,'$.sideReturn') is not null", f.thread).length,
    1,
  )
  assert.equal(p.rows("select 1 from cards where kind='input' and state='pending'").length, 0)
})

test('a rejected or forced return keeps the record but never displays an unchecked answer as done', async (t) => {
  const f = app(t)
  await f.type('/quest Read all four stations')
  const [{ id }] = f.open()
  f.reads(async () => ({ met: false, missing: ['East is missing'] }))
  await f.run(async (call) => {
    const result = await call('work.side', { action: 'return', report: { outcome: 'Only three stations.' } })
    assert.equal(result.data.met, false)
    return 'Partial.'
  })
  assert.equal(listSides(f.p, f.thread, true).sides[0].chatReturn, undefined)
  f.p.tx(() => bringBack(f.p, f.side(id)))
  assert.equal(listSides(f.p, f.thread, true).sides[0].chatReturn, undefined)
  assert.equal(
    f.p.rows("select 1 from events where thread=? and json_extract(body,'$.sideReturn') is not null", f.thread).length,
    0,
  )
})

for (const command of ['quest', 'side'])
  test(`/${command} starts a session from the typed message, once per send, without a model in the main chat`, async (t) => {
    const f = app(t)
    const key = crypto.randomUUID()
    const goal = 'Get https://github.com/org/repo/pull/42 merged.'
    const task = await f.type(`/${command} ${goal}`, owner, { key })
    assert.equal(await f.type(`/${command} ${goal}`, owner, { key }), task)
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
  await refused('/side One more', /already has 20 open side quests/)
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
  const { entries, started, ended } = showSide(f.p, id)
  assert.equal(started, new Date(before.created).toISOString())
  assert.equal(ended, undefined)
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
  assert.equal(
    showSide(f.p, one.id).ended,
    new Date(f.p.one('select closed from side_sessions where id=?', one.id).closed).toISOString(),
  )
  await assert.rejects(
    f.command('message', { thread: one.thread, key: crypto.randomUUID(), text: 'Go on', ...owner }),
    /are off in this Pack/,
  )
  setSideSessions(f.p, true)
  await f.command('message', { thread: one.thread, key: crypto.randomUUID(), text: 'Go on', ...owner })
  assert.equal(showSide(f.p, one.id).open, true)
  assert.equal(showSide(f.p, one.id).ended, undefined)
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
      return 'Read.'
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
  assert.throws(() => f.attach(id, { files: [notes], appSelection: {} }), /side quest/)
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

test('only /quest is listed, typing either word finds it, and neither can be a skill of the same name', (t) => {
  const f = app(t)
  const listed = chatCommands(f.p, f.thread).filter(({ id, also }) =>
    [id, also].some((word) => /side|quest/.test(word ?? '')),
  )
  assert.deepEqual(
    listed.map(({ id, also }) => [id, also]),
    [['quest', 'side']],
  )
  setSideSessions(f.p, false)
  assert.equal(
    chatCommands(f.p, f.thread).some(({ id }) => id === 'quest' || id === 'side'),
    false,
  )
})

test('a read-only /quest limits its own job like a read-only /side', async (t) => {
  for (const command of ['/quest', '/side']) {
    const f = app(t)
    await f.type(command + ' Read-only: find what fills the disk')
    let scope: unknown
    await f.run((_, __, c) => {
      scope = c.readOnlyScope
      return 'Looked.'
    })
    assert.equal(scope, 'task', command)
  }
})

test('a message reaches a session that waits for an answer, and its question stays open', async (t) => {
  for (const from of ['owner', 'main'] as const) {
    const f = app(t)
    await f.type('/quest Pick a region')
    const [{ id, thread }] = f.open()
    const task = () => f.p.one('select * from tasks where thread=?', thread)
    await f.run(async (call) => {
      assert.equal((await call('team.ask_owner', { question: 'Which region?' })).outcome, 'ok')
      return 'I asked you.'
    })
    const open = () => f.p.rows("select id from cards where task=? and state='pending'", task().id).map((row) => row.id)
    assert.equal(task().state, 'waiting_for_input')
    assert.equal(open().length, 1)
    assert.equal(wakeSides(f.p), 0, 'nothing new, so nothing runs')
    const write = async (text: string) => {
      if (from === 'owner') await f.command('message', { thread, key: crypto.randomUUID(), text, ...owner })
      else f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text }))
    }
    await write('Meanwhile, how many are there?')
    assert.equal(wakeSides(f.p), 1)
    await f.run(async (_, prompt) => {
      assert.match(prompt, /how many are there/)
      // This one comes after its last look, while the step is ending.
      await write('And which is the oldest?')
      return 'There are six.'
    })
    assert.equal(wakeSides(f.p), 1)
    await f.run((_, prompt) => {
      assert.match(prompt, /which is the oldest/)
      return 'The first one.'
    })
    assert.equal(wakeSides(f.p), 0)
    assert.equal(task().state, 'waiting_for_input', 'it waits for the answer again')
    assert.equal(open().length, 1)
    const { id: asked, version } = f.p.one('select id,version from cards where id=?', open()[0])
    await f.command('answerInput', { id: asked, version, answer: 'Frankfurt' })
    await f.run((_, prompt) => {
      assert.match(prompt, /Frankfurt/)
      return 'Frankfurt it is.'
    })
  }
})

test('every message gets a full allowance, also when a little of the last one was left', async (t) => {
  const f = app(t)
  await f.type('/quest Look after the build')
  const [{ thread }] = f.open()
  await f.run(() => 'It reads the wrong file.')
  const { root } = f.p.one('select root from tasks where thread=?', thread)
  const budget = () =>
    f.p.one('select requests,ms,budget_windows*request_limit cap,budget_windows windows from roots where id=?', root)
  f.p.run('update roots set request_limit=24,budget_windows=1,requests=22,ms=? where id=?', limits.computeMs - 1, root)
  await f.command('message', { thread, key: crypto.randomUUID(), text: 'Now read every file', ...owner })
  assert.equal(wakeSides(f.p), 1)
  const { cap, windows } = budget()
  assert.equal(windows, 2)
  assert.ok(cap - 22 >= 24, `${cap - 22} requests`)
  assert.ok(windows * limits.computeMs - (limits.computeMs - 1) >= limits.computeMs)
  // Short messages do not pile up allowances.
  for (let i = 0; i < 5; i++) {
    await f.run(() => 'Done.')
    await f.command('message', { thread, key: crypto.randomUUID(), text: 'And this one?', ...owner })
    wakeSides(f.p)
  }
  const used = budget()
  assert.equal(used.windows, 1 + Math.max(Math.ceil(used.ms / limits.computeMs), Math.ceil(used.requests / 24)))
})

test('the main session cannot end one over an owner message that nobody answered', async (t) => {
  const f = app(t)
  await f.type('/quest Look at the build, change nothing yet')
  const [{ id, thread }] = f.open()
  await f.run(() => 'It reads the wrong file.')
  // Its main session is asked to help it, and the owner writes in its chat before that starts.
  await f.command('message', { thread, key: crypto.randomUUID(), text: 'ok go ahead and fix it', ...owner })
  await f.run(async (call) => {
    for (const state of ['stop', 'bring_back']) {
      const refused = await call('work.side', { action: 'message', id, state })
      assert.equal(refused.outcome, 'conflict')
      assert.match(refused.summary, /ok go ahead and fix it/)
      assert.equal(f.side(id).stage, 'open')
    }
    return 'Status.'
  })
  wakeSides(f.p)
  await f.run((_, prompt) => {
    assert.match(prompt, /ok go ahead and fix it/)
    return 'Fixed.'
  })
  f.p.message(f.thread, 'Thanks')
  await f.run(async (call) => {
    assert.equal((await call('work.side', { action: 'message', id, state: 'stop' })).outcome, 'ok')
    return 'Ended.'
  })
  assert.equal(f.side(id).stage, 'stopped')
})

test('the owner can have the main session stop one whose message is unanswered', async (t) => {
  const f = app(t)
  await f.type('/quest Look at the build')
  const [{ id, thread }] = f.open()
  await f.run(() => 'It reads the wrong file.')
  await f.command('message', { thread, key: crypto.randomUUID(), text: 'Fix it', ...owner })
  f.p.message(f.thread, 'Stop that side quest')
  await f.run(async (call) => {
    const stop = () => call('work.side', { action: 'message', id, state: 'stop' })
    assert.match((await stop()).summary, /“Fix it”/, 'it reads what the owner wrote there first')
    assert.equal((await stop()).outcome, 'ok')
    return 'Stopped.'
  })
  assert.equal(f.side(id).stage, 'stopped')
})

test('one that cannot answer the owner can be ended, and their words reach the main chat', async (t) => {
  type App = ReturnType<typeof app>
  const cannot: Record<string, (f: App, task: string) => void> = {
    // A provider that is down, a used up allowance and an error all end the step like this.
    blocked: (f, task) => f.p.run("update tasks set state='blocked' where id=?", task),
    interrupted: (f, task) => f.p.run("update tasks set state='interrupted' where id=?", task),
    paused: (f, task) => f.p.run('insert into task_pauses(task) values(?)', task),
    silent: (f) => f.p.run("update events set at=at-? where author='owner'", 11 * 60_000),
  }
  for (const [name, stop] of Object.entries(cannot))
    for (const state of ['stop', 'bring_back']) {
      const f = app(t)
      await f.type('/quest Look at the build, change nothing yet')
      const [{ id, thread }] = f.open()
      await f.run(() => 'It reads the wrong file.')
      await f.command('message', { thread, key: crypto.randomUUID(), text: 'ok go ahead and fix it', ...owner })
      await f.run(async (call) => {
        stop(f, f.p.one('select id from tasks where thread=?', thread).id)
        assert.equal((await call('work.side', { action: 'message', id, state })).outcome, 'conflict')
        const ended = await call('work.side', { action: 'message', id, state })
        assert.equal(ended.outcome, 'ok', `${name} ${state}: ${ended.summary}`)
        assert.match(ended.summary, /ok go ahead and fix it.*Take that over/)
        return 'I take it over.'
      })
      assert.notEqual(f.side(id).stage, 'open', name)
      const saved = f.p.rows("select body from events where thread=? and author='system' and kind='outcome'", f.thread)
      assert.ok(saved.some(({ body }) => body.includes('ok go ahead and fix it')))
    }
})

test('the main session reads what the owner wrote there before its own message goes in', async (t) => {
  const f = app(t)
  await f.type('/quest Look at the build, change nothing yet')
  const [{ id, thread }] = f.open()
  await f.run(() => 'It reads the wrong file.')
  const write = (text: string) => f.command('message', { thread, key: crypto.randomUUID(), text, ...owner })
  const sent = () =>
    f.p.rows("select 1 from events where thread=? and json_extract(body,'$.sideMessage')=1", thread).length
  await write('ok go ahead and fix it')
  await f.run(async (call) => {
    const steer = (text: string) => call('work.side', { action: 'message', id, text })
    const held = await steer('Return your report now and change nothing.')
    assert.equal(held.outcome, 'conflict')
    assert.match(held.summary, /Nothing was sent.*ok go ahead and fix it/)
    assert.equal(sent(), 0)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await write('and run it after that')
    assert.match((await steer('The file is config/shop.json.')).summary, /Nothing was sent.*run it after that/)
    assert.equal((await steer('The file is config/shop.json.')).outcome, 'ok', 'it has seen both')
    assert.equal(sent(), 1)
    return 'Told it.'
  })
})

const go = 'ok go ahead and fix it'
/** A side quest with an owner message nobody has read, and a job of its main session. */
async function unheard(t: TestContext) {
  const f = app(t)
  await f.type('/quest Look at the build, change nothing yet')
  const [{ id, thread }] = f.open()
  await f.run(() => 'It reads the wrong file.')
  const write = (text = go) => f.command('message', { thread, key: crypto.randomUUID(), text, ...owner })
  await write()
  const reaches = async (how: string) => {
    wakeSides(f.p)
    let read = ''
    for (let step = 0; step < 4 && !read.includes(go); step++)
      await f.run((_, prompt, c) => {
        if (c.session === thread) read = prompt
        return 'Read.'
      })
    assert.match(read, /ok go ahead and fix it/, `${how}: the side quest reads it`)
  }
  return { f, id, thread, write, reaches }
}

test('an unanswered owner message survives everything the main session can do to a side quest', async (t) => {
  const conditions = [{ on: 'time', minutes: 30 }]
  const steers: Row = {
    text: { text: 'Return your report now and change nothing.' },
    goal: { goal: 'Only report' },
    subject: { subject: 'https://github.com/org/repo/pull/9' },
    conditions: { conditions, missing: 'Nothing' },
    wake: { state: 'wake' },
    everything: { text: 'Change nothing.', goal: 'Only report', conditions, missing: 'Nothing', state: 'wake' },
  }
  for (const [name, input] of Object.entries(steers)) {
    const { f, id, reaches } = await unheard(t)
    await f.run(async (call) => {
      const held = await call('work.side', { action: 'message', id, ...input })
      assert.equal(held.outcome, 'conflict', name)
      assert.match(held.summary, /ok go ahead and fix it/, name)
      assert.equal(f.side(id).goal, 'Look at the build, change nothing yet', name)
      assert.equal((await call('work.side', { action: 'message', id, ...input })).outcome, 'ok', name)
      return 'Sent.'
    })
    await reaches(name)
  }
  for (const state of ['stop', 'bring_back']) {
    const { f, id, reaches } = await unheard(t)
    await f.run(async (call) => {
      for (let i = 0; i < 3; i++)
        assert.equal((await call('work.side', { action: 'message', id, state })).outcome, 'conflict', state)
      return 'It goes on.'
    })
    await reaches(state)
  }
  for (const action of ['read', 'list', 'start']) {
    const { f, id, reaches } = await unheard(t)
    await f.run(async (call) => {
      const same = { goal: 'Look at the build, change nothing yet' }
      assert.equal((await call('work.side', { action, ...(action === 'start' ? same : { id }) })).outcome, 'ok', action)
      return 'Looked.'
    })
    assert.equal(f.side(id).stage, 'open')
    await reaches(action)
  }
})

test('the owner wrote in both chats: the main session still reads the unanswered one before it ends the side quest', async (t) => {
  const { f, id } = await unheard(t)
  f.p.message(f.thread, 'How is the weather?')
  await f.run(async (call) => {
    const held = await call('work.side', { action: 'message', id, state: 'stop' })
    assert.equal(held.outcome, 'conflict')
    assert.match(held.summary, /ok go ahead and fix it/)
    return 'It goes on.'
  })
  assert.equal(f.side(id).stage, 'open')
})

test('what the main session saw about one side quest does not count for another', async (t) => {
  const { f, id } = await unheard(t)
  await f.type('/quest Look at the docs')
  const other = f.open().find((side) => side.id !== id)!
  await f.command('message', { thread: other.thread, key: crypto.randomUUID(), text: 'Shorten them', ...owner })
  await f.run(async (call) => {
    const tell = (to: string) => call('work.side', { action: 'message', id: to, text: 'Change nothing.' })
    assert.match((await tell(id)).summary, /ok go ahead and fix it/)
    assert.match((await tell(other.id)).summary, /Shorten them/)
    return 'Read both.'
  })
})

test('an owner message to a side quest that is about to end keeps it going', async (t) => {
  for (const state of ['stop', 'bring_back']) {
    const f = app(t)
    await f.type('/quest Look at the build, change nothing yet')
    const [{ id, thread }] = f.open()
    await f.run(async () => {
      if (state === 'stop') endSide(f.p, f.side(id))
      else bringBack(f.p, f.side(id))
      assert.equal(f.side(id).stage, state === 'stop' ? 'stopping' : 'returning')
      await f.command('message', { thread, key: crypto.randomUUID(), text: go, ...owner })
      return 'It reads the wrong file.'
    })
    assert.equal(f.side(id).stage, 'open', state)
    assert.equal(wakeSides(f.p), 1)
    await f.run((_, prompt) => {
      assert.match(prompt, /ok go ahead and fix it/)
      return 'Fixed.'
    })
  }
})

test('a reply that was written before the owner’s message arrived does not count as its answer', async (t) => {
  const f = app(t)
  await f.type('/quest Look at the build')
  const [{ id, thread }] = f.open()
  await f.run(async () => {
    await f.command('message', { thread, key: crypto.randomUUID(), text: go, ...owner })
    return 'It reads the wrong file.'
  })
  assert.match(unansweredThere(f.p, f.side(id))!.words, /ok go ahead and fix it/)
})

test('the main session starts an ended side quest again: it still reads the owner message nobody answered', async (t) => {
  const { f, id, thread, reaches } = await unheard(t)
  const task = f.p.one('select id from tasks where thread=?', thread).id
  f.p.run("update tasks set state='blocked' where id=?", task)
  await f.run(async (call) => {
    const send = (input: Row) => call('work.side', { action: 'message', id, ...input })
    await send({ state: 'stop' })
    assert.equal((await send({ state: 'stop' })).outcome, 'ok')
    assert.equal(f.side(id).stage, 'stopped')
    const again = await send({ text: 'Go on with what the owner asked.' })
    assert.equal(again.outcome, 'ok', again.summary)
    return 'Started it again.'
  })
  assert.equal(f.side(id).stage, 'open')
  await reaches('started again')
})

// A model that saves its wait and then writes nothing. Codex did this in 8 of 498 trial sessions.
const silent = async (call: Call) => {
  await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 60 }], missing: 'I told the owner.' })
  return ''
}
const says = (text: string) => async (call: Call) => (await silent(call)) || text

test('a step that writes nothing while the owner waits goes on until they have an answer', async (t) => {
  const f = app(t)
  await f.type('/quest Look at the build')
  const [{ id, thread }] = f.open()
  const job = () => f.p.one('select * from tasks where thread=?', thread)
  const replies = () =>
    f.p.rows(
      "select json_extract(body,'$.text') text from events where thread=? and kind='text' and author not in ('owner','system')",
      thread,
    )
  // The goal the owner typed is a question too.
  await f.run(silent)
  assert.equal(job().state, 'queued')
  await f.run((call, prompt) => {
    assert.match(prompt, /"ownerHasNoAnswerTo":\["Look at the build"\]/)
    return says('It reads the wrong file.')(call)
  })
  assert.equal(job().state, 'waiting_for_event')
  await f.command('message', { thread, key: crypto.randomUUID(), text: 'What does it print?', ...owner })
  wakeSides(f.p)
  await f.run(silent)
  assert.equal(job().state, 'queued')
  await f.run((call, prompt) => {
    assert.match(prompt, /"ownerHasNoAnswerTo":\["What does it print\?"\]/)
    return says('It prints built.')(call)
  })
  assert.equal(job().state, 'waiting_for_event')
  assert.equal(unansweredThere(f.p, f.side(id)), undefined)
  assert.deepEqual(
    replies().map(({ text }) => text),
    ['It reads the wrong file.', 'It prints built.'],
  )
})

test('a silent step sleeps when the owner has their answer, and leaves no empty message', async (t) => {
  const f = app(t)
  await f.type('/quest Look at the build')
  const [{ id, thread }] = f.open()
  await f.run(says('It reads the wrong file.'))
  f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'Wait for the owner.' }))
  wakeSides(f.p)
  await f.run(silent)
  assert.equal(f.p.one('select state from tasks where thread=?', thread).state, 'waiting_for_event')
  assert.equal(
    f.p.rows("select 1 from events where thread=? and kind='text' and json_extract(body,'$.text')=''", thread).length,
    0,
  )
  assert.equal(
    f.p.rows("select 1 from events where thread=? and json_extract(body,'$.unanswered')=1", thread).length,
    0,
  )
})

test('a second silent step in a row is an error, not another reminder', async (t) => {
  const f = app(t)
  await f.type('/quest Look at the build')
  const [{ thread }] = f.open()
  await f.run(silent)
  await assert.rejects(f.run(silent), /ended without a reply/)
  assert.equal(
    f.p.rows("select 1 from events where thread=? and json_extract(body,'$.unanswered')=1", thread).length,
    1,
  )
})

test('a step with nothing to do after a message sleeps on what it waited for, and looks once more later', async (t) => {
  const f = app(t)
  await f.type('/quest Look at the build')
  const [{ id, thread }] = f.open()
  await f.run(says('It reads the wrong file.'))
  const state = () => f.p.one('select state from tasks where thread=?', thread).state
  const told = () => f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'End this turn quietly.' }))
  told()
  wakeSides(f.p)
  await f.run(() => '')
  assert.equal(state(), 'waiting_for_event')
  assert.equal(f.open()[0].missing, 'I told the owner.')
  assert.equal(wakeSides(f.p), 0)
  // It never asked for help, so its main session has nothing to do either.
  assert.equal(f.p.claim(), undefined)
  // Silent over the clock too: that is a step that was cut short, so it is retried.
  assert.equal(wakeSides(f.p, Date.now() + 16 * 60_000), 1)
  await assert.rejects(
    f.run(() => ''),
    /ended without a reply/,
  )
})

test('a first step that did nothing at all is retried, not put to sleep', async (t) => {
  const f = app(t)
  await f.start('Move the index')
  await assert.rejects(
    f.run(() => ''),
    /ended without a reply/,
  )
})

test('an owner message that comes while a step ends silently is read at once', async (t) => {
  const f = app(t)
  await f.type('/quest Look at the build')
  const [{ id, thread }] = f.open()
  await f.run(says('It reads the wrong file.'))
  f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'End this turn quietly.' }))
  wakeSides(f.p)
  await f.run(async () => {
    await f.command('message', { thread, key: crypto.randomUUID(), text: go, ...owner })
    return ''
  })
  assert.equal(wakeSides(f.p), 1)
  await f.run((call, prompt) => {
    assert.match(prompt, /ok go ahead and fix it/)
    return says('Fixed.')(call)
  })
  assert.equal(unansweredThere(f.p, f.side(id)), undefined)
})

test('a side quest that was ended while it slept answers when somebody writes to it again, and can sleep again', async (t) => {
  for (const end of [endSide, bringBack])
    for (const from of ['owner', 'main']) {
      const f = app(t)
      await f.type('/quest Watch the build')
      const [{ id, thread }] = f.open()
      await f.sleep()
      f.p.tx(() => void end(f.p, f.side(id)))
      assert.ok(f.side(id).closed)
      if (from === 'owner') await f.command('message', { thread, key: crypto.randomUUID(), text: go, ...owner })
      else f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: go }))
      await f.run((_, prompt) => {
        assert.match(prompt, /ok go ahead and fix it/)
        return 'Fixed.'
      })
      const said = f.p.rows(
        "select json_extract(body,'$.text') text from events where thread=? and kind='text'",
        thread,
      )
      assert.ok(said.some(({ text }) => text === 'Fixed.'))
      assert.equal(f.p.one('select state from tasks where thread=?', thread).state, 'waiting_for_event')
      f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'And once more' }))
      assert.equal(wakeSides(f.p), 1)
      await f.run(() => 'Done.')
    }
})
