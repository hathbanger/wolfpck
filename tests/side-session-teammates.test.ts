import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { runRoutineNow } from '../runtime/routine-day.ts'
import { useSharingReader } from '../runtime/authority/sharing.ts'
import { connectedAllowed } from '../runtime/extensions/connected.ts'
import { ownerStartsSide, showSide } from '../runtime/side-owner.ts'
import { stopSide } from '../runtime/side-sessions.ts'
import { endSide, ownerToSide, tickSides, wakeSides } from '../runtime/side-work.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { ownerExecution } from '../runtime/toolkit/owner-execution.ts'
import { sessionAllows } from '../runtime/toolkit/session-policy.ts'
import { leadNote } from '../runtime/turn/request-prompt.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'
import { sideFixture, type Call, type Step } from './fixtures/side-session.ts'

const goal = 'Pull request 42 is reviewed and ready'
const asked = 'Get the importer change over the line'
const wait = { action: 'wait', conditions: [{ on: 'time', minutes: 600 }], missing: 'The review' }

function team(t: TestContext) {
  const f = sideFixture(t, ['Proof', 'Ridge'])
  const reads = ownerLimit(f.p)
  const open = async (words = asked) => {
    f.ask(words)
    let id = ''
    await f.run(async (call) => {
      const started = await call('work.side', { action: 'start', goal })
      assert.equal(started.outcome, 'ok', started.summary)
      id = started.data.id
      return 'Started.'
    })
    return id
  }
  const consult = (call: Call, input: Row) => call('team.consult', { member: 'Proof', focus: 'review', ...input })
  const sleep = async (call: Call) => assert.equal((await call('work.side', wait)).outcome, 'ok')
  /** The teammate's own turn, and its answer on the way back. */
  const answer = async (text: string, inside?: (...step: Parameters<Step>) => unknown) => {
    f.deliver()
    const job = await f.run(async (...step) => {
      await inside?.(...step)
      return text
    })
    f.deliver()
    return job
  }
  return { ...f, p: f.p, reads, open, consult, sleep, answer }
}

test('a side session assigns a teammate, sleeps, and wakes with the answer in its own job', async (t) => {
  const f = team(t)
  const id = await f.open()
  const job = await f.run(async (call) => {
    const sent = await f.consult(call, { mode: 'assign', note: 'Read pull request 42 for late writes', lookOnly: true })
    assert.equal(sent.outcome, 'ok', sent.summary)
    await f.sleep(call)
    return 'Proof has it.'
  })
  assert.ok(
    f.offered().some((name) => /consult/.test(name)),
    f.offered().join(),
  )
  assert.equal(f.state(id), 'sleeping')
  const teammate = await f.answer('Two writes can arrive late.')
  assert.equal(teammate.parent, job.id)
  assert.equal(wakeSides(f.p), 1)
  assert.equal(wakeSides(f.p), 0)
  const next = await f.run(async (call, prompt) => {
    assert.match(prompt, /Two writes can arrive late/)
    assert.match(prompt, /"new":true/)
    await f.sleep(call)
    return 'Read it.'
  })
  assert.equal(next.id, job.id, 'a session stays one job')
  assert.equal(f.state(id), 'sleeping')
  assert.equal(wakeSides(f.p), 0, 'an answer it read does not wake it again')
  assert.equal(f.p.claim(), undefined)
})

test('several teammates can be at work, also while it waits for the answer to a question', async (t) => {
  const f = team(t)
  const id = await f.open()
  const send = async (call: Call, input: Row) => {
    const sent = await f.consult(call, input)
    assert.equal(sent.outcome, 'ok', sent.summary)
    return sent.data.child as string
  }
  let slow = ''
  const job = await f.run(async (call) => {
    slow = await send(call, { mode: 'assign', note: 'Check late writes' })
    await send(call, { member: 'Ridge', mode: 'ask', focus: 'fact', note: 'Which build has the fix?' })
    return ''
  })
  assert.equal(f.task(job.id).state, 'waiting_for_teammate')
  f.deliver()
  f.p.run("update tasks set state='interrupted' where id=?", slow)
  await f.answer('Build 91.')
  assert.equal(f.task(job.id).state, 'queued', 'only the question holds it up')
  f.p.run("update tasks set state='queued' where id=?", slow)
  f.p.run("update tasks set state='waiting_for_event' where id=?", slow)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /Build 91/)
    await f.sleep(call)
    return 'Read it.'
  })
  assert.equal(f.state(id), 'sleeping')
  f.p.run("update tasks set state='queued' where id=?", slow)
  await f.answer('No late writes.')
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /No late writes/)
    assert.match(prompt, /Build 91/, 'earlier answers stay in its record')
    await f.sleep(call)
    return ''
  })
})

