import assert from 'node:assert/strict'
import test from 'node:test'
import { issueSnapshotFeed, recentSourceAttempt } from '../runtime/apps/issue-refresh.ts'

test('visible installed issue feeds refresh on the first snapshot at or after five minutes', () => {
  assert.equal(issueSnapshotFeed(false, ['github']), true)
  assert.equal(recentSourceAttempt(undefined, 500000, true), false)
  assert.equal(recentSourceAttempt(1000, 300999, true), true)
  assert.equal(recentSourceAttempt(1000, 301000, true), false)
})

test('preview and unrelated apps remain offline on snapshot; manual refresh retains its cooldown', () => {
  for (const caps of [[], ['watches'], ['github','sentry']]) assert.equal(issueSnapshotFeed(false, caps), false)
  assert.equal(issueSnapshotFeed(true, ['github']), false)
  assert.equal(recentSourceAttempt(1000, 20999, false), true)
  assert.equal(recentSourceAttempt(1000, 21000, false), false)
})
