import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID as uuid } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Pack } from '../runtime/store.ts'
import { Engine } from '../runtime/engine.ts'
import { FastConversation, acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { setRecoveryPolicy, recoveryPolicies, activeBackups, nextRecoveryBinding, noteSubscriptionQuota, recoveryForTask, recoveryHandoff } from '../runtime/subscription-recovery.ts'
import { AccountSignedOut, accountSignInExpired, accountSignInNeeded } from '../runtime/account-errors.ts'
import { NativeSubscriptionQuotaError } from '../runtime/provider-errors.ts'
import { claudeSubscriptionQuota } from '../runtime/claude-code.ts'
import { AntigravityQuotaError } from '../runtime/antigravity.ts'
import { mayRun } from '../server/roles.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'

const primary = {provider:'vercel-token-pass',model:'moonshotai/kimi-k3.1-pro'} as const
const fallback = {provider:'ollama',model:'fixture'} as const
const other = {provider:'codex-account',model:'gpt-6.2-sol'} as const
const quota = Error('Vercel Token Pass subscription allowance is exhausted.')
const policy = {primary,chat:[fallback],work:[fallback]}
const fixture = (model: string) => ({type:'text/event-stream',content:'data: '+JSON.stringify({
  id:'fixture', object:'chat.completion.chunk',model,choices:[{index:0,delta:{role:'assistant',content:'The synthetic task is complete.'},finish_reason:'stop'}],
})+'\n\ndata: [DONE]\n\n'})
function packFixture(t: TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'wp-subscription-recovery-'))
  const id=uuid()
  const p=new Pack(dir,id)
  const thread=p.agent('Scout','Monitor synthetic work','S',primary)
  const member=p.one('select owner from threads where id=?',thread).owner
  p.run('insert into grants values(?,?,?,1)',uuid(),member,primary.provider)
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return {p,dir,id,thread,member}
}

test('only an owner may configure recovery, and a quota does not qualify pay-per-call or same-plan models',t=>{
  const {p,thread,member}=packFixture(t)
  t.after(()=>p.db.close())
  assert.equal(runtimeCommands.has('subscriptionRecoverySet'),true)
  assert.equal(mayRun('admin','subscriptionRecoverySet'),true)
  for(const role of ['operator','member','viewer'] as const) assert.equal(mayRun(role,'subscriptionRecoverySet'),false)
  assert.throws(()=>setRecoveryPolicy(p,member,{...policy,work:[{provider:'openrouter',model:'fixture'}]}),/included subscription/)
  assert.throws(()=>setRecoveryPolicy(p,member,{...policy,chat:[{provider:'vercel-token-pass',model:'moonshotai/kimi-k3'}]}),/different providers/)
  assert.equal(noteSubscriptionQuota(p,member,primary,Error('This key lacks permission for the requested operation.')),false)
  assert.equal(noteSubscriptionQuota(p,member,primary,Error('The provider rate limit was reached. Try again later.')),false)
  assert.equal(nextRecoveryBinding(p,member,primary,'work'),undefined)
  setRecoveryPolicy(p,member,policy)
  assert.deepEqual(recoveryPolicies(p),{[member]:policy})
  assert.equal(noteSubscriptionQuota(p,member,primary,quota),true)
  assert.deepEqual(nextRecoveryBinding(p,member,primary,'work'),fallback)
  assert.equal(nextRecoveryBinding(p,member,{...primary,model:'moonshotai/kimi-k3'},'work'),undefined)
  assert.equal(p.one('select binding from threads where id=?',thread).binding,JSON.stringify(primary))
  const until=p.one('select until from subscription_quota_cooldowns').until
  assert.deepEqual(activeBackups(p),{[thread]:{...fallback,until}})
  p.run('update subscription_quota_cooldowns set until=0')
  assert.deepEqual(activeBackups(p),{})
  assert.equal(nextRecoveryBinding(p,member,primary,'work'),undefined)
  assert.equal(noteSubscriptionQuota(p,member,{provider:'antigravity',model:'gemini-4-hydrogen-low'},new AntigravityQuotaError(Math.floor(Date.now()/1000)+3600)),true)
  assert.ok(p.one('select until from subscription_quota_cooldowns where provider=?','antigravity').until>Date.now()+3500_000)
})

