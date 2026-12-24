import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { chiefIntakeOptions, chiefIntake } from '../runtime/chief-intake.ts'
import { invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { binding, directMessage, fixture, openBoth } from './fixtures/workshop-permissions.ts'

test('original forwarded CLI failures give Chief an actionable owner selection without disclosing diagnostics or granting it', async (t) => {
  const { w, center, claim, member, call } = fixture(t)
  const scout = w.agent('Scout', 'Review installed plugins', 'S', binding)
  const task = claim(w, directMessage(w, scout, 'Read the plugin catalog and inventory.'))
  for (const operation of ['catalog', 'list']) {
    const failed = await invoke(w, task.principal, 'computer.run', {
      command: 'node',
      args: ['/unavailable/server/ctl.ts', 'ext', operation, '--json'],
      location: 'inputs',
    })
    assert.notEqual(failed.outcome, 'ok')
  }
  const event = w.event(scout, task.task.id, member(w, scout), 'text', {
    text: 'Blocked. Live catalog and inventory still need read-only access.',
  })
  w.finish(task.task, 'completed')
  const ref = { pack: w.id, linkedMessage: { thread: scout, event } }
  const { revision } = chiefIntakeOptions(w, center, ref)!
  const intake = chiefIntake(w, center, {
    ...ref,
    revision,
    key: uuid(),
    text: 'Will you please help us resolve this access issue w latch?',
  })
  const lead = claim(center, intake.task)
  const opened = await call(center, lead.principal, {
    action: 'request',
    pack: 'Workshop',
    member: 'Scout',
    request: 'Resolve both live reads.',
  })
  assert.equal(opened.outcome, 'ok', opened.summary)
  center.finish(lead.task, 'completed')
  const delivery = claim(w, (opened.data as Row).task)
  const report = await call(w, delivery.principal, { action: 'report', request: 'private diagnostic' })
  assert.equal(report.outcome, 'ok', report.summary)
  const update = center.one(
    "select json_extract(body,'$.text') text from events where task=? and json_extract(body,'$.permissionCase')=?",
    lead.task.id,
    (opened.data as Row).case,
  )
  assert.ok(update.text.includes(openBoth), update.text)
  assert.doesNotMatch(update.text, /private diagnostic|unavailable|server\/ctl/)
  assert.equal(w.one('select count(*) n from workshop_plugin_reads').n, 0)
})
