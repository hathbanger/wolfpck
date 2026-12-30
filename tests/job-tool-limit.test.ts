import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { noticeToolLimit } from '../runtime/job-budget-renewals.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { failTurn } from '../runtime/turn/failure.ts'
import { tempPack } from './fixtures/pack.ts'

function job(t: TestContext, group = false) {
  const { p, threads } = tempPack(t, { agents: ['Lead', 'Helper'] })
  p.run('update kit_settings set budget=1')
  let thread = threads.Lead
  if (group) {
    thread = randomUUID()
    const members = [threads.Lead, threads.Helper].map((id) => p.one('select owner from threads where id=?', id).owner)
    p.run('insert into threads(id,owner,peer) values(?,?,null)', thread, members[0])
    p.run('insert into groups(id,members) values(?,?)', thread, JSON.stringify(members))
  }
  p.message(thread, 'Build the importer')
  // A turn for the next queued task, or a named one the test starts itself.
  const turn = (id?: string) => {
    if (id) p.run("update tasks set state='running',epoch=epoch+1 where id=?", id)
    const task = id ? p.one('select * from tasks where id=?', id) : p.claim()
    assert.ok(task, 'there is a task to run')
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
    const principal = agentPrincipal(p, task, run)
    const call = async (tool: Parameters<typeof invoke>[2], input: object) =>
      (await invoke(p, principal, tool, input)).outcome
    const read = () => call('pack.query', { sql: 'select count(*) as n from tasks' })
    const ask = () => call('team.ask_owner', { question: 'May I continue?' })
    return { task, run, call, read, ask }
  }
  const notices = () =>
    p.rows("select 1 from events where kind='error' and json_extract(body,'$.toolBudgetLimit')=1").length
  // Ends a lead run through the real error path, with only the model selection stubbed.
  const fail = (task: Record<string, any>) => {
    const current = p.one('select * from tasks where id=?', task.id)
    const turn = { p, t: current, controller: new AbortController(), engine: {} }
    const plan = {
      live: { suspended: false, binding: { provider: 'test', model: 'test' } },
      ch: p.one('select * from threads where id=?', current.thread),
      stillOwnsSelection: () => false,
    }
    failTurn(
      turn as unknown as Parameters<typeof failTurn>[0],
      plan as unknown as Parameters<typeof failTurn>[1],
      Error('The connection dropped'),
    )
    assert.equal(p.one('select state from tasks where id=?', task.id).state, 'blocked')
  }
  const latestError = () =>
    JSON.parse(p.one("select body from events where kind='error' order by rowid desc limit 1").body)
  return { p, threads, turn, notices, fail, latestError }
}

test('a lead run that fails after spending the allowance gives one notice, and Continue renews', async (t) => {
  const f = job(t)
  const lead = f.turn()
  assert.equal(await lead.read(), 'ok')
  assert.equal(await lead.read(), 'limited')
  f.fail(lead.task)
  assert.equal(f.notices(), 1)
  assert.equal(f.latestError().toolBudgetLimit, true)
  assert.equal(f.latestError().budgetEpoch, lead.task.epoch)
  assert.equal(noticeToolLimit(f.p, lead.task, lead.run), true)
  assert.equal(f.notices(), 1)
  f.p.retry(lead.task.id, true)
  // The next attempt fails before opening a session: the answered limit is not reported again.
  f.p.run("update tasks set state='running',epoch=epoch+1 where id=?", lead.task.id)
  f.fail(lead.task)
  assert.equal(f.notices(), 1)
  assert.equal(f.latestError().toolBudgetLimit, undefined)
})

test('a group retry keeps one Toolkit notice and does not promise a new allowance', async (t) => {
  const f = job(t, true)
  const lead = f.turn()
  assert.equal(await lead.read(), 'ok')
  assert.equal(await lead.read(), 'limited')
  f.fail(lead.task)
  assert.equal(f.latestError().toolBudgetLimit, true)
  assert.doesNotMatch(f.latestError().text, /Continue this task/)
  f.p.retry(lead.task.id, true)
  const retry = f.turn()
  assert.equal(retry.task.epoch, lead.task.epoch + 1)
  assert.equal(await retry.read(), 'limited')
  assert.equal(noticeToolLimit(f.p, retry.task, retry.run), true)
  assert.equal(f.notices(), 1)
  assert.equal(f.p.one('select count(*) n from job_budget_renewals').n, 0)
})

test('a failure after the settle path already posted the notice adds no second one', async (t) => {
  const f = job(t)
  const lead = f.turn()
  assert.equal(await lead.read(), 'ok')
  assert.equal(await lead.read(), 'limited')
  assert.equal(noticeToolLimit(f.p, lead.task, lead.run), true)
  f.fail(lead.task)
  assert.equal(f.notices(), 1)
})

