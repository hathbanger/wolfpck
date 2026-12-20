import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { forkRuntime } from './fixtures/headless.ts'
import { continueOwnerGoal, namedOwnerGoal, registerOwnerGoal } from '../runtime/durable-goals.ts'
import { Pack } from '../runtime/store.ts'

function goal(dir: string) {
  const p = new Pack(dir,uuid(),'Goals')
  const binding = {provider:'ollama' as const,model:'fixture'}
  const thread = p.agent('Anvil','Lead','A',binding)
  const other = p.agent('Other','Elsewhere','O',binding)
  const text = '/goal Ship WP-MODEL-OPTIMIZER-1220 and verify it live.'
  const id = p.tx(()=>{const id=p.message(thread,text);registerOwnerGoal(p,id,text);return id})
  p.run("update tasks set state='interrupted' where id=?",id)
  return {p,thread,other,id}
}

test('an owner message naming an interrupted goal as evidence attaches to that goal and requeues it', t=>{
  const dir = mkdtempSync(join(tmpdir(),'wp-goal-evidence-'))
  const {p,thread,other,id} = goal(dir)
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const text = `WP-MODEL-OPTIMIZER-1220 completion evidence for original tracked goal ${id}: #1179 merged and live.`
  assert.equal(namedOwnerGoal(p,thread,text),id)
  assert.equal(namedOwnerGoal(p,other,text),undefined)
  assert.equal(namedOwnerGoal(p,thread,`Status of ${id}?`),undefined)
  assert.equal(namedOwnerGoal(p,thread,`evidence for ${uuid()}`),undefined)
  assert.equal(continueOwnerGoal(p,thread,id,uuid(),text),id)
  assert.equal(p.one('select state from tasks where id=?',id).state,'queued')
  p.run("update tasks set state='completed' where id=?",id)
  assert.equal(namedOwnerGoal(p,thread,text),undefined)
})

test('the owner’s evidence message resumes the goal itself, with no button to click', {timeout:20_000}, async t=>{
  const dir = mkdtempSync(join(tmpdir(),'wp-goal-evidence-runtime-'))
  const {p,thread,id} = goal(dir)
  const pack = p.id
  p.db.close()
  const runtime = forkRuntime(dir,{})
  t.after(async()=>{await runtime.close();rmSync(dir,{recursive:true,force:true})})
  await runtime.ready
  const text = `Completion evidence for original tracked goal ${id}: all three PRs merged and serving.`
  const key = uuid()
  assert.equal(await runtime.call('message',{pack,thread,key,text,connectedOwner:true}),id)
  assert.equal(await runtime.call('message',{pack,thread,key,text,connectedOwner:true}),id)
  const db = new DatabaseSync(join(dir,pack,'state.sqlite'),{readOnly:true})
  try {
    assert.equal(db.prepare('select count(*) n from durable_goal_wakes where task=?').get(id)?.n,1)
    const notes = db.prepare("select json_extract(body,'$.text') text from events where task=? and author='system' and kind='text'").all(id)
    assert.deepEqual(notes.map(n=>n.text),['Got it. I attached your evidence to the goal and resumed it. You don’t need to do anything else.'])
    assert.notEqual(db.prepare('select state from tasks where id=?').get(id)?.state,'interrupted')
  } finally { db.close() }
})
