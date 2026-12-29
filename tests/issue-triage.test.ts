import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { workBrief } from '../runtime/work-handoffs.ts'
import { type Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { handoff } from './fixtures/handoff.ts'
import { tempPack } from './fixtures/pack.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'

const url = 'https://github.com/example/project/issues/7'
const topic = 'Triage the sidebar report.'
const request = topic + ' See ' + url
const ask = { member: 'Tally', focus: 'recommendation', mode: 'assign', issueTarget: url }

function triage(t: TestContext, text = request) {
  const pack = tempPack(t, { agents: ['Dibs', 'Tally', 'Bolt'] })
  const { p, threads } = pack
  const members = ['Tally', 'Bolt'].map((name) => ({
    name,
    id: String(p.one('select owner from threads where id=?', threads[name]).owner),
  }))
  p.message(threads.Dibs, text)
  let task = p.claim()!,
    run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, task.thread, task.id)
  const principal = () => agentPrincipal(pack.p, task, run, members)
  const record = (tool = 'github.issues', link = url) => {
    const id = randomUUID()
    p.run(
      "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,?,?,?,?,?,'GitHub CLI',1,1,'ok')",
      id,
      task.owner,
      task.owner,
      task.thread,
      run,
      task.root,
      tool,
    )
    p.run('insert into kit_provenance values(?,?)', id, JSON.stringify([link]))
  }
  return {
    p,
    recipient: members[0].id,
    record,
    restart: () => {
      const resumed = pack.reopen()
      resumed.retry(task.id)
      const next = resumed.claim()!
      assert.equal(next.id, task.id)
      task = next
      run = randomUUID()
      resumed.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, task.thread, task.id)
      return resumed
    },
    send: (args: Row) => invoke(pack.p, principal(), 'team.consult', args),
    check: async (input: Row) =>
      ((await invoke(pack.p, principal(), 'toolkit.check', { tool: 'team.consult', input })).data as Row).status,
  }
}

test('repeating the owner issue with or without issueTarget reuses one question after restart', async (t) => {
  const f = triage(t)
  const args = { ...ask, topic: request }
  assert.equal(await f.check(args), 'ready')
  assert.equal(f.p.rows('select * from consultations').length, 0)
  const response = await f.send(args)
  assert.equal(response.outcome, 'ok', response.summary)
  const child = (response.data as Row).child
  const p = f.restart()
  const retry = await f.send({ ...args, issueTarget: undefined })
  assert.equal((retry.data as Row)?.child, child, retry.summary)
  const [{ body }] = p.rows("select body from outbox where json_extract(body,'$.task')=?", child)
  const question = JSON.parse(body)
  assert.equal(question.to, f.recipient)
  p.receive(question.to, p.one('select peer from agents where id=?', question.from).peer, question)
  assert.equal(p.rows('select * from consultations').length, 1)
  assert.equal(
    p.one('select input from tasks where id=?', child).input,
    'What would you recommend for “' + request + '”?',
  )
})

test('personal issue triage preserves a separate quoted instruction and original URL casing', async (t) => {
  const original = url.replace('example', 'Example')
  const f = triage(t, topic + ' ' + original)
  for (const input of [
    { ...ask, topic },
    { ...ask, member: 'Bolt' },
  ]) {
    const result = await f.send(input)
    assert.equal(result.outcome, 'ok', result.summary)
    const question = f.p.one('select input from tasks where id=?', (result.data as Row).child).input
    assert.ok(question.includes(original))
    if (input.member === 'Tally') assert.ok(question.includes(topic))
  }
})

test('shared issue triage keeps distinct receipts revocable and does not request implementation', async (t) => {
  const f = triage(t, topic)
  const other = url + '0'
  f.record()
  f.record('github.issues', other)
  for (const link of [url, other]) {
    const args = { ...ask, issueTarget: link }
    assert.equal(await f.check(args), 'ready')
    const result = await f.send(args)
    assert.equal(result.outcome, 'ok', result.summary)
    const { child } = result.data as Row
    const brief = workBrief(f.p, child, f.recipient)!
    assert.ok(brief.evidence.some((e) => e.id === link))
    assert.ok(!brief.question.includes(link))
    assert.equal(f.p.one('select read_only from consultation_steps where child=?', child).read_only, 1)
  }
  const children = f.p.rows('select child from consultations')
  assert.equal(children.length, 2)
  f.p.run("insert into kit_denials values(?,'github.issues')", f.recipient)
  for (const { child } of children) assert.equal(workBrief(f.p, child, f.recipient), undefined)
  assert.equal((await f.send(ask)).outcome, 'denied')
})

