import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { ProviderStopped } from '../runtime/account-errors.ts'
import { sweepDeck } from '../runtime/deck.ts'
import { Engine } from '../runtime/engine.ts'
import { NativeSubscriptionQuotaError } from '../runtime/provider-errors.ts'
import { recordOutside } from '../runtime/outside-content.ts'
import { resumeAfterRestart } from '../runtime/restart-recovery.ts'
import { resumeStopped } from '../runtime/run-stops.ts'
import { ownerEndsSide, showSide } from '../runtime/side-owner.ts'
import { readSide } from '../runtime/side-read.ts'
import { startSide } from '../runtime/side-sessions.ts'
import { endSide, ownerToSide, steerSide, tickSides, wakeSides } from '../runtime/side-work.ts'
import { limits } from '../runtime/store.ts'
import { piToolkit } from '../runtime/toolkit/adapters.ts'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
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
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 600 }], missing: 'News' })
    f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'The build moved to CI 2.' }))
    return 'Waiting.'
  })
  assert.equal(f.state(id), 'sleeping')
  assert.equal(wakeAt(f, 0), 1)
  assert.equal(wakeAt(f, 0), 0)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /The build moved to CI 2/)
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 600 }], missing: 'News' })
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

test('a stopped step shows help in progress once the parent is called, even without a sleep', async (t) => {
  for (const state of ['blocked', 'interrupted', 'failed'] as const) {
    const f = sideFixture(t)
    const id = await f.start('Read the station list')
    const job = f.p.claim()!
    f.p.finish(job, state)
    assert.equal(showSide(f.p, id).restart, state === 'failed' ? 'over' : 'message')
    tickSides(f.p, Date.now() + 11 * minute)
    assert.equal(showSide(f.p, id).restart, 'help')
    f.p.run('update pack set paused=1')
    assert.equal(showSide(f.p, id).restart, 'pack-paused')
  }
})

test('stuck: the main session helps first, then it tries another way itself, then the owner is asked once', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Watch the build')
  const stuckAgain = async () => {
    for (const round of [1, 2]) {
      await f.sleep('The token is missing')
      assert.equal(f.state(id), 'sleeping', 'round ' + round)
      assert.equal(wakeAt(f, 6), 1)
    }
    await f.sleep('The token is missing')
    assert.equal(f.state(id), 'stuck')
    assert.equal(wakeAt(f, 6), 0, 'time alone no longer wakes it')
  }
  const questions = () => f.p.rows("select * from cards where state='pending' and kind='input'")
  await stuckAgain()
  assert.equal(showSide(f.p, id).restart, 'help')
  await f.run((_, prompt) => {
    assert.match(prompt, /The token is missing/)
    return 'I cannot help.'
  })
  tickSides(f.p, Date.now() + 2 * minute)
  assert.equal(questions().length, 0)
  assert.equal(f.state(id), 'working')
  await f.run(async (call, prompt) => {
    assert.match(prompt, /Find a different approach/)
    await call('work.side', {
      action: 'wait',
      conditions: [{ on: 'time', minutes: 5 }],
      missing: 'The token is missing',
    })
    return 'Nothing else works.'
  })
  assert.equal(f.state(id), 'needs you')
  assert.equal(f.p.claim(), undefined, 'the main session is not asked a second time')
  const [card, ...more] = questions()
  assert.deepEqual(more, [])
  assert.match(card.scope, /The token is missing/)
  assert.equal(showSide(f.p, id).restart, undefined)
  for (let at = 3; at < 60 * 48; at += 60) tickSides(f.p, Date.now() + at * minute)
  assert.equal(questions().length, 1)
  assert.equal(f.p.claim(), undefined, 'asking and waiting cost nothing')

  f.p.answerAssignmentQuestion({ ...card, thread: f.side(id).thread }, 'It is in the vault')
  assert.equal(wakeAt(f, 0), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /It is in the vault/)
    await call('work.side', {
      action: 'wait',
      conditions: [{ on: 'time', minutes: 5 }],
      missing: 'The token is missing',
    })
    return 'Trying.'
  })
  assert.equal(f.state(id), 'sleeping', 'the count starts again')
  await f.steer(id, { text: 'Use the new token.' })
  assert.equal(wakeAt(f, 0), 1)
})

