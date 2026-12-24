import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import {
  dispatchMemoryReviews,
  finishMemoryReview,
  learnedGuidance,
  memoryReviewForTask,
  memoryReviewPrompt,
} from '../runtime/workshop/memory-reviews.ts'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sage-lessons-'))
  const p = new Pack(dir, randomUUID(), 'Product')
  const packs = new Set([p])
  const w = createWorkshop(dir, packs, developmentCheckout)
  installSkillTables(w)
  installReviews(w)
  setAutonomy(w, p, true)
  t.after(() => {
    for (const pack of packs) pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('First', 'test', 'F', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  let now = Date.now() + 360_000
  const review = (text: string, proposals: [topic: string, guidance: string][]) => {
    p.message(thread, text)
    const task = p.claim()!
    const source = p.one("select id from events where task=? and author='owner'", task.id).id
    p.event(thread, task.id, member, 'text', { text: 'Noted.' })
    p.finish(task, 'completed')
    dispatchMemoryReviews(w, packs, (now += 60_000))
    const run = w.claim()!
    const job = memoryReviewForTask(w, run.id)!
    const prompt = JSON.parse(memoryReviewPrompt(w, job)!)
    finishMemoryReview(
      w,
      run,
      job,
      JSON.stringify(proposals.map(([topic, guidance]) => ({ source, quote: text, topic, guidance }))),
    )
    assert.equal(w.one('select state from tasks where id=?', run.id).state, 'completed')
    return { prompt, source }
  }
  return { p, member, review }
}

test('Sage drops notes tied to one task and keeps durable rules, including ones with ordinary numbers', (t) => {
  const { p, member, review } = fixture(t)
  review('PR #412 is merged and 38 tests pass. Move on to the next one.', [
    ['merge-state', 'PR #412 is merged; continue with the next pull request.'],
    ['test-state', 'Treat the work as done because 38 tests passed.'],
    ['next-work', 'Continue with issue 415 after the merge.'],
  ])
  review('Commit 4be19c2 fixed the login bug on the example app.', [
    ['login-fix', 'Use commit 4be19c2 as the login baseline.'],
    ['login-link', 'See https://github.com/acme/example/pull/412 for the login fix.'],
    ['login-score', 'The login suite passed 15/15 on the example app.'],
  ])
  assert.deepEqual(learnedGuidance(p, member), [])

  const rules: [string, string][] = [
    ['pull-request-size', 'Keep each PR 400 lines or fewer.'],
    ['report-colors', 'Use a #f8fcff canvas for reports.'],
    ['staging-first', 'Always test on staging before production.'],
  ]
  review('Keep these three standing rules for every future change.', rules)
  assert.deepEqual(
    learnedGuidance(p, member)
      .map(({ topic, guidance }) => [topic, guidance])
      .sort(),
    [...rules].sort(),
  )
})

test('Sage sees every saved topic, so a correction updates its topic; a hidden source is left out', (t) => {
  const { p, member, review } = fixture(t)
  const first = review('Set these writing rules for later documents.', [
    ['headlines', 'Write headlines in sentence case.'],
    ['summaries', 'Date every summary.'],
    ['invoices', 'Use francs on invoices.'],
  ])
  assert.deepEqual(first.prompt.topics, [])
  review('Set these layout rules for later documents.', [
    ['margins', 'Keep margins narrow.'],
    ['tables', 'Give every table a caption.'],
    ['status-reports', 'Lead with the blocker.'],
  ])
  const saved = ['headlines', 'invoices', 'margins', 'status-reports', 'summaries', 'tables']
  const correction = review('Actually, open on what needs deciding.', [['status-reports', 'Lead with the decision.']])
  assert.deepEqual([...correction.prompt.topics].sort(), saved)
  assert.deepEqual(correction.prompt.existing, [])
  const status = learnedGuidance(p, member, 'status reports')
  assert.deepEqual(status, [{ topic: 'status-reports', guidance: 'Lead with the decision.' }])

  p.run('insert into hidden_messages(event) values(?)', first.source)
  const later = review('Thanks, that is everything for today.', [])
  assert.deepEqual([...later.prompt.topics].sort(), ['margins', 'status-reports', 'tables'])
})
