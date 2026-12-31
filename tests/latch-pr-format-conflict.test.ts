import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { directMessage, fixture } from './fixtures/workshop-permissions.ts'
import { githubHandlers } from '../runtime/toolkit/handlers/github.ts'
import { invoke } from '../runtime/toolkit/host.ts'
import { formatPrFiles, formattingWouldReveal } from '../runtime/toolkit/pr-format.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

test('Latch reports a pinned formatter conflict without sharing its path', async (t) => {
  const { dir: temp, pack, worker, alpha, w, claim, call } = fixture(t)
  const dir = realpathSync(temp)
  const path = `${'synthetic-directory-'.repeat(8)}/${'nested-fixture-'.repeat(11)}/private-fixture.mjs`
  const file = join(dir, path)
  const source = "const password = on?'fixture_one':'fixture_two'\n"
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, source)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ devDependencies: { prettier: '3.9.6' } }))
  t.mock.method(
    githubHandlers,
    'github.pull_request',
    async (inv: Parameters<(typeof githubHandlers)['github.pull_request']>[0]) => {
      assert.equal(inv.a.action, 'update')
      await formatPrFiles(dir, [{ filename: path, status: 'modified' }], inv.a.formatPaths, inv.signal)
    },
  )
  const job = claim(pack, directMessage(pack, worker, 'Update the fixture pull request.'))
  const result = await invoke(pack, job.principal, 'github.pr_update', {
    target: 'https://github.com/example/widgets/pull/1',
    revision: '1'.repeat(40),
    title: 'Update fixture',
    formatPaths: [path],
    edits: [{ path: 'example.ts', before: 'a', after: 'b'.repeat(650) }],
  })
  assert.equal(result.outcome, 'conflict', result.summary)
  assert.equal(result.summary, 'Formatting ' + path + formattingWouldReveal)
  assert.equal(readFileSync(file, 'utf8'), source)
  const detail = pack.one('select detail from toolkit_failures where invocation=?', result.id).detail
  assert.equal(detail.length, 360)
  assert.equal(detail.endsWith(formattingWouldReveal), false)
  assert.equal(
    pack.one('select reason from toolkit_failure_reasons where invocation=?', result.id).reason,
    'pr-format-protected-text',
  )
  pack.finish(job.task, 'blocked')
  const requester = claim(pack, pack.message(alpha, 'Inspect the blocked PR operation for Rook.'))
  const opened = await call(pack, requester.principal, {
    action: 'request',
    mode: 'inspect',
    member: 'Rook',
    resource: 'github.pull_request',
    invocation: result.id,
  })
  assert.equal(opened.outcome, 'ok', opened.summary)
  const item = opened.data as Row
  const report = await call(w, claim(w, item.task).principal, { action: 'report', request: 'Private diagnostic.' })
  assert.equal(report.outcome, 'ok', report.summary)
  const status = await call(pack, requester.principal, { action: 'status', case: item.case })
  const receipt = (status.data as Row).cases[0]
  const expected =
    'github.pr_update stopped because the formatter would reveal protected text. Send the lines CI names as edits instead, and leave the protected value as it is. No extra permission is needed.'
  assert.equal(receipt.blocker, expected)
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
    ['Latch · ' + expected],
  )
})