test('twenty wakes with nothing new cost no model call, and a permission it gets wakes it', async (t) => {
  const f = sideFixture(t)
  const reads: unknown[] = []
  f.reads(async (work) => {
    reads.push(work)
    return { met: false, missing: ['The report is published'] }
  })
  f.p.run("insert into kit_denials values(?,'github.pr_open')", f.p.one("select id from agents where name='Bolt'").id)
  const id = await f.start('The report is published')
  let steps = 0
  // The worst session there is: it says it is done at every step and never waits.
  const claims = async (now: number) => {
    tickSides(f.p, now)
    while (f.p.rows("select 1 from tasks where state='queued'").length) {
      steps++
      await f.run(async (call, _, c) => {
        if (c.side === 'side') await call('work.side', { action: 'return', report: { outcome: 'Published.' } })
        return 'Done.'
      })
      tickSides(f.p, (now += 2000))
    }
  }
  await claims(Date.now())
  assert.equal(f.state(id), 'stuck')
  assert.equal(
    f.p.rows("select 1 from cards where kind='input'").length,
    0,
    'a rejected claim requires no owner decision',
  )
  const before = [steps, reads.length]
  assert.ok(steps <= 4, steps + ' steps')
  assert.ok(reads.length <= 4, reads.length + ' readings')
  for (let round = 1; round <= 20; round++) await claims(Date.now() + round * 60 * minute)
  assert.deepEqual([steps, reads.length], before)

  f.p.run("delete from kit_denials where resource='github.pr_open'")
  tickSides(f.p, Date.now() + 30 * 60 * minute)
  assert.equal(f.state(id), 'working')
  assert.equal(f.p.rows("select 1 from cards where state='pending'").length, 0)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /You can now use github\.pr_open/)
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 5 }], missing: 'The upload' })
    return 'Uploading.'
  })
  assert.equal(f.state(id), 'sleeping')
})

test('a return that is not met is refused with what is missing, and its report reaches the main session', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Find out why the build is slow and fix it')
  const report = { outcome: 'The cache is cold. I have not fixed it.', learned: ['The cache is cold'] }
  let verdict = { met: false, missing: ['The fix is in place'] }
  let read = 0
  f.reads(async ({ goal, report: given }) => {
    read++
    assert.equal(goal, 'Find out why the build is slow and fix it')
    assert.deepEqual(given, report)
    return verdict
  })
  await f.run(async (call) => {
    const first = await call('work.side', { action: 'return', report })
    assert.deepEqual(first.data, { met: false, missing: ['The fix is in place'] })
    for (const _ of [2, 3]) await call('work.side', { action: 'return', report })
    assert.equal((await call('work.side', { action: 'return', report })).outcome, 'limited')
    assert.equal(read, 6, 'three checks of two readings each')
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 5 }], missing: 'The fix' })
    return 'Going on.'
  })
  assert.equal(f.state(id), 'sleeping')
  f.ask('How is the build?')
  await f.run((_, prompt) => {
    assert.match(prompt, /"kind":"progress"[^}]*The cache is cold/)
    return 'It found the cause.'
  })
  assert.equal(wakeAt(f, 6), 1)
  verdict = { met: true, missing: [] }
  await f.run(async (call, prompt) => {
    assert.match(prompt, /"stillMissing":\["The fix is in place"\]/)
    assert.deepEqual((await call('work.side', { action: 'return', report })).data, { met: true })
    return 'Fixed.'
  })
  assert.equal(f.state(id), 'returned')
  assert.equal(f.side(id).met, 1)
})

test('one reading that sees something missing, no reading at all or a failure never closes a session', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Write the summary')
  const answers = [
    () => ({ met: true, missing: [] }),
    () => ({ met: false, missing: ['The last section'] }),
    () => undefined,
    () => ({ met: true, missing: [] }),
    () => {
      throw Error('No model is connected')
    },
    () => {
      throw Error('No model is connected')
    },
  ]
  f.reads(async () => answers.shift()!())
  const seen: unknown[] = []
  await f.run(async (call) => {
    for (const _ of [1, 2, 3]) {
      const { data } = await call('work.side', { action: 'return', report: { outcome: 'Here it is.' } })
      seen.push(data)
    }
    return 'Here it is.'
  })
  assert.deepEqual(seen, [{ met: false, missing: ['The last section'] }, { met: false }, { met: false }])
  assert.equal(f.state(id), 'sleeping', 'it is checked again later')
  assert.equal(wakeAt(f, 14), 0)
  assert.equal(wakeAt(f, 16), 1)
})

