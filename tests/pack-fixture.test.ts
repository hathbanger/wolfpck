import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { tempDir, tempPack } from './fixtures/pack.ts'

test('a temporary Pack opens with its agents, reopens on the same data and is removed afterwards', async (t) => {
  let dir = ''
  await t.test('in use', (inner) => {
    const fixture = tempPack(inner, { name: 'Harness', agents: ['Scout', 'Atlas'] })
    dir = fixture.dir
    assert.equal(fixture.p.one('select name from pack').name, 'Harness')
    assert.deepEqual(Object.keys(fixture.threads), ['Scout', 'Atlas'])
    assert.equal(fixture.p.rows('select 1 from agents').length, 2)
    const first = fixture.p
    assert.notEqual(fixture.reopen(), first)
    assert.equal(fixture.p.rows('select 1 from agents').length, 2)
    assert.ok(existsSync(tempDir(inner, 'wolfpack-harness-')))
  })
  assert.equal(existsSync(dir), false)
})
