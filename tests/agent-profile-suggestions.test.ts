import assert from 'node:assert/strict'
import test from 'node:test'
import { profileSuggestions } from '../ui/profile-suggestions.ts'

const intake = { id: 'a', name: 'Scribe', role: 'Issue intake' }
const triage = { id: 'b', name: 'Scout', ownership: 'Own issue triage' }
const implementer = { id: 'c', name: 'Rivet', role: 'Implementation engineer' }
const reviewer = { id: 'd', name: 'Iris', ownership: 'Independent PR review' }
const roster = [intake, triage, implementer, reviewer]

test('matches saved responsibilities, not names, and drafts distinct next steps', () => {
  const [handoff] = profileSuggestions(intake.id, roster)
  const [review] = profileSuggestions(implementer.id, roster)
  assert.equal(handoff.recipient, triage.id)
  assert.match(handoff.label, /Scout for triage/)
  assert.match(handoff.question, /Issue:/)
  assert.equal(review.recipient, reviewer.id)
  assert.match(review.label, /Iris for an independent PR review/)
  assert.match(review.question, /PR:/)
  assert.equal(profileSuggestions(triage.id, roster)[0]?.recipient, implementer.id)
})

test('removed members, unrelated profiles, and other Pack rosters cannot leak recommendations', () => {
  assert.deepEqual(profileSuggestions(implementer.id, roster.filter(a => a.id !== reviewer.id)), [])
  assert.deepEqual(profileSuggestions(intake.id, [intake]), [])
  assert.deepEqual(profileSuggestions(intake.id, [triage, reviewer]), [])
  assert.deepEqual(profileSuggestions(reviewer.id, roster), [])
})
