import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { limits } from '../runtime/store.ts'
import { agentPrincipal, invoke, maintain } from '../runtime/toolkit/host.ts'
import { settleUnansweredQuestions, unansweredContinuation } from '../runtime/unanswered-questions.ts'
import { tempPack } from './fixtures/pack.ts'

const hour = 3600000

function fixture(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Gauge', 'Dexter'] })
  const member = (name: string) => p.one('select owner from threads where id=?', threads[name]).owner as string
  const run = (id: string) => {
    const task = p.one('select * from tasks where id=?', id)
    p.run("update tasks set state='running',started=? where id=?", Date.now(), id)
    const segment = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', segment, task.thread, id, '{}')
    return agentPrincipal(p, p.one('select * from tasks where id=?', id), segment)
  }
  const fromOwner = () => p.message(threads.Gauge, 'Review the council hearings')
  const fromAgent = () => {
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, 'Repair the watcher')
    const id = p.task(root, member('Gauge'), threads.Gauge, 'Repair the watcher', 'queued')
    p.event(threads.Gauge, id, member('Dexter'), 'text', { text: 'Repair the watcher' })
    return id
  }
  // Asks, then ends the turn. Only a question the turn left open holds the task.
  const ask = async (id: string, args: Record<string, unknown>) => {
    const asked = await invoke(p, run(id), 'team.ask_owner', args)
    if (asked.outcome === 'ok') p.finish(p.one('select * from tasks where id=?', id), 'completed')
    return asked
  }
  const state = (id: string) => p.one('select state from tasks where id=?', id).state
  const pending = (id: string) => p.rows("select id from cards where task=? and state='pending'", id).length
  const root = (id: string) => p.one('select root from tasks where id=?', id).root
  return { p, threads, fromOwner, fromAgent, ask, state, pending, root }
}

test('an unanswered question is withdrawn and the work continues without treating silence as approval', async (t) => {
  const f = fixture(t)
  const mine = f.fromOwner(),
    theirs = f.fromAgent()
  assert.equal((await f.ask(mine, { question: 'Can you share a hearing record?' })).outcome, 'ok')
  assert.equal((await f.ask(theirs, { question: 'Publish the repair?', answers: ['Yes', 'No'] })).outcome, 'ok')
  assert.equal(settleUnansweredQuestions(f.p, Date.now() + 23 * hour), 0)
  assert.equal(settleUnansweredQuestions(f.p, Date.now() + 25 * hour), 1)
  assert.deepEqual([f.state(mine), f.state(theirs)], ['waiting_for_input', 'queued'])
  assert.equal(settleUnansweredQuestions(f.p, Date.now() + 49 * hour), 1)
  assert.equal(settleUnansweredQuestions(f.p, Date.now() + 500 * hour), 0)
  for (const id of [mine, theirs]) {
    assert.equal(f.state(id), 'queued')
    assert.equal(f.pending(id), 0)
    assert.equal(f.p.one('select answer from cards where task=?', id).answer, null)
    const notes = f.p.rows(
      "select author,json_extract(body,'$.text') text from events where task=? and kind='task_continuation'",
      id,
    )
    assert.deepEqual(
      notes.map((n) => [n.author, n.text]),
      [['system', unansweredContinuation]],
    )
  }
  assert.equal(f.p.rows('select * from grants').length, 0)
  assert.ok(f.p.claim())
})

test('withdrawn work cannot ask again until the owner writes to it', async (t) => {
  const f = fixture(t)
  const id = f.fromOwner()
  await f.ask(id, { question: 'Which release?' })
  settleUnansweredQuestions(f.p, Date.now() + 49 * hour)
  const again = await f.ask(id, { question: 'Which release should I check?', answers: ['12', '13'] })
  assert.equal(again.outcome, 'limited', again.summary)
  assert.equal(f.state(id), 'running')
  assert.equal(f.pending(id), 0)
  f.p.event(f.threads.Gauge, id, 'owner', 'text', { text: 'Check the latest one' })
  assert.equal((await f.ask(id, { question: 'Which release is latest?' })).outcome, 'ok')
})

test('work an agent assigned may ask for a decision but not for evidence', async (t) => {
  const f = fixture(t)
  const id = f.fromAgent()
  const evidence = await f.ask(id, { answer: 'One check failed.', question: 'Can you provide the failure receipt?' })
  assert.equal(evidence.outcome, 'limited', evidence.summary)
  assert.equal(f.state(id), 'running')
  assert.equal(f.pending(id), 0)
  assert.equal(f.p.rows("select 1 from events where task=? and body like '%One check failed%'", id).length, 0)
  assert.equal((await f.ask(id, { question: 'Merge the repair?', answers: ['Merge', 'Hold'] })).outcome, 'ok')
})

test('a cancelled, paused or unconfirmed assignment keeps its question', async (t) => {
  const f = fixture(t)
  const [paused, cancelled, uncertain] = [f.fromOwner(), f.fromOwner(), f.fromOwner()]
  for (const id of [paused, cancelled, uncertain]) await f.ask(id, { question: 'Which release?' })
  f.p.run('insert into task_pauses(task) values(?)', paused)
  f.p.run('update roots set cancelled=1 where id=?', f.root(cancelled))
  f.p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    select ?,'agent',owner,'default',thread,?,root,'connections.send','core',1,?,'unknown' from tasks where id=?`,
    randomUUID(),
    randomUUID(),
    Date.now(),
    uncertain,
  )
  assert.equal(settleUnansweredQuestions(f.p, Date.now() + 72 * hour), 0)
  for (const id of [paused, cancelled, uncertain]) assert.equal(f.pending(id), 1)
})

test('a spent budget gets one window for the closing answer, and routine maintenance settles the question', async (t) => {
  const f = fixture(t)
  const spent = f.fromOwner(),
    fresh = f.fromOwner()
  for (const id of [spent, fresh]) await f.ask(id, { question: 'Which release?' })
  f.p.run('update roots set ms=? where id=?', limits.computeMs * 3, f.root(spent))
  f.p.run("update events set at=at-? where kind='card'", 49 * hour)
  await maintain(f.p)
  const windows = (id: string) => f.p.one('select budget_windows n from roots where id=?', f.root(id)).n
  assert.deepEqual([windows(spent), windows(fresh)], [2, 1])
  assert.equal(f.p.one('select ms from roots where id=?', f.root(spent)).ms, limits.computeMs)
  assert.deepEqual([f.state(spent), f.state(fresh)], ['queued', 'queued'])
})
