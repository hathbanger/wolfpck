import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
    withhold: () => p.run('update segments set manifest=? where id=?', '{"privatePeerReply":1}', run),
  }
}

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