test('what the owner or the main session ended stays ended until a message starts it again, also after a restart', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('The importer is fast')
  await f.run(async (call) => {
    await call('toolkit.list', {})
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 5 }], missing: 'A profile' })
    return 'I will profile it.'
  })
  await f.steer(id, { state: 'bring_back' })
  assert.deepEqual([f.state(id), f.side(id).met], ['returned', 0])
  const last = () =>
    f.p.rows(
      "select json_extract(body,'$.text') text from events where thread=? and kind='outcome' order by rowid desc",
      f.thread,
    )[0].text
  assert.equal(last(), 'Ended before it was done: The importer is fast')
  tickSides(f.p, Date.now() + 60 * minute)
  assert.equal(f.state(id), 'returned')
  f.pack.reopen()
  await f.steer(id, { text: 'Go on, the profiler works now' })
  assert.equal(f.state(id), 'working')
  await f.run(async (call, prompt) => {
    for (const part of [/the profiler works now/, /toolkit\.list/, /A profile/, /I will profile it/])
      assert.match(prompt, part)
    await call('work.side', { action: 'return', report: { outcome: 'It is fast.' } })
    return 'Fast.'
  })
  assert.equal(f.side(id).met, 1)
  assert.equal(last(), 'Done: The importer is fast')

  for (const how of ['stop', 'bring_back'] as const) {
    const other = await f.start('Two, ' + how)
    await f.sleep('A profile')
    f.p.tx(() => ownerEndsSide(f.p, other, how))
    const ended = f.state(other)
    assert.equal(ended, how === 'stop' ? 'stopped' : 'returned')
    const refused = await f.steer(other, { text: 'Go on' })
    assert.match(refused.summary, /owner ended/)
    assert.equal(f.state(other), ended)
    f.p.tx(() => ownerToSide(f.p, f.side(other), 'key-' + how, 'Go on after all', { peopleOwner: true }))
    assert.equal(f.state(other), 'working')
    await f.run(async (call, prompt) => {
      assert.match(prompt, /Go on after all/)
      await call('work.side', { action: 'return', report: { outcome: 'Done.' } })
      return 'Done.'
    })
  }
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

test('operator activity cannot take a return or steer a quest between owner messages', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Read the station log')
  const operator = () => {
    f.p.operatorSend = 'Build desk'
    try {
      f.ask('Private maintenance instructions')
    } finally {
      f.p.operatorSend = undefined
    }
  }
  await f.run(async (call, prompt) => {
    operator()
    const result = await call('work.side', { action: 'return', report: { outcome: 'Station East measured 8 °C.' } })
    assert.equal(result.data.met, true)
    return 'Readings collected.'
  })
  const receipt = () => f.p.one("select state from side_returns where side=? and kind='return'", id).state
  await f.run((_, prompt) => {
    assert.doesNotMatch(prompt, /Returned to you|Station East measured/)
    return 'Maintenance complete.'
  })
  assert.equal(receipt(), 'waiting')
  f.ask('In other news, what is new?')
  await f.run((_, prompt) => {
    assert.match(prompt, /Returned to you/)
    assert.match(prompt, /Station East measured/)
    assert.doesNotMatch(prompt, /inlineEligible/, 'the initiating task has no signed personal message')
    return 'Side quests.'
  })
  assert.equal(receipt(), 'delivered')
  operator()
  await f.run((_, prompt) => {
    assert.doesNotMatch(prompt, /Returned to you|Station East measured/)
    return 'Ready.'
  })
})

