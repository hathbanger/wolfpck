import { test } from 'node:test'
import assert from 'node:assert/strict'
import { taskDirectTools } from '../runtime/toolkit/adapters.ts'

type Offered = Parameters<typeof taskDirectTools>[0]
const tool = (id: string) => ({ id, d: { description: 'Unrelated', category: 'Other', provider: 'test' } })
const filler = Array.from({ length: 24 }, (_, n) => tool('filler.tool_' + n))
const offer = (ids: string[]) =>
  taskDirectTools([...filler, ...ids.map(tool)] as unknown as Offered, 'Fix the failing build')

test('a job with a long tool list can load a skill without searching for the tool', () => {
  assert.ok(offer(['skills.read']).has('skills.read'))
})

test('a job that may not read skills is not offered the tool', () => {
  assert.ok(!offer([]).has('skills.read'))
})
