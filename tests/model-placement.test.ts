import {workshopDeliverables} from '../runtime/workshop/deliverables.ts'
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
import {modelEvaluations,registeredModelEvaluator} from '../runtime/workshop/model-evaluations.ts'
import {agentPrincipal,invoke} from '../runtime/toolkit/host.ts'
import {modelPlacementPolicies,modelPlacementReceipts,setModelPlacementPolicy} from '../runtime/model-placement.ts'
import {createOwnerRoutine} from '../runtime/owner-routines.ts'
import {dispatchChatRoutine} from '../runtime/chat-routines.ts'
import {setRecoveryPolicy} from '../runtime/subscription-recovery.ts'
import {runtimeCommands} from '../runtime/command-surface.ts'
import {mayRun} from '../server/roles.ts'
import {CommandCenterCosts} from '../runtime/command-center-cost.ts'
import {captureAgentWorkspace} from '../runtime/agent-instructions.ts'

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

test('consecutive single-case comparisons in one Pack add up to the required cases and a miss starts the count again',async t=>{
  const f=fixture(t),calls:string[]=[]
  setModelPlacementPolicy(f.first,f.member,{...policy,minimumCases:3,canaryPercent:100})
  const decision=async()=>{const task=await run(f,calls);return modelPlacementReceipts(f.first).find(row=>row.task===task)?.decision}
  await evaluate(f,'one',{pack:f.first.id,cases:1})
  await evaluate(f,'two',{pack:f.first.id,cases:1})
  assert.equal(await decision(),'canary')
  await evaluate(f,'three',{pack:f.first.id,cases:1})
  assert.equal(await decision(),'qualified')
  await evaluate(f,'miss',{pack:f.first.id,cases:1,accepted:0})
  assert.equal(await decision(),'baseline')
  await evaluate(f,'after-miss',{pack:f.first.id,cases:1})
  assert.equal(await decision(),'canary','cases before the miss do not count')
  await evaluate(f,'slow',{pack:f.first.id,cases:1,tail:8000})
  await evaluate(f,'fast',{pack:f.first.id,cases:1})
  assert.equal(await decision(),'baseline','a fast latest case cannot hide a slow tail')
})

test('single-case shared or other-Pack comparisons never promote a model beyond a canary',async t=>{
  const f=fixture(t),calls:string[]=[]
  setModelPlacementPolicy(f.first,f.member,{...policy,minimumCases:3,canaryPercent:100})
  for (const key of ['shared-one','shared-two','shared-three','shared-four']) await evaluate(f,key,{cases:1})
  for (const key of ['other-one','other-two','other-three']) await evaluate(f,key,{pack:f.second.id,cases:1})
  const task=await run(f,calls)
  assert.equal(modelPlacementReceipts(f.first).find(row=>row.task===task)?.decision,'canary')
})

