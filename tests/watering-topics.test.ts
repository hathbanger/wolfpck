import assert from 'node:assert/strict'
import test from 'node:test'
import { headline, topicGroups } from '../ui/watering-topics.ts'

test('a topic is named by its opening sentences, without the greeting or markup', () => {
  assert.equal(
    headline('Anvil, your pushback changed the design. A link approves nobody now.', 'Anvil'),
    'Your pushback changed the design.',
  )
  assert.equal(
    headline("**I can't say merge. I haven't seen the diff.** My excerpts are old."),
    "I can't say merge. I haven't seen the diff.",
  )
  assert.equal(headline('Anvil — Attach it in `adapters.ts`.', 'Anvil'), 'Attach it in adapters.ts.')
  assert.equal(headline('Anvil', 'Anvil'), 'Anvil')
  assert.equal(headline('- See [the plan](https://example.test/x) first'), 'See the plan first')
  assert.equal(headline('Anvilworks ships today', 'Anvil'), 'Anvilworks ships today')
  assert.equal(headline('word '.repeat(80)).length <= 140, true)
  assert.equal(headline(''), '')
})

test('topics waiting on the owner come first, and stopped work does not keep asking', () => {
  const posts = [
    { request: 'old' },
    { request: 'asks', work: { status: 'in progress' } },
    { request: 'stopped', work: { status: 'stopped' } },
    { request: 'silent', state: 'failed' },
    { request: 'busy', work: { status: 'waiting to start' } },
    { request: 'writing', state: 'waiting' },
    { request: 'done', work: { status: 'done' } },
  ]
  assert.deepEqual(
    topicGroups(posts, ['asks']).map(({ label, topics }) => [label, topics.map(({ post }) => post.request)]),
    [
      ['Needs you', ['silent', 'asks']],
      ['In progress', ['writing', 'busy']],
      ['Earlier', ['done', 'stopped', 'old']],
    ],
  )
  assert.deepEqual(topicGroups([]), [])
})
