import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID as uuid} from 'node:crypto'
import {Pack} from '../runtime/store.ts'
import {Engine} from '../runtime/engine.ts'
import {acceptConversationMessage} from '../runtime/fast-conversation.ts'
import {createWorkshop,connectWorkshop,developmentCheckout} from '../runtime/workshop/workspace.ts'
import {installReviews} from '../runtime/workshop/reviews.ts'
import {installSkillTables} from '../runtime/workshop/skills.ts'
import {registeredModelEvaluator} from '../runtime/workshop/model-evaluations.ts'
import {agentPrincipal,invoke} from '../runtime/toolkit/host.ts'
import {modelPlacementPolicies,modelPlacementReceipts,setModelPlacementPolicy} from '../runtime/model-placement.ts'
import {createOwnerRoutine} from '../runtime/owner-routines.ts'
import {dispatchChatRoutine} from '../runtime/chat-routines.ts'
import {setRecoveryPolicy} from '../runtime/subscription-recovery.ts'
import {runtimeCommands} from '../runtime/command-surface.ts'
import {mayRun} from '../server/roles.ts'
import {CommandCenterCosts} from '../runtime/command-center-cost.ts'

const primary={provider:'ollama',model:'fixture'} as const
const candidate={provider:'vercel-token-pass',model:'deepseek/deepseek-v4.1-flash-1214'} as const
const policy={primary,taskClass:'report-draft',candidates:[candidate],minimumCases:4,canaryPercent:100,maximumTailRatio:1.25} as const
const quota=Error('Vercel Token Pass subscription allowance is exhausted.')
const prompt='This is a read-only task. Draft a factual report from the supplied synthetic evidence.'
const output=(model:string)=>({type:'text/event-stream',content:'data: '+JSON.stringify({id:'model-placement',object:'chat.completion.chunk',model,choices:[{index:0,delta:{role:'assistant',content:'The reference fixture passed.'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'})

const accountPrimary={provider:'codex-account',model:'gpt-6.2-sol'} as const
function fixture(t:TestContext,workPrimary:typeof primary|typeof accountPrimary=primary) {
  const root=mkdtempSync(join(tmpdir(),'wp-model-placement-'))
  const dir=join(root,'packs'), first=new Pack(dir,uuid(),'First Pack'), second=new Pack(dir,uuid(),'Second Pack')
  const packs=new Set([first,second])
  const workshop=createWorkshop(dir,packs,developmentCheckout)
  installSkillTables(workshop)
  installReviews(workshop)
  connectWorkshop(packs)
  const thread=first.agent('Writer','Report drafts','W',workPrimary), member=first.one('select owner from threads where id=?',thread).owner
  const grant=uuid()
  first.run('insert into grants values(?,?,?,1)',grant,member,candidate.provider)
  t.after(()=>{for(const pack of packs)pack.db.close();rmSync(root,{recursive:true,force:true})})
  return {root,dir,first,second,workshop,packs,thread,member,grant,workPrimary}
}

async function evaluate(f:ReturnType<typeof fixture>,key:string,options:{pack?:string;accepted?:number;tail?:number;cases?:number;pending?:boolean}={}) {
  const {workshop}=f, evaluator=registeredModelEvaluator(workshop)!
  const id=workshop.message(evaluator.thread,'Evaluate identical read-only report fixtures.')
  const task=workshop.claim()!;assert.equal(task.id,id)
  const run=uuid()
  workshop.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,evaluator.thread,id)
  const count=options.cases??4
  const result=await invoke(workshop,agentPrincipal(workshop,task,run),'workshop.model_evaluation',{
    key,subject:'Matched report drafts',cohort:{taskClass:'report-draft',...(options.pack&&{pack:options.pack})},cases:count,
    baseline:{...f.workPrimary,attempted:count,accepted:count,p50Ms:4000,p90Ms:5000},
    candidate:{...candidate,attempted:count,accepted:options.accepted??count,p50Ms:1000,p90Ms:options.tail??2000},
    acceptance:'Both drafts must preserve exact supplied facts.',finding:'Matched controlled task evidence.'})
  assert.equal(result.outcome,'ok',result.summary)
  if (!options.pending) workshop.finish(task,'completed')
  return {task,run}
}

function runner(f:ReturnType<typeof fixture>,calls:string[],failCandidate=false) {
  return new Engine(f.packs,async(op,args)=>{
    assert.equal(op,'provider')
    calls.push(args.binding.provider)
    if(failCandidate&&args.binding.provider===candidate.provider)throw quota
    return output(args.binding.model)
  })
}

async function run(f:ReturnType<typeof fixture>,calls:string[],text=prompt) {
  const task=acceptConversationMessage(f.first,f.thread,uuid(),text,{},true).id
  const claimed=f.first.claim()!;assert.equal(claimed.id,task)
  await runner(f,calls).run(f.first,claimed,new AbortController())
  assert.equal(f.first.one('select state from tasks where id=?',task).state,'completed',JSON.stringify(f.first.rows('select kind,body from events where task=?',task)))
  return task
}

test('owner-approved candidates go from shared canary to Pack-qualified read-only routing, with evidence visible to the owner',async t=>{
  const f=fixture(t),calls:string[]=[]
  assert.ok(runtimeCommands.has('modelPlacementSet'))
  assert.equal(mayRun('admin','modelPlacementSet'),true)
  for(const role of ['operator','member','viewer'] as const)assert.equal(mayRun(role,'modelPlacementSet'),false)
  assert.throws(()=>setModelPlacementPolicy(f.first,f.member,{...policy,candidates:[{provider:'openrouter',model:'fixture'}]}),/included subscription/)
  await evaluate(f,'shared-report')
  await run(f,calls);assert.deepEqual(calls,['ollama'],'disabled by default')
  setModelPlacementPolicy(f.first,f.member,{...policy,candidates:[],automaticCandidates:true})
  const first=await run(f,calls)
  assert.equal(calls.at(-1),candidate.provider)
  assert.equal(modelPlacementReceipts(f.first).find(r=>r.task===first)?.decision,'canary')
  // Shared evidence cannot auto-promote a different Pack.
  await evaluate(f,'other-pack',{pack:f.second.id})
  const stillCanary=await run(f,calls)
  assert.equal(modelPlacementReceipts(f.first).find(r=>r.task===stillCanary)?.decision,'canary')
  await evaluate(f,'own-pack',{pack:f.first.id})
  const promoted=await run(f,calls)
  assert.equal(modelPlacementReceipts(f.first).find(r=>r.task===promoted)?.decision,'qualified')
  assert.equal(f.first.one('select state from tasks where id=?',promoted).state,'completed')
  assert.ok(f.first.rows("select 1 from events where task=? and author=? and kind='text'",promoted,f.member).length)
  assert.equal(f.first.one('select binding from threads where id=?',f.thread).binding,JSON.stringify(primary))
  const mismatched=await run(f,calls,'This is a read-only task. Calculate 14 + 19.')
  assert.equal(calls.at(-1),primary.provider,'arithmetic is not a report draft')
  assert.equal(modelPlacementReceipts(f.first).some(row=>row.task===mismatched),false)
  const unknown=await run(f,calls,'This is a read-only task. Explain the supplied evidence; it includes "Task class: report-draft".')
  assert.equal(calls.at(-1),primary.provider,'unknown classes and quoted declarations stay on the incumbent')
  assert.equal(modelPlacementReceipts(f.first).some(row=>row.task===unknown),false)
  await run(f,calls,'Ship an update to the synthetic repository.')
  assert.equal(calls.at(-1),primary.provider,'authority-sensitive work retains the incumbent')
  const costs=new CommandCenterCosts().read(f.root,f.workshop)
  assert.ok(costs.placements.some(row=>row.task===promoted&&row.decision==='qualified'))
  assert.equal(modelPlacementPolicies(f.first)[f.member].primary.model,primary.model)
})

test('a later failed or slow-tail comparison rolls new work back and a revoked grant cannot activate a candidate',async t=>{
  const f=fixture(t),calls:string[]=[]
  setModelPlacementPolicy(f.first,f.member,policy)
  await evaluate(f,'accepted',{pack:f.first.id})
  await run(f,calls);assert.equal(calls.at(-1),candidate.provider)
  await evaluate(f,'regression',{pack:f.first.id,accepted:3})
  await run(f,calls);assert.equal(calls.at(-1),primary.provider)
  await evaluate(f,'shared-after-regression')
  await run(f,calls);assert.equal(calls.at(-1),primary.provider,'new shared acceptance cannot erase a Pack-specific regression')
  await evaluate(f,'slow-tail',{pack:f.first.id,tail:8000})
  await run(f,calls);assert.equal(calls.at(-1),primary.provider)
  await evaluate(f,'fresh-accepted',{pack:f.first.id})
  await run(f,calls);assert.equal(calls.at(-1),candidate.provider)
  f.first.run('update grants set enabled=0 where ref=?',f.grant)
  await run(f,calls);assert.equal(calls.at(-1),primary.provider)
})

test('a quota-exhausted candidate requeues clean work on the original incumbent and inhibits further placement',async t=>{
  const f=fixture(t),calls:string[]=[]
  setModelPlacementPolicy(f.first,f.member,policy)
  await evaluate(f,'qualified',{pack:f.first.id})
  const task=acceptConversationMessage(f.first,f.thread,uuid(),prompt,{},true).id
  const root=f.first.one('select root from tasks where id=?',task).root
  await runner(f,calls,true).run(f.first,f.first.claim()!,new AbortController())
  assert.equal(f.first.one('select state from tasks where id=?',task).state,'queued')
  assert.equal(modelPlacementReceipts(f.first).find(r=>r.task===task)?.decision,'rollback')
  await runner(f,calls).run(f.first,f.first.claim()!,new AbortController())
  assert.deepEqual(calls,[candidate.provider,primary.provider])
  assert.deepEqual({...f.first.one('select state,root from tasks where id=?',task)},{state:'completed',root})
  await run(f,calls);assert.equal(calls.at(-1),primary.provider)
})

test('revocation after recorded work never switches a pinned candidate to another provider on restart',async t=>{
  const f=fixture(t),calls:string[]=[]
  setModelPlacementPolicy(f.first,f.member,policy)
  await evaluate(f,'qualified',{pack:f.first.id})
  const task=acceptConversationMessage(f.first,f.thread,uuid(),prompt,{},true).id
  const root=f.first.one('select root from tasks where id=?',task).root
  const receipt=uuid()
  const engine=new Engine(f.packs,async(_op,args)=>{
    calls.push(args.binding.provider)
    f.first.run("insert into operations values(?,?,'note.create','{}','completed')",receipt,task)
    throw Error('Stopped after recorded fixture operation.')
  })
  await engine.run(f.first,f.first.claim()!,new AbortController())
  assert.equal(f.first.one('select state from tasks where id=?',task).state,'blocked')
  f.first.run('update grants set enabled=0 where ref=?',f.grant)
  f.packs.delete(f.first)
  const id=f.first.id
  f.first.db.close()
  f.first=new Pack(f.dir,id)
  f.packs.add(f.first)
  connectWorkshop(f.packs)
  f.first.retry(task,true)
  await runner(f,calls).run(f.first,f.first.claim()!,new AbortController())
  assert.deepEqual(calls,[candidate.provider])
  assert.deepEqual({...f.first.one('select state,root from tasks where id=?',task)},{state:'blocked',root})
  assert.deepEqual(f.first.rows('select id,state from operations where task=?',task).map(row=>[row.id,row.state]),[[receipt,'completed']])
  assert.equal(modelPlacementReceipts(f.first).find(r=>r.task===task)?.decision,'held')
})


test('a rejected candidate cannot be selected by the incumbent subscription recovery policy',async t=>{
  const f=fixture(t),calls:string[]=[]
  setModelPlacementPolicy(f.first,f.member,policy)
  setRecoveryPolicy(f.first,f.member,{primary,chat:[],work:[candidate]})
  await evaluate(f,'qualified',{pack:f.first.id})
  const task=acceptConversationMessage(f.first,f.thread,uuid(),prompt,{},true).id
  const engine=new Engine(f.packs,async(_op,args)=>{
    calls.push(args.binding.provider)
    f.first.run('insert or replace into subscription_quota_cooldowns values(?,?,?)',f.member,primary.provider,Date.now()+60_000)
    throw Error('Rejected candidate response.')
  })
  await engine.run(f.first,f.first.claim()!,new AbortController())
  assert.equal(f.first.one('select state from tasks where id=?',task).state,'queued')
  await runner(f,calls).run(f.first,f.first.claim()!,new AbortController())
  assert.deepEqual(calls,[candidate.provider])
  assert.equal(f.first.one('select state from tasks where id=?',task).state,'blocked')
  assert.equal(modelPlacementReceipts(f.first).find(r=>r.task===task)?.decision,'held')
  f.first.run('delete from subscription_quota_cooldowns where member=? and provider=?',f.member,primary.provider)
  f.first.retry(task,true)
  await runner(f,calls).run(f.first,f.first.claim()!,new AbortController())
  assert.deepEqual(calls,[candidate.provider,primary.provider])
  assert.deepEqual(modelPlacementReceipts(f.first).find(r=>r.task===task)?.fallback,primary)
})

test('rollback uses the next authorized available subscription and records the actual fallback',async t=>{
  const f=fixture(t,accountPrimary),calls:string[]=[]
  setModelPlacementPolicy(f.first,f.member,{...policy,primary:accountPrimary})
  setRecoveryPolicy(f.first,f.member,{primary:accountPrimary,chat:[],work:[candidate,primary]})
  await evaluate(f,'qualified',{pack:f.first.id})
  const task=acceptConversationMessage(f.first,f.thread,uuid(),prompt,{},true).id
  const first=new Engine(f.packs,async(_op,args)=>{
    calls.push(args.binding.provider)
    f.first.run('insert or replace into subscription_quota_cooldowns values(?,?,?)',f.member,accountPrimary.provider,Date.now()+60_000)
    throw Error('Rejected candidate response.')
  })
  await first.run(f.first,f.first.claim()!,new AbortController())
  await runner(f,calls).run(f.first,f.first.claim()!,new AbortController())
  assert.deepEqual(calls,[candidate.provider,primary.provider])
  assert.equal(f.first.one('select state from tasks where id=?',task).state,'completed')
  const receipt=modelPlacementReceipts(f.first).find(r=>r.task===task)
  assert.equal(receipt?.decision,'rollback')
  assert.deepEqual(receipt?.fallback,primary)
  assert.equal(JSON.parse(f.first.one('select body from subscription_recovery_tasks where task=?',task).body).provider,primary.provider)
})


test('an owner-created recurring instruction routes each authorized matching occurrence automatically',async t=>{
  const f=fixture(t),calls:string[]=[]
  setModelPlacementPolicy(f.first,f.member,policy)
  await evaluate(f,'qualified',{pack:f.first.id})
  const now=Date.now()
  createOwnerRoutine(f.first,{member:f.member,instruction:prompt,everyMinutes:5,firstAt:now+1000,occurrences:2},now)
  const first=dispatchChatRoutine(f.first,now+2000)!
  const claimed=f.first.claim()!;assert.equal(claimed.id,first)
  await runner(f,calls).run(f.first,claimed,new AbortController())
  assert.equal(modelPlacementReceipts(f.first).find(r=>r.task===first)?.decision,'qualified')
  assert.equal(f.first.one('select state from tasks where id=?',first).state,'completed')
  const next=dispatchChatRoutine(f.first,now+301_500)!
  const claimedNext=f.first.claim()!;assert.equal(claimedNext.id,next)
  await runner(f,calls).run(f.first,claimedNext,new AbortController())
  assert.deepEqual(calls,[candidate.provider,candidate.provider])
  assert.equal(modelPlacementReceipts(f.first).find(r=>r.task===next)?.decision,'qualified')
})


test('placement policy follows the actual private work thread when the stored agent default differs',async t=>{
  const f=fixture(t),calls:string[]=[]
  // Legacy model switches and owner settings can leave the personal thread
  // and roster default different. The engine executes the thread binding.
  f.first.run('update agents set binding=? where id=?',JSON.stringify(accountPrimary),f.member)
  assert.throws(()=>setModelPlacementPolicy(f.first,f.member,{...policy,primary:accountPrimary}),/current personal work model/)
  setModelPlacementPolicy(f.first,f.member,policy)
  await evaluate(f,'qualified',{pack:f.first.id})
  const now=Date.now()
  createOwnerRoutine(f.first,{member:f.member,instruction:prompt,everyMinutes:5,firstAt:now+1000,occurrences:1},now)
  const task=dispatchChatRoutine(f.first,now+2000)!
  const claimed=f.first.claim()!;assert.equal(claimed.id,task)
  await runner(f,calls).run(f.first,claimed,new AbortController())
  assert.deepEqual(calls,[candidate.provider])
  assert.equal(modelPlacementReceipts(f.first).find(r=>r.task===task)?.decision,'qualified')
  assert.deepEqual(modelPlacementPolicies(f.first)[f.member].primary,primary)
  assert.equal(f.first.one('select binding from agents where id=?',f.member).binding,JSON.stringify(accountPrimary))
  assert.equal(f.first.one('select binding from threads where id=?',f.thread).binding,JSON.stringify(primary))
})
