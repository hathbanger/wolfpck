import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID as uuid } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { continueOwnerGoal, finishOwnerGoalTurn, ownerGoalContinuations,
  registerOwnerGoal, signalOwnerGoal, selfCheckLimit, selfCheckNote } from '../runtime/durable-goals.ts'
import { jobToolAllowance } from '../runtime/job-budget-renewals.ts'

function fixture(t:TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'wp-durable-goal-budget-')), pack = uuid()
  let p = new Pack(dir,pack)
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = p.agent('Lead','Verify the fixture','L',{provider:'ollama',model:'fixture'})
  const other = p.agent('Other','Unrelated private chat','O',{provider:'ollama',model:'fixture'})
  const text = '/goal Verify the receiving-side fixture.'
  const id = p.tx(()=>{const id=p.message(thread,text);registerOwnerGoal(p,id,text);return id})
  const root = p.one('select root from tasks where id=?',id).root
  const claim = () => {const t=p.claim()!;assert.equal(t.id,id);assert.equal(t.root,root);return t}
  const finish = (t:ReturnType<typeof claim>) => p.tx(()=>{p.guard(t);p.finish(t,finishOwnerGoalTurn(p,id))})
  const state = () => p.one('select state from tasks where id=?',id).state
  const reopen = () => {p.db.close();p=new Pack(dir,pack)}
  return {get p(){return p},id,root,thread,other,claim,finish,state,reopen}
}

test('owner wakes survive both sides of claim, stay private, and ACK only the original batch',t=>{
  const f = fixture(t), {id,thread,other} = f
  f.finish(f.claim())
  for (let i=0;i<selfCheckLimit;i++) {
    assert.equal(f.state(),'queued')
    const check = f.claim()
    assert.equal(ownerGoalContinuations(f.p,id,check.epoch)[0].text,selfCheckNote)
    f.finish(check)
  }
  assert.equal(f.state(),'blocked')
  assert.throws(()=>continueOwnerGoal(f.p,other,id,uuid(),'private cross-chat'),/not waiting/)
  const key = uuid()
  continueOwnerGoal(f.p,thread,id,key,'Owner evidence')
  assert.throws(()=>continueOwnerGoal(f.p,other,id,key,'Owner evidence'),/already bound/)
  f.reopen() // accepted, not claimed
  const first = f.claim(), evidence = ownerGoalContinuations(f.p,id,first.epoch)
  assert.match(evidence[0].text,/Owner evidence/)
  for (let i=0;i<17;i++) assert.ok(signalOwnerGoal(f.p,id,uuid(),'Authorized wake '+i))
  f.reopen() // claimed, not ACKed
  const same = f.claim()
  assert.ok(same.epoch>first.epoch)
  assert.deepEqual(ownerGoalContinuations(f.p,id,same.epoch),evidence)
  assert.deepEqual(ownerGoalContinuations(f.p,id,first.epoch),[])
  assert.equal(continueOwnerGoal(f.p,thread,id,key,'Owner evidence'),id)
  f.finish(same)
  for (const n of [8,8,1]) {
    const next = f.claim()
    assert.equal(ownerGoalContinuations(f.p,id,next.epoch).length,n)
    f.finish(next)
  }
  for (let i=0;i<selfCheckLimit;i++) f.finish(f.claim())
  f.reopen() // successful turn and ACK committed
  assert.equal(f.p.claim(),undefined)
  assert.equal(f.state(),'blocked')
  assert.equal(f.p.one('select count(*) n from durable_goal_wakes where task=? and consumed=1',id).n,18+2*selfCheckLimit)
  assert.equal(f.p.one('select count(*) n from tasks where root=?',f.root).n,1)
})