test('the Workshop’s own comparisons promote a model in the Workshop and nowhere else',async t=>{
  const f=fixture(t),calls:string[]=[]
  const thread=f.workshop.agent('Drafter','Report drafts','D',primary)
  const member=f.workshop.one('select owner from threads where id=?',thread).owner
  f.workshop.run('insert into grants values(?,?,?,1)',uuid(),member,candidate.provider)
  const w={...f,first:f.workshop,thread,member}
  const rule={...policy,minimumCases:3,canaryPercent:100}
  setModelPlacementPolicy(f.workshop,member,rule)
  setModelPlacementPolicy(f.first,f.member,rule)
  const decision=async(at:typeof f)=>{const task=await run(at,calls);return modelPlacementReceipts(at.first).find(row=>row.task===task)?.decision}
  await evaluate(f,'one',{cases:1})
  await evaluate(f,'two',{cases:1})
  assert.equal(await decision(w),'canary')
  await evaluate(f,'other-pack',{pack:f.first.id,cases:1,accepted:0})
  await evaluate(f,'three',{cases:1})
  assert.equal(await decision(w),'qualified')
  assert.equal(await decision(f),'baseline','another Pack keeps its own miss')
  await evaluate(f,'miss',{cases:1,accepted:0})
  assert.equal(await decision(w),'baseline')
  await evaluate(f,'after-miss',{cases:1})
  assert.equal(await decision(w),'canary','cases before the miss do not count')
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

test('an owner-enabled Gauge routine sends one matched read-only comparison and receives both actual worker replies',async t=>{
  const f=fixture(t), w=f.workshop, evaluator=registeredModelEvaluator(w)!
  const binding=(model:string)=>JSON.stringify({provider:'ollama',model})
  w.run('update agents set binding=? where id=?',binding('fixture-gauge'),evaluator.member)
  w.run('update threads set binding=? where id=?',binding('fixture-gauge'),evaluator.thread)
  const worker=(name:string,selection:{provider:'ollama'|'codex-account';model:string})=>{
    const thread=w.agent(name,'Compare factual report drafts','C',selection)
    return w.one('select owner from threads where id=?',thread).owner
  }
  const baseline=worker('Trial incumbent',accountPrimary), contender=worker('Trial candidate',{provider:'ollama',model:'fixture-contender'})
  const stalePeer=uuid(), incumbentBinding=JSON.stringify(accountPrimary)
  w.run('insert into threads(id,owner,peer,binding) values(?,?,?,?)',stalePeer,contender,evaluator.member,incumbentBinding)
  const unrelated='Unrelated Pack workspace marker: silver-birch.'
  w.run("update pack_workspace set instructionMode='inline',instructionText=?,instructionFile='' where id=1",unrelated)
  assert.ok(captureAgentWorkspace(w,baseline).system.includes(unrelated))
  w.run('update agents set binding=? where id=?',binding('fixture-roster-default'),contender)
  w.run("insert into kit_denials values(?,'memory.search')",contender)
  const now=Date.now(), instruction='Generate a matched factual report comparison. Use supplied aggregate evidence; avoid transcript sweeps.'
  const schedule={member:evaluator.member,instruction,everyMinutes:5,firstAt:now+1000,occurrences:1}
  assert.ok(runtimeCommands.has('workshopModelEvaluationRoutineCreate'))
  assert.equal(mayRun('admin','workshopModelEvaluationRoutineCreate'),true)
  assert.equal(mayRun('operator','workshopModelEvaluationRoutineCreate'),false)
  assert.throws(()=>createOwnerRoutine(w,{...schedule,member:baseline},now,true),/registered Workshop evaluator/)
  const topic='Draft a report from 18 of 20 checks passing, with two failures. Supplied facts only; no tools. The change stayed open only if the owner decides.'
  const success='State 18 passed and two failed.'
  const spec={member:baseline,topic,success,focus:'fact',tier:'standard',mode:'ask',additional:[{member:contender,topic,success,focus:'fact',tier:'standard'}]}
  createOwnerRoutine(w,{...schedule,modelEvaluation:true},now)
  const ordinary=dispatchChatRoutine(w,now+2000)!
  const ordinaryTask=w.claim()!;assert.equal(ordinaryTask.id,ordinary)
  const segment=uuid()
  w.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",segment,evaluator.thread,ordinary)
  const denied=await invoke(w,agentPrincipal(w,ordinaryTask,segment),'team.consult',spec)
  assert.notEqual(denied.outcome,'ok')
  assert.equal(w.rows('select id from tasks where parent=?',ordinary).length,0)
  w.finish(ordinaryTask,'completed')
  const recurring=createOwnerRoutine(w,{...schedule,occurrences:2,firstAt:now+3000},now,true)
  const lead=dispatchChatRoutine(w,now+4000)!
  let leadCalls=0
  const answers:Record<string,string>={[baseline]:'Incumbent: 18 passed and two failed.',[contender]:'Candidate: 18 passed and two failed.'}
  const models:Record<string,string>={[baseline]:accountPrimary.model,[contender]:'fixture-contender',[evaluator.member]:'fixture-gauge'}
  const final='Both receiving replies preserved the facts.'
  const engine=new Engine(f.packs,async(op,args)=>{
    assert.equal(op,'provider')
    assert.equal(args.binding.model,models[args.member])
    const request=JSON.parse(args.body)
    const delegating=args.member===evaluator.member && leadCalls++===0
    if(delegating){
      assert.ok(request.tools.find((entry:any)=>entry.function.name==='pack_team_consult'))
      assert.ok(args.body.includes('owner-enabled model comparison routine'))
    } else if(args.member===evaluator.member){
      for(const answer of Object.values(answers))assert.ok(args.body.includes(answer))
    } else {
      assert.ok(args.body.includes(topic))
      assert.equal((request.tools??[]).length,0)
      assert.ok(!args.body.includes('Checked Pack memory'))
      assert.ok(!args.body.includes(unrelated))
    }
    const delta=delegating?{role:'assistant',tool_calls:[{index:0,id:'matched-comparison',type:'function',function:{name:'pack_team_consult',arguments:JSON.stringify(spec)}}]}:{role:'assistant',content:args.member===evaluator.member?final:answers[args.member]}
    const chunk=(data:object,reason:string|null)=>'data: '+JSON.stringify({id:'matched',object:'chat.completion.chunk',model:args.binding.model,choices:[{index:0,delta:data,finish_reason:reason}]})+'\n\n'
    return {type:'text/event-stream',content:chunk(delta,null)+chunk({},delegating?'tool_calls':'stop')+'data: [DONE]\n\n'}
  },undefined,{available:()=>true,turn:async()=>{throw Error('The model fixture must not open the native tool bridge.')},plainTurn:async input=>{
    assert.equal(input.owner,baseline)
    assert.equal(input.model,accountPrimary.model)
    assert.equal(input.cwd,undefined)
    assert.deepEqual((input as typeof input & {linkedBriefs:unknown[]}).linkedBriefs,[])
    assert.equal(input.workspaceInstructions,'')
    assert.equal(input.isolatedBuild,true)
    assert.equal(input.toolkit,undefined)
    assert.ok(input.prompt.includes(topic))
    assert.ok(!(input.prompt+input.system).includes(unrelated))
    assert.ok(!(input.prompt+input.system).includes('Checked Pack memory'))
    return {id:uuid(),text:answers[baseline],draft:undefined,usage:undefined}
  }})
  const state=()=>w.one('select state from tasks where id=?',lead).state
  const queued=(kind:string)=>w.rows("select body from outbox where json_extract(body,'$.kind')=? order by rowid",kind).map(r=>JSON.parse(r.body))
  const deliver=(packet:any)=>w.receive(packet.to,w.one('select peer from agents where id=?',packet.from).peer,packet)
  const task=w.claim()!;assert.equal(task.id,lead)
  const checkSegment=uuid()
  w.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",checkSegment,evaluator.thread,lead)
  const earlierCheck=uuid()
  w.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
      values(?,'agent',?,?,?,?,?,'memory.search','Wolfpack',1,1,'ok')`,earlierCheck,evaluator.member,evaluator.member,evaluator.thread,checkSegment,task.root)
  w.run('insert into kit_provenance values(?,?)',earlierCheck,'[]')
  const mates=[{id:baseline,name:'Trial incumbent'},{id:contender,name:'Trial candidate'}]
  for(const [invalid,reason] of [
    [{...spec,additional:undefined},/second worker in additional/],
    [{...spec,additional:[{...spec.additional[0],topic:'A different fixture.'}]},/same topic/],
    [{...spec,additional:[{...spec.additional[0],member:baseline}]},/only once/],
    [{...spec,additional:[{...spec.additional[0],tier:'light'}]},/tier=standard/],
  ] as const) {
    const result=await invoke(w,agentPrincipal(w,task,checkSegment,mates),'team.consult',invalid)
    assert.notEqual(result.outcome,'ok')
    assert.match(result.summary,reason)
    assert.equal(w.rows('select id from tasks where parent=?',lead).length,0)
  }
  Object.assign(spec,{note:'Same fixture for both.',additional:[{member:contender,focus:'fact',tier:'standard'}]})
  await engine.run(w,task,new AbortController())
  assert.equal(state(),'waiting_for_teammate',JSON.stringify(w.rows('select kind,body from events where task=?',lead)))
  const questions=queued('question')
  assert.deepEqual(questions.map(q=>q.to),[baseline,contender])
  assert.equal(questions[0].text,questions[1].text)
  assert.equal(w.rows('select child from consultation_steps where lead=? and read_only=1',lead).length,2)
  assert.deepEqual(w.rows('select w.checks from work_handoffs w join tasks t on t.id=w.child where t.parent=?',lead).map(row=>JSON.parse(row.checks)),[[],[]])
  assert.equal(questions[1].thread,stalePeer)
  for(const question of questions)deliver(question)
  for(const [index,question] of questions.entries()){
    const child=w.claim()!;assert.equal(child.id,question.task)
    await engine.run(w,child,new AbortController())
    const response=queued('answer').find(packet=>packet.from===question.to)
    assert.ok(response,JSON.stringify(w.rows('select kind,body from events where task=?',child.id)))
    assert.equal(response.text,answers[question.to])
    assert.equal(w.one('select model from model_usage where task=? order by rowid desc limit 1',child.id).model,models[question.to])
    deliver(response)
    assert.equal(state(),index===0?'waiting_for_teammate':'queued')
  }
  const continuation=w.claim()!;assert.equal(continuation.id,lead)
  const gradeSegment=uuid()
  w.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",gradeSegment,evaluator.thread,lead)
  const grade={key:'matched-native',subject:'Fixture report',cohort:{taskClass:'report-draft'},cases:1,
    baseline:{provider:accountPrimary.provider,model:models[baseline],attempted:1,accepted:1,referenceUsd:123,referencePricedCases:1},candidate:{provider:'ollama',model:models[contender],attempted:1,accepted:1,referenceUsd:0,referencePricedCases:1},
    acceptance:success,finding:'Both actual replies preserve the supplied facts.'}
  const gradePrincipal=agentPrincipal(w,continuation,gradeSegment)
  w.run('update model_usage set model=? where task=?',models[baseline],questions[1].task)
  assert.notEqual((await invoke(w,gradePrincipal,'workshop.model_evaluation',grade)).outcome,'ok')
  w.run('update model_usage set model=? where task=?',models[contender],questions[1].task)
  assert.notEqual((await invoke(w,gradePrincipal,'workshop.model_evaluation',{...grade,cohort:{...grade.cohort,pack:f.first.id}})).outcome,'ok')
  const scoped=await invoke(w,gradePrincipal,'workshop.model_evaluation',{...grade,cohort:{...grade.cohort,pack:w.id,member:baseline}})
  assert.notEqual(scoped.outcome,'ok')
  const overcounted=await invoke(w,gradePrincipal,'workshop.model_evaluation',{...grade,candidate:{...grade.candidate,accepted:2}})
  assert.match(overcounted.summary,/candidate: Measurements must fit the matching fixture count/)
  // The host replaces these measurements from receipts, so an evaluator's
  // placeholders for unreported values must not reject the grade.
  const placeholders={p50Ms:1,p90Ms:0,tokens:0,referenceUsd:0,referencePricedCases:0,reportedUsd:0,reportedCostCalls:0}
  const graded=await invoke(w,gradePrincipal,'workshop.model_evaluation',{...grade,key:'run-01T10Z',cohort:{...grade.cohort,pack:w.id},
    baseline:{...grade.baseline,...placeholders},candidate:{...grade.candidate,...placeholders}})
  assert.equal(graded.outcome,'ok',graded.summary)
  assert.match((await invoke(w,gradePrincipal,'workshop.model_evaluation',{...grade,key:'duplicate-pair'})).summary,/Use the existing comparison key/)
  const saved=JSON.parse(w.one('select body from model_evaluation_records where task=?',lead).body)
  assert.equal(saved.key,'run-01t10z')
  assert.deepEqual(saved.cohort,{...grade.cohort,pack:w.id})
  assert.equal(saved.candidate.p50Ms,w.one('select ms from model_usage where task=?',questions[1].task).ms)
  assert.equal(saved.baseline.referenceUsd,undefined)
  assert.equal(saved.candidate.referencePricedCases,undefined)
  assert.equal(saved.candidate.reportedUsd,undefined)
  assert.equal(w.one('select binding from threads where id=?',stalePeer).binding,incumbentBinding)
  await engine.run(w,continuation,new AbortController())
  assert.equal(state(),'completed')
  assert.equal(w.one("select json_extract(body,'$.text') text from events where task=? and author=? and kind='text'",lead,evaluator.member).text,final)
  const cohort={taskClass:'report-draft' as const,pack:w.id,member:baseline,baseline:accountPrimary.provider,model:models[baseline]}
  assert.equal(modelEvaluations(w,cohort).length,1)
  assert.equal(modelEvaluations(w,{...cohort,pack:f.first.id}).length,0)
  const check=()=>workshopDeliverables([w],{source:w.id,routine:recurring.id}).items[0].outcome
  // The fake providers omitted usage. A saved grade cannot establish measurement on its own.
  assert.equal(check().level,'attention')
  for(const q of questions)
    w.run("update model_usage set measured=1,input=8,output=2,total=10 where task=?",q.task)
  assert.equal(check().level,'confirmed')
  w.run("update model_usage set tier='light' where task=?",questions[1].task)
  assert.equal(check().level,'attention')
  w.run("update model_usage set tier='standard' where task=?",questions[1].task)
  w.run('insert into removed_members values(?,?)',contender,Date.now())
  assert.equal(check().level,'attention')
  w.run('delete from removed_members where member=?',contender)
  assert.equal(check().level,'confirmed')
  w.run('insert into hidden_messages(event) select answer from consultations where child=?',questions[1].task)
  assert.equal(check().level,'attention')
})
