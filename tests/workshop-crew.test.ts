import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { aegisProfile, gaugeProfile, installAegis } from '../runtime/workshop/crew.ts'
import { installHomebaseAuditor } from '../runtime/workshop/homebase-audit.ts'
import { installPermissionsResident, permissionsResident, permissionsResidentRole } from '../runtime/workshop/permissions-resident.ts'
import { conversationMode } from '../runtime/conversation-profile.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'

const binding = { provider: 'codex-account', model: 'gpt-5.4' } as const
const owner = (p: Pack, thread: string) => p.one('select owner from threads where id=?', thread).owner
const agent = (p: Pack, id: string) => p.one('select name,role from agents where id=?', id)

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'workshop-crew-'))
  const other = new Pack(dir, randomUUID(), 'Other Pack')
  let workshop = createWorkshop(dir, new Set([other]), developmentCheckout)
  t.after(() => {
    workshop.db.close()
    other.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { workshop, other, restart() {
    const id = workshop.id
    workshop.db.close()
    workshop = new Pack(dir, id)
    return workshop
  } }
}

test('Workshop adopts matching crew by role, preserves chats and customizations on restart', t => {
  const { workshop, other, restart } = fixture(t)
  const aegis = workshop.agent('Aegis', aegisProfile.role, 'A', binding)
  const steve = workshop.agent('Steve', gaugeProfile.role, 'S', binding)
  const otherSteve = other.agent('Steve', gaugeProfile.role, 'S', binding)
  installReviews(workshop)
  installHomebaseAuditor(workshop)
  const sweep = workshop.one('select thread from homebase_auditor').thread
  const gauge = owner(workshop, steve)
  assert.equal(workshop.one('select thread from workshop_aegis').thread, aegis)
  assert.equal(workshop.one('select member from workshop_engineer').member, gauge)
  assert.equal(agent(workshop, gauge).name, 'Gauge')
  assert.equal(agent(other, owner(other, otherSteve)).name, 'Steve')
  workshop.run("update agents set name='Midge', role='Owner cleanup policy' where id=?", owner(workshop, sweep))
  workshop.run("update agents set name='Native engineering', role='Owner engineering policy' where id=?", gauge)
  const count = workshop.one('select count(*) n from agents').n
  const reopened = restart()
  installReviews(reopened)
  installHomebaseAuditor(reopened)
  assert.equal(reopened.one('select count(*) n from agents').n, count)
  assert.equal(reopened.one('select thread from workshop_aegis').thread, aegis)
  assert.equal(reopened.one('select thread from homebase_auditor').thread, sweep)
  assert.deepEqual({ ...agent(reopened, owner(reopened, sweep)) }, { name: 'Sweep', role: 'Owner cleanup policy' })
  assert.deepEqual({ ...agent(reopened, gauge) }, { name: 'Native engineering', role: 'Owner engineering policy' })
})

test('a name collision cannot register an unrelated Workshop member', t => {
  const { workshop } = fixture(t)
  const falseAegis = workshop.agent('Aegis', 'Private custom workflow', 'A', binding)
  const falseGauge = workshop.agent('Gauge', 'Another custom workflow', 'G', binding)
  installReviews(workshop)
  assert.equal(installAegis(workshop, workshopIdentity(workshop)!.thread), undefined)
  assert.equal(workshop.rows('select thread from workshop_aegis').length, 0)
  assert.equal(agent(workshop, owner(workshop, falseAegis)).role, 'Private custom workflow')
  const gauge = workshop.one('select member from workshop_engineer').member
  assert.notEqual(gauge, owner(workshop, falseGauge))
  assert.equal(agent(workshop, gauge).role, gaugeProfile.role)
})

test('fresh Workshop provisions the six role-based crew identities', t => {
  const { workshop } = fixture(t)
  installReviews(workshop)
  installHomebaseAuditor(workshop)
  installPermissionsResident(workshop)
  assert.deepEqual(workshop.rows('select name from active_agents order by name').map(agent => agent.name),
    ['Aegis', 'Dexter', 'Gauge', 'Latch', 'Sage', 'Sweep'])
})


test('Workshop permissions identity is dedicated, execution-first, and durable without name-based privilege adoption', t => {
  const { workshop, other, restart } = fixture(t)
  const custom = workshop.agent('Latch', permissionsResidentRole, 'L', binding)
  const outside = other.agent('Latch', permissionsResidentRole, 'L', binding)
  assert.equal(installPermissionsResident(other),undefined)
  assert.equal(permissionsResident(other),undefined)
  const resident = installPermissionsResident(workshop)!
  assert.notEqual(resident.member,owner(workshop,custom))
  assert.notEqual(resident.member,owner(other,outside))
  assert.equal(agent(workshop,resident.member).name,'Latch 2')
  assert.equal(agent(workshop,resident.member).role,permissionsResidentRole)
  assert.equal(conversationMode(workshop,resident.member),'execute')
  assert.match(workshop.one('select description from teammate_profiles where member=?',resident.member).description,/On-call Workshop specialist/)
  assert.deepEqual(installPermissionsResident(workshop),resident)
  assert.deepEqual(permissionsResident(workshop),resident)
  const count=workshop.one('select count(*) n from agents').n
  workshop.run('update agents set name=?,role=? where id=?','Key Lead','Owner-customized permissions role',resident.member)
  const reopened=restart()
  assert.deepEqual(installPermissionsResident(reopened),resident)
  assert.equal(reopened.one('select count(*) n from agents').n,count)
  assert.equal(agent(reopened,resident.member).name,'Key Lead')
  assert.equal(agent(reopened,resident.member).role,'Owner-customized permissions role')
  assert.equal(permissionsResident(other),undefined)
  reopened.removeMember(resident.member)
  assert.equal(permissionsResident(reopened),undefined)
  assert.equal(installPermissionsResident(reopened),undefined)
  assert.equal(reopened.one('select count(*) n from agents').n,count)
})
