import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { goalForTask, ownerGoalContinuations, registerOwnerGoal } from '../runtime/durable-goals.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { fixture, recordFault } from './fixtures/workshop-permissions.ts'
import { plainGrant, readPlainly } from './fixtures/owner-reader.ts'
import { resumeUnblockedJobs } from '../runtime/workshop/permissions-cases.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { bindDiagnostics, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { signedIn } from '../runtime/mcp-connections.ts'
import { packTools, type Row } from '../runtime/toolkit/contracts.ts'

async function open(t: TestContext, signed = true, mode = 'inspect', durable = false) {
  const f = fixture(t)
  const { pack, alpha, w, claim, call } = f
  const input =
    (durable ? '/goal ' : '') +
    (mode === 'inspect'
      ? 'Set up the requested integration. Let me know when I can sign in.'
      : 'Fix my access to the project dashboard.')
  const source = pack.message(alpha, input, false, undefined, false, undefined, undefined, undefined, {
    connectedOwner: true,
    peopleOwner: signed,
  })
  if (durable) registerOwnerGoal(pack, source, input)
  else trackConversationWork(pack, alpha, source, input)
  const owner = claim(pack, source)
  recordFault(pack, owner.principal)
  const intake = await call(pack, owner.principal, { action: 'request', mode, request: input })
  assert.equal(intake.outcome, 'ok', intake.summary)
  const receipt = intake.data as Row
  const latch = claim(w, receipt.task)
  const report = async () => {
    const reply = await call(w, latch.principal, { action: 'report', request: 'Private diagnostic marker.' })
    assert.equal(reply.outcome, 'ok', reply.summary)
  }
  const state = () => pack.one('select state from tasks where id=?', source).state
  const returns = () => pack.rows("select author,body from events where task=? and kind='task_continuation'", source)
  return { ...f, owner, receipt, latch, report, state, returns, source, input }
}

for (const mode of ['inspect', 'repair'])
  test('a closed ' + mode + ' with a blocker returns the original job to its Alpha exactly once', async (t) => {
    const f = await open(t, true, mode)
    const { pack, w, owner, receipt, source, latch } = f
    pack.finish(owner.task, 'completed')
    await f.report()
    await f.report()
    resumeUnblockedJobs(w, null)
    assert.equal(f.state(), 'completed', 'the specialist is still working')
    w.finish(latch.task, 'completed')
    resumeUnblockedJobs(w, null)
    assert.equal(f.state(), 'queued')
    assert.equal(f.returns().length, 1)
    const event = f.returns()[0]
    assert.equal(event.author, 'system')
    assert.equal(JSON.parse(event.body).permissionCase, receipt.case)
    assert.doesNotMatch(event.body, /Private diagnostic marker/)
    assert.equal(pack.one("select count(*) n from events where task=? and author='owner'", source).n, 1)
    const resumed = f.claim(pack, source)
    assert.equal(resumed.task.input, f.input)
    assert.ok(resumed.principal.ownerPeople)
    const status = await f.call(pack, resumed.principal, { action: 'status', case: receipt.case })
    assert.equal((status.data as Row).cases[0].followThrough, 'returned')
    assert.doesNotMatch(JSON.stringify(status.data), /ask the Workshop Alpha|Private diagnostic marker/i)
    const repeat = await f.call(pack, resumed.principal, { action: 'request', mode, request: f.input })
    assert.equal((repeat.data as Row).case, receipt.case)
    pack.finish(resumed.task, 'completed')
    resumeUnblockedJobs(w, null)
    assert.equal(f.state(), 'completed')
    assert.equal(f.returns().length, 1)
    assert.equal(w.one('select count(*) n from workshop_permission_cases').n, 1)
    assert.equal(w.one('select count(*) n from workshop_permission_repairs').n, 0)
  })

test('the original Alpha stays in charge until its own turn finishes', async (t) => {
  const f = await open(t)
  await f.report()
  f.w.finish(f.latch.task, 'completed')
  resumeUnblockedJobs(f.w, null)
  assert.equal(f.state(), 'running')
  f.pack.finish(f.owner.task, 'completed')
  resumeUnblockedJobs(f.w, null)
  assert.equal(f.state(), 'queued')
})

