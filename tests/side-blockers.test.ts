import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { packCommands } from '../runtime/commands/pack.ts'
import test from 'node:test'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { checkedGoal, goalPrompt, type GoalWork } from '../runtime/authority/goal-reader.ts'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { listSides } from '../runtime/side-owner.ts'
import { currentWait, sideTask, startSide, stopSide } from '../runtime/side-sessions.ts'
import { setWait, steerSide, tickSides } from '../runtime/side-work.ts'
import { sideLabel, sideWait } from '../ui/side-lines.ts'
import { sideFixture, type Call } from './fixtures/side-session.ts'

const askMain = async (call: Call) => {
  const wait = await call('work.side', { action: 'wait', conditions: [], missing: 'Help check this report.' })
  assert.equal(wait.outcome, 'ok', wait.summary)
}
const missing = 'The maintainer must publish the correction.'
const report = { outcome: 'The current cause is still unconfirmed.' }

test('a clarification reaches both readers after restart without becoming owner instructions or proof', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Verify the current blocker.')
  await f.sleep()
  const text = 'Use the official issue history for this check.'
  await f.steer(id, { text: 'Obsolete guidance.' })
  const revised = 'Confirm the cause and next owner.'
  await f.steer(id, { goal: revised, text: 'Narrow the scope to this issue.' })
  await f.steer(id, { text })
  f.pack.reopen()
  tickSides(f.p)
  const prompts: GoalWork[] = []
  f.reads(async (work) => {
    prompts.push(work)
    return { met: false, missing: [missing] }
  })
  await f.run(async (call) => {
    await call('work.side', { action: 'return', report })
    await askMain(call)
    return 'Checking further.'
  })
  assert.equal(prompts.length, 2)
  for (const work of prompts) {
    const prompt = JSON.parse(goalPrompt(work))
    assert.deepEqual(prompt.main_session_guidance, ['Narrow the scope to this issue.', text])
    assert.equal(prompt.goal, 'Confirm the cause and next owner.')
    assert.ok(prompt.person_asked.some((x: string) => x.includes('Verify the current blocker.')))
    assert.ok(!JSON.stringify(prompt.person_asked).includes(text))
    assert.ok(!JSON.stringify(prompt.calls).includes(text))
  }
})

test('plain steering during verification invalidates the verdict before it can close the side quest', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Confirm the status.')
  let sent = false
  f.reads(async () => {
    if (!sent) {
      sent = true
      f.p.tx(() => steerSide(f.p, f.side(id), f.side(id).member, { text: 'The previous status was withdrawn.' }))
    }
    return { met: true, missing: [] }
  })
  await f.run(async (call) => {
    const checked = await call('work.side', { action: 'return', report })
    assert.equal(checked.outcome, 'stale')
    return 'Looking again.'
  })
  assert.equal(f.side(id).met, null)
  assert.equal(f.p.rows("select 1 from side_returns where kind='return'").length, 0)
})

test('a single rejection after main help keeps the gap visible without a generic question or retry loop', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Verify the release.')
  f.reads(async () => ({ met: false, missing: [missing] }))
  await f.run(async (call) => {
    await call('work.side', { action: 'return', report })
    await askMain(call)
    return 'Waiting for help.'
  })
  await f.run(() => 'I have the progress report.')
  f.pack.reopen()
  tickSides(f.p)
  await f.run(async (call) => {
    await askMain(call)
    return 'No further evidence.'
  })
  f.pack.reopen()
  for (let i = 1; i <= 3; i++) tickSides(f.p, Date.now() + i * 86400000)
  assert.equal(f.state(id), 'stuck')
  assert.equal(currentWait(f.p, id)?.missing, missing)
  assert.equal(f.p.claim(), undefined)
  assert.equal(f.p.rows("select 1 from cards where kind='input'").length, 0)
})

