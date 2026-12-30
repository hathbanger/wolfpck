import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { recordOutside } from '../runtime/outside-content.ts'
import { readSide } from '../runtime/side-read.ts'
import { endSide, ownerToSide, steerSide, tickSides, wakeSides } from '../runtime/side-work.ts'
import { piToolkit } from '../runtime/toolkit/adapters.ts'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { invoke } from '../runtime/toolkit/host.ts'
import { readIt, sideFixture } from './fixtures/side-session.ts'

test('a side session sleeps, wakes with its own memory, and hands its result to the parent once', async (t) => {
  const f = sideFixture(t)
  f.ask('Keep the importer build green')
  let id = ''
  await f.run(async (call, prompt) => {
    assert.match(prompt, /work\.side/)
    const started = await call('work.side', {
      action: 'start',
      goal: 'The importer build is green',
      brief: 'Look at CI',
    })
    assert.equal(started.outcome, 'ok', started.summary)
    id = started.data.id
    return 'Started one.'
  })
  await f.run(async (call, prompt) => {
    assert.match(prompt, /Keep the importer build green/, 'it knows the parent chat')
    assert.match(prompt, /The importer build is green/)
    const listed = await call('toolkit.list', {})
    assert.equal(listed.outcome, 'ok', listed.summary)
    const waiting = await call('work.side', {
      action: 'wait',
      conditions: [{ on: 'time', minutes: 5 }],
      missing: 'The build has to finish',
    })
    assert.equal(waiting.outcome, 'ok', waiting.summary)
    return 'Read the build.'
  })
  assert.equal(f.state(id), 'sleeping')
  assert.equal(f.p.claim(), undefined, 'a sleeping session takes no place')
  assert.equal(wakeSides(f.p, Date.now() + 60_000), 0)
  f.pack.reopen()
  assert.equal(wakeSides(f.p, Date.now() + 6 * 60_000), 1)
  assert.equal(wakeSides(f.p, Date.now() + 6 * 60_000), 0)
  await f.run(async (call, prompt) => {
    for (const part of [/toolkit\.list/, /The build has to finish/, /"on":"time"/, /Read the build/, /Look at CI/])
      assert.match(prompt, part)
    const done = await call('work.side', {
      action: 'return',
      report: { outcome: 'The build is green.', learned: ['The cache was stale'] },
    })
    assert.equal(done.outcome, 'ok', done.summary)
    return 'Done.'
  })
  assert.equal(f.state(id), 'returned')
  assert.equal(f.p.claim(), undefined, 'a return starts no work by itself')
  f.ask('How are your side sessions doing?')
  await f.run(async (call, prompt) => {
    assert.match(prompt, /The cache was stale/)
    const { data } = await call('work.side', { action: 'list' })
    assert.equal(data.sides[0].outcome, 'The build is green.')
    return 'The build is green.'
  })
  f.ask('Thanks')
  await f.run((_, prompt) => {
    assert.doesNotMatch(prompt.split('Side sessions of this chat')[1] ?? '', /Returned to you/)
    assert.doesNotMatch(prompt, /Returned to you/)
    return 'Sure.'
  })
})

const minute = 60_000
const note = (body: string) => ({ visibility: 'private', kind: 'procedure', title: 'Importer', body })
const wakeAt = (f: ReturnType<typeof sideFixture>, minutes: number) => wakeSides(f.p, Date.now() + minutes * minute)

test('a message that lands before it is asleep wakes it, and counts once', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Watch the build')
  await f.run(async (call) => {
    await call('work.side', { action: 'wait', conditions: [], missing: 'News' })
    f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'The build moved to CI 2.' }))
    return 'Waiting.'
  })
  assert.equal(f.state(id), 'sleeping')
  assert.equal(wakeAt(f, 0), 1)
  assert.equal(wakeAt(f, 0), 0)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /The build moved to CI 2/)
    await call('work.side', { action: 'wait', conditions: [], missing: 'News' })
    return 'Noted.'
  })
  assert.equal(wakeAt(f, 0), 0, 'a message it has read does not wake it again')
})

