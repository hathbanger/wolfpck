import assert from 'node:assert/strict'
import test from 'node:test'
import { hasCouncilResults } from '../ui/council-results.ts'

const pending = { state: 'open', opened: 2, joined: false }
const joined = { ...pending, joined: true }

test('a delivered report defaults to results, including pending, canceled, and failed invitations', () => {
  assert.equal(hasCouncilResults(undefined), false)
  assert.equal(hasCouncilResults(0), true)
  assert.equal(hasCouncilResults(1, pending), true)
  assert.equal(hasCouncilResults(1, { ...pending, state: 'closed' }), true)
})

test('a joined guest returns the same run to the feed through its hearing and report rewrite', () => {
  assert.equal(hasCouncilResults(1, joined), false)
  assert.equal(hasCouncilResults(1, { ...joined, state: 'closed' }, 'reporting'), false)
  assert.equal(hasCouncilResults(3, { ...joined, state: 'closed' }, 'assessed'), true)
})
