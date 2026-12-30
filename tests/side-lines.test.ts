import assert from 'node:assert/strict'
import test from 'node:test'
import { openSides, sideWait, stripLines } from '../ui/side-lines.ts'

const sides = ['sleeping', 'working', 'stuck', 'needs you', 'working'].map((state, id) => ({ id, state }))

test('the strip shows the ones that need somebody first, three at most', () => {
  const open = openSides([...sides, { id: 9, state: 'returned', ended: 'now' }])
  assert.deepEqual(
    open.map(({ id }) => id),
    [3, 2, 1, 4, 0],
  )
  const { lines, shown, more } = stripLines(open)
  assert.deepEqual([lines, shown.length, more], [3, 3, 2])
  assert.deepEqual(stripLines([]), { lines: 0, shown: [], more: 0 })
})

test('the strip keeps its height while somebody types', () => {
  assert.deepEqual([stripLines(sides, 0).lines, stripLines(sides, 0).more], [0, 0])
  assert.deepEqual([stripLines(sides, 1).lines, stripLines(sides, 1).more], [1, 4])
  assert.deepEqual([stripLines([], 2).lines, stripLines([], 2).more], [2, 0])
})

test('a line says what it waits for', () => {
  assert.equal(sideWait({ state: 'sleeping', missing: 'The review' }), 'The review')
  assert.equal(
    sideWait({ state: 'sleeping', waitingFor: [{ on: 'pull_request' }, { on: 'job' }] }),
    'a pull request or a teammate',
  )
  assert.equal(sideWait({ state: 'needs you', lastSaid: 'Which one?' }), 'Which one?')
  assert.equal(sideWait({ state: 'working', missing: 'The review' }), '')
})