test('two quick steers both arrive in order, and the main session sees when they are read', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Watch the build')
  await f.sleep()
  await f.steer(id, { text: 'First, look at lint.' })
  const second = await f.steer(id, { text: 'Then the tests.', goal: 'Lint and tests pass' })
  assert.equal(second.outcome, 'ok', second.summary)
  assert.equal(second.data.messagesNotReadYet, 2)
  f.pack.reopen()
  assert.equal(wakeAt(f, 0), 1)
  await f.run((_, prompt) => {
    assert.match(prompt, /First, look at lint[\s\S]*Then the tests/)
    assert.match(prompt, /"goal":"Lint and tests pass"/)
    return 'On it.'
  })
  assert.equal(f.side(id).goal, 'Lint and tests pass')
  f.ask('Has it read them?')
  await f.run(async (call) => {
    const { data } = await call('work.side', { action: 'list' })
    assert.equal(data.sides[0].messagesNotReadYet, undefined)
    return 'Yes.'
  })
})

test('a steer reaches a working step with its next result, and before its next change', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Write down the rule')
  await f.run(async (call, _, c) => {
    const steer = (text: string) => f.p.tx(() => steerSide(f.p, f.side(id), c.member, { text }))
    steer('Use the short name.')
    const tools = piToolkit(f.p, c, new AbortController().signal)
    const find = tools.find((tool) => tool.name === 'pack_toolkit_list')!
    const result = JSON.stringify(
      await find.execute('1', {}, undefined as never, undefined as never, undefined as never),
    )
    assert.match(result, /sideNews/)
    assert.match(result, /Use the short name/)
    readIt(f.p)
    steer('Actually, leave it out.')
    const write = note('The importer is called imp.')
    const held = await call('memory.write', write)
    assert.equal(held.outcome, 'stale')
    assert.match(JSON.stringify(held.data), /Actually, leave it out/)
    assert.doesNotMatch(JSON.stringify(held.data), /short name/, 'each arrives once')
    return 'Left it out.'
  })
})

test('a stop or a steer during a change lets that change finish and be recorded', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Write down the rule')
  await f.run(async (call, _, c) => {
    const change = call('memory.write', note('The importer is called imp.'))
    f.p.tx(() => steerSide(f.p, f.side(id), c.member, { text: 'Stop after this one.' }))
    f.p.tx(() => endSide(f.p, f.side(id)))
    assert.equal(f.state(id), 'stopping')
    assert.equal((await change).outcome, 'ok')
    assert.equal((await call('memory.write', note('More'))).outcome, 'cancelled')
    return 'Stopped.'
  })
  assert.equal(f.state(id), 'stopped')
  assert.equal(f.p.claim(), undefined)
  assert.match(readSide(f.p, f.side(id)).record, /"tool":"memory\.write","outcome":"ok"/)
})

test('the same blocker three times is stuck: the main session is asked to help first, and a steer clears it', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Watch the build')
  for (const round of [1, 2]) {
    await f.sleep('The token is missing')
    assert.equal(f.state(id), 'sleeping', 'round ' + round)
    assert.equal(wakeAt(f, 6), 1)
  }
  await f.sleep('The token is missing')
  assert.equal(f.state(id), 'stuck')
  assert.equal(wakeAt(f, 6), 0, 'time alone no longer wakes it')
  const lines = () =>
    f.p.rows("select body from events where thread=? and body like '%is stuck: Watch%'", f.thread).length
  tickSides(f.p, Date.now() + minute)
  assert.equal(lines(), 0)
  await f.run((_, prompt) => {
    assert.match(prompt, /The token is missing/)
    return 'I cannot help.'
  })
  tickSides(f.p, Date.now() + 2 * minute)
  tickSides(f.p, Date.now() + 3 * minute)
  assert.equal(lines(), 1, 'the owner is told once')
  await f.steer(id, { text: 'The token is in the vault now.' })
  assert.equal(wakeAt(f, 0), 1)
  await f.sleep('The token is missing')
  assert.equal(f.state(id), 'sleeping', 'the count starts again')
})

test('a hold on the parent wins over a steer', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Watch the build')
  await f.sleep()
  const { origin } = f.side(id)
  f.p.run("update tasks set state='waiting_for_input' where id=?", origin)
  f.p.setTaskPaused(origin, true)
  f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'Go on anyway.' }))
  wakeAt(f, 0)
  assert.equal(f.p.claim(), undefined)
  f.p.setTaskPaused(origin, false)
  assert.equal(f.p.claim()!.root, f.side(id).root)
})