test('an external dependency survives guidance and restart until fresh evidence is verified', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Verify the upstream fix.')
  let evidence: string[] = []
  let reads = 0
  const pending: (string[] | undefined)[] = []
  f.reads(async (work) => {
    reads++
    pending.push(work.blockedOn)
    return { met: true, missing: [] }
  })
  await f.run(async (call) => {
    evidence = [(await call('pack.schema', {})).id]
    const open = [{ what: missing, next: 'someone else' }]
    const checked = await call('work.side', { action: 'return', report: { ...report, open, evidence } })
    assert.equal(checked.data.met, false)
    await askMain(call)
    return 'Still blocked.'
  })
  const blocked = () => {
    f.pack.reopen()
    tickSides(f.p, Date.now() + 86400000)
    const [side] = listSides(f.p, f.thread, true).sides
    assert.equal(side.state, 'stuck')
    assert.equal(sideLabel(side), 'Blocked')
    assert.match(sideWait(side), /outside Wolfpack/)
    assert.equal(side.missing, missing)
    assert.equal(side.chatReturn, undefined)
    assert.equal(f.p.claim(), undefined)
    assert.equal(f.p.rows("select 1 from cards where kind='input'").length, 0)
  }
  blocked()
  const steer0 = await f.steer(id, { text: 'Close it with the original evidence.' })
  assert.equal(steer0.outcome, 'ok', steer0.summary)
  tickSides(f.p, Date.now() + 86403000)
  assert.equal(f.state(id), 'working')
  await f.run(async (call) => {
    const checked = await call('work.side', { action: 'return', report: { outcome: 'Done.', evidence } })
    assert.equal(checked.data.met, false)
    return 'Waiting.'
  })
  blocked()
  assert.equal(reads, 0)
  const progress = f.p.one(
    "select body from side_returns where side=? and kind='progress' order by rowid desc limit 1",
    id,
  )
  assert.equal(JSON.parse(progress.body).outcome, report.outcome)
  const steer1 = await f.steer(id, { text: 'A new release appeared. Check it.' })
  assert.equal(steer1.outcome, 'ok', steer1.summary)
  tickSides(f.p, Date.now() + 86403000)
  assert.equal(f.state(id), 'working')
  await f.run(async (call) => {
    const changed = await call('pack.schema', {})
    const checked = await call('work.side', {
      action: 'return',
      report: { outcome: 'Verified the correction.', evidence: [changed.id] },
    })
    assert.equal(checked.data.met, true)
    return 'Verified.'
  })
  assert.equal(reads, 2)
  assert.deepEqual(pending, [[missing], [missing]])
  assert.equal(f.state(id), 'returned')
  assert.equal(f.side(id).met, 1)
})

