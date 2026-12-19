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
import { saveScoutExample, skillScoutState } from '../runtime/workshop/skill-scout.ts'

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
})
