import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { Pack } from '../runtime/store.ts'
import { antigravityInputBytes, claudeInputBytes, contextPage, nativeManagedInputBudget } from '../runtime/managed-context.ts'
import { instructions, roleTitle } from '../runtime/prompts.ts'
import { publicCard } from '../runtime/teammate-profile.ts'
import { catalogTools, dynamicTools, modelSchema, sessionDynamicTools } from '../runtime/toolkit/native-wire.ts'
import { catalog } from '../runtime/toolkit/contracts.ts'
import { recordThreadContext, threadOutgrown, threadRolloverTokens, turnUsageTracker } from '../runtime/model-usage.ts'

const role = 'Be the owner’s first point of contact for product feedback on acme/wolfpack. ' +
  'Take screenshots, bug reports, rough ideas, and “this feels off” seriously. '.repeat(30)

function system() {
  return instructions({
    agent_name: 'Dibs', workshop_owner_choices: 'yes', role_name: role, pack_name: 'Wolfpack',
    membership_id: 'm', root_job_id: 'r', task_id: 't', owner_membership_id: 'm', objective: 'o',
    deliverable: 'd', acceptance_criteria: 'c', effective_capabilities: 'e', authorization_refs: 'a',
    task_state: 'running', authenticated_requester_ref: 'owner', root_budget_counters: '3 calls used',
  }, role)
}

test('the system prompt carries a long role once and drops unfilled record lines', () => {
  const text = system()
  assert.equal(text.split('Take screenshots, bug reports').length - 1, 30)
  assert.match(text, /serving as Be the owner’s first point of contact for product feedback on acme\/wolfpack in the Wolfpack Pack/)
  assert.doesNotMatch(text, /^[A-Z][A-Z ,/-]+: Unspecified$/m)
  assert.match(text, /^CURRENT STATE: running$/m)
  assert.ok(text.length - role.length < 24_000, String(text.length - role.length))
})

test('a role title keeps the first sentence within its limit', () => {
  assert.equal(roleTitle('Triage'), 'Triage')
  assert.equal(roleTitle('Own triage. Then merge.'), 'Own triage')
  assert.ok(roleTitle('word '.repeat(100)).length <= 161)
})

test('teammate cards keep a bounded role summary', () => {
  const card = publicCard({ name: 'Bolt', role: 'Implement issues. ' + 'Read the handoff and verify the repository first. '.repeat(20),
    specialties: 'Builds', ownership: 'PRs', examples: [] } as any)
  assert.ok(card.role.length <= 281, String(card.role.length))
  assert.match(card.role, /^Implement issues\./)
  assert.equal(publicCard({ name: 'Iris', role: 'Review PRs.', specialties: '', ownership: '', examples: [] } as any).role, 'Review PRs.')
})

test('model-facing tool schemas leave host-checked constraints to the host', () => {
  const wire = JSON.stringify(dynamicTools)
  assert.doesNotMatch(wire, /"\$schema"|"pattern":"|"minLength"|"minItems"/)
  assert.match(wire, /"maxLength"/)
  const ast = catalogTools.find(t => t.name === 'pack_coding_ast_grep')!
  assert.ok((ast.inputSchema as any).properties.pattern, 'a field named pattern survives')
  const full = JSON.stringify(Object.values(catalog).map(t => z.toJSONSchema(t.input)))
  const slim = JSON.stringify(Object.values(catalog).map(t => modelSchema(z.toJSONSchema(t.input))))
  assert.ok(slim.length < full.length * 0.85, `${slim.length} vs ${full.length}`)
  const wireBytes = Buffer.byteLength(wire)
  const legacyBytes = Buffer.byteLength(JSON.stringify(catalogTools))
  assert.ok(wireBytes < 85_000 / 2, String(wireBytes))
  assert.ok(legacyBytes < 85_000, String(legacyBytes))
  assert.doesNotMatch(wire, /pack_people_lookup|pack_people_suggest/)
  assert.ok(sessionDynamicTools({tools: [{id: 'people.lookup'}]}).some(tool => tool.name === 'pack_people_lookup'))
  assert.doesNotMatch(wire, /pack_slack_channel/)
  assert.ok(sessionDynamicTools({tools: [{id: 'slack.channel'}]}).some(tool => tool.name === 'pack_slack_channel'))
  assert.doesNotMatch(wire, /pack_work_swarm_/)
  assert.doesNotMatch(JSON.stringify(catalogTools), /pack_work_swarm_/)
  assert.deepEqual(sessionDynamicTools({tools: [
    {id: 'work.swarm_read'}, {id: 'work.swarm_post'}, {id: 'work.swarm_wait'},
  ]}).map(tool=>tool.name), ['pack_work_swarm_read', 'pack_work_swarm_post', 'pack_work_swarm_wait'])
  assert.throws(() => catalog['pages.publish'].input.parse({ title: '\u0001', summary: 'short', sections: [] }))
})

test('a resumed thread past the rollover size starts fresh', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'context-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Context')
  t.after(() => { p.db.close(); rmSync(root, { recursive: true, force: true }) })
  const usage = turnUsageTracker()
  usage.observe({ total: { inputTokens: 30_000, outputTokens: 500, totalTokens: 30_500 }, last: { inputTokens: 30_000, outputTokens: 500, totalTokens: 30_500 } })
  usage.observe({ total: { inputTokens: 81_000, outputTokens: 900, totalTokens: 81_900 }, last: { inputTokens: 51_000, outputTokens: 400, totalTokens: 51_400 } })
  assert.equal(usage.context(), 51_400)
  assert.equal(threadOutgrown(p, 'thread-a'), false)
  recordThreadContext(p, 'thread-a', 20_000)
  assert.equal(threadOutgrown(p, 'thread-a'), false)
  recordThreadContext(p, 'thread-a', usage.context())
  assert.equal(threadOutgrown(p, 'thread-a'), threadRolloverTokens < 51_400)
  assert.equal(threadOutgrown(p, undefined), false)
})


test('native context admits required long evidence within the real provider envelope', () => {
  assert.equal(nativeManagedInputBudget(undefined, 20_000, 55_000), 32_000)
  assert.equal(nativeManagedInputBudget(claudeInputBytes, 20_000, 55_000), 59_000)
  assert.equal(nativeManagedInputBudget(antigravityInputBytes, 40_000, 55_000), antigravityInputBytes - 48_000)
  assert.equal(nativeManagedInputBudget(antigravityInputBytes, 20_000, 1_000), 32_000)
})

test('large scoped pages preserve exact unicode and reduce read calls', () => {
  const text = 'x'.repeat(999) + '😀' + '界'.repeat(16_000)
  const recover = (size: number) => {
    let next: number | null = 0, assembled = '', calls = 0
    do {
      const page = contextPage(text, next!, size)
      assembled += page.text
      next = page.next
      calls++
    } while (next !== null)
    assert.equal(assembled, text)
    return calls
  }
  assert.equal(recover(1000), 18)
  assert.equal(recover(8000), 3)
  assert.deepEqual(contextPage('😀x', 0, 1), {text:'😀', next:2})
})
