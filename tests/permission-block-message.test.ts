import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { fixture } from './fixtures/workshop-permissions.ts'

const diagnostic = 'private-diagnostic-marker from the operator log'

async function blocked(
  t: TestContext,
  params: Row,
  {
    finishAffected = false,
    earlierTask = false,
    report = {},
    thenReport = false,
  }: { finishAffected?: boolean; earlierTask?: boolean; report?: Row; thenReport?: boolean } = {},
) {
  const f = fixture(t),
    { pack, worker, alpha, w, claim, call, request } = f
  const member = f.member(pack, worker)
  await toolkitCommand(pack, 'toolkitAccess', { member, resource: 'pack.query', enabled: false })
  if (earlierTask) {
    const other = claim(pack, pack.message(worker, 'Check 7 other fixture records.'))
    const denied = await invoke(pack, other.principal, 'pack.query', { sql: 'select 7 as fixture_count' })
    assert.equal(denied.outcome, 'denied')
    pack.finish(other.task, 'completed')
  }
  const affected = claim(pack, pack.message(worker, 'Check 42 fixture records.'))
  assert.equal(
    (await invoke(pack, affected.principal, 'pack.query', { sql: 'select 42 as fixture_count' })).outcome,
    'denied',
  )
  if (finishAffected) pack.finish(affected.task, 'completed')
  const { data, src } = await request(pack, alpha, 'Ask Latch to restore the missing grant to Rook.', {
    pack: pack.id,
    ...params,
  })
  const delivery = claim(w, data.task)
  const reported = await call(w, delivery.principal, { action: 'report', request: diagnostic, ...report })
  assert.equal(reported.outcome, 'ok', reported.summary)
  if (thenReport) {
    const again = await call(w, delivery.principal, { action: 'report', request: diagnostic })
    assert.equal(again.outcome, 'ok', again.summary)
  }
  const messages = pack
    .rows(
      "select json_extract(body,'$.text') text from events where thread=? and json_extract(body,'$.permissionCase')=?",
      src.task.thread,
      data.case,
    )
    .map((row) => String(row.text))
  assert.equal(messages.length, 1)
  assert.ok(!messages[0].includes('private-diagnostic-marker'))
  return messages[0]
}

const expected =
  'Latch · Blocked action: pack.query for Rook. Reason: it is turned off for Rook. The affected task is still running. The permission case is blocked. Your next step: ask Latch to review what still blocks it. No retry message was sent.'

test('a blocked permission case names the action, reason, task progress and who acts', async (t) => {
  assert.equal(await blocked(t, { member: 'Rook', resource: 'pack.query' }), expected)
})

test('an inspection-only block says no action is needed and does not claim a finished task ran the action', async (t) => {
  assert.equal(
    await blocked(t, { member: 'Rook', resource: 'pack.query', mode: 'inspect' }, { finishAffected: true }),
    'Latch · Blocked action: pack.query for Rook. Reason: it is turned off for Rook. The affected task has finished, which does not show that the blocked action ran. Inspection only. If you want it fixed, ask the Workshop Alpha to assign it. Otherwise no action is needed. No retry message was sent.',
  )
})

test('a case opened without an operation uses the one Latch names on its report', async (t) => {
  assert.equal(await blocked(t, {}, { report: { member: 'Rook', resource: 'pack.query' } }), expected)
})

test('the same denial in two tasks does not pick one of them for progress', async (t) => {
  assert.equal(
    await blocked(t, { member: 'Rook', resource: 'pack.query' }, { earlierTask: true }),
    expected.replace('The affected task is still running.', 'Whether the affected task continued is not recorded.'),
  )
})

test('a missing or unknown operation is reported as not recorded', async (t) => {
  const unknown =
    /^Latch \u00b7 Blocked action: not recorded\. Reason: not recorded\. Whether the affected task continued is not recorded\./
  assert.match(await blocked(t, {}), unknown)
  assert.match(await blocked(t, {}, { report: { member: 'Rook', resource: 'private made-up text' } }), unknown)
})

test('an engineering handoff names the block, needs nothing from the reader and posts once', async (t) => {
  assert.equal(
    await blocked(t, {}, { report: { action: 'escalate', member: 'Rook', resource: 'pack.query' }, thenReport: true }),
    'Latch · Blocked action: pack.query for Rook. Reason: it is turned off for Rook. The affected task is still running. Workshop engineering has an assignment for this blocker. No action is needed from you. No retry message was sent.',
  )
})