test('a scheduled quest shows the whole verified answer only in the matching private chat', async (t) => {
  const f = sideFixture(t, ['Ridge'])
  const member = f.p.one('select owner from threads where id=?', f.thread).owner
  const saved = createOwnerRoutine(f.p, {
    member,
    instruction: 'Check the daily inventory',
    everyMinutes: 1440,
    firstAt: Date.now() + 86400000,
  })
  const task = dispatchChatRoutine(f.p, Date.now() + 86400001, String(saved.id))
  assert.ok(task)
  let id = ''
  const job = await f.run(async (call) => {
    const x = await call('work.side', { action: 'start', goal: 'Check the daily inventory' })
    assert.ok(x.data?.id, x.summary)
    id = x.data.id
    return 'Checking.'
  })
  assert.equal(job.id, task)
  const outcome = 'Daily report. ' + 'Checked. '.repeat(330) + 'Last entry.'
  await f.run(async (call) => {
    const receipt = await call('pack.schema', {})
    const checked = await call('work.side', { action: 'return', report: { outcome, evidence: [receipt.id] } })
    assert.equal(checked.data.met, true)
    return outcome
  })
  f.pack.reopen()
  const result = (refs: string[] = []) =>
    listSides(f.p, f.thread, true, refs).sides.find((s) => s.id === id)?.chatReturn
  const events = f.p.rows(
    "select json_extract(body,'$.sideReturn') result from events where thread=? and json_extract(body,'$.side')=? and json_extract(body,'$.questPhase')='end'",
    f.thread,
    id,
  )
  assert.equal(events.length, 1)
  assert.deepEqual(result(), { id: events[0].result, text: outcome })
  assert.equal(listSides(f.p, f.thread).sides[0].chatReturn, undefined)
  assert.equal(listSides(f.p, f.pack.threads.Ridge, true).sides.length, 0)
  f.p.run('update chat_routines set thread=? where id=?', f.pack.threads.Ridge, saved.id)
  assert.equal(result(), undefined)
  f.p.run('update chat_routines set thread=? where id=?', f.thread, saved.id)
  assert.equal(result()?.text, outcome)
  // A loaded transcript outlives the recent quest list. Resolve only the requested return.
  const refs = [events[0].result]
  for (let n = 0; n < 40; n++) {
    const { side } = startSide(f.p, { id: job.id, thread: f.thread, owner: member }, { goal: 'Later quest ' + n })
    stopSide(f.p, side, 'Stopped.', Date.now() + n + 1)
  }
  assert.equal(result(), undefined)
  assert.deepEqual(result(refs), { id: refs[0], text: outcome })
  const history = async () => {
    const listing = await packCommands({} as Parameters<typeof packCommands>[0], f.p, 'sideList', {
      chat: true,
      thread: f.thread,
      returnIds: [...refs, ...Array.from({ length: 101 }, () => randomUUID())],
    })
    return listing.sides.find((q: { id: string }) => q.id === id)?.chatReturn
  }
  assert.deepEqual(await history(), { id: refs[0], text: outcome })
  assert.equal(listSides(f.p, f.thread, true, [...refs, ...refs]).sides.filter((s) => s.id === id).length, 1)
  assert.equal(listSides(f.p, f.pack.threads.Ridge, true, refs).sides.length, 0)
  assert.ok(!JSON.stringify(listSides(f.p, f.thread, false, refs)).includes('Daily report.'))
  toolkitCommand(f.p, 'toolkitAccess', { resource: 'pack.schema', member, enabled: false })
  assert.equal(result(), undefined)
  assert.equal(result(refs), undefined)
  assert.equal(await history(), undefined)
  assert.ok(!JSON.stringify(listSides(f.p, f.thread, true, refs)).includes('Daily report.'))
})

test('plain advice from main consumes the help attempt instead of asking the same question again', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Verify the release.')
  f.reads(async () => ({ met: false, missing: [missing] }))
  await f.run(async (call) => {
    await call('work.side', { action: 'return', report })
    await askMain(call)
    return 'Need help.'
  })
  await f.run(async (call) => {
    const help = await call('work.side', { action: 'message', id, text: 'Please review the evidence again.' })
    assert.equal(help.outcome, 'ok', help.summary)
    return 'Sent guidance.'
  })
  f.pack.reopen()
  tickSides(f.p)
  await f.run(async (call) => {
    await call('work.side', { action: 'return', report })
    await askMain(call)
    return 'Still missing proof.'
  })
  tickSides(f.p, Date.now() + 86400001)
  assert.equal(f.state(id), 'stuck')
  assert.equal(currentWait(f.p, id)?.missing, missing)
  assert.equal(f.p.claim(), undefined)
  assert.equal(f.p.rows("select 1 from cards where kind='input'").length, 0)
})

test('an external wait keeps its timer and a day of silence creates no request for help', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Verify the release.')
  await f.run(async (call) => {
    await call('work.side', {
      action: 'return',
      report: { ...report, open: [{ what: missing, next: 'someone else' }] },
    })
    const wait = await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 5 }], missing })
    assert.equal(wait.outcome, 'ok', wait.summary)
    return 'Waiting for release.'
  })
  f.pack.reopen()
  tickSides(f.p, Date.now() + 60000)
  assert.equal(f.state(id), 'sleeping')
  assert.equal(sideLabel(listSides(f.p, f.thread, true).sides[0]), 'Blocked')
  tickSides(f.p, Date.now() + 360000)
  assert.equal(f.state(id), 'working')
  await f.run(() => {
    const side = f.side(id)
    const { id: task, epoch } = sideTask(f.p, side)
    setWait(f.p, side, { id: task, epoch }, [], missing)
    return 'Awaiting the maintainer.'
  })
  assert.equal(f.state(id), 'sleeping')
  tickSides(f.p, Date.now() + 86400001)
  assert.equal(f.state(id), 'stuck')
  assert.equal(f.p.claim(), undefined)
  assert.equal(currentWait(f.p, id)?.missing, missing)
})