test('tracked work resumes its same root through a qualified local fallback after a quota failure and restart',async t=>{
  let {p,dir,id,thread,member}=packFixture(t)
  t.after(()=>p.db.close())
  setRecoveryPolicy(p,member,policy)
  const task=p.message(thread,'Complete the synthetic task.',true)
  const original=p.one('select root from tasks where id=?',task).root
  const calls:string[]=[]
  const engine=()=>new Engine(new Set([p]),async(op,args)=>{
    assert.equal(op,'provider')
    calls.push(args.binding.provider)
    if(args.binding.provider===primary.provider) throw quota
    return fixture(args.binding.model)
  })
  await engine().run(p,p.claim()!,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',task).state,'queued')
  p.db.close()
  p=new Pack(dir,id)
  await engine().run(p,p.claim()!,new AbortController())
  assert.deepEqual(calls,['vercel-token-pass','ollama'])
  assert.equal(p.one('select state from tasks where id=?',task).state,'completed')
  assert.equal(p.one('select root from tasks where id=?',task).root,original)
  assert.equal(p.one('select binding from threads where id=?',thread).binding,JSON.stringify(primary))
  assert.equal(p.one('select count(*) n from tasks where root=?',original).n,1)
  assert.deepEqual(p.rows('select provider,outcome from model_usage where task=? order by rowid',task).map(row=>row.provider),['vercel-token-pass','ollama'])
})

test('started work moves to the next plan with its receipts, and stays put while an action is unconfirmed',async t=>{
  for(const [state,expected] of [['completed','queued'],['unknown','blocked'],['pending','blocked']] as const){
    const {p,thread,member}=packFixture(t)
    t.after(()=>p.db.close())
    setRecoveryPolicy(p,member,policy)
    const task=p.message(thread,'Complete remaining work after the synthetic operation.',true)
    const receipt=uuid()
    p.run("insert into operations values(?,?,'note.create','{}',?)",receipt,task,state)
    const prompts:string[]=[]
    const engine=()=>new Engine(new Set([p]),async(_op,args)=>{
      if(args.binding.provider===primary.provider) throw quota
      prompts.push(JSON.stringify(args.body))
      return fixture(args.binding.model)
    })
    await engine().run(p,p.claim()!,new AbortController())
    assert.equal(p.one('select state from tasks where id=?',task).state,expected,state)
    assert.equal(p.one('select state from operations where id=?',receipt).state,state)
    if(state!=='completed') continue
    const {id:run}=p.one('select id from segments where task=? order by rowid desc limit 1',task)
    const root=p.one('select root from tasks where id=?',task).root
    p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome) values('fixture-receipt','agent',?,'','',?,?,'github.issue_update','github',1,1,2,'ok')",member,run,root)
    await engine().run(p,p.claim()!,new AbortController())
    assert.equal(p.one('select state from tasks where id=?',task).state,'completed')
    assert.equal(prompts.length,1)
    assert.match(prompts[0],/fixture-receipt/)
    assert.match(prompts[0],/do not repeat a completed write/)
    assert.match(prompts[0],/note\.create/)
    assert.equal(p.rows('select 1 from operations').length,1)
  }
})

test('a teammate that has not started moves to the next plan while another teammate is mid-command',t=>{
  const {p,thread,member}=packFixture(t)
  t.after(()=>p.db.close())
  setRecoveryPolicy(p,member,policy)
  assert.equal(noteSubscriptionQuota(p,member,primary,quota),true)
  const busy=p.message(thread,'Push the synthetic fix.',true), root=p.one('select root from tasks where id=?',busy).root
  const record=(task:string,outcome:string)=>{
    const run=uuid()
    p.run("insert into segments(id,thread,task,manifest,binding) values(?,?,?,'{}',?)",run,thread,task,JSON.stringify(primary))
    p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome) values(?,'agent',?,'','',?,?,'computer.run','computer',1,1,null,?)",uuid(),member,run,root,outcome)
  }
  record(busy,'running')
  const waiting=p.task(root,member,thread,'Review the synthetic fix.')
  assert.equal(recoveryForTask(p,{id:busy,root,owner:member},primary),undefined)
  assert.deepEqual(recoveryForTask(p,{id:waiting,root,owner:member},primary),{kind:'use',binding:fallback})
  const started=p.task(root,member,thread,'Test the synthetic fix.')
  record(started,'running')
  assert.equal(recoveryForTask(p,{id:started,root,owner:member},primary),undefined)
})