test('restart retains claimed evidence without automatically replaying an unconfirmed effect',t=>{
  const f=fixture(t)
  f.finish(f.claim())
  for (let i=0;i<selfCheckLimit;i++) f.finish(f.claim())
  continueOwnerGoal(f.p,f.thread,f.id,uuid(),'Read back the effect')
  f.claim()
  const op=uuid()
  f.p.run("insert into operations(id,task,kind,args,state) values(?,?,?,'{}','executing')",op,f.id,'test-effect')
  f.reopen()
  assert.equal(f.p.one('select state from operations where id=?',op).state,'unknown')
  assert.equal(f.state(),'interrupted')
  assert.equal(f.p.claim(),undefined)
  assert.equal(f.p.one('select consumed from durable_goal_wakes where task=? and receipt not like \'self-check:%\' order by rowid desc limit 1',f.id).consumed,0)
  assert.throws(()=>f.p.retry(f.id,true),/Reconcile unconfirmed/)
  f.p.run("update operations set state='completed' where id=?",op)
  f.p.retry(f.id,true)
  const resumed=f.claim()
  assert.match(ownerGoalContinuations(f.p,f.id,resumed.epoch)[0].text,/Read back the effect/)
  f.finish(resumed)
  assert.equal(f.p.one('select consumed from durable_goal_wakes where task=? and receipt not like \'self-check:%\' order by rowid desc limit 1',f.id).consumed,1)
})

test('authorized retry spends a fresh bounded model and Toolkit allowance on the same root',async t=>{
  const f=fixture(t), first=f.claim()
  const principal=(task:typeof first)=>{
    const run=uuid()
    f.p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    return agentPrincipal(f.p,task,run)
  }
  f.p.run('update kit_settings set budget=1')
  f.p.run('update roots set request_limit=1 where id=?',f.root)
  const c=principal(first)
  const grants=()=>f.p.rows('select * from grants order by rowid')
  const before=grants()
  const read=(c:ReturnType<typeof principal>)=>invoke(f.p,c,'pack.query',{sql:'select count(*) as n from tasks'})
  assert.equal((await read(c)).outcome,'ok')
  assert.equal((await read(c)).outcome,'limited')
  f.p.reserve(first)
  assert.throws(()=>f.p.reserve(first),/budget/)
  f.p.finish(first,'blocked')
  assert.throws(()=>f.p.retry(f.id),/Only the owner/)
  assert.equal(jobToolAllowance(f.p,f.root),0)
  f.p.retry(f.id,true)
  assert.throws(()=>f.p.retry(f.id,true)) // same stopped attempt cannot renew twice
  f.reopen()
  const second=f.claim()
  assert.equal(jobToolAllowance(f.p,f.root),1)
  assert.equal(f.p.one('select requests from roots where id=?',f.root).requests,1)
  f.p.reserve(second,true)
  assert.throws(()=>f.p.reserve(second),/budget/)
  const next=principal(second)
  assert.equal((await read(next)).outcome,'ok')
  assert.equal((await read(next)).outcome,'limited')
  assert.deepEqual(f.p.rows("select job_allowance,outcome from kit_activity where root=? and tool='pack.query' order by rowid",f.root)
    .map(row=>[row.job_allowance,row.outcome]),[[0,'ok'],[0,'limited'],[1,'ok'],[1,'limited']])
  assert.deepEqual(grants(),before)
  assert.equal(f.p.one('select requests from roots where id=?',f.root).requests,2)
  assert.equal(f.p.one('select native_turns from roots where id=?',f.root).native_turns,1)
})

test('current scoped proof still works after more than 64 lifetime receipts',async t=>{
  const f=fixture(t), first=f.claim()
  f.p.run('update kit_settings set budget=128')
  const principal=(task:typeof first)=>{
    const run=uuid()
    f.p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    return agentPrincipal(f.p,task,run)
  }
  const read=(c:ReturnType<typeof principal>)=>invoke(f.p,c,'pack.query',{sql:'select count(*) as n from tasks'})
  const c=principal(first)
  for (let i=0;i<64;i++) assert.equal((await read(c)).outcome,'ok')
  const prior=f.p.one("select id from kit_activity where tool='pack.query' order by rowid desc limit 1").id
  f.finish(first)
  f.reopen()
  continueOwnerGoal(f.p,f.thread,f.id,uuid(),'Recheck the fixture')
  const next=principal(f.claim())
  const latest=await read(next)
  const proof={goalCompletion:true,status:'confirmed',target:'Fixture task count',observation:'Read actual task rows'}
  assert.notEqual((await invoke(f.p,next,'work.proof',{...proof,evidence:[prior]})).outcome,'ok')
  assert.equal((await invoke(f.p,next,'work.proof',{...proof,evidence:[latest.id]})).outcome,'ok')
  assert.equal(f.p.one("select count(*) n from events where task=? and kind='goal_receipt'",f.id).n,65)
})
