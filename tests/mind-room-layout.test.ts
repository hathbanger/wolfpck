import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bandAt,
  ideaHeight,
  ideaWidth,
  layOut,
  levelOf,
  levels,
  needsAfterMove,
  type Need,
} from '../ui/mind-room/layout.ts'

const goal = (id: string) => ({ id, name: id, meaning: '', done_when: '', state: 'draft' as const })
const idea = (id: string) => ({
  id,
  name: id,
  summary: '',
  state: 'open' as const,
  reason: null,
  side: null,
  merged_into: null,
  revision: 1,
  created: 0,
  updated: 0,
})

for (const [count, goals] of [
  [0, 0],
  [1, 1],
  [14, 4],
  [300, 5],
])
  test(`${count} ideas and ${goals} goals sit in their own bands without overlapping`, () => {
    const aims = Array.from({ length: goals! }, (_, at) => goal('goal-' + at))
    const ideas = Array.from({ length: count! }, (_, at) => idea('idea-' + at))
    const needs: Need[] = goals
      ? ideas.map((each, at) => ({ idea: each.id, goal: aims[at % goals]!.id, level: levels[at % 4]! }))
      : []
    const map = layOut(aims, ideas, needs)
    assert.equal(map.ideaAt.size, count)
    for (const each of ideas)
      assert.equal(bandAt(map.ideaAt.get(each.id)!, map.edges), levelOf(each.id, needs), each.id)
    const places = [...map.ideaAt.values()]
    for (const [at, a] of places.entries())
      for (const b of places.slice(at + 1))
        assert.ok(Math.hypot((a.x - b.x) / (2 * ideaWidth), (a.y - b.y) / (2 * ideaHeight)) >= 0.97)
    assert.deepEqual(layOut(aims, ideas, needs), map, 'the same map is drawn the same way')
  })

test('a dropped idea is needed as much as its new band says', () => {
  const needs: Need[] = [
    { idea: 'a', goal: 'one', level: 'essential' },
    { idea: 'a', goal: 'two', level: 'nice' },
  ]
  assert.deepEqual(needsAfterMove('a', 'helps', needs, 'two'), [{ goal: 'one', level: 'helps' }])
  assert.deepEqual(needsAfterMove('a', 'none', needs, undefined), [
    { goal: 'one', level: 'none' },
    { goal: 'two', level: 'none' },
  ])
  assert.deepEqual(needsAfterMove('b', 'nice', needs, 'two'), [{ goal: 'two', level: 'nice' }])
  assert.deepEqual(needsAfterMove('b', 'nice', needs, undefined), [], 'without a goal there is nothing to need it')
})
