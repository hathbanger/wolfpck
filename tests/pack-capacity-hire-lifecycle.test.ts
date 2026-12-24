import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { packAlphaContacts } from '../runtime/command-center-home.ts'
import { capacityHire, setCapacityHiringPolicy } from '../runtime/pack-capacity-hire.ts'
import { Pack } from '../runtime/store.ts'
import type { Principal } from '../runtime/toolkit/contracts.ts'

function hireActor(member: string, root: string, thread: string, consultationMembers?: Principal['consultationMembers']): Principal {
  return {
    actor: 'agent', member, root, session: thread, run: randomUUID(), guard() {},
    audience: [member], privateAccess: false, packCapacityAlpha: true, consultationMembers,
  }
}

test('navigation fallback is denied at the mutation boundary, not treated as a configured Alpha', t => {
  const dir = mkdtempSync(join(tmpdir(), 'roster-receipt-'))
  const pack = new Pack(dir, randomUUID(), 'Community archive')
  t.after(() => {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = pack.agent('Coordinator', 'Archive research', 'C', { provider: 'ollama', model: 'fixture' })
  const member = String(pack.one('select owner from threads where id=?', thread).owner)
  const counts = () => ['agents', 'threads', 'capacity_hires'].map(table => Number(pack.one(`select count(*) n from ${table}`).n))
  const before = counts()
  const principal = hireActor(member, randomUUID(), thread)
  const hire = { skill: 'oral-history', name: 'Archivist', role: 'Review recorded oral histories' }
  // Model an inconsistent restored Pack and a stale principal, not a way to enable hiring.
  pack.run('insert into pack_capacity_hiring(member,singleton) values(?,1)', member)
  assert.equal(packAlphaContacts(pack).alpha?.member, member)
  assert.throws(() => capacityHire(pack, principal, hire), /Only the current Pack Alpha/)
  assert.deepEqual(counts(), before)
  // The actual owner policy path pins the Alpha, so the legitimate actor can
  // reach the shortage check. Without evidence, this still creates nothing.
  setCapacityHiringPolicy(pack, member, true)
  assert.throws(() => capacityHire(pack, principal, hire), /no recorded sustained capacity shortage/)
  assert.deepEqual(counts(), before)
})

test('a configured Alpha recruits one real member and personal chat per shortage across restart', t => {
  const dir = mkdtempSync(join(tmpdir(), 'roster-replay-'))
  const id = randomUUID()
  let pack = new Pack(dir, id, 'Community archive')
  t.after(() => {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const binding = { provider: 'ollama' as const, model: 'fixture' }
  const alphaThread = pack.agent('Coordinator', 'Archive research', 'C', binding)
  const alpha = String(pack.one('select owner from threads where id=?', alphaThread).owner)
  setCapacityHiringPolicy(pack, alpha, true)
  const templateThread = pack.agent('Researcher', 'Oral history', 'R', binding)
  const template = String(pack.one('select owner from threads where id=?', templateThread).owner)
  const root = randomUUID()
  const brief = 'Index oral history interviews'
  pack.run('insert into roots(id,objective) values(?,?)', root, brief)
  const lead = pack.task(root, alpha, alphaThread, brief, 'running')
  const request = pack.event(alphaThread, lead, 'owner', 'text', { text: brief })
  const child = pack.consult(pack.one('select * from tasks where id=?', lead), template, request, brief, 'Return a list', 5)
  const skill = 'oral-history'
  pack.run(`insert into consultation_capacity_routes(root,sender,fingerprint,child,reason,availability,skill,created,recommended)
    values(?,?,?,?,?,?,?,?,1)`, root, alpha, randomUUID(), child, 'qualified_pool_busy', 'at_capacity', skill, Date.now())
  const actor = hireActor(alpha, root, alphaThread, [{ id: template, name: 'Researcher' }])
  const hire = { skill, name: 'Archivist', role: 'Review recorded oral histories' }
  const counts = () => ['agents', 'threads', 'capacity_hires'].map(table => Number(pack.one(`select count(*) n from ${table}`).n))
  const before = counts()
  assert.throws(() => capacityHire(pack, { ...actor, member: template }, hire), /Only the current Pack Alpha/)
  assert.deepEqual(counts(), before)
  const otherDir = mkdtempSync(join(tmpdir(), 'roster-foreign-'))
  const otherPack = new Pack(otherDir, randomUUID(), 'Community garden')
  t.after(() => {
    otherPack.db.close()
    rmSync(otherDir, { recursive: true, force: true })
  })
  const otherThread = otherPack.agent('Gardener', 'Community gardening', 'G', binding)
  const otherAlpha = String(otherPack.one('select owner from threads where id=?', otherThread).owner)
  setCapacityHiringPolicy(otherPack, otherAlpha, true)
  assert.throws(() => capacityHire(pack, hireActor(otherAlpha, root, otherThread), hire), /Only the current Pack Alpha/)
  assert.deepEqual(counts(), before)
  assert.deepEqual(['agents', 'threads', 'capacity_hires'].map(table => Number(otherPack.one(`select count(*) n from ${table}`).n)), [1, 1, 0])
  const first = capacityHire(pack, actor, hire)
  assert.equal(first.reused, false)
  assert.equal(first.shortage, child)
  assert.deepEqual(counts(), before.map(n => n + 1))
  const destination = pack.one('select owner,binding from active_threads where id=?', first.thread)
  assert.equal(destination.owner, first.member)
  assert.deepEqual(JSON.parse(destination.binding), binding)
  pack.db.close()
  pack = new Pack(dir, id, 'Community archive')
  assert.deepEqual(capacityHire(pack, actor, hire), { ...first, reused: true })
  assert.deepEqual(counts(), before.map(n => n + 1))
  assert.equal(pack.one('select hired_by from capacity_hires where shortage=?', child).hired_by, alpha)
})
