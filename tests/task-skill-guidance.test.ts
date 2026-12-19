import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installSkillTables, stageSkill, releaseSkill, skillCatalog } from '../runtime/workshop/skills.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { guidanceAdoption } from '../runtime/workshop/activity.ts'
import { setAutonomy, dispatchAutonomy } from '../runtime/workshop/autonomy.ts'
import { taskSkillGuidance } from '../runtime/workshop/skill-guidance.ts'

test('scoped task recommendations are bounded, reversible and count distinct eligible tasks', t => {
  const dir=mkdtempSync(join(tmpdir(),'skill-guide-')), p=new Pack(dir,randomUUID(),'Demo'), packs=new Set([p]), w=createWorkshop(dir,packs,developmentCheckout)
  t.after(()=>{for(const pack of packs) pack.db.close(); rmSync(dir,{recursive:true,force:true})})
  installSkillTables(w); installReviews(w)
  for(const [name,desc] of [['renderer-dialog','Renderer dialog'],['renderer-dialog-copy','Renderer dialog'],['renderer-menu','Renderer menu'],['renderer-panel','Renderer panel'],['renderer-list','Renderer list'],['build-linter','Build linter']]) {
    const k=stageSkill(w,'pack',p.id,'fixture',{markdown:`---\nname: ${name}\ndescription: ${desc}\n---\nTest.\n`});releaseSkill(w,k,1,'active')
  }
  const guide=()=>taskSkillGuidance(p,'agent',['agent'],false,'renderer dialog',false).map(s=>s.name)
  assert.equal(skillCatalog(p,'agent',['agent']).length,6); assert.deepEqual(guide(),['renderer-dialog','renderer-list','renderer-menu'])
  assert.deepEqual(guidanceAdoption(w),[])
  const thread=p.agent('Rivet','Renderer','R',{provider:'ollama',model:'fixture'}), member=p.one('select owner from threads where id=?',thread).owner
  setAutonomy(w,p,true)
  const task=p.message(thread,'Renderer dialog'), selected=taskSkillGuidance(p,member,[member],false,'renderer dialog',false)
  for(let n=0;n<2;n++) p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',randomUUID(),thread,task,JSON.stringify({effectiveSkills:selected,skillGuidanceVersion:1}))
  p.event(thread,task,member,'text',{text:'Dialog checked.'}); p.run("update tasks set state='completed' where id=?",task)
  dispatchAutonomy(w,packs)
  const stats=guidanceAdoption(w); assert.equal(stats.length,3); assert.ok(stats.every(s=>s.opportunities===1 && s.loaded===0))
  const skill=selected[0]; w.run('insert into skill_uses(id,scope,owner,name,version,pack,agent,task,run,at) values(?,?,?,?,?,?,?,?,?,?)',randomUUID(),skill.scope,skill.owner,skill.name,skill.version,p.id,member,task,randomUUID(),Date.now()); assert.equal(guidanceAdoption(w).find(s=>s.name===skill.name)?.loaded,1)
  assert.equal(taskSkillGuidance(p,'agent',['agent'],false,'unrelated',false).length,0)
  assert.ok(skillCatalog(p,'agent',['agent']).some(s=>s.name==='renderer-dialog-copy'))
})