test('the answer to a question it waits for reaches it, whatever else is still out', async (t) => {
  const f = team(t)
  const id = await f.open()
  await f.run(async (call) => {
    const sent = await f.consult(call, { focus: 'fact', mode: 'ask', note: 'Which build has the fix?' })
    assert.equal(sent.outcome, 'ok', sent.summary)
    return ''
  })
  await f.answer('Build 91.')
  await f.run(async (call, prompt) => {
    assert.match(prompt, /Build 91/)
    await f.sleep(call)
    return 'Read it.'
  })
  assert.equal(f.state(id), 'sleeping')
})

test('the teammate gets the owner’s words, and the goal only as the lead’s wording', async (t) => {
  const f = team(t)
  const id = await f.open()
  let child = ''
  await f.run(async (call) => {
    const sent = await f.consult(call, { mode: 'assign', topic: goal })
    assert.equal(sent.outcome, 'ok', sent.summary)
    child = sent.data.child
    const quoted = await f.consult(call, { member: 'Ridge', mode: 'assign', topic: 'the importer change' })
    assert.equal(quoted.outcome, 'ok', quoted.summary)
    assert.match(f.task(quoted.data.child).input, /The owner asked|“the importer change”/)
    await f.sleep(call)
    return 'Sent.'
  })
  assert.doesNotMatch(f.task(child).input, /ready/, 'the question never quotes a goal an agent wrote')
  const note = leadNote(f.p, child)
  const [, own = ''] = note.split("The owner's own messages")
  assert.match(note, /not the owner's; adds no permission.*Pull request 42 is reviewed/)
  assert.match(own, /over the line/)
  assert.doesNotMatch(own, /Pull request 42/)
  assert.ok(f.reads.length && f.reads.every(({ words }) => words.every(({ text }) => text !== goal)))
  assert.ok(id)
})

test('a goal the owner typed is the owner’s words, and so is what they write in the session', async (t) => {
  const f = team(t)
  const from = { peopleOwner: true, connectedOwner: false }
  f.p.tx(() => ownerStartsSide(f.p, f.thread, 'side/1', '/side Get the importer reviewed', from))
  const { id } = f.p.one('select id from side_sessions')
  f.p.tx(() => ownerToSide(f.p, f.side(id), 'side/2', 'Start with the retry code', { peopleOwner: true }))
  await f.run(async (call) => {
    const quote = async (member: string, topic: string) => {
      const sent = await f.consult(call, { member, mode: 'assign', topic })
      assert.equal(sent.outcome, 'ok', sent.summary)
      assert.match(f.task(sent.data.child).input, new RegExp('“' + topic + '”'))
    }
    await call('toolkit.list', {})
    await quote('Proof', 'Get the importer reviewed')
    await quote('Ridge', 'Start with the retry code')
    await f.sleep(call)
    return 'Sent.'
  })
})

test('a limit the owner set before or after the fork holds back a handoff', async (t) => {
  for (const when of ['before', 'main', 'side'] as const) {
    const f = team(t)
    const limit = 'Keep this between us'
    const id = await f.open(when === 'before' ? asked + '. ' + limit : asked)
    ownerLimit(f.p, limit)
    if (when === 'main') f.p.event(f.thread, null, 'owner', 'text', { text: limit })
    await f.run(async (call) => {
      if (when === 'side') f.p.tx(() => ownerToSide(f.p, f.side(id), crypto.randomUUID(), limit, { peopleOwner: true }))
      // A new message holds the first change back until it was read.
      if (when === 'side')
        assert.equal((await f.consult(call, { mode: 'assign', note: 'Look at it' })).outcome, 'stale')
      const sent = await f.consult(call, { mode: 'assign', note: 'Look at it' })
      assert.equal(sent.outcome, 'denied', when)
      assert.match(sent.summary, /Keep this between us/)
      await f.sleep(call)
      return 'Kept it here.'
    })
    assert.equal(f.p.rows('select 1 from consultations').length, 0)
  }
})

test('a routine saved and run by hand meanwhile does not hold back a handoff', async (t) => {
  const f = team(t)
  await f.open()
  const limit = 'Keep this between us'
  ownerLimit(f.p, limit)
  const member = f.p.one('select owner from threads where id=?', f.thread).owner
  await f.run(async (call) => {
    const firstAt = Date.now() + 86_400_000
    const saved = createOwnerRoutine(f.p, { member, instruction: 'Report. ' + limit, everyMinutes: 1440, firstAt })
    const run = runRoutineNow(f.p, String(saved.id)).task
    const sent = await f.consult(call, { mode: 'assign', note: 'Look at it' })
    assert.equal(sent.outcome, 'ok', sent.summary)
    f.p.cancel(f.task(run).root)
    await f.sleep(call)
    return 'Proof has it.'
  })
})

test('a routine run by hand gives a teammate what the owner saved, while that still stands', async (t) => {
  for (const change of ['none', 'agent wrote it', 'hidden', 'cancelled', 'stopped'] as const) {
    const f = team(t)
    const member = f.p.one('select owner from threads where id=?', f.thread).owner
    const input = { member, instruction: asked, everyMinutes: 1440, firstAt: Date.now() + 86_400_000 }
    const saved = createOwnerRoutine(f.p, input, Date.now(), false, change !== 'agent wrote it')
    const request = f.p.one('select request_task id from chat_routines where id=?', saved.id).id
    const { task } = runRoutineNow(f.p, String(saved.id))
    let child = ''
    await f.run(async (call) => {
      const sent = await f.consult(call, { mode: 'assign', note: 'Look at it' })
      assert.equal(sent.outcome, 'ok', sent.summary)
      child = sent.data.child
      return 'Proof has it.'
    })
    if (change === 'hidden') f.p.run('insert into hidden_messages(event) select id from events where task=?', request)
    if (change === 'cancelled')
      f.p.run('update roots set cancelled=1 where id=(select root from tasks where id=?)', request)
    if (change === 'stopped') f.p.run('update chat_routines set stopped=1 where id=?', saved.id)
    const given = change === 'none'
    const principal = agentPrincipal(f.p, f.task(child), crypto.randomUUID())
    assert.equal(!!ownerExecution(f.p, f.task(task), false), given, change)
    assert.equal(!!ownerExecution(f.p, f.task(child), false), given, change)
    assert.equal(connectedAllowed(principal, true), given, change)
    assert.ok(!principal.ownerPeople, 'it is not a message the owner typed')
    assert.equal(sessionAllows(principal, 'computer.terminal'), false, 'a scheduled run hands on no terminal either')
    const steward = { ...agentPrincipal(f.p, f.task(task), crypto.randomUUID()), steward: true }
    assert.equal(sessionAllows(steward, 'computer.terminal'), false)
    assert.equal(sessionAllows(steward, 'github.create_issue'), false)
    if (given) {
      const typed = { runByHand: false }
      assert.equal(sessionAllows({ ...principal, ...typed }, 'computer.terminal'), true, 'only the mark holds it back')
      assert.equal(sessionAllows({ ...steward, ...typed }, 'computer.terminal'), true)
    }
  }
})

test('a side session started from a run by hand keeps to the rights of that run', async (t) => {
  const f = team(t)
  const member = f.p.one('select owner from threads where id=?', f.thread).owner
  const input = { member, instruction: asked, everyMinutes: 1440, firstAt: Date.now() + 86_400_000 }
  runRoutineNow(f.p, String(createOwnerRoutine(f.p, input, Date.now(), false, true).id))
  await f.run(async (call) => {
    const started = await call('work.side', { action: 'start', goal })
    assert.equal(started.outcome, 'ok', started.summary)
    return 'Started.'
  })
  await f.run(async (call) => {
    const { child } = (await f.consult(call, { mode: 'assign', note: 'Look at it' })).data
    const principal = agentPrincipal(f.p, f.task(child), crypto.randomUUID())
    assert.equal(connectedAllowed(principal, true), true)
    assert.equal(sessionAllows(principal, 'computer.terminal'), false)
    await f.sleep(call)
    return 'Proof has it.'
  })
})

test('a job the owner did not open gives its side session no words to hand on', async (t) => {
  const f = team(t)
  const id = await f.open()
  const { origin } = f.side(id)
  f.p.run("update events set author='system' where task=? and author='owner'", origin)
  await f.run(async (call) => {
    const sent = await f.consult(call, { mode: 'assign', note: 'Look at it' })
    assert.equal(sent.outcome, 'denied')
    await f.sleep(call)
    return ''
  })
})

test('a stopped session hands nothing on, and what it handed out ends with it', async (t) => {
  const f = team(t)
  const id = await f.open()
  let child = ''
  const job = await f.run(async (call) => {
    child = (await f.consult(call, { mode: 'assign', note: 'Look at it' })).data.child
    await f.sleep(call)
    return ''
  })
  const limits = ownerExecution(f.p, f.task(child), false)
  f.p.tx(() => endSide(f.p, f.side(id)))
  assert.equal(f.task(child).state, 'cancelled')
  assert.equal(ownerExecution(f.p, f.task(child), false), undefined)
  assert.equal(limits, undefined, 'an unsigned owner message gives no execution rights')
  assert.equal(f.task(job.id).state, 'cancelled')
})

test('a teammate it assigned works under the request that started the session', async (t) => {
  const f = team(t)
  f.p.message(f.thread, asked, false, undefined, false, undefined, undefined, undefined, {
    connectedOwner: true,
    peopleOwner: true,
  })
  let id = ''
  await f.run(async (call) => {
    id = (await call('work.side', { action: 'start', goal })).data.id
    return ''
  })
  await f.run(async (call) => {
    await f.consult(call, { mode: 'assign', focus: 'implement', note: 'Fix the late write' })
    await f.sleep(call)
    return ''
  })
  await f.answer('Fixed.', async (_, __, c) => {
    const task = f.p.one('select t.* from segments s join tasks t on t.id=s.task where s.id=?', c.run)
    const execution = ownerExecution(f.p, task, false)
    assert.ok(execution)
    assert.equal(execution.instructions[0], asked)
    assert.ok(agentPrincipal(f.p, task, c.run).workHandoff)
    f.p.event(f.thread, null, 'owner', 'text', { text: 'Change nothing yet' })
    assert.ok(ownerExecution(f.p, task, false)!.answers.includes('Change nothing yet'))
  })
  assert.equal(wakeSides(f.p), 1)
  f.p.tx(() => stopSide(f.p, f.side(id), 'Stopped.'))
  const child = f.p.one('select t.* from tasks t join consultations c on c.child=t.id')
  assert.equal(ownerExecution(f.p, child, false), undefined, 'a stopped session passes nothing on')
})

const refused = { member: 'Proof', focus: 'review', mode: 'assign', note: 'Review it' }
const deny = (f: ReturnType<typeof team>) =>
  f.p.run("insert into kit_denials(member,resource) select id,'team.consult' from agents where name='Proof'")

test('a refused assignment does not stop a session that saved what it waits for', async (t) => {
  const f = team(t)
  const id = await f.open()
  deny(f)
  // Its one automatic second try is already spent.
  await f.run(async (call) => {
    assert.equal((await call('team.consult', refused)).outcome, 'denied')
    return 'Proof cannot take it.'
  })
  await f.run(async (call) => {
    assert.equal((await call('team.consult', refused)).outcome, 'denied')
    await f.sleep(call)
    return 'I will wait for the review instead.'
  })
  assert.equal(f.state(id), 'sleeping')
  assert.equal(wakeSides(f.p, Date.now() + 11 * 3600_000), 1)
  await f.run(async (call) => {
    await f.sleep(call)
    return 'Nothing new.'
  })
  assert.equal(f.state(id), 'sleeping', 'an old refusal does not count again')
})

test('a session an earlier version blocked over a refusal sleeps on its saved wait after an update', async (t) => {
  const f = team(t)
  const id = await f.open()
  const job = await f.run(async (call) => {
    await f.sleep(call)
    return ''
  })
  const { epoch } = f.task(job.id)
  f.p.run('delete from task_event_waits where task=?', job.id)
  f.p.run('update side_waits set slept=null where side=?', id)
  f.p.run("update tasks set state='blocked' where id=?", job.id)
  f.p.run("insert into run_stops values(?,?,?,'unassigned',null,0,?,0,null)", job.id, epoch, job.root, Date.now())
  assert.equal(f.state(id), 'stuck')
  f.pack.reopen()
  tickSides(f.pack.p)
  assert.equal(f.state(id), 'sleeping')
  assert.equal(wakeSides(f.pack.p, Date.now() + 11 * 3600_000), 1)
})

test('a session that stopped over a refusal shows the owner why, and the exact reason beside it', async (t) => {
  const f = team(t)
  const id = await f.open()
  deny(f)
  for (const _ of [1, 2])
    await f
      .run(async (call) => {
        assert.equal((await call('team.consult', refused)).outcome, 'denied')
        return ''
      })
      .catch((error) => assert.match(String(error.message), /could not hand this work/))
  assert.equal(f.state(id), 'stuck')
  const stop = showSide(f.p, id).entries.find(({ type }) => type === 'error')!
  assert.match(stop.text, /could not hand this work to a teammate/)
  assert.doesNotMatch(stop.text, /team\.consult/)
  assert.ok(stop.detail)
})

test('a direct message wakes the same side quest without losing a late answer or repeating the ask', async (t) => {
  const f = team(t)
  const id = await f.open()
  const lead = await f.run(async (call) => {
    const ask = await f.consult(call, { mode: 'ask', focus: 'fact', note: 'Which build has the fix?' })
    assert.equal(ask.outcome, 'ok', ask.summary)
    return ''
  })
  f.deliver()
  const child = f.p.one('select child from consultations where continuation=?', lead.id).child
  assert.equal(f.task(lead.id).state, 'waiting_for_teammate')
  assert.equal(wakeSides(f.p), 0)
  const status = showSide(f.p, id)
  assert.equal(status.state, 'waiting')
  assert.equal(status.waitingOn?.[0].name, 'Proof')
  assert.equal(status.waitingOn?.[0].state, 'queued')
  assert.ok(status.waitingOn?.[0].at)
  f.p.run('insert into task_pauses values(?)', child)
  const send = () =>
    f.p.tx(() => ownerToSide(f.p, f.side(id), 'new-word', 'Handle the docs first', { peopleOwner: true }))
  send()
  send()
  tickSides(f.p)
  assert.equal(f.task(lead.id).state, 'queued')
  assert.equal(f.task(child).state, 'queued')
  const resumed = await f.run(async (call, prompt) => {
    assert.match(prompt, /Handle the docs first/)
    await f.sleep(call)
    return 'Working on the docs.'
  })
  assert.equal(resumed.id, lead.id)
  assert.equal(wakeSides(f.p), 0)
  f.p.run('delete from task_pauses where task=?', child)
  assert.equal((await f.answer('Build 17.')).id, child)
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /Build 17/)
    await f.sleep(call)
    return 'Got the build.'
  })
  assert.equal(wakeSides(f.p), 0)
  assert.equal(f.p.one('select count(*) n from consultations where continuation=?', lead.id).n, 1)
})

