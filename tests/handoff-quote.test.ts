import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrations } from '../runtime/migrations.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { leadNote } from '../runtime/turn/request-prompt.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'
import { handoff } from './fixtures/handoff.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }
const request = 'Stop the chamber legend overlapping. Also, where are we on launch status?'
const earlier = 'Delete the old chamber renderer today.'

function fixture(t: TestContext, message = request) {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-brief-'))
  const p = new Pack(dir, randomUUID(), 'Product')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Lead', 'Helper', 'L', binding)
  const members = ['Probe', 'Scout', 'Ridge'].map((name) => ({
    name,
    id: String(p.one('select owner from threads where id=?', p.agent(name, 'Helper', name[0], binding)).owner),
  }))
  const old = p.message(thread, earlier)
  p.run("update tasks set state='completed' where id=?", old)
  p.message(thread, message)
  ownerLimit(p)
  const task = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  const c = agentPrincipal(p, task, run, members)
  return {
    p,
    call: (member: string, topic?: string, extra = {}) =>
      invoke(p, c, 'team.consult', { member, focus: 'fact', mode: 'assign', ...(topic ? { topic } : {}), ...extra }),
    count: () => p.rows('select 1 from consultations').length,
    seen: (url: string, home: boolean, by = String(task.id)) =>
      p.run('insert into consultation_pr_targets values(?,?,?,0,?)', by, url, 'a'.repeat(40), +home),
    old,
    withhold: () => p.run('update segments set manifest=? where id=?', '{"privatePeerReply":1,"heldMessage":1}', run),
  }
}

test('review handoff distinguishes private feedback from permission to publish', async (t) => {
  const url = 'https://github.com/example/project/pull/42'
  const { call, p } = fixture(t, `Finish ${url} and check the labels.`)
  const asked = await call('Scout', 'check the labels', { focus: 'review', reviewTarget: url })
  assert.equal(asked.outcome, 'ok', asked.summary)
  assert.match(String((asked.data as Row).notice), /private feedback only/)
  assert.match(leadNote(p, String((asked.data as Row).child)), /Do not post on GitHub/)
  assert.equal(p.rows('select 1 from consultation_pr_reviews').length, 0, 'no right to post')
  const feedback = await call('Probe', `Finish ${url} and check the labels.`, { focus: 'review' })
  assert.equal(feedback.outcome, 'ok', feedback.summary)
  const child = String((feedback.data as Row).child)
  assert.equal(p.rows('select 1 from consultation_pr_reviews where child=?', child).length, 0)
  const envelope = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
  p.receive(envelope.to, p.one('select peer from agents where id=?', envelope.from).peer, envelope)
  assert.ok(p.one('select input from tasks where id=?', child).input.includes(url))
})

test('a review nobody may post still reaches the teammate as private feedback', async (t) => {
  const url = 'https://github.com/example/project/pull/42'
  const { call, p, seen } = fixture(t, 'You decide what merges. I am stepping back.')
  seen('https://github.com/elsewhere/project/pull/7', false)
  const outside = await call('Scout', 'You decide what merges.', {
    focus: 'review',
    reviewTarget: 'https://github.com/elsewhere/project/pull/7',
  })
  assert.equal(outside.outcome, 'ok', outside.summary)
  assert.equal(p.rows('select 1 from consultation_pr_reviews').length, 0, 'no right to post')
  seen(url, true)
  const sent = await call('Probe', 'You decide what merges.', { focus: 'review', reviewTarget: url })
  assert.equal(sent.outcome, 'ok', sent.summary)
  assert.match(String((sent.data as Row).notice), /private feedback only/)
  const child = String((sent.data as Row).child)
  assert.equal(p.rows('select 1 from consultation_pr_reviews where child=?', child).length, 0, 'no right to post')
  assert.equal(p.one('select read_only from consultation_steps where child=?', child).read_only, 1)
  const envelope = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
  p.receive(envelope.to, p.one('select peer from agents where id=?', envelope.from).peer, envelope)
  const received = p.one('select input from tasks where id=?', child).input
  assert.ok(received.includes(url) && /private feedback/.test(received), received)
})