test('only an issue just filed by this task offers automatic lookup for a missing receipt', async (t) => {
  const f = triage(t, topic)
  assert.equal(await f.check(ask), 'denied')
  f.record('github.create_issue', url + '0')
  assert.equal(await f.check(ask), 'denied')
  f.record('github.create_issue')
  assert.equal(await f.check(ask), 'needs_action')
  f.record()
  assert.equal(await f.check(ask), 'ready')
  assert.equal(f.p.rows('select * from consultations').length, 0)
})

test('a bad additional target sends nothing and a corrected batch sends once to each recipient', async (t) => {
  const f = triage(t)
  const second = { member: 'Bolt', topic: request, focus: 'recommendation' }
  for (const link of [url + '0', url.replace('issues', 'pull'), url.replace('example', 'other')]) {
    const args = { ...ask, additional: [{ ...second, issueTarget: link }] }
    assert.equal(await f.check(args), 'failed')
    assert.equal((await f.send(args)).outcome, 'failed')
    assert.equal(f.p.rows('select * from consultations').length, 0)
  }
  const result = await f.send({ ...ask, additional: [{ ...second, issueTarget: url }] })
  assert.equal(result.outcome, 'ok', result.summary)
  assert.equal(f.p.rows('select * from consultations').length, 2)
})

test('a dependency can ask about the exact shared issue once and wait within its chain', async (t) => {
  const f = await handoff(t, ['Scout'], request)
  const args = { ...ask, member: 'Scout', topic: request }
  for (const bad of [{ issueTarget: url + '0' }, { focus: 'implement' }, { member: 'Lead' }]) {
    const blocked = await f.call('team.consult', { ...args, ...bad })
    assert.notEqual(blocked.outcome, 'ok', blocked.summary)
    assert.equal(f.p.rows('select * from consultations where continuation=?', f.child).length, 0)
  }
  const check = await f.call('toolkit.check', { tool: 'team.consult', input: args })
  assert.equal((check.data as Row)?.status, 'ready', JSON.stringify(check.data))
  const result = await f.call('team.consult', args)
  assert.equal(result.outcome, 'ok', result.summary)
  const { child } = result.data as Row
  const item = f.p.one(
    'select t.parent,t.root,t.input,c.continuation from tasks t join consultations c on c.child=t.id where t.id=?',
    child,
  )
  assert.equal(item.parent, f.child)
  assert.equal(item.continuation, f.child)
  assert.equal(item.root, f.p.one('select root from tasks where id=?', f.id).root)
  assert.ok(item.input.includes(request))
  assert.equal(f.p.rows('select * from background_assignments where child=?', child).length, 0)
})

function approvedTriage(t: TestContext, answer: string, plan = 'Ask Tally to assess ' + url, card = false) {
  const { p, threads } = tempPack(t, { agents: ['Dibs', 'Tally', 'Bolt'] })
  const owner = (thread: string) => p.one('select owner from threads where id=?', thread).owner
  const previous = p.message(threads.Dibs, 'Propose a triage plan.')
  let event: string | undefined
  if (card) {
    const opened = p.claim()!
    const id = p.askOwner(opened, plan, [])
    p.run("update tasks set state='waiting_for_input' where id=?", previous)
    p.answerAssignmentQuestion(p.one('select *, ? as thread from cards where id=?', threads.Dibs, id), answer)
  } else {
    p.run("update tasks set state='completed' where id=?", previous)
    event = p.event(threads.Dibs, previous, owner(threads.Dibs), 'text', { text: plan })
    p.message(threads.Dibs, answer)
  }
  const task = p.claim()!,
    run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, task.thread, task.id)
  const c = agentPrincipal(
    p,
    task,
    run,
    ['Tally', 'Bolt'].map((name) => ({ name, id: owner(threads[name]) })),
  )
  return { p, c, event }
}

