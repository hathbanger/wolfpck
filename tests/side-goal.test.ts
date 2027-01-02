import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { GoalWork } from '../runtime/authority/goal-reader.ts'
import { recordSideCall } from '../runtime/side-calls.ts'
import { tickSides } from '../runtime/side-work.ts'
import type { Pack } from '../runtime/store.ts'
import type { Principal, ToolId } from '../runtime/toolkit/contracts.ts'
import { sideFixture, type Call } from './fixtures/side-session.ts'

// Synthetic service receipts. Nothing leaves the temporary Pack.
function record(p: Pack, c: Principal, data: string, tool: ToolId = 'pack.query', outcome = 'ok') {
  const id = randomUUID()
  const at = Date.now()
  p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
      values(?,'agent',?,'default',?,?,?,?,'fixture',0,?,?)`,
    id,
    c.member,
    c.session,
    c.run,
    c.root,
    tool,
    at,
    outcome,
  )
  recordSideCall(p, c, { id, tool, input: {}, result: { outcome, data, summary: 'Recorded' }, at })
  return id
}

const missing = { met: false, missing: ['The published revision is unverified.'] }
const report = (call: Call, evidence: string[]) =>
  call('work.side', { action: 'return', report: { outcome: 'Posted the results.', evidence } })

test('both readers see old cited results, long readbacks and recent failures in a bounded history', async (t) => {
  const f = sideFixture(t)
  await f.start('Read the repair note before posting the results')
  f.p.run('update kit_settings set budget=200')
  const seen: GoalWork[] = []
  f.reads(async (work) => {
    seen.push(work)
    return missing
  })
  const ids: string[] = []
  await f.run(async (call, _, c) => {
    ids.push(record(f.p, c, 'Original repair note'))
    for (let i = 0; i < 118; i++) record(f.p, c, 'background')
    const combined = 'x'.repeat(6500) + 'published comment' + 'y'.repeat(4600) + 'repair details' + 'z'.repeat(8100)
    ids.unshift(record(f.p, c, combined))
    for (let i = 0; i < 18; i++) ids.push(record(f.p, c, 'start' + '"\\'.repeat(9000) + 'end'))
    const later = record(f.p, c, 'Newer failure', 'github.repository', 'failed')
    await report(call, ids)
    for (const work of seen) {
      assert.ok(JSON.stringify(work.calls).length <= 60000)
      assert.equal(work.calls.at(-1)?.id, later)
      assert.equal(work.calls[0].result, 'Original repair note')
      assert.equal(work.calls.find((x) => x.id === ids[0])?.result === combined, true)
      for (const id of ids)
        assert.ok(
          work.calls.some((x) => x.id === id && x.result),
          id,
        )
    }
    return 'Waiting for the fix.'
  })
  assert.equal(seen.length, 2)
})

const wait = (call: Call) => call('work.side', { action: 'wait', conditions: [], missing: 'The goal check stopped.' })

test('after main help, a new receipt earns one last check without repeating a post or asking the owner', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Post the results and verify the revision')
  let posted = ''
  let reads = 0
  f.reads(async ({ calls }) => {
    reads++
    const found = calls.some((c) => c.id === posted) && calls.some((c) => c.result === 'Verified revision 123')
    return found ? { met: true, missing: [] } : missing
  })
  await f.run(async (call, _, c) => {
    posted = record(f.p, c, 'Posted once', 'github.issue_update')
    for (let i = 0; i < 3; i++) await report(call, [posted])
    await wait(call)
    return 'I need help checking the revision.'
  })
  await f.run(() => 'Check the saved receipt.')
  f.pack.reopen()
  tickSides(f.p, Date.now() + 2000)
  assert.equal(f.state(id), 'working')
  await f.run(async (call, _, c) => {
    const old = record(f.p, c, 'Already known')
    for (let i = 0; i < 3; i++) await report(call, [posted])
    assert.equal((await report(call, [old, posted])).outcome, 'limited')
    assert.equal(reads, 12)
    const recovered = record(f.p, c, 'Verified revision 123')
    const last = await report(call, [recovered, posted])
    if (!last.data?.met) await wait(call)
    return 'Posted the results.'
  })
  f.pack.reopen()
  for (let i = 1; i <= 4; i++) tickSides(f.p, Date.now() + i * 2000)
  assert.equal(reads, 14)
  assert.equal(f.side(id).met, 1)
  assert.equal(f.p.rows("select 1 from side_calls where tool='github.issue_update'").length, 1)
  assert.equal(f.p.rows("select 1 from cards where kind='input' and state='pending'").length, 0)
  assert.equal(
    f.p.rows("select 1 from events where thread=? and json_extract(body,'$.sideReturn') is not null", f.thread).length,
    1,
  )
})

for (const fresh of [false, true])
  test('exhaustion after main help keeps the gap without a quota question, fresh = ' + fresh, async (t) => {
    const f = sideFixture(t)
    const id = await f.start('Verify the published revision')
    let reads = 0
    f.reads(async () => {
      reads++
      return reads % 2 === 0 ? missing : { met: true, missing: [] }
    })
    await f.run(async (call) => {
      await wait(call)
      return 'Help.'
    })
    await f.run(() => 'Try checking the publication.')
    tickSides(f.p, Date.now() + 2000)
    await f.run(async (call, _, c) => {
      const old = record(f.p, c, 'Published')
      for (let i = 0; i < 3; i++) await report(call, [old])
      const failed = record(f.p, c, 'Denied', 'pack.query', 'failed')
      assert.equal((await report(call, [failed])).outcome, 'failed')
      if (fresh) assert.deepEqual((await report(call, [record(f.p, c, 'Wrong revision')])).data, missing)
      // A valid long report exceeds the tool history's input limit. The limit must still be identifiable.
      const refused = await call('work.side', {
        action: 'return',
        report: {
          outcome: 'Reworded result',
          evidence: [fresh ? record(f.p, c, 'Another lookup') : old],
          learned: Array(10).fill('detail '.repeat(130)),
        },
      })
      assert.equal(refused.outcome, 'limited')
      if (!fresh) await wait(call)
      return 'Verification is still pending.'
    })
    f.pack.reopen()
    for (let i = 1; i <= 4; i++) tickSides(f.p, Date.now() + i * 3600000)
    assert.equal(reads, fresh ? 8 : 6)
    assert.equal(f.state(id), 'stuck')
    assert.equal(f.side(id).met, null)
    assert.equal(f.p.rows("select 1 from cards where kind='input' and state='pending'").length, 0)
    assert.equal(f.p.claim(), undefined)
    f.ask('What is still open?')
    await f.run((_, prompt) => {
      assert.match(prompt, /published revision is unverified/)
      assert.match(prompt, /"kind":"progress".*"outcome":"Reworded result"/)
      assert.match(prompt, /"unchecked":true/)
      return 'Verification is pending.'
    })
  })

test('access removed during the last check invalidates even two positive verdicts', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Verify the build')
  let reads = 0
  f.reads(async () => {
    if (++reads <= 6) return missing
    if (reads === 7) f.p.run("insert into kit_denials values(?,'pack.query')", f.side(id).member)
    return { met: true, missing: [] }
  })
  await f.run(async (call, _, c) => {
    for (let i = 0; i < 3; i++) await report(call, [])
    const fresh = record(f.p, c, 'Verified')
    assert.equal((await report(call, [fresh])).outcome, 'failed')
    assert.equal((await report(call, [fresh])).outcome, 'failed')
    return 'Waiting for access.'
  })
  assert.equal(reads, 8)
  assert.equal(f.side(id).met, null)
})

test('an unavailable final review sleeps even if the agent tries to escalate with an empty wait', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Verify delivery')
  let reads = 0
  f.reads(async () => (++reads <= 6 ? missing : undefined))
  await f.run(async (call, _, c) => {
    for (let i = 0; i < 3; i++) await report(call, [])
    const data = (await report(call, [record(f.p, c, 'Delivery receipt')])).data
    assert.deepEqual(data, { met: false })
    await wait(call)
    return 'Waiting.'
  })
  f.pack.reopen()
  tickSides(f.p, Date.now() + 14 * 60000)
  assert.equal(f.state(id), 'sleeping')
  tickSides(f.p, Date.now() + 16 * 60000)
  assert.equal(f.state(id), 'working')
  await f.run(async (call) => {
    assert.deepEqual((await report(call, [])).data, { met: false })
    return 'Still waiting.'
  })
  f.pack.reopen()
  tickSides(f.p, Date.now() + 60 * 60000)
  assert.equal(f.state(id), 'stuck')
  assert.equal(f.p.claim(), undefined)
  assert.equal(f.side(id).met, null)
})

test('a genuine owner choice after main help still gets exactly one question', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Choose a region')
  f.reads(async () => missing)
  await f.run(async (call) => {
    await wait(call)
    return 'I need help.'
  })
  await f.run(() => 'Check the options.')
  tickSides(f.p, Date.now() + 2000)
  await f.run(async (call) => {
    const report = { outcome: 'Two regions available.', open: [{ what: 'Which region?', next: 'owner' }] }
    for (let i = 0; i < 4; i++) await call('work.side', { action: 'return', report })
    await call('work.side', { action: 'wait', conditions: [], missing: 'Which region?' })
    return 'I need a choice.'
  })
  f.pack.reopen()
  tickSides(f.p, Date.now() + 4000)
  assert.equal(f.state(id), 'needs you')
  const cards = f.p.rows("select scope from cards where kind='input' and state='pending'")
  assert.equal(cards.length, 1)
  assert.match(cards[0].scope, /Which region/)
})

for (const { attempts, bonus } of [
  { attempts: 0, bonus: false },
  { attempts: 1, bonus: false },
  { attempts: 3, bonus: false },
  { attempts: 3, bonus: true },
])
  test(`quota across automatic wakes with ${attempts} repeat submissions and extra check used = ${bonus}`, async (t) => {
    const f = sideFixture(t)
    const id = await f.start('Verify delivery')
    let reads = 0
    f.reads(async () => {
      reads++
      return missing
    })
    for (const step of [1, 2]) {
      await f.run(async (call, _, c) => {
        for (let i = 0; i < (step === 1 ? 3 : attempts); i++) await report(call, [])
        if (bonus)
          assert.equal((await report(call, [record(f.p, c, 'New receipt')])).outcome, step === 1 ? 'ok' : 'limited')
        await wait(call)
        return 'Checking delivery.'
      })
      if (step === 1) await f.run(() => 'Read the receipt again.')
      f.pack.reopen()
      tickSides(f.p, Date.now() + step * 60000)
    }
    assert.equal(reads, 2 * (3 + attempts + Number(bonus)))
    assert.equal(f.state(id), 'stuck')
    assert.equal(f.p.claim(), undefined)
    assert.equal(f.p.rows("select 1 from cards where kind='input'").length, 0)
  })