for (const reason of ['unsigned', 'cancelled', 'changed Alpha', 'steered', 'waiting for sign-in', 'hidden', 'expired'])
  test('a case does not restart the job when ' + reason, async (t) => {
    const f = await open(t, reason !== 'unsigned')
    const { pack, w, latch, owner } = f
    pack.finish(owner.task, reason === 'waiting for sign-in' ? 'waiting_for_input' : 'completed')
    await f.report()
    w.finish(latch.task, 'completed')
    if (reason === 'cancelled') pack.run('update roots set cancelled=1 where id=?', owner.task.root)
    if (reason === 'changed Alpha') setPackAlpha(pack, f.member(pack, f.worker))
    if (reason === 'steered') {
      const event = pack.event(f.alpha, f.source, 'owner', 'text', { text: 'Pause here.' })
      pack.run(
        'insert into conversation_instructions(task,revision,event,text) values(?,2,?,?)',
        f.source,
        event,
        'Pause here.',
      )
    }
    if (reason === 'hidden')
      pack.run("insert into hidden_messages(event) select id from events where task=? and author='owner'", f.source)
    const now = Date.now() + (reason === 'expired' ? 4 * 86400000 : 0)
    resumeUnblockedJobs(w, null, now)
    assert.equal(f.returns().length, 0)
    assert.notEqual(f.state(), 'queued')
  })