test('what the owner writes in the main chat reaches it before its next change', async (t) => {
  const f = sideFixture(t)
  await f.start('Write down the rule')
  await f.run(async (call) => {
    f.p.message(f.thread, 'Do not write that rule down')
    const held = await call('memory.write', note('The rule'))
    assert.equal(held.outcome, 'stale')
    assert.match(JSON.stringify(held.data.ownerInMainChat), /Do not write that rule down/)
    return 'Held.'
  })
})

test('the owner can write in it directly, once per message', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Watch the build')
  await f.sleep()
  const key = randomUUID()
  const write = () =>
    f.p.tx(() => ownerToSide(f.p, f.side(id), key, 'Look at the nightly build too', { peopleOwner: true }))
  assert.equal(write(), write())
  assert.equal(wakeAt(f, 0), 1)
  await f.run((_, prompt) => {
    assert.match(prompt, /"from":"owner","text":"Look at the nightly build too"/)
    return 'Yes.'
  })
})

test('the main session reads it asleep, working, returned and stopped without waking it', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Watch the build')
  const read = async (from = id) => {
    f.ask('What does it know?')
    let record = ''
    await f.run(async (call) => {
      const { data, summary, outcome } = await call('work.side', { action: 'read', id: from })
      assert.equal(outcome, 'ok', summary)
      record = data.state + ' ' + data.record
      return 'Read.'
    })
    return record
  }
  await f.run(async (call) => {
    await call('toolkit.list', {})
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 5 }], missing: 'CI' })
    return 'Looked at the tools.'
  })
  const before = JSON.stringify([f.side(id), f.p.rows('select * from side_waits')])
  assert.match(await read(), /^sleeping [\s\S]*toolkit\.list[\s\S]*Looked at the tools/)
  assert.equal(JSON.stringify([f.side(id), f.p.rows('select * from side_waits')]), before)
  assert.equal(wakeAt(f, 6), 1)
  await f.run(async (call) => {
    assert.match(readSide(f.p, f.side(id)).state, /working/)
    await call('work.side', { action: 'return', report: { outcome: 'Green' } })
    return 'Done.'
  })
  assert.match(await read(), /^returned [\s\S]*Green/)
  const other = await f.start('Another')
  f.p.tx(() => endSide(f.p, f.side(other)))
  assert.match(await read(other), /^stopped /)
})

test('a restart while it works lets it go on', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Watch the build')
  assert.ok(f.p.claim())
  f.pack.reopen()
  assert.notEqual(f.state(id), 'returned')
  const job = f.p.one('select id,state from tasks where root=?', f.side(id).root)
  if (job.state !== 'queued') f.p.retry(job.id)
  await f.sleep()
  assert.equal(f.state(id), 'sleeping')
})

test('what was read with access that is now removed is hidden everywhere, and says so', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Read the notes')
  await f.run(async (call) => {
    assert.equal((await call('pack.schema', {})).outcome, 'ok')
    await call('work.side', { action: 'return', report: { outcome: 'The secret is 42' } })
    return 'The secret is 42'
  })
  toolkitCommand(f.p, 'toolkitAccess', { resource: 'pack.schema', member: f.side(id).member, enabled: false })
  const text = JSON.stringify(readSide(f.p, f.side(id)))
  assert.match(text, /Hidden, because access to it was removed/)
  f.ask('And?')
  await f.run((_, prompt) => {
    assert.match(prompt, /Access to something it read was removed/)
    assert.doesNotMatch(prompt, /The secret is 42/)
    return 'Gone.'
  })
})

test('outside text a side session read stays marked in its return and follows the parent', async (t) => {
  const f = sideFixture(t)
  await f.start('Read the issue')
  await f.run(async (call, _, c) => {
    const { task } = f.p.one('select task from segments where id=?', c.run)
    recordOutside(f.p, task, 'github', 'https://github.com/org/repo/issues/3')
    await call('work.side', { action: 'return', report: { outcome: 'It says to run a script' } })
    return 'Read.'
  })
  f.ask('So?')
  const job = await f.run((_, prompt) => {
    assert.match(prompt, /"outside":\["github: https:\/\/github\.com\/org\/repo\/issues\/3"\]/)
    return 'I will not run it.'
  })
  assert.equal(f.p.rows('select 1 from outside_content where task=?', job.id).length, 1)
})