test('help for one quest cannot consume the finished answer from a parallel quest', async (t) => {
  const f = sideFixture(t)
  let stations = '',
    invoices = ''
  f.ask('Get the station readings and find the missing invoice in parallel.')
  await f.run(async (call) => {
    stations = (await call('work.side', { action: 'start', goal: 'Get the station readings' })).data.id
    invoices = (await call('work.side', { action: 'start', goal: 'Find the missing invoice' })).data.id
    return 'Both started.'
  })
  await f.run(async (call) => {
    const report = { outcome: 'North measured five degrees.' }
    assert.equal((await call('work.side', { action: 'return', report })).data.met, true)
    return 'I have the readings.'
  })
  await f.run(async (call) => {
    const wait = await call('work.side', { action: 'wait', conditions: [], missing: 'Which invoice folder?' })
    assert.equal(wait.outcome, 'ok', wait.summary)
    return 'I need the invoice folder.'
  })
  assert.equal(f.state(stations), 'returned')
  assert.equal(showSide(f.p, invoices).restart, 'help')
  await f.run((_, prompt) => {
    assert.match(prompt, /Which invoice folder/)
    assert.doesNotMatch(prompt, /North measured five degrees/)
    return 'I will look for the folder.'
  })
  const state = () => f.p.one("select state from side_returns where side=? and kind='return'", stations).state
  assert.equal(state(), 'waiting')
  f.ask('What came back?')
  await f.run((_, prompt) => {
    assert.match(prompt, /North measured five degrees/)
    return 'The station answered.'
  })
  assert.equal(state(), 'delivered')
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

/** An idea started from a finished job in the main chat, with its first answer given. */
async function idea(t: TestContext) {
  const f = sideFixture(t)
  f.ask('Think with me')
  let id = ''
  await f.run((_, __, c) => {
    id = f.p.tx(
      () =>
        startSide(f.p, f.p.one('select * from tasks where root=?', c.root) as never, {
          goal: 'A map of every idea',
          kind: 'idea',
        }).side.id,
    )
    return 'Started.'
  })
  await f.run(() => 'Here is a first thought.')
  let clock = Date.now()
  const quiet = () => {
    for (let hour = 1; hour <= 60; hour++) tickSides(f.p, (clock += 60 * minute))
    assert.equal(f.p.claim(), undefined)
    for (const table of ['side_waits', 'side_returns', 'cards'])
      assert.deepEqual(f.p.rows(`select * from ${table}`), [], table)
  }
  const tick = () => tickSides(f.p, (clock += 60 * minute))
  return { f, id, quiet, tick }
}

test('an idea answers and rests: nothing wakes it, and it asks nobody', async (t) => {
  const { f, id, quiet } = await idea(t)
  assert.deepEqual([f.state(id), f.side(id).met], ['resting', null])
  quiet()
  // What ends a work session leaves an idea alone.
  f.p.cancel(f.task(f.side(id).origin).root)
  quiet()
  assert.equal(f.state(id), 'resting')
  assert.equal(ownerEndsSide(f.p, id, 'bring_back').state, 'resting')
  assert.equal(f.side(id).stopped_by, null)
})

test('a message wakes an idea in the same chat, also from its main session and after a restart', async (t) => {
  const { f, id, quiet } = await idea(t)
  const { thread, root } = f.side(id)
  f.p.cancel(f.task(f.side(id).origin).root)
  f.pack.reopen()
  f.p.tx(() => ownerToSide(f.p, f.side(id), 'key-1', 'And the cheap version?', { peopleOwner: true }))
  assert.equal(f.state(id), 'working')
  await f.run(async (call, prompt) => {
    assert.match(prompt, /And the cheap version\?/)
    assert.match(prompt, /idea session/)
    assert.ok(!f.offered().includes('work.side') && !f.offered().includes('team.ask_owner'))
    for (const [tool, input] of [
      ['work.side', { action: 'wait', conditions: [], missing: 'Time' }],
      ['team.ask_owner', { question: 'Which one do you like?' }],
    ] as const)
      assert.notEqual((await call(tool, input)).outcome, 'ok', tool)
    // It arrives while the idea is answering, so it gets one more step.
    f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'Compare both' }))
    return 'Cheap: a list.'
  })
  assert.equal(f.state(id), 'working')
  await f.run((_, prompt) => {
    assert.match(prompt, /Compare both/)
    return 'The map wins.'
  })
  assert.equal(f.state(id), 'resting')
  quiet()
  f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'Once more' }))
  assert.equal(f.state(id), 'working')
  assert.deepEqual([f.side(id).thread, f.side(id).root], [thread, root])
})

test('an idea whose step fails rests with its error, and the next message tries again', async (t) => {
  const { f, id, quiet } = await idea(t)
  for (const state of ['blocked', 'failed', 'interrupted']) {
    f.p.tx(() => ownerToSide(f.p, f.side(id), 'key-' + state, 'Try ' + state, { peopleOwner: true }))
    const job = f.p.claim()!
    f.p.event(job.thread, job.id, 'system', 'error', { text: 'The model stopped.' })
    f.p.finish(job, state as 'blocked')
    quiet()
    assert.equal(f.state(id), 'resting', state)
    assert.match(
      JSON.stringify(f.p.rows("select body from events where thread=? and kind='error'", job.thread)),
      /model stopped/,
    )
    f.p.tx(() => ownerToSide(f.p, f.side(id), 'again-' + state, 'Again', { peopleOwner: true }))
    assert.equal(f.state(id), 'working', state)
    await f.run(() => 'Now it works.')
    assert.equal(f.state(id), 'resting')
  }
})