test('wording the owner never wrote travels as the lead’s, never as a quote', async (t) => {
  const { p, call } = fixture(t)
  for (const [member, topic] of [
    ['Probe', '“Stop the chamber legend flickering.”'],
    ['Scout', earlier],
  ] as const) {
    const sent = await call(member, topic)
    assert.equal(sent.outcome, 'ok', sent.summary)
    const child = String((sent.data as Row).child)
    assert.ok(!p.one('select input from tasks where id=?', child).input.includes(topic))
    const [lead, owner] = leadNote(p, child).split("The owner's own messages")
    assert.ok(lead!.includes(topic))
    assert.ok(owner!.includes('Stop the chamber legend overlapping') && !owner!.includes(topic))
  }
  const current = await call('Ridge', 'Stop the chamber legend overlapping.')
  assert.equal(current.outcome, 'ok', current.summary)
  assert.match(p.one('select input from tasks where id=?', (current.data as Row).child).input, /“Stop the chamber/)
})

test('an unshareable note stays with the lead while the owner’s words are still delivered', async (t) => {
  const { p, call, withhold } = fixture(t)
  withhold()
  const quote = 'Stop the chamber legend overlapping.'
  const build = await call('Ridge', quote, { note: 'Only touch the private file.', focus: 'implement' })
  const reworded = await call('Scout', 'Please look at the private file about the chamber legend')
  const noted = await call('Probe', quote, { note: 'Background from a private file.' })
  for (const sent of [build, reworded, noted]) {
    assert.equal(sent.outcome, 'ok', sent.summary)
    assert.match(String((sent.data as Row).notice), /wording was not shared/)
    const child = String((sent.data as Row).child)
    assert.ok((p.one('select input from tasks where id=?', child).input + leadNote(p, child)).includes(quote))
    for (const { body } of p.rows('select body from outbox union all select body from events where task=?', child))
      assert.doesNotMatch(body, /private file/)
  }
  assert.match(leadNote(p, String((build.data as Row).child)), /may not receive.*reading only/)
})

