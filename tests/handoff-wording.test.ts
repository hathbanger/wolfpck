import assert from 'node:assert/strict'
import test from 'node:test'
import { consultationBrief } from '../runtime/goal-consultation.ts'

const shared = (text: string) => !!consultationBrief(text, 'Codie')

test('telling an agent not to do the work itself allows a handoff', () => {
  for (const text of [
    'Assign Rook to read NOTE.md. Tell me the word Rook reports. Do not read the file yourself.',
    'Have Tally review #42 and merge it. Do not do the review yourself.',
    "Get Rook to fix the test. Don't fix it yourself.",
    'Get Rook to fix the test, but don’t fix it on your own.',
    'Never merge your own work alone. Have Tally review it.',
  ])
    assert.equal(shared(text), true, text)
})

test('asking an agent to work alone still keeps the request with that agent', () => {
  for (const text of [
    'Handle this yourself.',
    'Do it yourself, do not ask anyone.',
    'Do not involve teammates. Fix the test.',
    "Don't ask Rook yourself.",
    "Don't wait for the team, fix it yourself.",
    "Don't wait for the team and fix it yourself.",
    "Don't stop until you have fixed it yourself.",
    'Never mind Rook, handle it yourself.',
    "Don't worry about Rook handle it yourself.",
    'Do not read the file yourself. Keep this private.',
    'Do not fix it yourself. Do not share this with anyone.',
  ])
    assert.equal(shared(text), false, text)
})