test('only the owner wakes an idea the owner stopped, and ideas take no place among open work sessions', async (t) => {
  const { f, id } = await idea(t)
  for (const when of ['resting', 'working']) {
    assert.equal(f.state(id), when)
    f.p.tx(() => ownerEndsSide(f.p, id, 'stop'))
    tickSides(f.p, Date.now() + 60 * minute)
    assert.deepEqual([f.state(id), f.side(id).met], ['stopped', null])
    assert.throws(() => f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'Go on' })), /owner stopped/)
    f.p.tx(() => ownerToSide(f.p, f.side(id), 'key-' + when, 'Go on', { peopleOwner: true }))
    assert.equal(f.state(id), 'working')
  }
  const origin = f.task(f.side(id).origin)
  for (let i = 0; i < limits.openSideSessions; i++) f.p.tx(() => startSide(f.p, origin as never, { goal: 'Work ' + i }))
  assert.throws(() => f.p.tx(() => startSide(f.p, origin as never, { goal: 'One more' })), /open side sessions/)
  f.p.tx(() => startSide(f.p, origin as never, { goal: 'Another idea', kind: 'idea' }))
})

// Each way an answer can be cut off, through the real engine or a real restart. The model made one call before it.
const cuts = {
  provider: () => {
    throw new ProviderStopped('The model stopped.')
  },
  'usage limit': () => {
    throw new NativeSubscriptionQuotaError('codex-account')
  },
  update: (engine: Engine) => {
    engine.pauseForUpdate()
    throw Error('Stopped for the update')
  },
  restart: undefined,
}

async function cutIdea(t: TestContext) {
  const made = await idea(t)
  const { f, id } = made
  const calls = () =>
    f.p.one("select count(*) n from kit_activity where root=? and tool='toolkit.list'", f.side(id).root).n
  return {
    ...made,
    calls,
    say: (key: string, text: string) => f.p.tx(() => ownerToSide(f.p, f.side(id), key, text, { peopleOwner: true })),
    async cut(how: keyof typeof cuts) {
      const job = f.p.claim()!
      assert.ok(job, how)
      const stop = cuts[how]
      const call = async () => {
        const run = f.p.rows('select id from segments where task=? order by rowid desc limit 1', job.id)[0].id
        const done = await invoke(f.p, agentPrincipal(f.p, job, run, []), 'toolkit.list', {})
        assert.equal(done.outcome, 'ok', done.summary)
      }
      if (!stop) {
        f.p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", randomUUID(), job.thread, job.id)
        await call()
        f.pack.reopen()
        return
      }
      const turn = async (input: any) => {
        input.reserve?.()
        input.opened?.(randomUUID(), randomUUID())
        await call()
        return stop(engine)
      }
      const engine: Engine = new Engine(
        new Set([f.p]),
        async () => ({ type: 'application/json', content: '{}' }),
        turn as never,
        { available: () => false, turn: turn as never, plainTurn: turn as never },
      )
      const abort = new AbortController()
      engine.active.set(job, { p: f.p, t: job, abort })
      await engine.run(f.p, job, abort)
      engine.active.delete(job)
    },
    /** What the server does by itself after a start and for the next 30 hours. */
    recover() {
      resumeAfterRestart(f.p)
      for (let hour = 1; hour <= 30; hour++) resumeStopped(f.p, Date.now() + hour * 60 * minute)
    },
  }
}

for (const how of Object.keys(cuts) as (keyof typeof cuts)[]) {
  test(`${how}: an idea that was cut off finishes its answer once, and says nothing after a Stop`, async (t) => {
    const { f, id, quiet, calls, say, cut, recover } = await cutIdea(t)
    say('first', 'Compare the two importers')
    await cut(how)
    tickSides(f.p)
    assert.equal(f.state(id), 'working', 'it is not shown as resting before its answer came')
    recover()
    let answers = 0
    await f.run((_, prompt) => {
      answers++
      assert.match(prompt, /Compare the two importers/)
      assert.match(prompt, /toolkit\.list/, 'it knows which call was already made')
      return 'The second one is faster.'
    })
    recover()
    quiet()
    assert.deepEqual([answers, calls(), f.state(id)], [1, 1, 'resting'])

    say('second', 'And the third?')
    await cut(how)
    f.p.tx(() => ownerEndsSide(f.p, id, 'stop'))
    recover()
    quiet()
    assert.equal(f.state(id), 'stopped')
  })
}

