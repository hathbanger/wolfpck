import test from 'node:test'
import assert from 'node:assert/strict'
import { shortlist, dress, freshName, designerFit, fittingExclusions } from '../ui/wolf-fitting.ts'
const team = {
  name: 'Orchard',
  agents: [
    {
      name: 'Thimble',
      role: 'Investigate regressions and reproduce bugs. Check test coverage.',
      ownership: 'Reproduce bugs and test fixes.',
    },
  ],
  goal: 'Get the iPhone app launch ready',
  stack: ['SwiftUI'],
  suggestions: [],
  recruited: [],
}
test('fitting picks respond to what the Pack does, who is already there and what the owner needs', () => {
  const picks = shortlist(team, '')
  assert.equal(picks.length, 3)
  assert.equal(new Set(picks.map((x) => x.id)).size, 3)
  assert.equal(picks[0].id, 'release')
  const specific = shortlist(team, 'write release notes and documentation')
  assert.equal(specific[0].id, 'editor')
  const overlap = shortlist(team, 'reproduce bugs and test fixes')
  assert.equal(overlap[0].id, 'qa')
  assert.match(overlap[0].why, /Thimble/)
  assert.notEqual(overlap[0].draft.name, 'Thimble')
  assert(!overlap.some((x) => x.draft.role.includes(team.agents[0].role)))
  assert.notEqual(shortlist({ ...team, goal: 'Track customer interviews', stack: [] }, '')[0].id, picks[0].id)
})
test('unfilled Pack recommendations come first and recruited roles are excluded', () => {
  const suggestion = {
    id: 'berry',
    title: 'Berry scout',
    name: 'Pip',
    role: 'Find the freshest fruit.',
    firstTask: 'Review inventory.',
    evidence: ['harvest.csv'],
  }
  const snapshot = { ...team, suggestions: [suggestion] }
  assert.equal(shortlist(snapshot, '')[0].id, 'audit:berry')
  assert(!shortlist({ ...snapshot, recruited: ['berry'] }, '').some((row) => row.id === 'audit:berry'))
  assert(
    !shortlist({ ...snapshot, agents: [{ name: 'Pip', role: 'Find the freshest fruit.' }] }, '').some(
      (row) => row.id === 'audit:berry',
    ),
  )
  assert.equal(freshName('Fable', [{ name: 'fable' }, { name: 'Fable 2' }]), 'Fable 3')
})
test('traits can be tried and removed without mutating drafts, exceeding limits or changing tools', () => {
  const pick = shortlist(team, '')[0]
  const base = { ...pick.draft }
  const next = dress(base, ['Direct', 'Direct', 'Warm'])
  assert(next)
  assert.equal(next.role.split('Lead with the answer.').length, 2)
  assert.deepEqual(dress(base, []), pick.draft)
  assert.equal(dress({ ...base, role: 'X'.repeat(3990) }, ['Direct']), null)
  assert.equal(next.ownership, base.ownership)
  assert(!('binding' in next))
  assert(!('excludedTools' in next))
})
test('a teammate’s specialty changes the local picks even with no audit and no owner request', () => {
  const empty = { ...team, goal: '', stack: [], agents: [] }
  const build = { ...empty, agents: [{ name: 'Ada', role: 'Build and refactor backend code in Python.' }] }
  const docs = { ...empty, agents: [{ name: 'Amos', role: 'Write documentation and release notes.' }] }
  assert.equal(shortlist(build, '')[0].id, 'qa')
  assert.match(shortlist(build, '')[0].why, /Ada/)
  assert.notEqual(shortlist(docs, '')[0].id, shortlist(build, '')[0].id)
})
test('the designer’s explicit read-only decision survives fitting, review and refinement', () => {
  const draft = shortlist(team, '')[0].draft
  const stub = {
    draft,
    reply: 'Ready',
    requiredTools: [],
    missingCapabilities: [],
    workspaceAccess: 'read-only' as const,
  }
  const fit = designerFit(team, stub, 'handmade')
  assert.deepEqual(fittingExclusions(fit.requirements), ['desktop.verify', 'workspace.edit'])
  assert.deepEqual(fittingExclusions(fit.requirements, ['existing', 'workspace.edit']), ['existing', 'workspace.edit'])
  assert.deepEqual(fittingExclusions(undefined, ['existing', 'workspace.edit']), ['existing', 'workspace.edit'])
  assert.deepEqual(
    fittingExclusions({ ...fit.requirements!, workspaceAccess: 'editable' }, ['existing', 'workspace.edit']),
    ['existing'],
  )
  assert.deepEqual(fittingExclusions(shortlist(team, '')[0].requirements), ['desktop.verify'])
})
