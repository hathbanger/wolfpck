import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { recordConversationDelivery, steerConversationWork, trackConversationWork } from '../runtime/conversation-work.ts'
import { Engine } from '../runtime/engine.ts'
import { settleWaitingTeams } from '../runtime/parallel-consultations.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const original = 'Review the synthetic chart for inconsistent labels.'
const revised = 'Instead, prioritize the revised marker names.'
const evidence = 'The chart contains the Amber marker twice.'
const retired = 'Specialist question retired by revised owner instruction'

type Shape = 'single' | 'multi' | 'work'
async function fixture(t: TestContext, shape: Shape = 'single', revokeBefore = false, readOnly = false, shared?: { p: Pack; root: string }) {
  const dir = shared ? undefined : mkdtempSync(join(tmpdir(), 'wp-consultation-steering-'))
  const p = shared?.p ?? new Pack(dir!, uuid(), 'Disposable Pack')
  if (dir) t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const add = (name: string) => {
    if (shared) name += ' Sibling'
    const thread = p.agent(name, 'Reviewer', name[0], { provider: 'ollama', model: 'fixture' })
    const { id, peer } = p.one('select a.id,a.peer from agents a join threads h on h.owner=a.id where h.id=?', thread)
    return { thread, id: String(id), peer, name }
  }
  const lead = add('Lead'), worker = add('Worker'), second = add('Second')
  const id = p.tx(() => {
    const task = shared ? p.task(shared.root, lead.id, lead.thread, original) : p.message(lead.thread, original)
    const origin = shared ? p.event(lead.thread, task, 'owner', 'text', { text: original }) : undefined
    return trackConversationWork(p, lead.thread, task, original, origin)
  })
  const task = p.tx(() => p.claim())!
  assert.equal(task.id, id)
  const run = uuid()
  p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', run, lead.thread, id, '{}', run, null, '{}')
  const denyWorker = () => p.run("insert into kit_denials(member,resource) values(?,'team.consult')", worker.id)
  if (revokeBefore) denyWorker()
  const principal = agentPrincipal(p, task, run, [{ id: worker.id, name: worker.name }, { id: second.id, name: second.name }])
  const result = await invoke(p, principal, 'team.consult', {
    member: worker.name, topic: original, focus: readOnly ? 'plan' : shape === 'work' ? 'review' : 'fact',
    ...(shape === 'work' && { success: 'Return the exact inconsistent label.' }),
    ...(shape === 'multi' && { additional: [{ member: second.name, topic: original, focus: 'fact' }] }),
  })
  const links = () => p.rows('select * from consultations where continuation=? order by rowid', id)
  const state = (taskId = id) => p.one('select state from tasks where id=?', taskId).state
  const claim = () => p.tx(() => p.claim())
  const settle = () => p.tx(() => settleWaitingTeams(p))
  const steer = (thread = lead.thread) => p.tx(() => steerConversationWork(p, thread, id, revised))
  const deliver = (index = 0) => {
    const { child } = links()[index]
    const q = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'", child).body)
    const peer = index ? second : worker
    p.receive(peer.id, lead.peer, q)
    p.run("update outbox set state='persisted' where id=? and exists(select 1 from inbox where id=?)", q.id, q.id)
    const running = claim()!
    assert.equal(running.id, child)
    return { running, q, peer }
  }
  const answer = (delivery: ReturnType<typeof deliver>, ackPending = false) => {
    const { running, q, peer } = delivery
    const r = { ...q, id: uuid(), kind: 'answer' as const, from: q.to, to: q.from, parent: q.id, text: evidence }
    p.tx(() => { p.finish(running, 'completed'); p.queue(r) })
    p.run("update outbox set state='attempting',tries=1 where id=?", r.id)
    p.receive(lead.id, peer.peer, r)
    if (!ackPending) p.run("update outbox set state='persisted' where id=? and exists(select 1 from inbox where id=?)", r.id, r.id)
    assert.equal(p.one('select count(*) n from inbox where id=?', r.id).n, 1)
    return r.id
  }
  if (!revokeBefore) {
    assert.equal(result.outcome, 'ok', result.summary)
    assert.equal(state(), 'waiting_for_teammate')
    assert.equal(links().length, shape === 'multi' ? 2 : 1)
    if (shape === 'work') assert.equal(p.one('select count(*) n from work_handoffs where child=?', links()[0].child).n, 1)
  }
  return { p, id, links, state, claim, settle, steer, deliver, answer, task, lead, worker, second, result, denyWorker }
}