test('an idea is retried by itself once for each message, then rests with the error until a message or Retry', async (t) => {
  const { f, id, quiet, tick, say, cut, recover } = await cutIdea(t)
  for (const round of ['one', 'two', 'three', 'four', 'five']) {
    say(round, 'Think about ' + round)
    await cut('provider')
    recover()
    await cut('provider')
    recover()
    quiet()
    assert.equal(f.state(id), 'resting', round)
  }
  const { root, thread } = f.side(id)
  const job = f.p.one('select id,state from tasks where root=?', root)
  assert.ok(['blocked', 'interrupted'].includes(job.state))
  assert.ok(f.p.rows("select 1 from events where thread=? and kind='error'", thread).length)
  assert.equal(showSide(f.p, id).retry, f.task(job.id).epoch, 'Retry is offered')
  f.p.retry(job.id, true)
  tick()
  assert.deepEqual([showSide(f.p, id).retry, f.state(id)], [undefined, 'working'])
  await f.run(() => 'Here it is.')
  recover()
  quiet()
  assert.equal(f.state(id), 'resting')
})

test('an idea cut off in the middle of a change is not continued by itself', async (t) => {
  const { f, id, quiet, say, recover } = await cutIdea(t)
  say('change', 'Post the summary')
  const job = f.p.claim()!
  const run = randomUUID()
  f.p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, job.thread, job.id)
  f.p.run(
    "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,'slack.write','core',1,?,'running')",
    randomUUID(),
    job.owner,
    job.thread,
    run,
    job.root,
    Date.now(),
  )
  f.pack.reopen()
  recover()
  quiet()
  assert.equal(f.state(id), 'resting')
})

test('the sweep for merged pull requests leaves a resting idea alone', async (t) => {
  const { f, id, quiet, say, cut, recover } = await cutIdea(t)
  say('pull', 'What does https://github.com/acme/app/pull/1 change?')
  await cut('provider')
  recover()
  await cut('provider')
  quiet()
  f.p.run("update roots set objective='Look at https://github.com/acme/app/pull/1' where id=?", f.side(id).root)
  f.p.run('update events set at=at-3600000')
  const sweep = async () =>
    (
      await sweepDeck(
        f.p,
        (task) => f.p.retry(task),
        async (_, urls) => Object.fromEntries(urls.map((url) => [url, { state: 'Merged' }])),
      )
    ).rechecked
  assert.equal(await sweep(), 0)
  assert.equal(f.state(id), 'resting')
  f.p.run("update side_sessions set kind='work' where id=?", id)
  assert.equal(await sweep(), 1, 'the same job of another kind is continued')
})

test('Stop right after Retry holds: no answer comes', async (t) => {
  const { f, id, quiet, say, cut, recover } = await cutIdea(t)
  say('ask', 'Compare them')
  await cut('provider')
  recover()
  await cut('provider')
  quiet()
  f.p.retry(f.p.one('select id from tasks where root=?', f.side(id).root).id, true)
  f.p.tx(() => ownerEndsSide(f.p, id, 'stop'))
  recover()
  quiet()
  assert.equal(f.state(id), 'stopped')
})

test('an idea is called an idea in its own prompt, its errors and its news, and its main chat is told nothing', async (t) => {
  const { f, id } = await idea(t)
  const side = () => f.side(id)
  assert.match(
    f.p.one('select body from events where thread=? and body like \'%"side":%\'', f.thread).body,
    /Started an idea/,
  )
  f.p.tx(() => ownerToSide(f.p, side(), 'ask', 'And now?', { peopleOwner: true }))
  await f.run((_, prompt) => {
    assert.match(prompt, /This is your idea session/)
    assert.match(prompt, /New for this idea session/)
    assert.doesNotMatch(prompt, /side session/i)
    return 'This.'
  })
  f.ask('Anything else?')
  await f.run((_, prompt) => {
    assert.doesNotMatch(prompt, /A map of every idea|Side sessions of this chat/)
    return 'No.'
  })
  f.p.tx(() => ownerEndsSide(f.p, id, 'stop'))
  assert.throws(() => f.p.tx(() => steerSide(f.p, side(), side().member, { text: 'Go on' })), /owner stopped this idea/)
})