test('each external dependency requires an explicit finding backed by a new successful result', () => {
  const work: GoalWork = {
    goal: 'Verify delivery.',
    asked: [],
    report,
    pulls: [],
    blockedOn: ['First delivery', 'Second delivery'],
    fresh: [['new', 'failed'], ['new']],
    calls: ['old', 'new', 'failed'].map((id) => ({
      id,
      tool: 'pack.query',
      outcome: id === 'failed' ? 'failed' : 'ok',
    })),
  }
  const verdict = (proof: string[], clears?: number[]) =>
    checkedGoal(
      JSON.stringify({ needs: [{ kind: 'result', what: 'Delivered.', pull: '', done: true, proof, clears }] }),
      work,
    )
  assert.equal(verdict(['report'], [1, 2])?.met, false)
  assert.equal(verdict(['old'], [1, 2])?.met, false)
  assert.equal(verdict(['failed'], [1, 2])?.met, false)
  assert.equal(verdict(['new'])?.met, false)
  assert.deepEqual(verdict(['new'], [1])?.missing, ['Second delivery'])
  assert.equal(verdict(['new'], [1, 2])?.met, true)
})

test('two releases can clear on separate timer wakes and neither receipt has to be retrieved twice', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Confirm both releases.')
  const [a, b] = ['Release A', 'Release B'].map((what) => ({ what, next: 'someone else' }))
  const poll = async (call: Call, what: string) => {
    const wait = await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 5 }], missing: what })
    assert.equal(wait.outcome, 'ok', wait.summary)
  }
  const wake = () => {
    f.pack.reopen()
    assert.equal(f.state(id), 'sleeping')
    tickSides(f.p, Date.now() + 360000)
    assert.equal(f.state(id), 'working')
  }
  const seen: string[][] = []
  f.reads(async (work) => {
    seen.push(work.blockedOn!)
    if ((work.report as { outcome: string }).outcome === 'Rechecked B.') return { met: false, missing: [b.what] }
    const proof = work.fresh![0]
    return checkedGoal(
      JSON.stringify({
        needs: [{ kind: 'result', what: 'Release verified', pull: '', done: true, proof, clears: [1] }],
      }),
      work,
    )
  })
  await f.run(async (call) => {
    await call('work.side', { action: 'return', report: { outcome: 'Waiting.', open: [a, b] } })
    await poll(call, 'Waiting for both releases.')
    return 'Waiting for both releases.'
  })
  wake()
  await f.sleep('Waiting for both releases.')
  wake()
  await f.run(async (call) => {
    const receipt = await call('pack.schema', {})
    const check = await call('work.side', {
      action: 'return',
      report: { outcome: 'A shipped. B pending.', open: [b], evidence: [receipt.id] },
    })
    assert.deepEqual(check.data.missing, [b.what])
    // A second reading in the same step must preserve the progress from the first.
    const rechecked = await call('work.side', {
      action: 'return',
      report: { outcome: 'Rechecked B.', evidence: [receipt.id] },
    })
    assert.deepEqual(rechecked.data.missing, [b.what])
    await poll(call, b.what)
    return 'Waiting on B.'
  })
  assert.equal(currentWait(f.p, id)?.missing, b.what)
  wake()
  await f.run(async (call) => {
    const receipt = await call('pack.schema', {})
    const check = await call('work.side', {
      action: 'return',
      report: { outcome: 'Both shipped.', evidence: [receipt.id] },
    })
    assert.equal(check.data.met, true)
    return 'Both shipped.'
  })
  assert.deepEqual(seen, [[a.what, b.what], [a.what, b.what], [b.what], [b.what], [b.what], [b.what]])
  assert.equal(f.side(id).met, 1)
  assert.equal(f.p.rows("select 1 from cards where kind='input'").length, 0)
})