function resumed(f: Awaited<ReturnType<typeof fixture>>) {
  f.settle()
  const task = f.claim()!
  assert.equal(task.id, f.id)
  assert.equal(task.root, f.task.root)
  assert.equal(task.thread, f.task.thread)
  assert.equal(task.epoch, f.task.epoch + 1)
  f.settle()
  assert.equal(f.claim(), undefined)
  return task
}

async function runLead(f: Awaited<ReturnType<typeof fixture>>, task: Row) {
  let prompt = ''
  let calls = 0
  const engine = new Engine(new Set([f.p]), async (operation, args) => {
    assert.equal(operation, 'provider')
    calls++
    prompt = JSON.parse(args.body).messages.map((message: Row) => typeof message.content === 'string'
      ? message.content : message.content.map((block: Row) => block.text ?? '').join('\n')).join('\n')
    const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n'
    return { type: 'text/event-stream', content: chunk({ role: 'assistant', content: 'I completed the review.' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n' }
  })
  await engine.run(f.p, task, new AbortController())
  assert.equal(calls, 1, JSON.stringify(f.p.rows("select body from events where task=? and kind='error'", f.id)))
  assert.equal(f.state(), 'completed')
  return prompt
}

test('steering after a delivered peer answer resumes the same lead and applies the revision', async t => {
  const f = await fixture(t)
  f.answer(f.deliver())
  const answer = f.links()[0].answer
  assert.ok(answer)
  assert.throws(() => f.steer(f.worker.thread), /cannot|not found|unavailable|no longer|no matching|not available/i)
  f.steer()
  const task = resumed(f)
  assert.equal(task.conversationRevision, 2)
  const prompt = await runLead(f, task)
  assert.ok(prompt.includes(revised))
  assert.ok(prompt.includes(evidence))
  assert.equal(f.links()[0].answer, answer)
  assert.equal(f.p.one("select count(*) n from conversation_work_events where task=? and kind='steering_applied'", f.id).n, 1)
})

test('steering retires a cancelled child question and delivers its reason without reopening the card', async t => {
  const f = await fixture(t, 'multi')
  const { running } = f.deliver()
  const card = f.p.card(running, 'input', { question: 'Which chart version?' })
  f.p.tx(() => f.p.finish(running, 'waiting_for_input'))
  f.steer()
  assert.equal(f.p.one('select state from cards where id=?', card).state, 'cancelled')
  assert.equal(f.state(running.id), 'cancelled')
  assert.equal(f.links()[0].unavailable, retired)
  assert.equal(f.state(), 'waiting_for_teammate')
  assert.throws(() => f.p.tx(() => f.p.retry(running.id)))
  const answer = f.answer(f.deliver(1), true)
  assert.equal(f.p.one('select state from outbox where id=?', answer).state, 'attempting')
  const prompt = await runLead(f, resumed(f))
  assert.ok(prompt.includes(retired))
  assert.ok(prompt.includes(evidence))
  assert.ok(prompt.includes(revised))
})

test('steering one continuation preserves and answers the other question on the same root', async t => {
  const f = await fixture(t)
  const sibling = await fixture(t, 'single', false, false, { p: f.p, root: f.task.root })
  const waiting = (branch: typeof f) => {
    const delivery = branch.deliver()
    const { running } = delivery
    const id = f.p.tx(() => {
      const id = f.p.askOwner(running, 'Which chart version?')
      f.p.finish(running, 'waiting_for_input')
      return id
    })
    return { delivery, card: () => f.p.one('select c.*,t.thread from cards c join tasks t on t.id=c.task where c.id=?', id) }
  }
  const selected = waiting(f)
  const other = waiting(sibling)
  f.steer()
  assert.equal(other.card().state, 'pending')
  assert.equal(sibling.state(other.delivery.running.id), 'waiting_for_input')
  assert.equal(sibling.state(), 'waiting_for_teammate')
  assert.equal(sibling.links()[0].unavailable, null)
  assert.equal(selected.card().state, 'cancelled')
  assert.equal(f.state(selected.delivery.running.id), 'cancelled')
  assert.equal(f.links()[0].unavailable, retired)
  assert.throws(() => f.p.tx(() => f.p.answerAssignmentQuestion(selected.card(), 'Old version')), /already closed/)
  const updated = resumed(f)
  assert.equal(updated.conversationRevision, 2)
  const revisedPrompt = await runLead(f, updated)
  assert.ok(revisedPrompt.includes(revised))
  assert.ok(revisedPrompt.includes(retired))

  f.p.tx(() => f.p.answerAssignmentQuestion(other.card(), 'Current version'))
  assert.equal(other.card().state, 'submitted')
  const child = sibling.claim()!
  assert.equal(child.id, other.delivery.running.id)
  assert.equal(child.epoch, other.delivery.running.epoch + 1)
  sibling.answer({ ...other.delivery, running: child })
  const originalTask = resumed(sibling)
  assert.equal(originalTask.conversationRevision, 1)
  const originalPrompt = await runLead(sibling, originalTask)
  assert.ok(originalPrompt.includes(evidence))
  assert.ok(!originalPrompt.includes(revised))
  assert.ok(!originalPrompt.includes(retired))
  assert.equal(sibling.links()[0].unavailable, null)
  assert.equal(sibling.claim(), undefined)
})

test('blocked and interrupted children settle into a single continuation in every join shape', async t => {
  for (const shape of ['single', 'multi', 'work'] as const)
    for (const stopped of ['blocked', 'interrupted'] as const)
      await t.test(`${shape}: ${stopped}`, async t => {
        const f = await fixture(t, shape)
        const { running } = f.deliver()
        f.p.tx(() => f.p.finish(running, stopped))
        f.settle()
        assert.equal(f.links()[0].unavailable, `Specialist ${stopped}`)
        assert.equal(f.links()[0].answer, null)
        assert.equal(f.state(running.id), 'cancelled')
        if (shape === 'multi') {
          assert.equal(f.state(), 'waiting_for_teammate')
          f.answer(f.deliver(1))
        }
        const prompt = await runLead(f, resumed(f))
        assert.ok(prompt.includes(`Specialist ${stopped}`))
      })
})

test('revoked grants neither admit the child nor recover the existing denied branch', async t => {
  const denied = await fixture(t, 'single', true)
  assert.equal(denied.result.outcome, 'denied')
  assert.equal(denied.links().length, 0)
  const f = await fixture(t, 'single', false, true)
  const { running } = f.deliver()
  assert.equal(f.p.one('select read_only from consultation_steps where child=?', running.id).read_only, 1)
  f.p.tx(() => f.p.finish(running, 'interrupted'))
  f.denyWorker()
  f.settle()
  assert.equal(f.links()[0].unavailable, 'Access revoked')
  assert.equal(f.state(running.id), 'cancelled')
  const prompt = await runLead(f, resumed(f))
  assert.ok(prompt.includes('Access revoked'))
  assert.ok(!prompt.includes(evidence))
})

test('a read-only interrupted child can recover once without starting another consultation', async t => {
  const f = await fixture(t, 'single', false, true)
  const delivery = f.deliver()
  f.p.tx(() => f.p.finish(delivery.running, 'interrupted'))
  f.settle()
  f.settle()
  assert.equal(f.state(), 'waiting_for_teammate')
  assert.equal(f.links().length, 1)
  assert.equal(f.links()[0].unavailable, null)
  const child = f.claim()!
  assert.equal(child.id, delivery.running.id)
  assert.equal(child.epoch, delivery.running.epoch + 1)
  f.p.tx(() => f.p.finish(child, 'interrupted'))
  f.settle()
  assert.equal(f.links()[0].unavailable, 'Specialist interrupted')
  resumed(f)
})

test('an update continues the job after its teammates have finished', async t => {
  for (const state of ['completed', 'cancelled', 'blocked'] as const)
    await t.test(state, async t => {
      const f = await fixture(t)
      const other = f.p.task(f.task.root, f.lead.id, f.lead.thread, 'Continue with the earlier answer.', state)
      f.p.event(f.lead.thread, other, f.lead.id, 'text', { text: 'The Cobalt marker was already corrected.' })
      const sent = f.deliver()
      f.steer()
      f.answer(sent)
      const prompt = await runLead(f, resumed(f))
      assert.ok(prompt.includes(revised))
      const earlier = prompt.split('Earlier work on this assignment')[1]
      assert.ok(earlier?.includes(evidence))
      assert.equal(earlier.includes('The Cobalt marker was already corrected.'), state !== 'cancelled')
      assert.equal(f.p.rows("select 1 from events where task=? and json_extract(body,'$.text') like 'I saved your update%'", f.id).length, 0)
    })
})

test('an update waits for a teammate who is still working, then continues by itself', async t => {
  const f = await fixture(t)
  const other = f.p.task(f.task.root, f.second.id, f.second.thread, 'Check the legend.', 'running')
  const run = uuid()
  f.p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,evidence)
    values(?,'agent',?,'fixture',?,?,?,'computer.run','terminal','{}',?,'running','{}')`,
  run, f.second.id, uuid(), uuid(), f.task.root, Date.now())
  const sent = f.deliver()
  f.steer()
  f.answer(sent)
  f.settle()
  f.settle()
  assert.equal(f.state(), 'waiting_for_teammate')
  assert.equal(f.claim(), undefined)
  f.p.run("update kit_activity set outcome='ok',finished=? where id=?", Date.now(), run)
  f.p.run("update tasks set state='completed' where id=?", other)
  const prompt = await runLead(f, resumed(f))
  assert.ok(prompt.includes(revised))
})

test('an update still stops when a finished teammate left an action unconfirmed', async t => {
  const f = await fixture(t)
  const other = f.p.task(f.task.root, f.second.id, f.second.thread, 'Publish the chart.', 'running')
  f.p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence)
    values(?,'agent',?,'fixture',?,?,?,'computer.run','terminal','{}',?,?,'unknown','{}')`,
  uuid(), f.second.id, uuid(), uuid(), f.task.root, Date.now(), Date.now())
  const sent = f.deliver()
  f.steer()
  f.answer(sent)
  f.settle()
  assert.equal(f.state(), 'waiting_for_teammate')
  f.p.run("update tasks set state='completed' where id=?", other)
  f.settle()
  assert.equal(f.state(), 'interrupted')
  assert.equal(f.claim(), undefined)
})

test('a final consultation receipt does not bypass the uncertainty fence on revised work', async t => {
  const f = await fixture(t)
  const sent = f.deliver()
  recordConversationDelivery(f.p, f.id, 'external action', 'unverified', 'Check its receiving side')
  f.steer()
  assert.equal(f.state(), 'waiting_for_teammate')
  f.answer(sent)
  f.settle()
  assert.equal(f.state(), 'interrupted')
  assert.ok(f.links()[0].answer)
  assert.equal(f.claim(), undefined)
  assert.throws(() => f.p.tx(() => f.p.retry(f.id)), /Reconcile unconfirmed actions/)
})
