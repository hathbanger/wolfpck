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
import { consultationBlock } from '../runtime/goal-consultation.ts'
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
  const { call, count, p } = fixture(t, `Finish ${url} and check the labels.`)
  const result = await call('Probe', 'check the labels', { focus: 'review', reviewTarget: url })
  assert.equal(result.outcome, 'denied', result.summary)
  assert.equal(count(), 0)
  assert.equal(p.rows('select 1 from outbox').length, 0)
  assert.match(result.summary, /feedback only.*omit reviewTarget/i)
  assert.match(result.summary, /owner.*name the specialist.*PR.*post/i)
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
  const outside = await call('Probe', 'You decide what merges.', {
    focus: 'review',
    reviewTarget: 'https://github.com/elsewhere/project/pull/7',
  })
  assert.equal(outside.outcome, 'denied', outside.summary)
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

test('a changed or stale source quote creates no teammate task', async (t) => {
  const { call, count } = fixture(t)
  for (const topic of ['“Stop the chamber legend flickering.”', '"Where are we on the old launch?"', earlier]) {
    const sent = await call('Probe', topic)
    assert.equal(sent.outcome, 'denied', sent.summary)
    assert.match(sent.summary, /does not match the current request/)
  }
  assert.equal(count(), 0)
  const current = await call('Probe', '“Stop the chamber legend overlapping.”')
  assert.equal(current.outcome, 'ok', current.summary)
})

test('an unshareable note stays with the lead while an exact quote is still delivered', async (t) => {
  const { p, call, count, withhold } = fixture(t)
  withhold()
  const quote = 'Stop the chamber legend overlapping.'
  // Limits on a change must not disappear, and neither may wording that replaced the quote.
  const build = await call('Ridge', quote, { note: 'Only touch the legend.', focus: 'implement' })
  assert.equal(build.outcome, 'denied', build.summary)
  const reworded = await call('Ridge', 'Please look at how the chamber legend is overlapping')
  assert.equal(reworded.outcome, 'denied', reworded.summary)
  assert.ok(reworded.summary.includes('as topic: ' + JSON.stringify(quote)), reworded.summary)
  assert.equal(count(), 0)
  const noted = await call('Probe', quote, { note: 'Background from a private file.' })
  assert.equal(noted.outcome, 'ok', noted.summary)
  assert.match(String((noted.data as Row).notice), /note was not shared/)
  const child = String((noted.data as Row).child)
  assert.ok(p.one('select input from tasks where id=?', child).input.includes(quote))
  for (const { body } of p.rows('select body from outbox union all select body from events where task=?', child))
    assert.doesNotMatch(body, /private file/)
  const exact = await call('Ridge', 'Stop the chamber legend overlapping.', { success: 'A passing legend check.' })
  assert.equal(exact.outcome, 'ok', exact.summary)
  assert.match(String((exact.data as Row).notice), /note was not shared/)
})

test('a lead can ask for a private reply, but a confidence stays out of the note', async (t) => {
  const { p, call } = fixture(t)
  const quote = 'Stop the chamber legend overlapping.'
  const brief = (sent: Awaited<ReturnType<typeof call>>) => {
    assert.equal(sent.outcome, 'ok', sent.summary)
    const child = String((sent.data as Row).child)
    return p
      .rows('select body from outbox union all select body from events where task=?', child)
      .map((row) => row.body)
      .join('\n')
  }
  assert.match(
    brief(await call('Probe', quote, { note: 'Reply privately with the earlier test receipt.' })),
    /earlier test receipt/,
  )
  const held = await call('Scout', quote, { note: 'Robin told me privately that the launch slips.' })
  assert.doesNotMatch(brief(held), /launch slips/)
  assert.match(String((held.data as Row).notice), /note was not shared/)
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
  assert.equal(leadNote(p, unlinked), '')
  for (const { body } of p.rows('select body from outbox union all select body from events where task=?', unlinked))
    assert.doesNotMatch(body, /Private finding|pull\/\d/)
  const sent = await call('Probe', quote, { note })
  assert.equal(sent.outcome, 'ok', sent.summary)
  const child = String((sent.data as Row).child)
  assert.ok(leadNote(p, child).endsWith(JSON.stringify(`Pull requests this is about: ${pull(7)}, ${pull(8)}`)))
  assert.match(String((sent.data as Row).notice), /links from your quoted passage/)
  for (const { body } of p.rows('select body from outbox union all select body from events where task=?', child))
    assert.doesNotMatch(body, /Private finding|pull\/(?:9|11|12|13)\b/)
  // A teammate without GitHub access is not given the links.
  p.run("insert into kit_denials(member,resource) select id,'github.issue_update' from agents where name='Ridge'")
  const denied = await call('Ridge', quote, { note })
  assert.equal(denied.outcome, 'ok', denied.summary)
  assert.equal(leadNote(p, String((denied.data as Row).child)), '')
  // Limits on a change are still refused, not dropped.
  const build = await call('Ridge', quote, { note: 'Only touch #7.', focus: 'implement' })
  assert.equal(build.outcome, 'denied', build.summary)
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
  const kept = await call('Scout', 'Stop the chamber legend overlapping.', {
    note: 'Keep the findings within this conversation. ' + note,
  })
  assert.doesNotMatch(leadNote(p, String((kept.data as Row).child)), /clips four labels/)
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

test('deliverables that are useful alone do not make the job solo work', () => {
  assert.equal(consultationBlock('Ask Probe to help. Open several small PRs, each useful alone.', 'Lead'), undefined)
  assert.equal(consultationBlock('Open several PRs, each useful alone. Do this alone.', 'Lead'), 'solo')
  assert.equal(consultationBlock('Each of you work alone.', 'Lead'), 'solo')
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
    assert.equal(leadNote(p, child), '')
    for (const { body } of p.rows('select body from outbox union all select body from events where task=?', child))
      assert.doesNotMatch(String(body), /pull\/9|Private finding|Also private/)
    if (member === 'Probe') t.diagnostic('handed over')
  }
  assert.ok(p.rows('select 1 from consultations').length, 'at least one handoff reached the teammate')
})
