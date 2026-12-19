import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables, stageSkill } from '../runtime/workshop/skills.ts'
import { dispatchSkillScout, saveScoutExample, setSkillScout, skillScoutState } from '../runtime/workshop/skill-scout.ts'

test('Scout practice pass survives reopen as a local candidate, not an accepted gain', t=>{
  const dir=mkdtempSync(join(tmpdir(),'scout-intake-'))
  let w=createWorkshop(dir,new Set(),developmentCheckout)
  t.after(()=>{w.db.close();rmSync(dir,{recursive:true,force:true})})
  installSkillTables(w); installReviews(w)
  const id=w.id, system=workshopIdentity(w)!,root=randomUUID()
  w.run('insert into roots(id,objective) values(?,?)',root,'Synthetic scout')
  const task=w.task(root,system.dexter,system.thread,'Synthetic scout','completed')
  const name='hand-off-a-failing-pr-check'
  const draft=stageSkill(w,'global','',system.dexter,{markdown:`---\nname: ${name}\ndescription: Check the exact revision.\n---\n\nRead the matching result.`,files:[]})
  w.run('insert into dexter_skill_scout_drafts values(?,?,?,?,?)',name,draft.version,task,'https://github.com/example/skills','Read the matching result.')
  installReviews(w)
  assert.deepEqual(skillScoutState(w).evaluationCandidates,[])
  const example=w.claim()!
  saveScoutExample(w,example,'Case A: b22 | Run 102, Format | widget.ts needs formatting.\nCase B: c33 | Run 102 is historical | The current result is unknown.')
  const {event}=w.one('select event from dexter_skill_scout_news where task=?',example.id)
  w.db.close(); w=new Pack(dir,id)
  const state=skillScoutState(w)
  assert.equal(state.enabled,false)
  assert.deepEqual(state.evaluationCandidates,[{pack:id,name,version:draft.version,event,proofTask:example.id,stage:'needs-matched-check'}])
  dispatchSkillScout(w,100)
  assert.equal(w.rows('select * from dexter_skill_scout_evaluations').length,0)
  setSkillScout(w,true)
  w.run('update dexter_skill_scout set next_at=1000 where id=1')
  const gauge=w.one('select member from workshop_engineer where id=1').member
  w.run('insert into kit_denials(member,resource) values(?,?)',gauge,'team.consult')
  dispatchSkillScout(w,200)
  assert.equal(w.rows('select * from dexter_skill_scout_evaluations').length,0)
  w.run('delete from kit_denials where member=? and resource=?',gauge,'team.consult')
  dispatchSkillScout(w,201)
  const job=w.one('select * from dexter_skill_scout_evaluations')
  const receiver=w.one('select owner,thread,state,input from tasks where id=?',job.task)
  assert.equal(receiver.owner,gauge)
  assert.equal(receiver.state,'queued')
  assert.match(receiver.input,/Do not publish/)
  const received=JSON.parse(w.one("select body from events where task=? and thread=? and kind='text'",job.task,receiver.thread).body)
  assert.deepEqual(received.workshopScoutEvaluation,{name,version:draft.version,ref:job.ref,proofTask:example.id,event})
  assert.equal(w.one('select status from skill_heads where scope=? and owner=? and name=?','global','',name).status,'draft')
  w.db.close(); w=new Pack(dir,id)
  dispatchSkillScout(w,202)
  assert.equal(w.rows('select * from dexter_skill_scout_evaluations').length,1)
  assert.deepEqual(skillScoutState(w).evaluationCandidates,[{pack:id,name,version:draft.version,event,proofTask:example.id,
    stage:'needs-matched-check',evaluationTask:job.task,evaluationState:'queued'}])
})
