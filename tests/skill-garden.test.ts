import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installSkillTables, stageSkill, releaseSkill, effectiveSkills } from '../runtime/workshop/skills.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { applyGarden, planGarden, garden, agentHabits } from '../runtime/workshop/skill-garden.ts'
import { applyProposal, detectFlags, openSession, therapyFlagNote, habitOverload, habitBatch } from '../runtime/agent-therapy.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { harnessHabits, learnedRules } from '../runtime/learned-rules.ts'
import { instructions } from '../runtime/prompts.ts'

const day = 86400000
function setup(t: { after: (f: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-garden-')), p = new Pack(dir, randomUUID(), 'Demo'), packs = new Set([p])
  const w = createWorkshop(dir, packs, developmentCheckout)
  t.after(() => { for (const pack of packs) pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  installSkillTables(w); installReviews(w)
  const binding = { provider: 'ollama' as const, model: 'fixture' }
  const lead = String(p.one('select owner from threads where id=?', p.agent('Juno', 'Alpha', 'J', binding)).owner)
  const thread = p.agent('Anvil', 'Builds things', 'A', binding)
  const member = String(p.one('select owner from threads where id=?', thread).owner)
  setPackAlpha(p, lead)
  w.run('insert into dexter_sources(pack) values(?)', p.id)
  const habit = (name: string, age: number, scope = 'agent') => {
    const owner = scope === 'agent' ? p.id + '/' + member : p.id
    const k = stageSkill(w, scope, owner, 'fixture', { markdown: `---\nname: ${name}\ndescription: How to ${name.replace(/-/g, ' ')}\n---\nSteps.\n` })
    w.run('update skill_versions set created=? where scope=? and owner=? and name=?', Date.now() - age * day, scope, owner, name)
    releaseSkill(w, k, 1, 'active')
    return { scope, owner, name, version: k.version }
  }
  const use = (k: { scope: string; owner: string; name: string; version: number }, outcome: string, task: string = randomUUID()) =>
    w.run('insert into skill_uses(id,scope,owner,name,version,pack,agent,task,run,at,outcome) values(?,?,?,?,?,?,?,?,?,?,?)',
      randomUUID(), k.scope, k.owner, k.name, k.version, p.id, member, task, randomUUID(), Date.now(), outcome)
  return { p, w, member, thread, habit, use }
}

test('the garden retires idle habits, disables failing ones and promotes proven ones', t => {
  const { p, w, member, habit, use } = setup(t)
  const idle = habit('never-used', garden.idleDays + 1)
  habit('fresh-unused', 1)
  const failing = habit('keeps-failing', 3)
  for (let i = 0; i < 6; i++) use(failing, i < 3 ? 'failed' : 'applied')
  const proven = habit('check-the-receiver', 5)
  for (let i = 0; i < garden.promoteApplied; i++) use(proven, 'applied', i < 4 ? 'task-' + i : 'task-0')
  const plan = planGarden(w, new Set([p.id]))
  assert.deepEqual(plan.map(a => [a.action, a.name, a.to ?? null]).sort(), [
    ['promoted', 'check-the-receiver', 'pack'], ['retired', 'never-used', null], ['slipped', 'keeps-failing', null]])
  assert.deepEqual(planGarden(w, new Set()), [], 'Packs without autopilot are left alone')
  applyGarden(w, plan)
  const status = (k: { scope: string; owner: string; name: string }) => w.one('select status from skill_heads where scope=? and owner=? and name=?', k.scope, k.owner, k.name).status
  assert.equal(status(idle), 'disabled')
  assert.equal(status(failing), 'disabled')
  assert.equal(status({ scope: 'pack', owner: p.id, name: 'check-the-receiver' }), 'active')
  assert.ok(effectiveSkills(p, 'someone-else').some(s => s.name === 'check-the-receiver'), 'every agent in the Pack now gets the proven habit')
  assert.deepEqual(w.rows("select kind from improvement_log where kind like 'garden-%' order by kind").map(r => r.kind), ['garden-promoted', 'garden-retired', 'garden-slipped'])
  assert.deepEqual(planGarden(w, new Set([p.id])).filter(a => a.action === 'promoted' && a.to === 'pack'), [], 'promotion happens once')
  detectFlags(p)
  const slipped = p.rows("select evidence from therapy_flags where member=? and trigger='habit_slipped'", member)
  assert.equal(slipped.length, 1)
  assert.equal(JSON.parse(String(slipped[0].evidence)).skill, 'keeps-failing')
})

test('an overloaded agent is flagged for therapy, and applying the fix folds its habits away', t => {
  const { p, w, member, habit } = setup(t)
  for (let i = 0; i < habitOverload + 5; i++) habit('habit-' + String(i).padStart(2, '0'), 2)
  detectFlags(p)
  const flag = p.rows("select id, evidence from therapy_flags where member=? and trigger='habit_overload'", member)[0]
  assert.ok(flag)
  const evidence = JSON.parse(String(flag.evidence))
  assert.equal(evidence.count, habitOverload + 5)
  assert.equal(evidence.skills.length, habitBatch)
  assert.match(therapyFlagNote(p), /Anvil \(too many one-off habits/)
  detectFlags(p)
  assert.equal(p.rows("select 1 from therapy_flags where trigger='habit_overload'").length, 1, 'one flag per week')
  const opened = openSession(p, { actor: 'owner' }, { member, flag: String(flag.id), note: 'Fold these into general rules.' })
  const proposal = randomUUID()
  p.run(`insert into therapy_proposals(id,session,role,memory,profile,cause,reason,diff,rehearsal,passed,created,cases)
    values(?,?,?,?,?,?,?,?,?,1,?,'[]')`, proposal, opened.session, opened.role, 'Check the receiving side before saying done.',
    JSON.stringify(opened.profile), 'context', 'fold habits', '[]', '[]', Date.now())
  p.run("update therapy_sessions set state='awaiting_owner' where id=?", opened.session)
  applyProposal(p, { actor: 'owner' }, { session: opened.session, proposal })
  const folded = evidence.skills.map((s: { name: string }) => s.name)
  assert.equal(agentHabits(w, p.id, member).length, habitOverload + 5 - habitBatch)
  assert.ok(agentHabits(w, p.id, member).every(h => !folded.includes(h.name)))
  assert.equal(w.rows("select 1 from improvement_log where kind='garden-folded'").length, habitBatch)
})

test('habits whose lesson moved into the shared instructions retire, and every agent gets the lesson', t => {
  const { p, w, habit } = setup(t)
  const name = [...harnessHabits][0]
  const moved = habit(name, 1)
  const kept = habit('a-one-feature-recipe', 1)
  const plan = planGarden(w, new Set([p.id]))
  assert.deepEqual(plan.map(a => [a.action, a.name]), [['folded', name]])
  applyGarden(w, plan)
  assert.equal(w.one('select status from skill_heads where scope=? and owner=? and name=?', moved.scope, moved.owner, moved.name).status, 'disabled')
  assert.equal(w.one('select status from skill_heads where scope=? and owner=? and name=?', kept.scope, kept.owner, kept.name).status, 'active')
  const prompt = instructions({ agent_name: 'Rivet', role_name: 'Builder', pack_name: 'Demo', membership_id: 'm', root_job_id: 'r' }, 'Build things.')
  assert.ok(prompt.includes(learnedRules))
  assert.ok(learnedRules.split(/\s+/).length < 600)
})