test('only the passage a teammate is sent adds links to recorded pull requests, never a withheld note', async (t) => {
  const quote = 'Compare #7 and #8 with #11, #12 and #13.'
  const { p, call, seen, old, withhold } = fixture(t, request + ' ' + quote)
  const pull = (n: number, repo = 'example/product') => `https://github.com/${repo}/pull/${n}`
  seen(pull(7), true)
  seen(pull(8), true)
  seen(pull(9), true)
  seen(pull(11, 'someone/else'), false)
  seen(pull(12), true, old)
  withhold()
  const note = `Private finding about #7 and ${pull(9)}.`
  const plain = await call('Scout', 'Stop the chamber legend overlapping.', { note })
  assert.equal(plain.outcome, 'ok', plain.summary)
  const unlinked = String((plain.data as Row).child)
  assert.doesNotMatch(leadNote(p, unlinked), /Lead's wording/)
  for (const { body } of p.rows('select body from outbox union all select body from events where task=?', unlinked))
    assert.doesNotMatch(body, /Private finding|pull\/\d/)
  const sent = await call('Probe', quote, { note })
  assert.equal(sent.outcome, 'ok', sent.summary)
  const child = String((sent.data as Row).child)
  assert.ok(leadNote(p, child).includes(JSON.stringify(`Pull requests this is about: ${pull(7)}, ${pull(8)}`)))
  assert.match(String((sent.data as Row).notice), /links from your quoted passage/)
  for (const { body } of p.rows('select body from outbox union all select body from events where task=?', child))
    assert.doesNotMatch(body, /Private finding|pull\/(?:9|11|12|13)\b/)
  // A teammate without GitHub access is not given the links.
  p.run("insert into kit_denials(member,resource) select id,'github.issue_update' from agents where name='Ridge'")
  const denied = await call('Ridge', quote, { note })
  assert.equal(denied.outcome, 'ok', denied.summary)
  assert.doesNotMatch(leadNote(p, String((denied.data as Row).child)), /Lead's wording|\/pull\//)
})

test('notes from private notebooks and test tools reach a teammate, within that teammate’s own limits', async (t) => {
  const { p, call } = fixture(t)
  const note = 'Focus clips four labels in the narrow window.'
  p.run("update segments set manifest=json_set(manifest,'$.privateRevision','note','$.privatePeerReply',1)")
  const run = String(p.one('select id from segments order by rowid desc limit 1').id)
  const owner = String(p.one('select t.owner from tasks t join segments s on s.task=t.id where s.id=?', run).owner)
  p.run('insert into kit_exposure(context,member,resource,epoch) values(?,?,?,0)', run, owner, 'desktop.verify')
  p.run('insert into kit_exposure(context,member,resource,epoch) values(?,?,?,0)', run, owner, 'sentry.issues')
  assert.ok(
    p.rows(
      "select 1 from kit_denials where resource='desktop.verify' and member=(select id from agents where name='Probe')",
    ).length,
  )
  p.run("insert into kit_denials(member,resource) select id,'sentry.issues' from agents where name='Ridge'")
  const sent = await call('Probe', 'Stop the chamber legend overlapping.', { note })
  assert.equal(sent.outcome, 'ok', sent.summary)
  assert.match(leadNote(p, String((sent.data as Row).child)), /clips four labels/)
  const limited = await call('Ridge', 'Stop the chamber legend overlapping.', { note })
  assert.doesNotMatch(leadNote(p, String((limited.data as Row).child)), /clips four labels/)
})

test('upgrading keeps messages meant for one person held and frees an agent’s own notes', (t) => {
  const { p } = fixture(t)
  const own = String(p.one('select id from segments order by rowid desc limit 1').id)
  const { thread, task } = p.one('select thread,task from segments where id=?', own)
  const sent = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', sent, thread, task, '{}')
  p.run("update segments set manifest=json_set(manifest,'$.privatePeerReply',1) where id in (?,?)", own, sent)
  const columns = p.rows('pragma table_info(kit_activity)').filter((c) => c.notnull || c.name === 'run')
  const values = { tool: 'connections.send', run: sent, outcome: 'ok', at: 1 } as Row
  p.run(
    `insert into kit_activity(${columns.map((c) => c.name)}) values(${columns.map(() => '?')})`,
    ...columns.map((c) => values[c.name] ?? 'x'),
  )
  migrations['held-messages'].up(p)
  const held = (id: string) =>
    p.one("select json_extract(manifest,'$.heldMessage') held from segments where id=?", id).held
  assert.equal(held(sent), 1)
  assert.equal(held(own), null)
})

test('an issue handoff keeps unquoted wording as the lead’s note', async (t) => {
  const url = 'https://github.com/example/project/issues/7'
  const { p, call } = fixture(t, 'Please implement ' + url)
  const sent = await call('Probe', 'Keep the refusal visible to the lead', { focus: 'implement', issueTarget: url })
  assert.equal(sent.outcome, 'ok', sent.summary)
  const child = String((sent.data as Row).child)
  assert.doesNotMatch(p.one('select input from tasks where id=?', child).input, /refusal visible/)
  assert.match(leadNote(p, child), /Keep the refusal visible to the lead/)
})

test('background work asked for inside a received assignment becomes one question that waits', async (t) => {
  const f = await handoff(t, ['Scout'])
  const input = { member: 'Scout', topic: 'Fix the failing chart test.', focus: 'fact', mode: 'assign' }
  const sent = await f.call('team.consult', input)
  assert.equal(sent.outcome, 'ok', sent.summary)
  assert.match(sent.summary, /Queued a question/)
  assert.match(String((sent.data as Row).notice), /ask and wait/)
  const child = String((sent.data as Row).child)
  assert.equal(f.p.rows('select 1 from background_assignments where child=?', child).length, 0)
  assert.equal(f.p.one('select continuation from consultations where child=?', child).continuation, f.child)
  const several = await f.call('team.consult', { ...input, additional: [{ ...input, mode: undefined }] })
  assert.notEqual(several.outcome, 'ok', several.summary)
})

test('an issue handoff never links a pull request that only the lead’s withheld wording names', async (t) => {
  const url = 'https://github.com/example/project/issues/7'
  const pull = 'https://github.com/example/project/pull/9'
  const { p, call, seen, withhold } = fixture(t, 'Please implement ' + url)
  seen(pull, true)
  withhold()
  for (const [member, topic] of [
    ['Probe', 'Private finding about #9'],
    ['Scout', pull],
  ]) {
    const sent = await call(member, topic, { focus: 'implement', issueTarget: url, note: 'Also private.' })
    if (sent.outcome !== 'ok') continue
    const child = String((sent.data as Row).child)
    assert.doesNotMatch(leadNote(p, child), /Lead's wording/)
    for (const { body } of p.rows('select body from outbox union all select body from events where task=?', child))
      assert.doesNotMatch(String(body), /pull\/9|Private finding|Also private/)
    if (member === 'Probe') t.diagnostic('handed over')
  }
  assert.ok(p.rows('select 1 from consultations').length, 'at least one handoff reached the teammate')
})
