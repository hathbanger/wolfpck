import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pointRecipientThread } from '../ui/point-recipient.ts'

const anvil = { id: 'anvil-thread', owner: 'anvil' }
const tally = { id: 'tally-thread', owner: 'tally' }
const chief = { id: 'chief-thread', owner: 'chief' }

test('a capture keeps its launch thread even when another member comes first', () => {
  assert.equal(pointRecipientThread([tally, anvil], anvil.id), anvil)
  assert.equal(pointRecipientThread([chief], chief.id), chief)
})

test('an explicit switch wins for this capture only', () => {
  assert.equal(pointRecipientThread([anvil, tally], anvil.id, tally.owner), tally)
  assert.equal(pointRecipientThread([anvil, tally], anvil.id), anvil)
})

test('unbound or unavailable destinations require a choice instead of falling back', () => {
  assert.equal(pointRecipientThread([tally]), undefined)
  assert.equal(pointRecipientThread([tally], anvil.id), undefined)
  assert.equal(pointRecipientThread([anvil], anvil.id, tally.owner), undefined)
})
