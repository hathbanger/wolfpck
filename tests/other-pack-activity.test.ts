import assert from 'node:assert/strict'
import test from 'node:test'
import { otherPackActivity } from '../ui/other-pack-activity.ts'

const ids = ['acme', 'widgets', 'wolfpack']

test('the total follows menu counts and the selected Pack', () => {
  const counts = { acme: 2, widgets: 49, wolfpack: 19, removed: 30 }
  assert.equal(otherPackActivity(ids, 'wolfpack', counts), 51)
  assert.equal(otherPackActivity(ids, 'widgets', counts), 21)
  assert.equal(otherPackActivity(ids, 'widgets', { ...counts, acme: 0 }), 19)
})

test('selected-only, zero and missing counts do not signal elsewhere', () => {
  assert.equal(otherPackActivity(ids, 'wolfpack', { wolfpack: 19 }), 0)
  assert.equal(otherPackActivity(ids, 'wolfpack', { acme: 0, widgets: 0, wolfpack: 0 }), 0)
  assert.equal(otherPackActivity(ids, 'wolfpack', {}), 0)
})
