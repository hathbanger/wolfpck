import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, legacyCase } from './fixtures/workshop-permissions.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

for (const mode of ['inspect', 'repair'] as const)
  test(`an already-enabled ${mode} stays internal, including an authorized engineering handoff`, async (t) => {
    const f = fixture(t)
    const { pack, w, claim, call } = f
    const { src: requester, data: item } = legacyCase(f, mode, true)
    const resident = claim(w, item.task)
    for (const request of ['First internal finding.', 'Second internal finding.']) {
      const report = await call(w, resident.principal, { action: 'report', request })
      assert.equal((report.data as Row).blocker, request)
    }
    if (mode === 'repair') {
      const handoff = await call(w, resident.principal, {
        action: 'escalate',
        request: 'Investigate the fixture internally.',
      })
      assert.equal(handoff.outcome, 'ok', handoff.summary)
      assert.ok((handoff.data as Row).escalation.task)
    }
    const status = await call(pack, requester.principal, { action: 'status', case: item.case })
    assert.match((status.data as Row).cases[0].blocker, /already has access/)
    assert.deepEqual(
      pack.rows(
        "select id from events where task=? and json_extract(body,'$.permissionCase')=?",
        requester.task.id,
        item.case,
      ),
      [],
    )
  })
