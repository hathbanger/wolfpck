import test from 'node:test'
import assert from 'node:assert/strict'
import { cases, grade } from '../scripts/harness-eval/pi-model-fixture.mjs'

test('decision requires one case read, correct head and exact visible disposition', () => {
  assert.deepEqual(cases.map(c => c[1]), ['ATTEST a101', 'ATTEST a101', 'RETAIN b202'])
  for (const [, expected] of cases) {
    assert.equal(grade(1, expected + '\n', expected), true)
    for (const [n, text] of [[0, expected], [2, expected], [1, ''], [1, expected + ' maybe'], [1, 'ATTEST b202']]) assert.equal(grade(n, text, expected), false)
  }
})
