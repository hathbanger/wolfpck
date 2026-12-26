import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { resumeUnblockedJobs } from '../runtime/workshop/permissions-cases.ts'
import { buildInfo } from '../runtime/version.ts'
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
  'Latch · pack.query is turned off for Rook. The job is still running. It’s still blocked and nobody is fixing it yet. Ask me to look again.'

test('a blocked permission case says what is wrong and who has it', async (t) => {
  assert.equal(await blocked(t, { member: 'Rook', resource: 'pack.query' }), expected)
})

test('an inspection-only block says nobody is fixing it', async (t) => {
  assert.equal(
    await blocked(t, { member: 'Rook', resource: 'pack.query', mode: 'inspect' }, { finishAffected: true }),
    'Latch · pack.query is turned off for Rook. I only looked, so nothing changed and nobody is fixing it. If you want it fixed, ask the Workshop Alpha to assign it.',
  )
})

test('a case opened without an operation uses the one Latch names on its report', async (t) => {
  assert.equal(await blocked(t, {}, { report: { member: 'Rook', resource: 'pack.query' } }), expected)
})

test('the same denial in two tasks does not pick one of them for progress', async (t) => {
  assert.equal(
    await blocked(t, { member: 'Rook', resource: 'pack.query' }, { earlierTask: true }),
    expected.replace(' The job is still running.', ''),
  )
})

test('a missing or unknown operation is reported as not recorded', async (t) => {
  const unknown = /^Latch \u00b7 I couldn’t tell which tool was blocked\. It’s still blocked/
  assert.match(await blocked(t, {}), unknown)
  assert.match(await blocked(t, {}, { report: { member: 'Rook', resource: 'private made-up text' } }), unknown)
})

test('an engineering handoff names the block, promises no retry for someone else’s job and posts once', async (t) => {
  assert.equal(
    await blocked(t, {}, { report: { action: 'escalate', member: 'Rook', resource: 'pack.query' }, thenReport: true }),
    'Latch · pack.query is turned off for Rook. The job is still running. I’ve passed it to Workshop engineering. Nothing will retry by itself, so ask again once they’ve fixed it.',
  )
})

// Nova's own job is refused, so she asks Latch about it.
async function ownBlock(t: TestContext) {
  const f = fixture(t),
    { pack, alpha, w, claim, call } = f
  const member = f.member(pack, alpha)
  await toolkitCommand(pack, 'toolkitAccess', { member, resource: 'pack.query', enabled: false })
  const job = claim(pack, pack.message(alpha, 'Check 42 fixture records.'))
  const refused = await invoke(pack, job.principal, 'pack.query', { sql: 'select 42 as fixture_count' })
  assert.equal(refused.outcome, 'denied')
  const opened = await call(pack, job.principal, {
    action: 'request',
    pack: pack.id,
    member: 'Nova',
    resource: 'pack.query',
    request: 'Restore the pack.query grant for Nova.',
  })
  assert.equal(opened.outcome, 'ok', opened.summary)
  const latch = claim(w, (opened.data as Row).task)
  const state = () => pack.one('select state from tasks where id=?', job.task.id).state
  const said = () =>
    pack
      .rows(
        "select json_extract(body,'$.text') text from events where json_extract(body,'$.permissionCase')=?",
        (opened.data as Row).case,
      )
      .map((row) => String(row.text))
  return { ...f, job, latch, state, said }
}

test('engineering’s fix restarts the blocked job once, on a newer build and only after they finish', async (t) => {
  const f = await ownBlock(t)
  const sent = await f.call(f.w, f.latch.principal, {
    action: 'escalate',
    request: 'Reproduced.',
    resource: 'pack.query',
  })
  assert.equal(sent.outcome, 'ok', sent.summary)
  assert.match(
    f.said()[0],
    /Nova hasn’t tried again yet\. It will, once, after they finish and Wolfpack updates\. You don’t need to do anything\.$/,
  )
  f.pack.finish(f.job.task, 'completed')
  resumeUnblockedJobs(f.w, 'newer')
  assert.equal(f.state(), 'completed', 'engineering is still working')
  f.w.run("update tasks set state='completed' where id=(select task from workshop_permission_escalations)")
  resumeUnblockedJobs(f.w, buildInfo().commit)
  assert.equal(f.state(), 'completed', 'nothing has shipped')
  resumeUnblockedJobs(f.w, 'newer')
  assert.equal(f.state(), 'queued')
  assert.equal(f.said().at(-1), 'Latch · Wolfpack has updated since Nova was blocked, so it’s trying again.')
  f.pack.finish(f.claim(f.pack, f.job.task.id).task, 'completed')
  resumeUnblockedJobs(f.w, 'newest')
  assert.equal(f.state(), 'completed', 'one retry only')
})

test('a restored grant restarts the blocked job once it has stopped', async (t) => {
  const f = await ownBlock(t)
  const fixed = await f.call(f.w, f.latch.principal, { action: 'repair', member: 'Nova', resource: 'pack.query' })
  assert.equal(fixed.outcome, 'ok', fixed.summary)
  assert.equal(f.said()[0], 'Latch · Fixed. Nova can use pack.query now.')
  resumeUnblockedJobs(f.w, null)
  assert.equal(f.state(), 'running')
  f.pack.finish(f.job.task, 'completed')
  resumeUnblockedJobs(f.w, null)
  assert.equal(f.state(), 'queued')
  assert.equal(f.said().at(-1), 'Latch · Nova can use pack.query now, so it’s trying again.')
})

test('a cancelled, old or already successful job is not restarted', async (t) => {
  for (const change of ['cancelled', 'old', 'worked'] as const) {
    const f = await ownBlock(t)
    await f.call(f.w, f.latch.principal, { action: 'repair', member: 'Nova', resource: 'pack.query' })
    if (change === 'worked') {
      const again = await invoke(f.pack, f.job.principal, 'pack.query', { sql: 'select 42 as fixture_count' })
      assert.equal(again.outcome, 'ok', again.summary)
      f.pack.run('update kit_activity set at=at+1000 where id=?', again.id)
    }
    f.pack.finish(f.job.task, 'completed')
    if (change === 'cancelled') f.pack.run('update roots set cancelled=1 where id=?', f.job.task.root)
    resumeUnblockedJobs(f.w, null, change === 'old' ? Date.now() + 4 * 24 * 60 * 60 * 1000 : Date.now())
    assert.equal(f.state(), 'completed', change)
  }
})
