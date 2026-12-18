import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { defineDurableGoal, recordDurableGoalCheck, type GoalCheck } from '../runtime/durable-goals.ts'

const checks:GoalCheck[] = [{id:'receipt',kind:'deterministic'},{id:'acceptance',kind:'judgment'}]

test('original criteria and uncertain evidence survive restart; old and foreign evidence cannot complete the goal', t=>{
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-durable-goal-'))
  const id = randomUUID()
  let p = new Pack(dir,id)
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = p.agent('Probe','Verify goal','P',{provider:'ollama',model:'fixture'})
  p.message(thread,'Complete only once the destination and acceptance are verified.')
  const task = p.claim()!
  const criteria = 'Exact owner criterion including [original punctuation].'
  defineDurableGoal(p,task.root,criteria,checks)
  const evidence = () => p.event(thread,task.id,'system','text',{text:'Synthetic adapter observation'})
  const uncertain = {check:'receipt',event:evidence(),verdict:'uncertain'} as const
  assert.deepEqual(recordDurableGoalCheck(p,task.root,0,[uncertain]),{state:'blocked',applied:true})
  p.db.close()
  p = new Pack(dir,id)
  assert.equal(defineDurableGoal(p,task.root,criteria,checks).original_criteria,criteria)
  assert.throws(()=>defineDurableGoal(p,task.root,'weaker',checks),/cannot be replaced/)
  assert.deepEqual(recordDurableGoalCheck(p,task.root,0,[uncertain]),{state:'blocked',applied:false})
  assert.deepEqual(recordDurableGoalCheck(p,task.root,1,[uncertain]),{state:'blocked',applied:false})
  const foreign = p.event(thread,null,'system','text',{text:'Unbound observation'})
  assert.throws(()=>recordDurableGoalCheck(p,task.root,1,[{check:'receipt',event:foreign,verdict:'met'}]),/this root job/)
  assert.throws(()=>recordDurableGoalCheck(p,task.root,1,[{...uncertain,verdict:'met'}]),/cannot be reclassified/)
  const read = {check:'receipt',event:evidence(),verdict:'met'} as const
  assert.deepEqual(recordDurableGoalCheck(p,task.root,1,[read]),{state:'blocked',applied:true})
  const quality = {check:'acceptance',event:evidence(),verdict:'met'} as const
  assert.deepEqual(recordDurableGoalCheck(p,task.root,2,[read,quality]),{state:'blocked',applied:true})
  const both = [{...read,event:evidence()},{...quality,event:evidence()}]
  assert.deepEqual(recordDurableGoalCheck(p,task.root,3,both),{state:'done',applied:true})
  assert.deepEqual(recordDurableGoalCheck(p,task.root,4,both),{state:'done',applied:false})
  assert.equal(p.one('select requests from roots where id=?',task.root).requests,0)
})