test('a Codex limit one wolf reaches covers every wolf and Codex model on the host, including new hires',t=>{
  const {p,member}=packFixture(t)
  t.after(()=>p.db.close())
  const hire=(name:string)=>p.one('select owner from threads where id=?',p.agent(name,'Synthetic','S',other)).owner
  const [first,second,hired]=['One','Two','Three'].map(hire)
  const claude={provider:'claude-code',model:'claude-sonnet-5-6'} as const
  setRecoveryPolicy(p,first,{primary:other,chat:[claude],work:[claude]})
  setRecoveryPolicy(p,second,{primary:other,chat:[],work:[]})
  assert.equal(nextRecoveryBinding(p,hired,other,'work'),undefined)
  assert.equal(noteSubscriptionQuota(p,first,other,new NativeSubscriptionQuotaError('codex-account')),true)
  assert.deepEqual(nextRecoveryBinding(p,first,other,'work'),claude)
  assert.deepEqual(nextRecoveryBinding(p,first,{...other,model:'gpt-6-luna'},'work'),claude)
  assert.deepEqual(nextRecoveryBinding(p,hired,other,'work'),claude)
  assert.equal(nextRecoveryBinding(p,second,other,'work'),undefined)
  assert.equal(nextRecoveryBinding(p,member,primary,'work'),undefined)
})

test('revoking a fallback after an effect holds the same task without replaying its receipt',async t=>{
  let {p,dir,id,thread,member}=packFixture(t)
  t.after(()=>p.db.close())
  setRecoveryPolicy(p,member,policy)
  const task=p.message(thread,'Complete the synthetic task without repeating effects.',true)
  const root=p.one('select root from tasks where id=?',task).root
  const receipt=uuid()
  const calls:string[]=[]
  const engine=()=>new Engine(new Set([p]),async(_op,args)=>{
    calls.push(args.binding.provider)
    if(args.binding.provider===primary.provider && calls.length===1) throw quota
    if(args.binding.provider===fallback.provider){
      p.run("insert into operations values(?,?,'note.create','{}','completed')",receipt,task)
      throw Error('Stopped after the committed fixture operation.')
    }
    return fixture(args.binding.model)
  })

  await engine().run(p,p.claim()!,new AbortController())
  await engine().run(p,p.claim()!,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',task).state,'blocked')
  setRecoveryPolicy(p,member,null)
  p.db.close()
  p=new Pack(dir,id)

  p.retry(task,true)
  assert.equal(p.one("select state from tasks where id=?",task).state,"queued")
  await engine().run(p,p.claim()!,new AbortController())
  assert.deepEqual(calls,[primary.provider,fallback.provider])
  assert.deepEqual({...p.one('select root,state from tasks where id=?',task)},{root,state:'blocked'})
  assert.deepEqual(p.rows('select id,state from operations where task=?',task).map(r=>[r.id,r.state]),[[receipt,'completed']])
  const held=p.one("select body from events where task=? and kind='model_recovery' and json_extract(body,'$.decision')='held'",task)
  assert.equal(JSON.parse(held.body).reason,'fallback-no-longer-authorized')
})

test('work on a fallback continues when the owner makes that plan the main model',t=>{
  const {p,thread,member}=packFixture(t)
  t.after(()=>p.db.close())
  const claude={provider:'claude-code',model:'claude-opus-5-6'} as const
  setRecoveryPolicy(p,member,{primary:other,chat:[claude],work:[claude]})
  const id=p.message(thread,'Merge the synthetic PRs.',true)
  const root=p.one('select root from tasks where id=?',id).root
  const task={id,root,owner:member}
  assert.equal(noteSubscriptionQuota(p,member,other,new NativeSubscriptionQuotaError('codex-account')),true)
  assert.deepEqual(recoveryForTask(p,task,other),{kind:'use',binding:claude})
  const run=uuid()
  p.run("insert into segments(id,thread,task,manifest,binding) values(?,?,?,'{}',?)",run,thread,id,JSON.stringify(claude))
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
    values(?,'agent',?,'fixture',?,?,?,'github.merge','fixture',0,1,1,'ok')`,uuid(),member,thread,run,root)

  assert.equal(recoveryForTask(p,task,claude,'claude-code')?.kind,'held','no other plan is allowed and ready')
  assert.equal(recoveryForTask(p,task,claude),undefined)
  assert.equal(recoveryForTask(p,task,{...claude,model:'claude-sonnet-5-6'}),undefined)
  assert.match(recoveryHandoff(p,id),/github\.merge/)

  // The backup was withdrawn. The main model is allowed, so it takes over with the recorded actions.
  setRecoveryPolicy(p,member,{primary,chat:[],work:[]})
  assert.deepEqual(recoveryForTask(p,task,primary),{kind:'use',binding:primary})
  assert.match(recoveryHandoff(p,id),/github\.merge/)
})

test('a withdrawn backup stays held while an action is unconfirmed',t=>{
  const {p,thread,member}=packFixture(t)
  t.after(()=>p.db.close())
  const claude={provider:'claude-code',model:'claude-opus-5-6'} as const
  setRecoveryPolicy(p,member,{primary:other,chat:[claude],work:[claude]})
  const id=p.message(thread,'Merge the synthetic PRs.',true)
  const root=p.one('select root from tasks where id=?',id).root
  const task={id,root,owner:member}
  noteSubscriptionQuota(p,member,other,new NativeSubscriptionQuotaError('codex-account'))
  assert.equal(recoveryForTask(p,task,other)?.kind,'use')
  const run=uuid()
  p.run("insert into segments(id,thread,task,manifest,binding) values(?,?,?,'{}',?)",run,thread,id,JSON.stringify(claude))
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
    values(?,'agent',?,'fixture',?,?,?,'github.merge','fixture',0,1,1,'unknown')`,uuid(),member,thread,run,root)
  setRecoveryPolicy(p,member,{primary,chat:[],work:[]})
  assert.equal(recoveryForTask(p,task,primary)?.kind,'held')
})

