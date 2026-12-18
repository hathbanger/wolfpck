import assert from 'node:assert/strict'
import test from 'node:test'
import { instructions } from '../runtime/prompts.ts'
import { roleAliases } from '../runtime/extensions/role-aliases.ts'

const coordinator = /the coordinator for this Pack/
const prompt = (name: string) => instructions({ agent_name: name, pack_name: 'Widgets' }, 'Coordinate Pack work')

test('a named role prompt follows its documented name, and an extension alias gives it to another name', (t) => {
  t.after(() => roleAliases.clear())
  assert.match(prompt('Juno'), /You are Juno, the coordinator for this Pack/)
  assert.doesNotMatch(prompt('Nova'), coordinator)
  roleAliases.set('nova', 'juno')
  assert.match(prompt('Nova'), /You are Nova, the coordinator for this Pack/)
  assert.doesNotMatch(prompt('Rex'), coordinator)
})