test('a saved message waits out a pause and a second message can retry an interrupted wake', async (t) => {
  const f = team(t)
  const id = await f.open()
  const lead = await f.run(async (call) => {
    assert.equal((await f.consult(call, { mode: 'ask', focus: 'fact', note: 'Which build?' })).outcome, 'ok')
    return ''
  })
  f.deliver()
  const send = (key: string) => f.p.tx(() => ownerToSide(f.p, f.side(id), key, key, { peopleOwner: true }))
  f.p.run('insert into task_pauses values(?)', lead.id)
  send('first')
  assert.equal(wakeSides(f.p), 0)
  assert.equal(f.task(lead.id).state, 'waiting_for_teammate')
  f.p.run('delete from task_pauses where task=?', lead.id)
  assert.equal(wakeSides(f.p), 1)
  f.p.run("update tasks set state='interrupted' where id=?", lead.id)
  send('second')
  assert.equal(f.task(lead.id).state, 'queued')
  assert.equal(wakeSides(f.p), 0)
  assert.equal(
    f.p.one(
      'select count(*) n from consultations where continuation=? and answer is null and unavailable is null',
      lead.id,
    ).n,
    1,
  )
  stopSide(f.p, f.side(id), 'Done')
  assert.equal(wakeSides(f.p), 0)
})

test('an answer and an owner update arriving together queue one step with both', async (t) => {
  const f = team(t)
  const id = await f.open()
  const lead = await f.run(async (call) => {
    assert.equal((await f.consult(call, { mode: 'ask', focus: 'fact', note: 'Which build?' })).outcome, 'ok')
    return ''
  })
  f.deliver()
  await f.run(async () => 'The build is 1319.')
  f.p.tx(() => ownerToSide(f.p, f.side(id), 'query', 'Check the version too', { peopleOwner: true }))
  f.deliver()
  assert.equal(wakeSides(f.p), 0)
  const resumed = await f.run(async (call, prompt) => {
    assert.match(prompt, /The build is 1319/)
    assert.match(prompt, /Check the version too/)
    await f.sleep(call)
    return 'Got both.'
  })
  assert.equal(resumed.id, lead.id)
  assert.equal(wakeSides(f.p), 0)
  assert.equal(f.p.claim(), undefined)
})