test('fast conversation automatically advances through qualified alternates with actual diagnostics',async t=>{
  const {p,thread,member}=packFixture(t)
  setRecoveryPolicy(p,member,{...policy,chat:[other,fallback]})
  const calls:string[]=[]
  const fast=new FastConversation(new Set([p]),async()=>{throw Error('Unexpected raw broker call')},()=>{},async(_p,_turn,b)=>{
    calls.push(b.provider)
    if(b.provider===primary.provider) throw quota
    if(b.provider===other.provider) throw new NativeSubscriptionQuotaError('codex-account')
    return {text:JSON.stringify({action:'reply',text:'Hi there.'})}
  })
  t.after(()=>{fast.stop();p.db.close()})
  const {id,worker}=p.tx(()=>acceptConversationMessage(p,thread,uuid(),'Hi Scout, how are you?',{}))
  assert.equal(worker,false)
  fast.tick()
  for(let tries=0;tries<100;tries++){
    if(p.one('select state from conversation_turns where id=?',id).state==='completed') break
    await delay(20)
  }
  assert.equal(p.one('select state from conversation_turns where id=?',id).state,'completed')
  assert.deepEqual(calls,['vercel-token-pass','codex-account','ollama'])
  const diagnostics=JSON.parse(p.one('select diagnostics from conversation_turns where id=?',id).diagnostics)
  assert.equal(diagnostics.binding.provider,'ollama')
  assert.equal(diagnostics.profile,'subscription recovery')
  assert.equal(diagnostics.modelCalls,3)
  assert.equal(p.one('select binding from threads where id=?',thread).binding,JSON.stringify(primary))
})


test('Claude quota parsing uses a rejected plan-window event and ignores ordinary limits',()=>{
  const reset=Math.floor(Date.now()/1000)+3600
  const rejected=JSON.stringify({type:'rate_limit_event',rate_limit_info:{status:'rejected',rate_limit_type:'five_hour',resets_at:reset}})
  const rejectedCamel=JSON.stringify({type:'rate_limit_event',rate_limit_info:{status:'rejected',rateLimitType:'seven_day',resetsAt:reset,overageStatus:'rejected',overageDisabledReason:'out_of_credits'}})
  const allowed=JSON.stringify({type:'rate_limit_event',rate_limit_info:{status:'allowed',rate_limit_type:'five_hour',resets_at:reset}})
  const allowedCamel=JSON.stringify({type:'rate_limit_event',rate_limit_info:{status:'allowed',rateLimitType:'seven_day',resetsAt:reset}})
  assert.equal(claudeSubscriptionQuota(rejected)?.resetsAt,reset)
  assert.equal(claudeSubscriptionQuota(rejectedCamel)?.resetsAt,reset)
  assert.equal(claudeSubscriptionQuota(rejected+'\n'+allowed),undefined)
  assert.equal(claudeSubscriptionQuota(rejectedCamel+'\n'+allowedCamel),undefined)
  assert.ok(claudeSubscriptionQuota(JSON.stringify({type:'result',is_error:true,api_error_status:429,result:"You've hit your weekly limit · resets Dec 31 at 3pm (America/Los_Angeles)"})) instanceof NativeSubscriptionQuotaError)
  assert.equal(claudeSubscriptionQuota(JSON.stringify({type:'result',result:'API rate limit reached'})),undefined)
})

