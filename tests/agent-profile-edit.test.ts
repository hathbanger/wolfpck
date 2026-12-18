import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { forkRuntime } from './fixtures/headless.ts'
import { Pack } from '../runtime/store.ts'
import { mayRun } from '../server/roles.ts'

const binding = { provider: 'ollama', model: 'profile-test' }

test('agent profile edits merge per field, preserve context, and report conflicts without a partial save', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wp-profile-edit-'))
  const pack = randomUUID()
  const otherPack = randomUUID()
  new Pack(root, pack, 'Release Pack').db.close()
  new Pack(root, otherPack, 'Separate Pack').db.close()
  const runtime = forkRuntime(root, {})
  t.after(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }) })
  await runtime.ready
  const command = (action: string, args: Record<string, unknown> = {}) => runtime.call(action, { pack, ...args })
  const thread = await command('agent', { name: 'Kestrel', role: 'Verify iPhone builds.', avatar: 'K', binding })
  await command('agent', { name: 'Bastion', role: 'Verify desktop builds.', avatar: 'B', binding })
  const initial = await command('snapshot')
  const agent = initial.agents.find((entry: { name: string }) => entry.name === 'Kestrel')
  const id = agent.id
  const edit = (changes: Record<string, { base: string; value: string }>) => command('agentProfileEdit', { id, changes })

  await command('profile', { id, name: agent.name, role: 'Verify signed iPhone builds.', avatar: agent.avatar,
    description: 'Existing introduction.' })
  const changes = { ownership: { base: '', value: '  Native iPhone release evidence  ' } }
  const first = await edit(changes)
  assert.deepEqual(first, { profile: { name: 'Kestrel', role: 'Verify signed iPhone builds.', description: 'Existing introduction.',
    ownership: 'Native iPhone release evidence', specialties: '', dayToDay: '' }, conflicts: [] })
  assert.deepEqual(await edit(changes), first)

  const conflict = await edit({ role: { base: 'Verify iPhone builds.', value: 'Test CoreSimulator.' },
    specialties: { base: '', value: 'Native accessibility' } })
  assert.deepEqual(conflict, { profile: first.profile, conflicts: ['role'] })
  const resolved = await edit({ role: { base: conflict.profile.role, value: 'Test CoreSimulator.' },
    specialties: { base: '', value: 'Native accessibility' }, name: { base: 'Kestrel', value: 'Scout' } })
  assert.deepEqual(resolved.conflicts, [])
  assert.equal(resolved.profile.role, 'Test CoreSimulator.')
  assert.equal(resolved.profile.specialties, 'Native accessibility')

  const snapshot = await command('snapshot')
  const current = snapshot.agents.find((entry: { id: string }) => entry.id === id)
  assert.equal(current.name, 'Scout')
  assert.equal(current.avatar, 'S')
  assert.equal(current.binding, agent.binding)
  assert.ok(snapshot.threads.some((entry: { id: string; owner: string }) => entry.id === thread && entry.owner === id))
  await assert.rejects(edit({ name: { base: 'Scout', value: 'Bastion' }, ownership: { base: first.profile.ownership, value: 'Different' } }), /already uses that name/)
  assert.equal((await command('snapshot')).agents.find((entry: { id: string }) => entry.id === id).ownership, first.profile.ownership)
  await assert.rejects(runtime.call('agentProfileEdit', { pack: otherPack, id, changes }))
  assert.equal(mayRun('viewer', 'agentProfileEdit'), false)
  assert.equal(mayRun('member', 'agentProfileEdit'), true)
})
