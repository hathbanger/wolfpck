import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixtures/workshop-permissions.ts'
import { KitError } from '../runtime/toolkit/contracts.ts'
import { githubHandlers } from '../runtime/toolkit/handlers/github.ts'
import { invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

test('a pinned PR update reports the formatter refusal without disclosing the path or requesting a grant', async (t) => {
  const { dir, pack, worker, alpha, w, claim, call } = fixture(t)
  const path = 'fixture-private.mjs'
  const source = 'const api_key = ' + JSON.stringify('fixture-only') + ';\n'
  writeFileSync(join(dir, path), source)
  // Replay a refusal from before the formatter policy changed. Latch must
  // still explain pinned historical calls without running the formatter again.
  t.mock.method(
    githubHandlers,
    'github.pull_request',
    async (inv: Parameters<(typeof githubHandlers)['github.pull_request']>[0]) => {
      assert.equal(inv.a.action, 'update')
      throw new KitError('denied', path + ' contains protected material and cannot be rewritten.')
    },
  )
  const job = claim(pack, pack.message(worker, 'Update the fixture pull request.'))
  const denied = await invoke(pack, job.principal, 'github.pr_update', {
    target: 'https://github.com/example/widgets/pull/1',
    revision: '1'.repeat(40),
    title: 'Format fixture',
    formatPaths: [path],
    edits: [{ path: 'example.ts', before: 'a', after: 'b'.repeat(650) }],
  })
  assert.equal(denied.outcome, 'denied', denied.summary)
  assert.match(denied.summary, /contains protected material/)
  assert.equal(readFileSync(join(dir, path), 'utf8'), source)
  pack.finish(job.task, 'blocked')
  const sourceJob = claim(pack, pack.message(alpha, 'Inspect the blocked PR operation for Rook.'))
  const opened = await call(pack, sourceJob.principal, {
    action: 'request',
    mode: 'inspect',
    member: 'Rook',
    resource: 'github.pull_request',
    invocation: denied.id,
  })
  assert.equal(opened.outcome, 'ok', opened.summary)
  const item = opened.data as Row
  const resident = claim(w, item.task)
  const report = await call(w, resident.principal, { action: 'report', request: 'Private fixture diagnostic.' })
  assert.equal(report.outcome, 'ok', report.summary)
  const status = await call(pack, sourceJob.principal, { action: 'status', case: item.case })
  const receipt = (status.data as Row).cases[0]
  assert.match(receipt.blocker, /github\.pr_update stopped because the formatter/)
  assert.match(receipt.blocker, /Repository CI/)
  assert.doesNotMatch(receipt.blocker, /fixture-private|fixture-only|Private fixture|assign it|already has access/)
  assert.deepEqual(receipt.repairs, [])
  assert.equal(receipt.escalation, undefined)
  assert.deepEqual(
    pack
      .rows(
        "select json_extract(body,'$.text') text from events where thread=? and json_extract(body,'$.permissionCase')=?",
        alpha,
        item.case,
      )
      .map((r) => r.text),
    ['Latch · ' + receipt.blocker],
  )
})