test('started work passes down the whole line, including on from Gemini',t=>{
  const {p,member,thread}=packFixture(t)
  t.after(()=>p.db.close())
  const claude={provider:'claude-code',model:'claude-sonnet-5-6'} as const
  const gemini={provider:'antigravity',model:'gemini-4-neon-medium'} as const
  setRecoveryPolicy(p,member,{primary:other,chat:[],work:[claude,gemini,primary]})
  const id=p.message(thread,'Complete the synthetic task.',true)
  const task=p.one('select id,root,owner from tasks where id=?',id) as {id:string;root:string;owner:string}
  p.run("insert into operations values(?,?,'note.create','{}','completed')",uuid(),id)
  const now=()=>recoveryForTask(p,task,other)?.binding
  noteSubscriptionQuota(p,member,other,new NativeSubscriptionQuotaError('codex-account'))
  assert.deepEqual(now(),claude)
  noteSubscriptionQuota(p,member,claude,new NativeSubscriptionQuotaError('claude-code'))
  assert.deepEqual(now(),gemini)
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',uuid(),thread,id,JSON.stringify(gemini),'{}')
  noteSubscriptionQuota(p,member,gemini,new AntigravityQuotaError())
  assert.deepEqual(now(),primary)
})

test('a lost ChatGPT sign-in moves every wolf to its backup, and work returns once the wait passes',t=>{
  const {p,member}=packFixture(t)
  t.after(()=>p.db.close())
  setRecoveryPolicy(p,member,{primary:other,chat:[fallback],work:[fallback]})
  const mate=p.one('select owner from threads where id=?',p.agent('Mate','Synthetic','S',other)).owner
  assert.equal(noteSubscriptionQuota(p,member,other,Error('Codex could not complete this account turn.')),false)
  assert.equal(noteSubscriptionQuota(p,member,primary,new AccountSignedOut('codex-account', accountSignInNeeded)),false,'another provider is not signed out')
  for (const message of [accountSignInNeeded,accountSignInExpired]) {
    p.run('delete from subscription_quota_cooldowns')
    assert.equal(noteSubscriptionQuota(p,member,other,new AccountSignedOut('codex-account', message)),true)
    for (const wolf of [member,mate]) for (const surface of ['chat','work'] as const)
      assert.deepEqual(nextRecoveryBinding(p,wolf,other,surface),fallback)
  }
  p.run('update subscription_quota_cooldowns set until=?',Date.now()-1)
  assert.equal(nextRecoveryBinding(p,member,other,'work'),undefined,'ChatGPT is tried again')
})

test('an assignment whose ChatGPT sign-in is lost finishes on its backup',{skip:process.platform!=='darwin'},async t=>{
  const {p}=packFixture(t)
  t.after(()=>p.db.close())
  const saved=process.env.WOLFPACK_CODEX_ACCOUNT_HOME
  process.env.WOLFPACK_CODEX_ACCOUNT_HOME=join(tmpdir(),'wp-no-account-'+uuid())
  t.after(()=>{ if(saved===undefined) delete process.env.WOLFPACK_CODEX_ACCOUNT_HOME; else process.env.WOLFPACK_CODEX_ACCOUNT_HOME=saved })
  const thread=p.agent('Flint','Synthetic','S',other), wolf=p.one('select owner from threads where id=?',thread).owner
  setRecoveryPolicy(p,wolf,{primary:other,chat:[primary],work:[primary]})
  p.run('insert into grants values(?,?,?,1)',uuid(),wolf,primary.provider)
  const task=p.message(thread,'Complete the synthetic task.',true)
  const engine=new Engine(new Set([p]),async(op,args)=>{ assert.equal(op,'provider'); return fixture(args.binding.model) })
  await engine.run(p,p.claim()!,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',task).state,'queued')
  assert.match(String(p.one("select body from events where task=? and kind='model_recovery'",task).body),/signed out/)
  await engine.run(p,p.claim()!,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',task).state,'completed')
})
