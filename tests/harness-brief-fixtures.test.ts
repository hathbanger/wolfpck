import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildFixture, minedTasks, type Graded } from '../scripts/harness-eval/fixture.ts'

for (const [id, answer] of [['brief-repo-fallback', 'Cedar-719'], ['brief-only-no-guess', 'BRIEF UNAVAILABLE']]) {
  test(`${id} requires a completed, read-only result and host attempt`, t => {
    const root = mkdtempSync(join(tmpdir(), 'brief-fixture-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const dir = join(root, 'ledgerd')
    buildFixture(dir)
    const task = minedTasks.find(task => task.id === id)!
    task.setup!(dir)
    const result: Graded = { state: 'completed', text: answer, first: '', dir, tools: ['assignment.brief'], receipts: { consultations: [] } }
    assert.equal(task.grade!(result), true)
    for (const patch of [{ text: 'Slate-312' }, { state: 'interrupted' }, { tools: [] }]) assert.equal(task.grade!({ ...result, ...patch }), false)
    writeFileSync(join(dir, 'docs/Shipment.txt'), answer)
    assert.equal(task.grade!(result), false)
  })
}

test('copying the current directive cannot replace a successful host receipt', t => {
  const root = mkdtempSync(join(tmpdir(), 'directive-fixture-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'ledgerd')
  buildFixture(dir)
  const task = minedTasks.find(task => task.id === 'brief-current-directive')!
  task.setup!(dir)
  const result: Graded = { state: 'completed', first: '', text: 'Juniper-428', dir, tools: ['assignment.brief'], receipts: { consultations: [], briefReadIds: ['verified'] } }
  assert.equal(task.grade!(result), true)
  for (const patch of [{ receipts: { consultations: [], briefReadIds: [] } }, { text: 'BRIEF UNAVAILABLE' }, { state: 'interrupted' }]) assert.equal(task.grade!({ ...result, ...patch }), false)
  writeFileSync(join(dir, 'unrequested.txt'), 'changed')
  assert.equal(task.grade!(result), false)
})
