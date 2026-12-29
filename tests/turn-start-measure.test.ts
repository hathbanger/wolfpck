import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import test from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { tempPack } from './fixtures/pack.ts'

test('a turn records how long each stage took before the model was first called', async (t) => {
  const { p, dir, threads } = tempPack(t, { agents: ['Fern'] })
  const id = p.message(threads.Fern, 'Please produce the private example')
  let opened = 0
  const engine = new Engine(
    new Set([p]),
    async () => ({ type: 'application/json', content: '{}' }),
    async (input) => {
      await new Promise((done) => setTimeout(done, 30))
      opened = performance.now()
      input.opened?.(join(dir, 'fixture-session'), randomUUID())
      return {
        text: 'Here it is.',
        leaf: 'fixture',
        id: 'fixture',
        file: join(dir, 'fixture-session'),
        usage: undefined,
      }
    },
  )
  const begun = performance.now()
  await engine.run(p, p.claim()!, new AbortController())
  const { measure } = p.one("select json_extract(manifest,'$.startMeasure') measure from segments where task=?", id)
  const { stages, contextMs, openedMs } = JSON.parse(measure)
  for (const stage of ['workspace', 'conversation', 'access', 'instructions', 'guidance', 'prompt'])
    assert.equal(typeof stages[stage], 'number', stage)
  assert.equal(
    contextMs,
    Object.values<number>(stages).reduce((sum, ms) => sum + ms, 0),
  )
  assert.ok(openedMs >= contextMs && openedMs >= 30, String(openedMs))
  assert.ok(openedMs <= opened - begun + 1, `${openedMs} vs ${opened - begun}`)
  assert.ok(!measure.includes('private') && !measure.includes('Fern'))
})