test('the verified plan supplies the issue without a second check of the approval wording', async (t) => {
  for (const answer of [
    'Yes please',
    "Yes let's do it",
    'Yes, please focus on the crash on iPhone',
    'Yes, please verify the iPhone crash in ' + url,
  ]) {
    const { p, c } = approvedTriage(t, answer)
    const result = await invoke(p, c, 'team.consult', ask)
    assert.equal(result.outcome, 'ok', result.summary)
    const question = p.one('select input from tasks where id=?', (result.data as Row).child).input
    assert.ok(question.includes('Ask Tally to assess ' + url))
    assert.ok(question.includes(answer))
  }
})

test('an approved question card carries the owner’s refinement with its plan', async (t) => {
  const answer = 'Yes, please check the iPhone crash.'
  const plan = 'Ask Tally to assess ' + url
  const { p, c } = approvedTriage(t, answer, plan, true)
  const result = await invoke(p, c, 'team.consult', ask)
  assert.equal(result.outcome, 'ok', result.summary)
  const question = p.one('select input from tasks where id=?', (result.data as Row).child).input
  assert.ok(question.includes(plan))
  assert.ok(question.includes('check the iPhone crash'))
})

test('refused and ambiguous plans cannot supply the issue', async (t) => {
  for (const [answer, plan] of [
    ['No', 'Ask Tally to assess ' + url],
    ['Yes, please keep this private.', 'Ask Tally to assess ' + url],
    ['Yes, please ask Bolt to assess it.', 'Ask Tally to assess ' + url],
    ['Yes, please focus on ' + url + '0', 'Ask Tally to assess ' + url],
    ['Yes please', 'Ask Tally and Bolt to assess ' + url],
    ['Yes please', 'Ask Tally to assess ' + url + ' and ' + url + '0'],
  ]) {
    const { p, c } = approvedTriage(t, answer, plan)
    ownerLimit(p, 'keep this private')
    const result = await invoke(p, c, 'team.consult', ask)
    assert.notEqual(result.outcome, 'ok')
    assert.equal(p.rows('select 1 from consultations').length, 0)
  }
})

test('a short approval cannot select another issue, another recipient or a hidden plan', async (t) => {
  const { p, c, event } = approvedTriage(t, 'Yes.')
  for (const input of [
    { ...ask, member: 'Bolt' },
    { ...ask, issueTarget: url + '0' },
  ]) {
    const result = await invoke(p, c, 'team.consult', input)
    assert.notEqual(result.outcome, 'ok')
  }
  assert.ok(event)
  p.run('insert into hidden_messages(event) values(?)', event)
  assert.notEqual((await invoke(p, c, 'team.consult', ask)).outcome, 'ok')
  assert.equal(p.rows('select 1 from consultations').length, 0)
})

test('a quoted part of a plan keeps the owner’s refinement and cannot override a changed recipient', async (t) => {
  const passage = 'Ask Tally to assess ' + url
  const plan = 'I read the report. ' + passage + ' today.'
  const input = { ...ask, topic: passage }
  const answer = 'Yes, please focus on the crash on iPhone'
  const { p, c } = approvedTriage(t, answer, plan)
  const result = await invoke(p, c, 'team.consult', input)
  assert.equal(result.outcome, 'ok', result.summary)
  const question = p.one('select input from tasks where id=?', (result.data as Row).child).input
  assert.ok(question.includes(passage))
  assert.ok(question.includes(answer))
  assert.ok(!question.includes('I read the report.'))
  for (const changed of ['Yes, please ask Bolt to assess it.', 'Yes, please keep this private.']) {
    const other = approvedTriage(t, changed, plan)
    ownerLimit(other.p, 'keep this private')
    const refused = await invoke(other.p, other.c, 'team.consult', input)
    assert.equal(refused.outcome, 'denied')
    assert.equal(other.p.rows('select 1 from consultations').length, 0)
  }
})