test('a failure unrelated to the limit creates no tool-limit notice', async (t) => {
  const f = job(t)
  const lead = f.turn()
  assert.equal(await lead.read(), 'ok')
  f.fail(lead.task)
  assert.equal(f.notices(), 0)
  assert.equal(f.latestError().text, 'The connection dropped')
})

test('a helper that hits the limit gives the owner exactly one notice, and Continue renews', async (t) => {
  const f = job(t)
  const lead = f.turn()
  const helperId = String(f.p.one('select owner from threads where id=?', f.threads.Helper).owner)
  const request = String(f.p.one("select id from events where task=? and author='owner'", lead.task.id).id)
  const child = f.p.tx(() => f.p.consult(lead.task, helperId, request, 'Check the importer'))
  const helper = f.turn(String(child))
  assert.equal(helper.task.root, lead.task.root)
  assert.equal(await helper.read(), 'ok')
  assert.equal(await helper.read(), 'limited')
  assert.equal(noticeToolLimit(f.p, lead.task, lead.run), false, 'the helper is still running')
  const reply = f.p.event(helper.task.thread, helper.task.id, helperId, 'text', { text: 'Ran out.' })
  f.p.run('update consultations set answer=? where child=?', reply, helper.task.id)
  f.p.tx(() => f.p.finish(helper.task, 'completed'))
  assert.equal(noticeToolLimit(f.p, lead.task, lead.run), true)
  assert.equal(noticeToolLimit(f.p, lead.task, lead.run), false)
  assert.equal(f.notices(), 1)
  f.p.tx(() => f.p.finish(lead.task, 'blocked'))
  f.p.retry(lead.task.id, true)
  assert.equal(await f.turn(lead.task.id).read(), 'ok')
})

test('ask_owner passes a spent allowance once, and other tools stay refused', async (t) => {
  const f = job(t)
  const lead = f.turn()
  assert.equal(await lead.read(), 'ok')
  assert.equal(await lead.read(), 'limited')
  assert.equal(await lead.ask(), 'ok')
  assert.equal(f.p.rows("select 1 from cards where kind='input' and state='pending'").length, 1)
  assert.equal(noticeToolLimit(f.p, lead.task, lead.run), false, 'the question is shown first')
  assert.equal(f.notices(), 0)
  f.p.run("update cards set state='approved' where kind='input'")
  const later = f.turn(lead.task.id)
  assert.equal(await later.ask(), 'limited')
  assert.equal(await later.read(), 'limited')
  assert.equal(f.p.rows("select 1 from cards where kind='input'").length, 1)
})

for (const [when, spent] of [
  ['with allowance remaining', false],
  ['after the allowance is spent', true],
] as const)
  test(`a helper question reaches the owner ${when}`, async (t) => {
    const f = job(t)
    if (!spent) f.p.run('update kit_settings set budget=20')
    const lead = f.turn()
    const helperId = String(f.p.one('select owner from threads where id=?', f.threads.Helper).owner)
    const request = String(f.p.one("select id from events where task=? and author='owner'", lead.task.id).id)
    const child = f.p.tx(() => f.p.consult(lead.task, helperId, request, 'Check the importer'))
    const helper = f.turn(String(child))
    assert.equal(await helper.read(), 'ok')
    assert.equal(await helper.read(), spent ? 'limited' : 'ok')
    assert.equal(await helper.ask(), 'ok')
    const cards = f.p.rows("select task from cards where kind='input' and state='pending'")
    assert.deepEqual(
      cards.map((card) => card.task),
      [helper.task.id],
    )
    const inOwnerChat =
      helper.task.thread === f.threads.Lead ||
      f.p.rows(
        "select 1 from events where thread=? and kind='card' and json_extract(body,'$.ownerQuestion')=1",
        f.threads.Lead,
      ).length === 1
    assert.ok(inOwnerChat, 'the question is in the owner chat with the lead')
  })

test('a refused question does not use up the one allowed past the limit', async (t) => {
  const f = job(t)
  const lead = f.turn()
  // A job no owner message started: a free-text question is refused, one with choices is posted.
  const agent = String(f.p.one('select owner from threads where id=?', f.threads.Lead).owner)
  f.p.run("update events set author=? where task=? and author='owner'", agent, lead.task.id)
  assert.equal(await lead.read(), 'ok')
  assert.equal(await lead.read(), 'limited')
  assert.equal(await lead.ask(), 'limited')
  assert.equal(f.p.rows("select 1 from cards where kind='input'").length, 0)
  const retry = { question: 'May I continue?', answers: ['Yes', 'No'] }
  assert.equal(await lead.call('team.ask_owner', retry), 'ok')
  assert.equal(f.p.rows("select 1 from cards where kind='input' and state='pending'").length, 1)
})
