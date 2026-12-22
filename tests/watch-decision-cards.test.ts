import assert from 'node:assert/strict'
import test from 'node:test'
import { asksDecision } from '../runtime/apps/watch-care.ts'

test('only a question about behavior reaches the owner', () => {
  assert.ok(asksDecision('Should an empty title use the default or be rejected?'))
  assert.ok(asksDecision('Reject it (or use the default?) before saving.'))
  assert.ok(!asksDecision('Required Agent app contract needs owner run of pnpm agent-apps.'))
  assert.ok(!asksDecision('Blocked by https://example.com/run?id=4'))
  assert.ok(!asksDecision(null))
})