test('the original Alpha can launch one sign-in and verify a read after an unresolved inspection', async (t) => {
  const f = await open(t)
  const { pack, w, source, owner, latch } = f
  pack.finish(owner.task, 'completed')
  await f.report()
  w.finish(latch.task, 'completed')
  resumeUnblockedJobs(w, null)
  const job = f.claim(pack, source)
  const calls: string[] = []
  bindDiagnostics(async (op, args) => {
    calls.push(op)
    if (op === 'mcpConnect') return { state: 'signing_in', link: 'https://example.test/authorize' }
    assert.equal(op, 'mcpCall')
    assert.equal(args.tool, 'list-tickets')
    return { result: { content: [{ type: 'text', text: 'My test ticket' }] } }
  })
  const asked = await invoke(pack, job.principal, 'mcp.connect', {
    name: 'Tracker',
    url: 'https://mcp.example.test/mcp',
  })
  assert.equal(asked.outcome, 'ok', asked.summary)
  assert.equal(f.state(), 'waiting_for_input')
  const connection = pack.one('select id,card from mcp_connections')
  assert.equal(pack.one('select task from cards where id=?', connection.card).task, source)
  resumeUnblockedJobs(w, null)
  assert.equal(f.state(), 'waiting_for_input')
  signedIn(pack, connection.id, [
    {
      name: 'list-tickets',
      description: 'List tickets',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
  ])
  assert.equal(f.state(), 'queued')
  const again = f.claim(pack, source)
  const tool = packTools(pack).find(([id]) => id.endsWith('.list_tickets'))!
  const read = await invoke(pack, again.principal, tool[0], {})
  assert.equal(read.outcome, 'ok', read.summary)
  assert.match(JSON.stringify(read.data), /My test ticket/)
  assert.deepEqual(calls, ['mcpConnect', 'mcpCall'])
  assert.equal(pack.one("select count(*) n from events where task=? and author='owner'", source).n, 1)
})

test('only the returned Alpha assignment can dispatch one product fix without changing a grant', async (t) => {
  const f = await open(t)
  const { pack, w, source, owner, latch, receipt, call } = f
  const escalate = {
    action: 'escalate',
    case: receipt.case,
    request: 'A configured tracker has no registered search action. Reproduced on a test Pack.',
  }
  assert.equal((await call(pack, owner.principal, escalate)).outcome, 'denied')
  pack.finish(owner.task, 'completed')
  await f.report()
  assert.equal((await call(w, latch.principal, escalate)).outcome, 'denied')
  w.finish(latch.task, 'completed')
  resumeUnblockedJobs(w, null)
  const job = f.claim(pack, source)
  const result = await call(pack, job.principal, escalate)
  assert.equal(result.outcome, 'ok', result.summary)
  assert.equal((result.data as Row).holder, 'engineering')
  const assigned = (result.data as Row).escalation.task
  assert.equal((result.data as Row).mode, 'inspect')
  assert.equal(((await call(pack, job.principal, escalate)).data as Row).escalation.task, assigned)
  const engineer = f.claim(w, assigned)
  assert.equal(engineer.task.id, assigned)
  assert.doesNotMatch(engineer.task.input, /Private diagnostic marker|Let me know when I can sign in/)
  assert.equal(w.one('select count(*) n from workshop_permission_escalations').n, 1)
  assert.equal(w.one('select count(*) n from workshop_permission_repairs').n, 0)
  assert.equal((await call(pack, job.principal, { ...escalate, resource: 'pack.query' })).outcome, 'denied')
  pack.finish(job.task, 'completed')
  resumeUnblockedJobs(w, null)
  assert.equal(f.state(), 'completed')
  w.run('update workshop_permission_cases set created=created-? where id=?', 4 * 86400000, receipt.case)
  w.finish(engineer.task, 'completed')
  resumeUnblockedJobs(w, 'before-release')
  const verify = f.claim(pack, source)
  const status = await call(pack, verify.principal, { action: 'status', case: receipt.case })
  assert.equal((status.data as Row).cases[0].escalation.state, 'completed')
  assert.equal(f.returns().length, 2)
  pack.finish(verify.task, 'completed')
  resumeUnblockedJobs(w, null)
  assert.equal(f.state(), 'completed')
  assert.equal((status.data as Row).cases[0].holder, 'requester')
  resumeUnblockedJobs(w, 'before-release')
  assert.equal(f.state(), 'completed')
  resumeUnblockedJobs(w, 'next-release')
  const release = f.claim(pack, source)
  assert.equal(f.returns().length, 3)
  pack.finish(release.task, 'completed')
  resumeUnblockedJobs(w, 'another-release')
  assert.equal(f.state(), 'completed')
  const other = f.claim(
    pack,
    pack.message(f.alpha, 'Check another integration.', false, undefined, false, undefined, undefined, undefined, {
      peopleOwner: true,
      connectedOwner: true,
    }),
  )
  assert.equal((await call(pack, other.principal, escalate)).outcome, 'denied')
})

test('delivery survives a crash between the Pack commit and the Workshop acknowledgement', async (t) => {
  const f = await open(t)
  const { pack, w, source, owner, latch, receipt } = f
  pack.finish(owner.task, 'completed')
  await f.report()
  w.finish(latch.task, 'completed')
  resumeUnblockedJobs(w, null)
  const job = f.claim(pack, source)
  pack.finish(job.task, 'completed')
  w.run("update workshop_permission_cases set alpha_return='waiting' where id=?", receipt.case)
  resumeUnblockedJobs(w, null)
  assert.equal(f.state(), 'completed')
  assert.equal(f.returns().length, 1)
  assert.equal(
    w.one('select alpha_return from workshop_permission_cases where id=?', receipt.case).alpha_return,
    'returned',
  )
})

for (const state of ['blocked', 'failed', 'interrupted', 'completed', 'queued', 'waiting_for_input'])
  test('a Workshop close without a repair returns once when the Alpha job is ' + state, async (t) => {
    const f = await open(t)
    const { w, pack, source, owner, latch } = f
    pack.finish(owner.task, state)
    w.finish(latch.task, 'completed')
    resumeUnblockedJobs(w, null)
    if (state === 'queued' || state === 'waiting_for_input') {
      assert.equal(f.state(), state)
      assert.equal(f.returns().length, 0)
      pack.run("update tasks set state='queued' where id=?", source)
      const resumed = f.claim(pack, source)
      assert.ok(resumed.task.epoch > owner.task.epoch)
      pack.finish(resumed.task, 'completed')
      resumeUnblockedJobs(w, null)
    }
    assert.equal(f.state(), 'queued')
    assert.equal(f.returns().length, 1)
  })

test('an unrelated owner job in the same chat cannot consume the earlier return', async (t) => {
  const f = await open(t)
  const { w, pack, owner, latch } = f
  pack.finish(owner.task, 'completed')
  await f.report()
  w.finish(latch.task, 'completed')
  const second = pack.message(f.alpha, 'What is on my calendar?')
  resumeUnblockedJobs(w, null)
  assert.equal(f.state(), 'queued')
  assert.equal(f.returns().length, 1)
  assert.equal(pack.one("select count(*) n from events where task=? and kind='task_continuation'", second).n, 0)
})

test('a later owner decision on this same job takes priority over Workshop delivery', async (t) => {
  const f = await open(t)
  const { w, pack, owner, latch, source } = f
  const card = pack.askOwner(owner.task, 'Continue setup?')
  pack.finish(owner.task, 'waiting_for_input')
  await f.report()
  w.finish(latch.task, 'completed')
  resumeUnblockedJobs(w, null)
  assert.equal(f.state(), 'waiting_for_input')
  pack.answerAssignmentQuestion({ ...pack.one('select * from cards where id=?', card), thread: f.alpha }, 'No')
  pack.finish(f.claim(pack, source).task, 'completed')
  resumeUnblockedJobs(w, null)
  assert.equal(f.state(), 'completed')
  assert.equal(f.returns().length, 0)
})

const defect = 'A configured integration is unavailable. Reproduced on a test Pack.'

async function returned(t: TestContext) {
  const f = await open(t)
  f.pack.finish(f.owner.task, 'completed')
  await f.report()
  f.w.finish(f.latch.task, 'completed')
  resumeUnblockedJobs(f.w, 'base')
  const followUp = f.claim(f.pack, f.source)
  const escalate = { action: 'escalate', case: f.receipt.case, request: defect }
  const answer = (question: string, reply: string) => {
    const card = f.pack.askOwner(followUp.task, question)
    f.pack.finish(followUp.task, 'waiting_for_input')
    f.pack.answerAssignmentQuestion({ ...f.pack.one('select * from cards where id=?', card), thread: f.alpha }, reply)
    return f.claim(f.pack, f.source)
  }
  return { ...f, followUp, escalate, answer }
}

test('a live Alpha can use the returned case after the owner answers its follow-up', async (t) => {
  const f = await returned(t)
  const resumed = f.answer('Assign engineering to reproduce the bug?', 'Yes')
  const reply = await f.call(f.pack, resumed.principal, f.escalate)
  assert.equal(reply.outcome, 'ok', reply.summary)
  assert.equal(f.w.one('select count(*) n from workshop_permission_escalations').n, 1)
})

test('an owner answer while engineering works preserves the verification turn', async (t) => {
  const f = await returned(t)
  const reply = await f.call(f.pack, f.followUp.principal, f.escalate)
  assert.equal(reply.outcome, 'ok', reply.summary)
  const engineer = f.claim(f.w, (reply.data as Row).escalation.task)
  const resumed = f.answer('Report when engineering finishes?', 'Yes, tell me when it is done.')
  f.pack.finish(resumed.task, 'completed')
  f.w.finish(engineer.task, 'completed')
  resumeUnblockedJobs(f.w, 'base')
  assert.equal(f.state(), 'queued')
  assert.equal(f.returns().length, 2)
})

test('a blocked engineer can finish later and return the result once', async (t) => {
  const f = await returned(t)
  const reply = await f.call(f.pack, f.followUp.principal, f.escalate)
  assert.equal(reply.outcome, 'ok', reply.summary)
  const engineer = f.claim(f.w, (reply.data as Row).escalation.task)
  f.pack.finish(f.followUp.task, 'completed')
  f.w.finish(engineer.task, 'blocked')
  resumeUnblockedJobs(f.w, 'base')
  f.pack.finish(f.claim(f.pack, f.source).task, 'completed')
  resumeUnblockedJobs(f.w, 'base')
  assert.equal(f.state(), 'completed')
  f.w.retry(engineer.task.id)
  f.w.finish(f.claim(f.w, engineer.task.id).task, 'completed')
  resumeUnblockedJobs(f.w, 'base')
  assert.equal(f.state(), 'queued')
  f.pack.finish(f.claim(f.pack, f.source).task, 'completed')
  resumeUnblockedJobs(f.w, 'base')
  assert.equal(f.state(), 'completed')
  assert.equal(f.returns().length, 3)
  resumeUnblockedJobs(f.w, 'newer')
  assert.equal(f.state(), 'queued')
})

for (const result of ['completed', 'failed'])
  test('Latch assigns engineering a recorded fault and its result returns when ' + result, async (t) => {
    const f = await open(t, true, 'repair')
    assert.equal(f.receipt.mode, 'repair')
    f.pack.finish(f.owner.task, 'completed')
    const reply = await f.call(f.w, f.latch.principal, { action: 'escalate', request: defect })
    assert.equal(reply.outcome, 'ok', reply.summary)
    f.w.finish(f.latch.task, 'completed')
    const engineer = f.claim(f.w, (reply.data as Row).escalation.task)
    f.w.finish(engineer.task, result)
    resumeUnblockedJobs(f.w, 'base')
    assert.equal(f.state(), 'queued')
    assert.equal(f.returns().length, 1)
    f.pack.finish(f.claim(f.pack, f.source).task, 'completed')
    resumeUnblockedJobs(f.w, 'base')
    assert.equal(f.state(), 'completed')
  })

for (const state of ['waiting_for_event', 'blocked', 'done'])
  test('an Alpha goal receives the case in its own queue when ' + state, async (t) => {
    const f = await open(t, true, 'inspect', true)
    assert.ok(goalForTask(f.pack, f.source))
    f.pack.finish(f.owner.task, state === 'done' ? 'completed' : state)
    if (state === 'done') f.pack.run("update durable_goals set state='done' where root=?", f.owner.task.root)
    await f.report()
    f.w.finish(f.latch.task, 'completed')
    resumeUnblockedJobs(f.w, 'base')
    if (state === 'done') {
      assert.equal(f.state(), 'completed')
      assert.equal(f.returns().length, 0)
      return
    }
    assert.equal(f.state(), 'queued')
    const resumed = f.claim(f.pack, f.source)
    const notes = ownerGoalContinuations(f.pack, f.source, resumed.task.epoch)
    assert.equal(notes.length, 1)
    assert.ok(notes[0].text.includes(f.receipt.case))
    assert.doesNotMatch(notes[0].text, /Private diagnostic marker/)
    const reply = await f.call(f.pack, resumed.principal, { action: 'escalate', case: f.receipt.case, request: defect })
    assert.equal(reply.outcome, 'ok', reply.summary)
  })

test('a later Workshop report can reach the Alpha after a card answer during inspection', async (t) => {
  const f = await open(t)
  const card = f.pack.askOwner(f.owner.task, 'Check the result when it arrives?')
  f.pack.finish(f.owner.task, 'waiting_for_input')
  f.pack.answerAssignmentQuestion({ ...f.pack.one('select * from cards where id=?', card), thread: f.alpha }, 'Yes')
  f.pack.finish(f.claim(f.pack, f.source).task, 'completed')
  await f.report()
  f.w.finish(f.latch.task, 'completed')
  resumeUnblockedJobs(f.w, null)
  assert.equal(f.state(), 'queued')
  assert.equal(f.returns().length, 1)
  assert.match(JSON.parse(f.returns()[0].body).text, /Verify only/)
})

test('when Latch resumes a repair and assigns engineering its completion can return', async (t) => {
  const f = await open(t, true, 'repair')
  f.pack.finish(f.owner.task, 'completed')
  f.w.finish(f.latch.task, 'blocked')
  resumeUnblockedJobs(f.w, 'base')
  f.pack.finish(f.claim(f.pack, f.source).task, 'completed')
  f.w.retry(f.latch.task.id)
  const latch = f.claim(f.w, f.latch.task.id)
  const reply = await f.call(f.w, latch.principal, { action: 'escalate', request: defect })
  assert.equal(reply.outcome, 'ok', reply.summary)
  f.w.finish(latch.task, 'completed')
  f.w.finish(f.claim(f.w, (reply.data as Row).escalation.task).task, 'completed')
  resumeUnblockedJobs(f.w, 'base')
  assert.equal(f.state(), 'queued')
  assert.equal(f.returns().length, 2)
  f.pack.finish(f.claim(f.pack, f.source).task, 'completed')
  resumeUnblockedJobs(f.w, 'base')
  assert.equal(f.state(), 'completed')
})

test('a restored grant reaches the waiting goal through its registered wake', async (t) => {
  const f = fixture(t)
  const { pack, alpha, w, claim, call } = f
  const member = f.member(pack, alpha)
  await toolkitCommand(pack, 'toolkitAccess', { member, resource: 'pack.query', enabled: false })
  const input = '/goal Restore the pack.query grant for Nova and check 42 records.'
  readPlainly(pack, plainGrant)
  const source = pack.message(alpha, input, false, undefined, false, undefined, undefined, undefined, {
    peopleOwner: true,
    connectedOwner: true,
  })
  registerOwnerGoal(pack, source, input)
  const job = claim(pack, source)
  assert.equal(
    (await invoke(pack, job.principal, 'pack.query', { sql: 'select 42 as fixture_count' })).outcome,
    'denied',
  )
  const opened = await call(pack, job.principal, {
    action: 'request',
    pack: pack.id,
    member: 'Nova',
    resource: 'pack.query',
    request: 'Restore the pack.query grant for Nova.',
  })
  assert.equal(opened.outcome, 'ok', opened.summary)
  assert.equal((opened.data as Row).result, 'fixed', opened.summary)
  pack.finish(job.task, 'waiting_for_event')
  resumeUnblockedJobs(w, null)
  assert.equal(pack.one('select state from tasks where id=?', source).state, 'queued')
  const resumed = claim(pack, source)
  const notes = ownerGoalContinuations(pack, source, resumed.task.epoch)
  assert.equal(notes.length, 1)
  assert.match(notes[0].text, /pack.query/)
})

for (const scenario of [
  'a changed report',
  'an identical report',
  'silent close before answer',
  'silent close after answer',
]) {
  test('an owner answer and Workshop timing with ' + scenario, async (t) => {
    const f = await open(t)
    const { pack, w, source, owner, latch, receipt } = f
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    const card = pack.askOwner(owner.task, 'Follow up if Workshop has new information?')
    pack.finish(owner.task, 'waiting_for_input')
    if (scenario.endsWith('report')) await f.report()
    if (scenario === 'silent close before answer') w.finish(latch.task, 'completed')
    t.mock.timers.tick(10)
    pack.answerAssignmentQuestion({ ...pack.one('select * from cards where id=?', card), thread: f.alpha }, 'Yes')
    pack.finish(f.claim(pack, source).task, 'completed')
    t.mock.timers.tick(10)
    if (scenario === 'an identical report') await f.report()
    if (scenario === 'a changed report') {
      const changed = await f.call(w, latch.principal, { action: 'report', request: 'Different private diagnostic.' })
      assert.equal(changed.outcome, 'ok', changed.summary)
    }
    if (scenario !== 'silent close before answer') w.finish(latch.task, 'completed')
    const visible = pack.rows(
      "select body from events where task=? and kind='text' and json_extract(body,'$.permissionCase')=?",
      source,
      receipt.case,
    )
    assert.equal(visible.length, scenario.endsWith('report') ? 1 : 0)
    assert.doesNotMatch(JSON.stringify(visible), /private diagnostic/i)
    resumeUnblockedJobs(w, null)
    if (scenario === 'silent close before answer' || scenario === 'an identical report') {
      assert.equal(f.state(), 'completed')
      assert.equal(f.returns().length, 0)
      return
    }
    assert.equal(f.state(), 'queued')
    const check = f.claim(pack, source)
    const status = await f.call(pack, check.principal, { action: 'status', case: receipt.case })
    assert.equal(status.outcome, 'ok', status.summary)
    assert.match(JSON.parse(f.returns()[0].body).text, /Verify only/)
    assert.doesNotMatch(JSON.stringify([f.returns(), status.data]), /private diagnostic/i)
    pack.finish(check.task, 'completed')
    resumeUnblockedJobs(w, null)
    assert.equal(f.returns().length, 1)
    assert.equal(f.state(), 'completed')
  })
}
