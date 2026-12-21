import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke, maintain, toolkitCommand } from '../runtime/toolkit/host.ts'
import { mountedRoot, tick } from '../runtime/toolkit/sources.ts'

test('one reviewed selection recovers fifteen source questions, preserving identity and unrelated waits', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wolf-source-fixture-')))
  const packs = join(dir, 'packs'), packId = randomUUID()
  const homebase = join(dir, 'workspaces', packId), moved = join(dir, 'offline')
  await mkdir(packs, { recursive:true }); await mkdir(homebase, { recursive:true })
  await writeFile(join(homebase, 'README.md'), 'Original checkout')
  let p = new Pack(packs, packId, 'Disposable source fixture')
  t.after(async () => { p.db.close(); await rm(dir, { recursive:true, force:true }) })
  saveWorkspace(p, 'Disposable source fixture', { homebase, location:'server', repository:'https://github.com/example/fixture', instructionMode:'none', instructionFile:'', instructionText:'' })
  const cmd = (name:string, args:Record<string,unknown>) => toolkitCommand(p,name,args)
  const id = await cmd('toolkitHomebase',{ expected:homebase })
  await tick(p)
  const source = () => p.one('select * from kit_sources where id=?',id)
  assert.equal(source().state,'ready',source().issue)
  const thread = p.agent('Fixture Reader','Reads source','R',{ provider:'ollama', model:'fixture' })
  const revoked = p.agent('Revoked Reader','Reads source','X',{ provider:'ollama', model:'fixture' })
  const member = (thread:string) => p.one('select owner from threads where id=?',thread).owner
  const ask = (thread:string, n:number, question = 'Can you reapprove the workspace in Toolkit → Sources?') => {
    const task = p.message(thread,`Read the approved homebase, task ${n}`)
    p.run("update tasks set state='waiting_for_input' where id=?",task)
    return {task, card:p.askOwner(p.one('select * from tasks where id=?',task),question,['Yes','No'])}
  }
  await rename(homebase,moved)
  await assert.rejects(mountedRoot(p,source()))
  const chosen = [
    ...Array.from({length:13},(_,n)=>ask(thread,n)),
    ask(thread,13,'Do you approve the replacement checkout mount in Toolkit → Sources for this reproduction?'),
    ask(thread,14,'Will you review the source in Toolkit → Sources and approve the replacement mount if it points to the intended checkout?'),
  ]
  const untouched = ask(thread,16)
  const unrelated = ask(thread,17,'Which branch should I use?')
  const denied = ask(revoked,18)
  await cmd('toolkitAccess',{ member:member(revoked), resource:id, enabled:false })
  const state = await cmd('toolkitState',{})
  const recovery = { identity:state.homebase.recovery.identity, cards:state.homebase.recovery.cards
    .filter((row:{id:string}) => [...chosen,denied].some(x => x.card===row.id))
    .map((row:{id:string;version:number}) => `${row.id}:${row.version}`) }
  assert.equal(recovery.cards.length,16)
  const run = (expected=homebase) => cmd('toolkitHomebase',{ expected,recovery })
  await assert.rejects(run(moved))
  await mkdir(homebase)
  await assert.rejects(run())
  await rm(homebase,{recursive:true})
  await symlink(moved,homebase)
  await assert.rejects(run())
  await rm(homebase)
  await rename(moved,homebase)
  assert.equal(await mountedRoot(p,source()),homebase)
  assert.deepEqual(await run(),{ recovered:15, skipped:1 })
  p.db.close()
  p=new Pack(packs,packId)
  assert.deepEqual(await run(),{ recovered:0, skipped:16 })
  for(const x of chosen){
    const result = p.one('select state,answer from cards where id=?',x.card)
    assert.equal(result.state,'cancelled')
    assert.equal(result.answer,null)
    assert.equal(p.one("select count(*) n from events where task=? and kind='task_continuation' and author='system'",x.task).n,1)
  }
  const claimed=new Set<string>()
  for(let n=0;n<15;n++){
    const receiving=p.claim()!
    assert.ok(receiving)
    claimed.add(receiving.id)
    p.finish(receiving,'completed')
  }
  assert.deepEqual(claimed,new Set(chosen.map(x=>x.task)))
  assert.equal(p.claim(),undefined)
  for (const x of [untouched,unrelated,denied]) {
    assert.equal(p.one('select state from cards where id=?',x.card).state,'pending')
    assert.equal(p.one('select state from tasks where id=?',x.task).state,'waiting_for_input')
  }
  const taskId = p.message(thread,'Read the approved homebase after a later outage')
  const task = p.claim()!
  assert.equal(task.id,taskId)
  const segment = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',segment,thread,taskId,'{}')
  const principal = agentPrincipal(p,task,segment)
  await rename(homebase,moved)
  const hash = p.one("select hash from kit_files where source=? and path='README.md'",id).hash
  const failed = await invoke(p,principal,'source.read',{source:id,path:'README.md',hash})
  assert.equal(failed.outcome,'stale',failed.summary)
  assert.match(failed.summary,/sourceBlocker/)
  const held = await invoke(p,principal,'team.ask_owner',{ question:'Wait for the approved homebase?',sourceBlocker:failed.id })
  assert.equal(held.outcome,'ok',held.summary)
  assert.equal(p.one('select state from tasks where id=?',taskId).state,'waiting_for_event')
  assert.equal(p.rows('select 1 from cards where task=?',taskId).length,0)
  p.db.close()
  p=new Pack(packs,packId)
  await rename(moved,homebase)
  await maintain(p)
  await maintain(p)
  assert.equal(p.claim()!.id,taskId)
  assert.equal(p.one("select count(*) n from events where task=? and kind='task_continuation' and author='system'",taskId).n,1)
})

test('v98 Packs missing the source failure table can reopen and run source recovery', async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'wp-v98-')))
  const packs=join(dir,'packs'), id=randomUUID(), homebase=join(dir,'workspaces',id)
  await mkdir(packs)
  await mkdir(homebase,{recursive:true})
  await writeFile(join(homebase,'README.md'),'Test source')
  let p=new Pack(packs,id,'Studio')
  t.after(async()=>{p.db.close();await rm(dir,{recursive:true,force:true})})
  saveWorkspace(p,'Studio',{homebase,location:'server',repository:'https://github.com/example/studio',instructionMode:'none',instructionFile:'',instructionText:''})
  const source=await toolkitCommand(p,'toolkitHomebase',{expected:homebase})
  await tick(p)
  assert.equal(p.one('select state from kit_sources where id=?',source).state,'ready')
  p.db.exec('drop table kit_source_failures')
  p.db.close()
  p=new Pack(packs,id)
  assert.deepEqual(p.rows('select * from kit_source_failures'),[])
  assert.equal(p.one('select source from kit_homebase_index where id=1').source,source)
  await maintain(p)
})
