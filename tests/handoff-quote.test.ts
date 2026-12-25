import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { leadNote } from '../runtime/turn/request-prompt.ts'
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

test('an unshareable note refuses the handoff, unshareable success criteria alone do not', async (t) => {
  const { call, count, withhold } = fixture(t)
  withhold()
  const noted = await call('Ridge', 'Stop the chamber legend overlapping.', { note: 'Only touch the legend.' })
  assert.equal(noted.outcome, 'denied', noted.summary)
  assert.match(noted.summary, /may not receive/)
  assert.equal(count(), 0)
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