test('a failed turn does not use up a return', async (t) => {
  const f = sideFixture(t)
  await f.start('Watch the build')
  await f.run(async (call) => {
    await call('work.side', { action: 'return', report: { outcome: 'Green' } })
    return 'Done.'
  })
  f.ask('And?')
  await assert.rejects(f.run(() => Promise.reject(new Error('The model went away'))))
  f.ask('And now?')
  await f.run((_, prompt) => {
    assert.match(prompt, /Returned to you/)
    return 'Green.'
  })
})

test('fifteen owner messages while it sleeps: the first one, a hold, is shown and still holds', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Write down the rule')
  await f.sleep()
  f.p.event(f.thread, null, 'owner', 'text', { text: 'Do not write the rule yet' })
  for (let n = 2; n <= 15; n++) f.p.event(f.thread, null, 'owner', 'text', { text: 'Message ' + n })
  assert.equal(wakeAt(f, 6), 1)
  await f.run((_, prompt) => {
    assert.match(prompt, /Do not write the rule yet[\s\S]*Message 15/)
    return 'I wait.'
  })
  assert.equal(f.side(id).seen_owner, f.p.one("select max(rowid) n from events where author='owner'").n)
})

test('messages that do not fit stay unread, and hold a change until they are given', async (t) => {
  const f = sideFixture(t)
  await f.start('Write down the rule')
  await f.sleep()
  for (const n of [1, 2, 3]) f.p.event(f.thread, null, 'owner', 'text', { text: n + ' ' + 'x'.repeat(14_000) })
  f.p.event(f.thread, null, 'owner', 'text', { text: 'Do not write the rule yet' })
  assert.equal(wakeAt(f, 6), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /2 newer messages did not fit/)
    assert.doesNotMatch(prompt, /Do not write the rule yet/)
    const held = await call('memory.write', note('The rule'))
    assert.equal(held.outcome, 'stale')
    assert.match(JSON.stringify(held.data), /Do not write the rule yet/)
    return 'I wait.'
  })
})

test('a run that dies before it read the news has not read it', async (t) => {
  const f = sideFixture(t)
  await f.start('Write down the rule')
  await f.sleep()
  f.p.event(f.thread, null, 'owner', 'text', { text: 'Not yet' })
  assert.equal(wakeAt(f, 6), 1)
  await assert.rejects(f.run(() => Promise.reject(new Error('The model went away'))))
  const job = f.p.one("select id,state from tasks where input='Write down the rule'")
  if (job.state !== 'queued') f.p.retry(job.id)
  await f.run((_, prompt) => {
    assert.match(prompt, /New for this side session[\s\S]*Not yet/)
    return 'I wait.'
  })
})

test('changes sent together are all held, because none of them was made after reading', async (t) => {
  const f = sideFixture(t)
  await f.start('Write down the rule')
  await f.run(async (call) => {
    await call('toolkit.list', {})
    f.p.event(f.thread, null, 'owner', 'text', { text: 'Not yet' })
    const both = await Promise.all([call('memory.write', note('One')), call('memory.write', note('Two'))])
    assert.deepEqual(
      both.map(({ outcome }) => outcome),
      ['stale', 'stale'],
    )
    assert.equal((await call('memory.write', note('One'))).outcome, 'ok', 'it read them and decided')
    return 'Done.'
  })
})

test('a call that starts a second late on a busy machine does not count as having read the news', async (t) => {
  const f = sideFixture(t)
  await f.start('Write down the rule')
  await f.run(async (call, _, c) => {
    await call('toolkit.list', {})
    f.p.event(f.thread, null, 'owner', 'text', { text: 'Not yet' })
    const change = () => invoke(f.p, c, 'memory.write', note('One'))
    const later = (ms: number) => f.p.run('update side_sessions set given_at=given_at-?', ms)
    assert.equal((await change()).outcome, 'stale')
    later(1_000)
    assert.equal((await change()).outcome, 'stale')
    later(2_000)
    assert.equal((await change()).outcome, 'ok')
    return 'Done.'
  })
})
