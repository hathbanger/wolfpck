import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { slackBridge, slackInbox } from '../server/slack.ts'
import { DatabaseSync } from 'node:sqlite'
import { Pack } from '../runtime/store.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { chiefIntakeOptions, chiefIntake } from '../runtime/chief-intake.ts'
import { accountToolkit, piToolkit } from '../runtime/toolkit/adapters.ts'
import { trackConversationWork, steerConversationWork } from '../runtime/conversation-work.ts'
import { writeInstalled } from '../runtime/extensions/installed.ts'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { chiefChat, chiefConnectorMessage, setupCommandCenter } from '../runtime/command-center.ts'
import { connectWorkshop, createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { startStream } from '../runtime/workshop/operational-feed.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installPermissionsResident } from '../runtime/workshop/permissions-resident.ts'
import { agentPrincipal, bindDiagnostics, connectedDeliveryAuthorized, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { turnAttachments } from '../runtime/chat-uploads.ts'
import { reviewPerson } from '../runtime/people.ts'
import { telegramInbox, telegramUpdate } from '../server/telegram.ts'
import { slackChannelMessage, slackChannelReplies } from '../runtime/slack-channel.ts'
import { connectedMessageResolver, connectedMessageSender, type OutboundConnection } from '../server/connected-message.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'

const binding={provider:'ollama',model:'fixture'} as const
const picture={name:'slack-image.png' as const,bytes:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jqbkAAAAASUVORK5CYII='}
function fixture(t:TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'wp-permission-case-')),base=join(dir,'packs'),server=join(dir,'server')
  mkdirSync(server)
  const pack=new Pack(base,uuid(),'Widgets'),outside=new Pack(base,uuid(),'Other')
  const alpha=pack.agent('Nova','Alpha','N',binding),worker=pack.agent('Rook','Release checker','R',binding),other=pack.agent('Piper','Other worker','P',binding)
  const unrelated=outside.agent('Quartz','Other Pack Alpha','Q',binding)
  const member=(p:Pack,thread:string)=>p.one('select owner from threads where id=?',thread).owner as string
  setPackAlpha(pack,member(pack,alpha));setPackAlpha(outside,member(outside,unrelated))
  const packs=new Set([pack,outside]);const center=setupCommandCenter(base,packs),chief=chiefChat(center)!
  const w=createWorkshop(base,packs,developmentCheckout);connectWorkshop(packs)
  installReviews(w)
  const latch=installPermissionsResident(w)!
  t.after(()=>{bindDiagnostics(async()=>[]);for(const p of packs)p.db.close();rmSync(dir,{recursive:true,force:true})})
  const claim=(p:Pack,id?:string)=>{
    const task=p.claim()!;assert(task);if(id) assert.equal(task.id,id)
    const run=uuid();p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    return {task,principal:agentPrincipal(p,task,run)}
  }
  const call=(p:Pack,c:Principal,args:Row)=>invoke(p,c,'workshop.permissions',args)
  const request=async(p:Pack,thread:string,text:string,params:Row)=>{
    const id=p.message(thread,text);const src=claim(p,id)
    const opened=await call(p,src.principal,{action:'request',...params})
    assert.equal(opened.outcome,'ok',opened.summary)
    const data=opened.data as Row
    if(p!==w)p.finish(src.task,'completed')
    return {data,src}
  }
  return {dir,base,server,packs,pack,outside,alpha,worker,other,member,center,chief,w,latch,claim,call,request}
}

test('Chief routes an owner screenshot to Latch and repairs one blocked member grant through the actual Toolkit',async t=>{
  const f=fixture(t),{pack,worker,other,center,chief,w,latch,claim,call}=f
  const member=f.member(pack,worker),unrelated=f.member(pack,other)
  for(const id of [member,unrelated]) await toolkitCommand(pack,'toolkitAccess',{member:id,resource:'pack.query',enabled:false})
  const original=claim(pack,pack.message(worker,'Check 42 fixture records.'))
  const denied=await invoke(pack,original.principal,'pack.query',{sql:'select 42 as fixture_count'})
  assert.equal(denied.outcome,'denied');pack.finish(original.task,'blocked')
  const origin=chiefConnectorMessage(center,'slack:TTEST:UOWNER',uuid(),'Chief, Rook sent me this screenshot. Fix the permission friction through the Workshop permissions specialist and verify the grant. Do not contact anyone.',undefined,[picture])
  const lead=claim(center,center.one('select task from events where id=?',origin).task)
  const opened=await call(center,lead.principal,{action:'request',pack:'Widgets',request:'Restore Rook’s pack.query access and verify it.'})
  assert.equal(opened.outcome,'ok',opened.summary)
  const item=opened.data as Row;center.finish(lead.task,'completed')
  const delivery=claim(w,item.task)
  assert.equal(delivery.task.owner,latch.member)
  assert.equal(turnAttachments(w,latch.thread,delivery.task.id).images[0].data,picture.bytes)
  const observed=await call(w,delivery.principal,{action:'inspect',member:'Rook',resource:'pack.query'})
  assert.equal(observed.outcome,'ok',observed.summary);assert.equal((observed.data as Row).grant.memberDenied,true)
  assert.ok((observed.data as Row).failures.some((failure:Row)=>failure.id===denied.id&&failure.kind==='grant'))
  assert.equal((await call(w,delivery.principal,{action:'repair',scope:'pack',resource:'pack.query'})).outcome,'denied')
  const repair=await call(w,delivery.principal,{action:'repair',resource:'pack.query'})
  assert.equal(repair.outcome,'ok',repair.summary);assert.equal((repair.data as Row).verified,true)
  assert.equal((repair.data as Row).verification.state,'grant_verified')
  assert.equal((await call(w,delivery.principal,{action:'repair',member:'Rook',resource:'workspace.edit'})).outcome,'denied')
  assert.equal((await call(w,delivery.principal,{action:'repair',member:'Rook',resource:'pack.query',enabled:false})).outcome,'denied')
  assert.equal(pack.rows('select 1 from kit_denials where member=? and resource=?',member,'pack.query').length,0)
  assert.equal(pack.rows('select 1 from kit_denials where member=? and resource=?',unrelated,'pack.query').length,1)
  assert.equal((await call(w,delivery.principal,{action:'repair',member:'Piper',resource:'pack.query'})).outcome,'denied')
  const next=claim(pack,pack.message(worker,'Retry the same query.'))
  assert.equal((await invoke(pack,next.principal,'pack.query',{sql:'select 42 as fixture_count'})).outcome,'ok')
  const repeated=await call(w,delivery.principal,{action:'repair',member:'Rook',resource:'pack.query'})
  assert.equal(repeated.outcome,'ok',repeated.summary);assert.equal((repeated.data as Row).repair,(repair.data as Row).repair)
  assert.equal(center.rows("select 1 from events where task=? and json_extract(body,'$.permissionCase')=?",lead.task.id,item.case).length,1)
})

test('each Alpha can request its own Pack permission repair; ordinary wolves and cross-Pack privilege requests cannot',async t=>{
  const f=fixture(t),{pack,outside,alpha,worker,member,claim,call,w}=f
  const r=claim(pack,pack.message(alpha,'Ask Latch to restore the missing grant to Rook.'))
  assert.equal((await call(pack,r.principal,{action:'request',pack:outside.id})).outcome,'denied')
  const allowed=await call(pack,r.principal,{action:'request',pack:pack.id,request:'Restore Rook’s grant.'})
  assert.equal(allowed.outcome,'ok',allowed.summary)
  const caseId=(allowed.data as Row).case
  const repeated=await call(pack,r.principal,{action:'request',pack:pack.id})
  assert.equal((repeated.data as Row).case,caseId)
  assert.equal(w.rows('select id from workshop_permission_cases').length,1)
  pack.finish(r.task,'completed')
  const ordinary=claim(pack,pack.message(worker,'Please give my agent additional permissions.'))
  assert.equal((await call(pack,ordinary.principal,{action:'request',pack:pack.id})).outcome,'denied')
  await toolkitCommand(pack,'toolkitAccess',{member:member(pack,worker),resource:'pack.query',enabled:false})
  const latch=claim(w,(allowed.data as Row).task)
  const directory=await call(w,latch.principal,{action:'directory'})
  assert.deepEqual((directory.data as Row).packs.map((pack:Row)=>pack.id),[pack.id])
  assert.equal((await call(w,latch.principal,{action:'repair',pack:outside.id,member:'Quartz',resource:'pack.query'})).outcome,'denied')
  setPackAlpha(pack,member(pack,worker))
  assert.equal((await call(w,latch.principal,{action:'repair',member:'Rook',resource:'pack.query'})).outcome,'denied')
  assert.equal(pack.rows('select 1 from kit_denials where member=? and resource=?',member(pack,worker),'pack.query').length,1)
})

test('Latch resolves the actual denied Telegram guest, repairs admission, uses one canonical outbound receipt, and sees the retry',async t=>{
  const f=fixture(t),{pack,alpha,member,w,latch,claim,call,dir,server}=f
  const alphaMember=member(pack,alpha)
  const config={pack:pack.id,member:alphaMember,users:[],invites:[],brief:'Fixture guest access',owner:{user:'212',repository:'example/widgets'}}
  writeFileSync(join(server,'telegram.json'),JSON.stringify(config),{mode:0o600})
  writeFileSync(join(server,'chief-telegram.json'),JSON.stringify({user:'212'}),{mode:0o600})
  writeFileSync(join(server,'telegram-bot-token'),'123:fixtureTokenForTransportOnly',{mode:0o600})
  const file=join(server,'server.sqlite'),inbox=telegramInbox(file,'123',config)
  t.after(()=>inbox.close())
  reviewPerson(dir,{action:'save',fields:{name:'Morgan Fixture',aliases:['Morgan'],memberships:[{pack:pack.id,context:'Fixture teammate',email:'',telegram:'morganfixture',github:''}]}},[{id:pack.id,name:'Widgets'}])
  const blocked=telegramUpdate({update_id:1,message:{message_id:11,from:{id:101,is_bot:false,username:'morganfixture'},chat:{id:101,type:'private'},text:'Private denied text must not be stored.'}})!
  assert.equal(inbox.admit('101'),false);assert.equal(inbox.receive(blocked),false)
  const db=new DatabaseSync(file);t.after(()=>db.close())
  assert.equal(db.prepare("select count(*) n from telegram_turns where user='101'").get()!.n,0)
  assert.deepEqual(inbox.connectedUsers(),[])
  const owner=claim(w,w.message(latch.thread,'Fix Morgan Fixture’s Telegram permission in Widgets. Enable work access and ask Morgan to retry.'))
  const open=await call(w,owner.principal,{action:'request',pack:pack.id,recipient:'Morgan Fixture'})
  assert.equal(open.outcome,'ok',open.summary)
  const inspect=await call(w,owner.principal,{action:'inspect',kind:'telegram_guest',recipient:'Morgan Fixture'})
  assert.equal(inspect.outcome,'ok',inspect.summary);assert.equal((inspect.data as Row).permission.allowed,false)
  db.prepare("update telegram_guest_denials set user='102' where user='101'").run()
  assert.equal((await call(w,owner.principal,{action:'repair',kind:'telegram_guest',recipient:'Morgan Fixture',level:'work'})).outcome,'denied')
  assert.equal(inbox.admit('102'),false)
  db.prepare("update telegram_guest_denials set user='101' where user='102'").run()
  assert.equal((await call(w,owner.principal,{action:'repair',kind:'telegram_guest',recipient:'Morgan Fixture',level:'read'})).outcome,'denied')
  assert.equal(inbox.admit('101'),false)
  const repaired=await call(w,owner.principal,{action:'repair',kind:'telegram_guest',recipient:'Morgan Fixture',level:'work'})
  assert.equal(repaired.outcome,'ok',repaired.summary);assert.equal((repaired.data as Row).verified,true)
  assert.equal(inbox.admit('101'),true);assert.equal(inbox.guestLevel('101'),'work');assert.deepEqual(inbox.connectedUsers(),['101'])
  const deliveries:{user:string,text:string}[]=[]
  const route:OutboundConnection={channel:'telegram',scope:{pack:pack.id,member:alphaMember},identity:'123',async resolve(recipient){return recipient==='101' && inbox.admit(recipient)?[{id:recipient}]:[]},async send(user,text){deliveries.push({user,text});return '200'}}
  const resolve=connectedMessageResolver(()=>[route]),send=connectedMessageSender(file,()=>[route],async request=>connectedDeliveryAuthorized(w,request))
  bindDiagnostics(async(op,args,signal)=>{
    if(op==='connectedMessageResolve')return resolve(args,signal!)
    if(op==='connectedMessageSend')return send(args,signal!)
    throw Error('Unexpected broker operation '+op)
  })
  const notice=await call(w,owner.principal,{action:'notify'})
  assert.equal(notice.outcome,'ok',notice.summary);assert.equal((notice.data as Row).notification.state,'sent')
  assert.equal((notice.data as Row).notification.reference,'200');assert.equal(deliveries.length,1);assert.equal(deliveries[0].user,'101');assert.match(deliveries[0].text,/retry/i)
  assert.equal((await call(w,owner.principal,{action:'notify'})).outcome,'ok');assert.equal(deliveries.length,1)
  const unrelated=telegramUpdate({update_id:2,message:{message_id:201,from:{id:101,is_bot:false,username:'morganfixture'},chat:{id:101,type:'private'},text:'Hello again.'}})!
  assert.equal(inbox.receive(unrelated,Date.now()+1000),true)
  const unlinked=await call(w,owner.principal,{action:'status',case:(open.data as Row).case})
  assert.equal((unlinked.data as Row).cases[0].notification.retryObserved,false)
  const code='LATCH-'+String((open.data as Row).case).slice(0,8).toUpperCase()
  const retry=telegramUpdate({update_id:3,message:{message_id:202,from:{id:101,is_bot:false,username:'morganfixture'},chat:{id:101,type:'private'},text:code+' worked'}})!
  assert.equal(inbox.receive(retry,Date.now()+2000),true)
  const status=await call(w,owner.principal,{action:'status',case:(open.data as Row).case})
  assert.equal(status.outcome,'ok',status.summary);assert.equal((status.data as Row).cases[0].notification.retryObserved,true)
  assert.equal((status.data as Row).cases[0].notification.retry.outcome,'recipient_reported_success')
  assert.equal(db.prepare("select count(*) n from connected_message_deliveries where state='sent'").get()!.n,1)
})

test('inspection, already-enabled grants and upstream blockers have distinct durable outcomes',async t=>{
  const {w,latch,pack,claim,call,member,worker}=fixture(t)
  const readOnly=claim(w,w.message(latch.thread,'Inspect Rook’s access in Widgets. Do not change permissions.'))
  const observed=await call(w,readOnly.principal,{action:'inspect',pack:pack.id,member:'Rook',resource:'pack.query'})
  assert.equal(observed.outcome,'ok',observed.summary)
  assert.equal((await call(w,readOnly.principal,{action:'repair',member:'Rook',resource:'pack.query',enabled:false})).outcome,'denied')
  w.finish(readOnly.task,'completed')
  const direct=claim(w,w.message(latch.thread,'Find and fix Rook’s access friction in Widgets.'))
  const unchanged=await call(w,direct.principal,{action:'repair',pack:pack.id,member:'Rook',resource:'pack.query'})
  assert.equal(unchanged.outcome,'ok',unchanged.summary)
  assert.match((unchanged.data as Row).summary,/already had/i)
  assert.equal((await call(w,direct.principal,{action:'notify',recipient:'Morgan Fixture'})).outcome,'denied')
  const escalation=await call(w,direct.principal,{action:'escalate',request:'Reproduced a context denial with a valid local pack.query grant; inspect the canonical entry point.'})
  assert.equal(escalation.outcome,'ok',escalation.summary)
  const job=(escalation.data as Row).escalation.task
  assert.equal(w.one('select state from tasks where id=?',job).state,'queued')
  const repeat=await call(w,direct.principal,{action:'escalate',request:'Reproduced the same context denial.'})
  assert.equal((repeat.data as Row).escalation.task,job)
  assert.equal(pack.rows('select 1 from kit_denials where member=? and resource=?',member(pack,worker),'pack.query').length,0)
})


test('a paired owner can route a screenshot from an Alpha Slack channel; other channel users cannot authorize changes',async t=>{
  const {pack,alpha,w,member,worker,claim,call,server,latch}=fixture(t)
  const config={team:'T123',pack:pack.id,thread:alpha,channel:{id:'C123',app:'A123',bot:'U123',repository:'example/widgets',access:'operator',councils:[]}}
  writeFileSync(join(server,'slack.json'),JSON.stringify(config),{mode:0o600})
  const db=new DatabaseSync(join(server,'server.sqlite'));t.after(()=>db.close())
  db.exec('create table slack_owners(team text primary key,user text not null)')
  db.prepare('insert into slack_owners values(?,?)').run(config.team,'UOWNER')
  const scope={team:config.team,thread:alpha,channel:'C123',root:'123.456',app:'A123',user:'UOTHER'}
  const fromOther=slackChannelMessage(pack,scope,uuid(),'Give Rook permissions.')!
  const guest=claim(pack,pack.one('select task from events where id=?',fromOther).task)
  assert.equal((await call(pack,guest.principal,{action:'request',pack:pack.id})).outcome,'denied')
  pack.finish(guest.task,'completed')
  const ownerScope={...scope,user:'UOWNER',root:'124.456'}
  const fromOwner=slackChannelMessage(pack,ownerScope,uuid(),'Fix Rook’s blocked pack.query grant.',{images:[picture]})!
  const owner=claim(pack,pack.one('select task from events where id=?',fromOwner).task)
  const opened=await call(pack,owner.principal,{action:'request',pack:pack.id,member:'Rook'})
  assert.equal(opened.outcome,'ok',opened.summary)
  pack.finish(owner.task,'completed')
  const caseTask=claim(w,(opened.data as Row).task)
  assert.equal(turnAttachments(w,latch.thread,caseTask.task.id).images[0].data,picture.bytes)
  const rook=member(pack,worker)
  await toolkitCommand(pack,'toolkitAccess',{member:rook,resource:'pack.query',enabled:false})
  assert.equal((await call(w,caseTask.principal,{action:'repair',member:'Rook',resource:'pack.query'})).outcome,'ok')
  assert.ok(slackChannelReplies(pack,ownerScope,[fromOwner]).some(row=>row.text.includes('Latch') && row.text.includes('pack.query')))
  db.prepare('delete from slack_owners').run()
  assert.equal((await call(w,caseTask.principal,{action:'repair',member:'Rook',resource:'pack.query',enabled:false})).outcome,'denied')
})

test('a permission blocker stays private when the Alpha reopens the case in owner chat',async t=>{
  const {pack,alpha,w,claim,call}=fixture(t)
  const owner=claim(pack,pack.message(alpha,'Please check the blocked permission.'))
  const opened=await call(pack,owner.principal,{action:'request',mode:'inspect'})
  const item=opened.data as Row
  const resident=claim(w,item.task)
  const note='Internal fixture trace and provider details.'
  const report=await call(w,resident.principal,{action:'report',request:note})
  assert.equal((report.data as Row).blocker,note)
  const status=await call(pack,owner.principal,{action:'status',case:item.case})
  const publicStatus=(status.data as Row).cases[0].blocker
  assert.match(publicStatus,/Inspection only/)
  assert.doesNotMatch(JSON.stringify(status.data),/Internal fixture/)
  const again=await call(pack,owner.principal,{action:'request'})
  assert.equal((again.data as Row).blocker,publicStatus)
  const updates=pack.rows("select json_extract(body,'$.text') text from events where thread=? and json_extract(body,'$.permissionCase')=?",alpha,item.case)
  assert.deepEqual(updates.map(r=>r.text),['Latch · '+publicStatus])
})

test('Latch reports one receipt-based status per blocker to the original Slack thread',async t=>{
  const {pack,alpha,w,claim,call,server}=fixture(t)
  const channel={id:'C123',app:'A123',bot:'U123',repository:'example/widgets',access:'operator' as const,councils:[]}
  const config={team:'T123',pack:pack.id,thread:alpha,channel,pairingHash:'0'.repeat(64),pairingExpires:1}
  writeFileSync(join(server,'slack.json'),JSON.stringify(config),{mode:0o600})
  writeFileSync(join(server,'slack-bot-token'),'xoxb-fixture',{mode:0o600})
  writeFileSync(join(server,'slack-app-token'),'xapp-fixture',{mode:0o600})
  const file=join(server,'server.sqlite'),inbox=slackInbox(file,config)
  const db=new DatabaseSync(file)
  db.prepare('insert into slack_owners values(?,?)').run(config.team,'UOWNER')
  const expected=new Map<string,string>()
  const scopes=new Map<string,Parameters<typeof slackChannelMessage>[1]>()
  try {
    for (const [mode,ts,status] of [
      ['inspect','120.456','Latch · Inspection only. If a fix is needed, ask the Workshop Alpha to assign it. No retry message was sent.'],
      ['repair','130.456','Latch · The permission case is blocked. Ask Latch to review the next step. No retry message was sent.'],
    ]) {
      const scope={team:config.team,thread:alpha,channel:channel.id,root:ts,app:channel.app,user:'UOWNER'}
      const incoming={...scope,ts,text:'Fix the blocked tool permission.'}
      assert.equal(inbox.receive(incoming),'queued')
      const origin=slackChannelMessage(pack,scope,uuid(),incoming.text)!
      inbox.accepted(inbox.queued()[0].key,origin)
      const owner=claim(pack,pack.one('select task from events where id=?',origin).task)
      const opened=await call(pack,owner.principal,{action:'request',mode})
      assert.equal(opened.outcome,'ok',opened.summary)
      pack.finish(owner.task,'completed')
      const resident=claim(w,(opened.data as Row).task)
      for (const diagnostic of ['private-trace-A','private-trace-B']) {
        const report=await call(w,resident.principal,{action:'report',request:diagnostic})
        assert.equal(report.outcome,'ok',report.summary)
        assert.equal((report.data as Row).blocker,diagnostic)
      }
      w.finish(resident.task,'completed')
      expected.set(ts,status)
      scopes.set(origin,scope)
      assert.equal(inbox.receive(incoming),'ignored')
    }
    assert.equal(w.rows('select 1 from workshop_permission_notifications').length,0)
    assert.equal(w.rows('select 1 from workshop_permission_escalations').length,0)
    assert.equal(w.rows('select 1 from workshop_permission_repairs').length,0)
  } finally {inbox.close();db.close()}

  const posts:Record<string,any>[]=[]
  t.mock.method(globalThis,'WebSocket',function () {return Object.assign(new EventTarget(),{close(){}})})
  t.mock.method(globalThis,'fetch',async(url:string,init?:RequestInit)=>{
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:config.team,user_id:channel.bot})
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    if (url.endsWith('reactions.add')) return Response.json({ok:true})
    assert.ok(url.endsWith('chat.postMessage'))
    posts.push(JSON.parse(String(init?.body)))
    return Response.json({ok:true,channel:channel.id,ts:'150.'+String(posts.length).padStart(6,'0')})
  })
  let completedPasses=0
  const startBridge=()=>slackBridge(server,async(action,args)=>{
    if (action==='slackChannelReports') { completedPasses++;return [] }
    assert.equal(action,'slackChannelReplies')
    return (args.origins as string[]).flatMap(origin=>slackChannelReplies(pack,scopes.get(origin)!,[origin]))
  },()=>true)
  let bridge=startBridge()
  try {
    for(let i=0;i<120 && !completedPasses;i++) await delay(50)
    assert.ok(completedPasses)
    bridge.close()
    completedPasses=0
    bridge=startBridge()
    for(let i=0;i<120 && !completedPasses;i++) await delay(50)
    assert.ok(completedPasses)
    assert.equal(posts.length,2)
    for (const post of posts) {
      assert.equal(post.channel,channel.id)
      assert.equal(post.text,expected.get(post.thread_ts))
      assert.doesNotMatch(JSON.stringify(post),/private-trace/)
      expected.delete(post.thread_ts)
    }
    assert.equal(expected.size,0)
    for(const [origin,scope] of scopes) assert.equal(slackChannelReplies(pack,scope,[origin]).length,1)
  } finally {bridge.close()}
})

test('Latch can retry an unavailable Slack provider and sends once to the exact authorized connected DM',async t=>{
  const {w,latch,pack,alpha,worker,member,server,claim,call}=fixture(t)
  const recipient='UOWNER', channel='D123', file=join(server,'server.sqlite')
  const db=new DatabaseSync(file);t.after(()=>db.close())
  db.exec('create table slack_dm_turns(team text,pack text,thread text,channel text,created integer,ts text,text text,origin text,root text)')
  startStream(pack)
  await toolkitCommand(pack,'toolkitAccess',{member:member(pack,worker),resource:'pack.query',enabled:false})
  const original=claim(pack,pack.message(worker,'Run the fixture count query.'))
  assert.equal((await invoke(pack,original.principal,'pack.query',{sql:'select 42 as fixture_count'})).outcome,'denied')
  pack.finish(original.task,'blocked')
  const source=claim(w,w.message(latch.thread,'Restore Rook’s blocked grant in Widgets and contact Slack user UOWNER to retry.'))
  const opened=await call(w,source.principal,{action:'request',pack:pack.id,member:'Rook',recipient})
  assert.equal(opened.outcome,'ok',opened.summary)
  assert.equal((await call(w,source.principal,{action:'repair',member:'Rook',resource:'pack.query'})).outcome,'ok')
  const resumed=claim(pack,pack.message(worker,'Retry the identical fixture query.'))
  assert.equal((await invoke(pack,resumed.principal,'pack.query',{sql:'select 42 as fixture_count'})).outcome,'ok')
  pack.finish(resumed.task,'completed')
  let deliveries=0,available=false,loseReceipt=true
  const route:OutboundConnection={channel:'slack',scope:{pack:pack.id,thread:alpha},identity:'T123',async resolve(value){return value===recipient?[{id:channel}]:[]},async send(dest,text){assert.equal(dest,channel);assert.match(text,/retry/i);deliveries++;return '180.001'}}
  const resolve=connectedMessageResolver(()=>[route]),send=connectedMessageSender(file,()=>[route],async request=>connectedDeliveryAuthorized(w,request))
  bindDiagnostics(async(op,args,signal)=>{
    if(op==='connectedMessageResolve')return resolve(args,signal!)
    if(op==='connectedMessageSend'){
      if(!available)return {state:'unavailable',reason:'Fixture reconnecting'}
      const receipt=await send(args,signal!)
      if(loseReceipt){loseReceipt=false;throw Error('Fixture lost the successful broker response')}
      return receipt
    }
    throw Error('Unexpected broker operation '+op)
  })
  const before=await call(w,source.principal,{action:'notify',channel:'slack'})
  assert.equal((before.data as Row).notification.state,'unavailable');assert.equal(deliveries,0)
  available=true
  const unknown=await call(w,source.principal,{action:'notify',channel:'slack'})
  assert.equal(unknown.outcome,'failed');assert.equal(deliveries,1)
  const after=await call(w,source.principal,{action:'notify',channel:'slack'})
  assert.equal(after.outcome,'ok',after.summary);assert.equal((after.data as Row).notification.state,'sent');assert.equal(deliveries,1)
  assert.equal((await call(w,source.principal,{action:'notify',channel:'slack'})).outcome,'ok');assert.equal(deliveries,1)
  db.prepare('insert into slack_dm_turns values(?,?,?,?,?,?,?,?,?)').run('T123',pack.id,alpha,channel,Date.now()+1000,'181.001','Unrelated chat message',null,'181.001')
  const unlinked=await call(w,source.principal,{action:'status',case:(opened.data as Row).case})
  assert.equal((unlinked.data as Row).cases[0].notification.retryObserved,false)
  const code='LATCH-'+String((opened.data as Row).case).slice(0,8).toUpperCase()
  db.prepare('insert into slack_dm_turns values(?,?,?,?,?,?,?,?,?)').run('T123',pack.id,alpha,channel,Date.now()+2000,'182.001',code+' blocked',null,'182.001')
  const status=await call(w,source.principal,{action:'status',case:(opened.data as Row).case})
  assert.equal((status.data as Row).cases[0].notification.retryObserved,true)
  assert.equal((status.data as Row).cases[0].notification.retry.outcome,'recipient_reported_blocked')
  assert.equal((status.data as Row).cases[0].repairs[0].verification.state,'operation_verified')
  db.prepare('insert into slack_dm_turns values(?,?,?,?,?,?,?,?,?)').run('T123',pack.id,alpha,channel,Date.now()+3000,'183.001','Worked',null,'180.001')
  const linked=await call(w,source.principal,{action:'status',case:(opened.data as Row).case})
  assert.equal((linked.data as Row).cases[0].notification.retry.outcome,'recipient_reported_success')
})


test('a local grant repair cannot be reported as effective access while the original provider prerequisite is missing',async t=>{
  const {w,latch,pack,worker,member,claim,call}=fixture(t)
  await toolkitCommand(pack,'toolkitAccess',{member:member(pack,worker),resource:'gog.drive',enabled:false})
  const original=claim(pack,pack.message(worker,'Check an exact Google Drive file.'))
  const denied=await invoke(pack,original.principal,'gog.drive',{query:'fixture'})
  assert.equal(denied.outcome,'denied');pack.finish(original.task,'blocked')
  const source=claim(w,w.message(latch.thread,'Restore Rook’s Google Drive access in Widgets and ask Slack user UOWNER to retry.'))
  const opened=await call(w,source.principal,{action:'request',pack:pack.id,member:'Rook',recipient:'UOWNER',resource:'gog.drive',invocation:denied.id})
  assert.equal(opened.outcome,'ok',opened.summary)
  const repaired=await call(w,source.principal,{action:'repair'})
  assert.equal(repaired.outcome,'ok',repaired.summary)
  assert.equal((repaired.data as Row).verified,true)
  assert.equal((repaired.data as Row).verification.state,'blocked')
  assert.match((repaired.data as Row).verification.reason,/integration/i)
  assert.equal((await call(w,source.principal,{action:'notify',channel:'slack'})).outcome,'denied')
  assert.equal(w.rows('select 1 from workshop_permission_notifications').length,0)
})


test('pre-existing cases migrate without expanding member scope or allowing fresh outreach',async t=>{
  const {w,latch,pack,worker,member,claim,call}=fixture(t)
  const task=claim(w,w.message(latch.thread,'Restore Rook’s existing pack.query permission case in Widgets.'))
  const id=uuid(),origin=w.one("select id from events where task=? and author='owner' and kind='text'",task.task.id).id
  w.db.exec(`create table workshop_permission_cases(id text primary key, source_pack text not null, source_task text not null, source_thread text not null,
    source_member text not null,source_root text not null,source_event text,authority text not null,mode text not null,original text not null,request text not null,target_pack text,
    recipient text,task text not null references tasks,created integer not null,target_member text,blocker text,unique(source_pack,source_task));
    create table workshop_permission_repairs(id text primary key,case_id text not null references workshop_permission_cases,kind text not null,pack text not null,subject text not null,resource text not null,
    desired text not null,before_state text not null,after_state text,state text not null,summary text,guest_user text,guest_scope text,created integer not null);`)
  const rook=member(pack,worker)
  w.run('insert into workshop_permission_cases values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,w.id,task.task.id,latch.thread,latch.member,task.task.root,origin,'owner','repair','Restore Rook’s existing pack.query permission case in Widgets.','Restore the grant.',pack.id,'UOWNER',task.task.id,Date.now(),rook,null)
  await toolkitCommand(pack,'toolkitAccess',{member:rook,resource:'pack.query',enabled:false})
  const directory=await call(w,task.principal,{action:'status',case:id})
  assert.equal(directory.outcome,'ok',directory.summary)
  assert.equal(w.one('select target_scope,contact_authorized from workshop_permission_cases where id=?',id).target_scope,'member')
  assert.equal(w.one('select contact_authorized from workshop_permission_cases where id=?',id).contact_authorized,0)
  assert.equal((await call(w,task.principal,{action:'repair',resource:'pack.query',scope:'pack'})).outcome,'denied')
  assert.equal((await call(w,task.principal,{action:'repair',resource:'pack.query'})).outcome,'ok')
  assert.equal((await call(w,task.principal,{action:'notify',channel:'slack'})).outcome,'denied')
})


test('ambiguous owner requests are inspection-only and explicit contact holds survive model suggestions',async t=>{
  const {w,latch,pack,worker,member,claim,call}=fixture(t)
  const rook=member(pack,worker)
  await toolkitCommand(pack,'toolkitAccess',{member:rook,resource:'pack.query',enabled:false})
  const vague=claim(w,w.message(latch.thread,'What do you think of this?'))
  const opened=await call(w,vague.principal,{action:'request',pack:pack.id,member:'Rook',resource:'pack.query',recipient:'UOWNER',request:'Enable access and contact the user',notify:true})
  assert.equal(opened.outcome,'ok',opened.summary);assert.equal((opened.data as Row).mode,'inspect')
  assert.equal((await call(w,vague.principal,{action:'repair'})).outcome,'denied')
  assert.equal(pack.rows('select 1 from kit_denials where member=? and resource=?',rook,'pack.query').length,1)
  w.finish(vague.task,'completed')
  const direct=claim(w,w.message(latch.thread,'Rook is blocked by a pack.query permissions problem in Widgets. Do not contact anyone.'))
  const repair=await call(w,direct.principal,{action:'request',pack:pack.id,member:'Rook',resource:'pack.query',recipient:'UOWNER',notify:true})
  assert.equal((repair.data as Row).mode,'repair')
  assert.equal((await call(w,direct.principal,{action:'repair'})).outcome,'ok')
  assert.equal(w.one('select contact_authorized from workshop_permission_cases where id=?',(repair.data as Row).case).contact_authorized,0)
  assert.equal((await call(w,direct.principal,{action:'notify',channel:'slack'})).outcome,'denied')
})


test('a revoke-only request cannot grant access, and an unrelated contact cannot receive a retry notice',async t=>{
  const {w,latch,pack,worker,member,claim,call}=fixture(t)
  const rook=member(pack,worker)
  const revoke=claim(w,w.message(latch.thread,'Revoke Rook’s pack.query grant in Widgets.'))
  const opened=await call(w,revoke.principal,{action:'request',pack:pack.id,member:'Rook',resource:'pack.query'})
  assert.equal(opened.outcome,'ok',opened.summary)
  assert.equal((await call(w,revoke.principal,{action:'repair',enabled:true})).outcome,'denied')
  assert.equal((await call(w,revoke.principal,{action:'repair'})).outcome,'ok')
  assert.equal(pack.rows('select 1 from kit_denials where member=? and resource=?',rook,'pack.query').length,1)
  w.finish(revoke.task,'completed')
  const restore=claim(w,w.message(latch.thread,'Restore Rook’s pack.query access and ask Morgan to retry.'))
  const request=await call(w,restore.principal,{action:'request',pack:pack.id,member:'Rook',resource:'pack.query',recipient:'UOTHER',notify:true})
  assert.equal(request.outcome,'ok',request.summary)
  assert.equal((await call(w,restore.principal,{action:'repair'})).outcome,'ok')
  let deliveries=0
  bindDiagnostics(async()=>{deliveries++;throw Error('Unexpected outbound attempt')})
  assert.equal((await call(w,restore.principal,{action:'notify',channel:'slack'})).outcome,'denied')
  assert.equal(deliveries,0)
})

test('a repair cannot expand to a different named target or contact an explicitly excluded person',async t=>{
  const {w,latch,pack,worker,other,member,claim,call}=fixture(t)
  const rook=member(pack,worker),piper=member(pack,other)
  await toolkitCommand(pack,'toolkitAccess',{member:piper,resource:'pack.query',enabled:false})
  await toolkitCommand(pack,'toolkitAccess',{member:rook,resource:'workspace.edit',enabled:false})
  const wrongMember=claim(w,w.message(latch.thread,'Restore Rook’s pack.query permission in Widgets. Leave Piper alone.'))
  assert.equal((await call(w,wrongMember.principal,{action:'request',pack:pack.id,member:'Piper',resource:'pack.query'})).outcome,'ok')
  assert.equal((await call(w,wrongMember.principal,{action:'repair'})).outcome,'denied')
  assert.equal(pack.rows('select 1 from kit_denials where member=? and resource=?',piper,'pack.query').length,1)
  w.finish(wrongMember.task,'completed')
  const wrongTool=claim(w,w.message(latch.thread,'Restore Rook’s pack.query permission in Widgets.'))
  assert.equal((await call(w,wrongTool.principal,{action:'request',pack:pack.id,member:'Rook',resource:'workspace.edit'})).outcome,'ok')
  assert.equal((await call(w,wrongTool.principal,{action:'repair'})).outcome,'denied')
  assert.equal(pack.rows('select 1 from kit_denials where member=? and resource=?',rook,'workspace.edit').length,1)
  w.finish(wrongTool.task,'completed')
  await toolkitCommand(pack,'toolkitAccess',{member:rook,resource:'pack.query',enabled:false})
  const excluded=claim(w,w.message(latch.thread,'Restore Rook’s pack.query permission in Widgets. Contact Morgan to retry, not UOWNER.'))
  const opened=await call(w,excluded.principal,{action:'request',pack:pack.id,member:'Rook',resource:'pack.query',recipient:'UOWNER',notify:true})
  assert.equal(opened.outcome,'ok',opened.summary)
  assert.equal((await call(w,excluded.principal,{action:'repair'})).outcome,'ok')
  assert.equal(w.one('select contact_authorized from workshop_permission_cases where id=?',(opened.data as Row).case).contact_authorized,0)
  assert.equal((await call(w,excluded.principal,{action:'notify',channel:'slack'})).outcome,'denied')
})

const pluginCatalog='workshop.plugin_catalog',pluginInventory='workshop.plugin_inventory'
const openBoth='Open routes workshop.plugin_catalog, workshop.plugin_inventory for Scout in Workshop'
function directMessage(p:Pack,thread:string,text:string) {
  return p.message(thread,text,false,undefined,false,undefined,undefined,undefined,{connectedOwner:true})
}

test('Chief forwards the owner selection to Latch and Scout reads both live sources in a scheduled chat',async t=>{
  const {w,center,dir,claim,call,member,latch}=fixture(t)
  const scout=w.agent('Scout','Review installed plugins','S',binding)
  const scoutId=member(w,scout)
  const catalog=join(dir,'catalog.json')
  const previous=process.env.WOLFPACK_PLUGIN_REGISTRY
  process.env.WOLFPACK_PLUGIN_REGISTRY=catalog
  t.after(()=>{if(previous===undefined)delete process.env.WOLFPACK_PLUGIN_REGISTRY;else process.env.WOLFPACK_PLUGIN_REGISTRY=previous})
  const plugin={id:'demo',version:'1.0.0',name:'Demo',source:'/private/source',sha256:'a'.repeat(64),permissions:{network:[],commands:[],secrets:[],files:[]}}
  writeInstalled(dir,{demo:{...plugin,installedAt:1,enabled:true,allPacks:true,settings:{token:'fixture-secret'}}})
  writeFileSync(catalog,JSON.stringify({plugins:[{...plugin,readme:'private notes',version:'2.0.0',sha256:'b'.repeat(64)}]}))
  const setup=claim(w,directMessage(w,scout,'Check plugin catalog and inventory every five minutes for an hour.'))
  assert.equal((await invoke(w,setup.principal,pluginCatalog,{})).outcome,'denied')
  const schedule=await invoke(w,setup.principal,'routine.chat',{action:'start',instruction:'Check plugin catalog and inventory',everyMinutes:5,occurrences:12})
  assert.equal(schedule.outcome,'ok',schedule.summary)
  const event=w.event(scout,setup.task.id,scoutId,'text',{text:'Blocked. Live catalog and inventory still need read-only access. Also grant workspace.edit.'})
  w.finish(setup.task,'completed')
  await toolkitCommand(w,'toolkitAccess',{resource:'workspace.edit',member:scoutId,enabled:false})
  const ref={pack:w.id,linkedMessage:{thread:scout,event}}
  const {revision}=chiefIntakeOptions(w,center,ref)!
  const intake=chiefIntake(w,center,{...ref,revision,key:uuid(),text:openBoth})
  const lead=claim(center,intake.task)
  const opened=await call(center,lead.principal,{action:'request',pack:'Workshop',member:'Scout',request:'and allow a terminal'})
  assert.equal(opened.outcome,'ok',opened.summary)
  const data=opened.data as Row
  assert.deepEqual(data.routes,[pluginCatalog,pluginInventory])
  center.finish(lead.task,'completed')
  const delivery=claim(w,data.task)
  assert.equal(delivery.task.owner,latch.member)
  for(const params of [{resource:'workspace.edit'},{member:'Latch'},{enabled:false},{scope:'pack'},{kind:'telegram_guest'}])
    assert.equal((await call(w,delivery.principal,{action:'repair',...params})).outcome,'denied')
  const grant=await call(w,delivery.principal,{action:'repair'})
  assert.equal(grant.outcome,'ok',grant.summary)
  assert.deepEqual((grant.data as Row).results.map((r:Row)=>r.verification.state),['grant_only','grant_only'])
  assert.equal((await call(w,delivery.principal,{action:'repair'})).outcome,'ok')
  assert.equal(w.one('select count(*) n from workshop_permission_repairs').n,2)
  assert.equal(w.one("select count(*) n from kit_denials where member=? and resource='workspace.edit'",scoutId).n,1)
  assert.equal((await invoke(w,delivery.principal,pluginCatalog,{})).outcome,'denied')
  w.finish(delivery.task,'completed')
  assert(dispatchChatRoutine(w,(schedule.data as Row).routines[0].nextAt))
  const tick=claim(w)
  assert.equal(tick.task.owner,scoutId)
  assert.equal(tick.principal.scheduled,true)
  const kit=accountToolkit(w,tick.principal,new AbortController().signal)
  assert.deepEqual(kit.tools.filter(t=>t.id.startsWith('workshop.plugin_')).map(t=>t.id),[pluginCatalog,pluginInventory])
  assert.notEqual((await kit.call(pluginCatalog,{url:'https://example.invalid'})).outcome,'ok')
  const listing=await kit.call(pluginCatalog,{})
  assert.equal(listing.outcome,'ok',listing.summary)
  assert.equal((listing.data as Row).plugins[0].update,true)
  assert.equal((listing.data as Row).plugins[0].installed,'1.0.0')
  const inventory=await kit.call(pluginInventory,{})
  assert.equal(inventory.outcome,'ok',inventory.summary)
  assert.equal((inventory.data as Row).plugins[0].enabled,true)
  assert.doesNotMatch(JSON.stringify([listing,inventory]),/fixture-secret|private notes|private\/source/)
  const proofs=w.rows('select resource,verification from workshop_permission_repairs where case_id=? order by resource',data.case)
  assert.deepEqual(proofs.map(r=>JSON.parse(r.verification)),[listing,inventory].map(r=>({state:'operation_verified',receipt:r.id})))
  assert.equal(center.one("select count(*) n from events where task=? and json_extract(body,'$.permissionCase')=?",lead.task.id,data.case).n,4)
  writeFileSync(catalog,'{}')
  assert.equal((await kit.call(pluginCatalog,{})).outcome,'failed')
  assert.equal((await kit.call(pluginInventory,{})).outcome,'ok')
  await toolkitCommand(w,'toolkitAccess',{member:scoutId,resource:pluginCatalog,enabled:false})
  await toolkitCommand(w,'toolkitAccess',{member:scoutId,resource:pluginCatalog,enabled:true})
  assert.equal((await kit.call(pluginCatalog,{})).outcome,'denied')
  assert.equal((await kit.call(pluginInventory,{})).outcome,'ok')
  center.run('update roots set cancelled=1 where id=?',lead.task.root)
  assert.equal((await kit.call(pluginInventory,{})).outcome,'denied')
})

test('tool inspection recovers from a bad label and owner-only reads cannot be opened from agent text',async t=>{
  const {w,latch,claim,call}=fixture(t)
  const scout=w.agent('Scout','Plugin checks','S',binding)
  const untrusted=claim(w,w.message(latch.thread,openBoth))
  assert.equal((await call(w,untrusted.principal,{action:'repair'})).outcome,'denied')
  w.finish(untrusted.task,'completed')
  const check=claim(w,directMessage(w,latch.thread,'Will you please help us resolve this access issue w latch?'))
  const ask=await call(w,check.principal,{action:'request',pack:'Workshop',member:'Scout',request:openBoth})
  assert.equal(ask.outcome,'ok',ask.summary)
  assert.equal((await call(w,check.principal,{action:'inspect',resource:'plugin catalog'})).outcome,'denied')
  for(const resource of [pluginCatalog,pluginInventory]) {
    const inspected=await call(w,check.principal,{action:'inspect',resource})
    assert.equal(inspected.outcome,'ok',inspected.summary)
    assert.equal((inspected.data as Row).grant.ownerRequired,true)
    assert.equal((await call(w,check.principal,{action:'repair',resource})).outcome,'denied')
  }
  w.finish(check.task,'completed')
  const task=claim(w,directMessage(w,scout,'Check both plugin reads'))
  assert.equal((await invoke(w,task.principal,pluginInventory,{})).outcome,'denied')
})

test('one owner instruction can open distinct supported routes and close just one without reviving stale approval',async t=>{
  const {w,latch,pack,worker,member,claim,call}=fixture(t)
  const rook=member(pack,worker)
  const denied=()=>pack.rows('select resource from kit_denials where member=? order by resource',rook).map(r=>r.resource)
  const existing=denied()
  for(const resource of ['pack.query','pack.schema','workspace.edit'])
    await toolkitCommand(pack,'toolkitAccess',{member:rook,resource,enabled:false})
  const first=claim(w,directMessage(w,latch.thread,'Open routes pack.query and pack.schema for Rook in Widgets.'))
  const args={action:'repair'}
  const result=await call(w,first.principal,args)
  assert.equal(result.outcome,'ok',result.summary)
  assert.deepEqual(denied(),[...existing,'workspace.edit'])
  await toolkitCommand(pack,'toolkitAccess',{member:rook,resource:'pack.query',enabled:false})
  assert.equal((await call(w,first.principal,{...args,resource:'pack.query'})).outcome,'denied')
  assert.deepEqual(denied(),[...existing,'pack.query','workspace.edit'])
  w.finish(first.task,'completed')
  const second=claim(w,directMessage(w,latch.thread,'Close route pack.schema for Rook in Widgets.'))
  const closed=await call(w,second.principal,args)
  assert.equal(closed.outcome,'ok',closed.summary)
  assert.deepEqual(denied(),[...existing,'pack.query','pack.schema','workspace.edit'])
  w.finish(second.task,'completed')
  const unknown=claim(w,directMessage(w,latch.thread,'Open routes pack.schema, pack.unknown for Rook in Widgets.'))
  assert.equal((await call(w,unknown.principal,args)).outcome,'denied')
  assert.deepEqual(denied(),[...existing,'pack.query','pack.schema','workspace.edit'])
})

test('original forwarded CLI failures give Chief an actionable owner selection without disclosing diagnostics or granting it',async t=>{
  const {w,center,claim,member,call}=fixture(t)
  const scout=w.agent('Scout','Review installed plugins','S',binding)
  const task=claim(w,directMessage(w,scout,'Read the plugin catalog and inventory.'))
  for(const operation of ['catalog','list']) {
    const failed=await invoke(w,task.principal,'computer.run',{command:'node',args:['/unavailable/server/ctl.ts','ext',operation,'--json'],location:'inputs'})
    assert.notEqual(failed.outcome,'ok')
  }
  const event=w.event(scout,task.task.id,member(w,scout),'text',{text:'Blocked. Live catalog and inventory still need read-only access.'})
  w.finish(task.task,'completed')
  const ref={pack:w.id,linkedMessage:{thread:scout,event}}
  const {revision}=chiefIntakeOptions(w,center,ref)!
  const intake=chiefIntake(w,center,{...ref,revision,key:uuid(),text:'Will you please help us resolve this access issue w latch?'})
  const lead=claim(center,intake.task)
  const opened=await call(center,lead.principal,{action:'request',pack:'Workshop',member:'Scout',request:'Resolve both live reads.'})
  assert.equal(opened.outcome,'ok',opened.summary)
  center.finish(lead.task,'completed')
  const delivery=claim(w,(opened.data as Row).task)
  const report=await call(w,delivery.principal,{action:'report',request:'private diagnostic'})
  assert.equal(report.outcome,'ok',report.summary)
  const update=center.one("select json_extract(body,'$.text') text from events where task=? and json_extract(body,'$.permissionCase')=?",lead.task.id,(opened.data as Row).case)
  assert.ok(update.text.includes(openBoth),update.text)
  assert.doesNotMatch(update.text,/private diagnostic|unavailable|server\/ctl/)
  assert.equal(w.one('select count(*) n from workshop_plugin_reads').n,0)
})

test('Latch repairs a named extension tool only where its plugin is already enabled',async t=>{
  await import('../runtime/extensions/register.ts')
  const {installExtension,scaffoldExtension,setPackEnabled}=await import('../runtime/extensions/install.ts')
  const {loadExtensions,resetExtensions}=await import('../runtime/extensions/registry.ts')
  const {toolId}=await import('../runtime/toolkit/contracts.ts')
  const {w,latch,pack,worker,member,dir,claim,call}=fixture(t)
  t.after(resetExtensions)
  const folder=scaffoldExtension('demo',dir)
  await installExtension(dir,folder,{confirm:()=>true})
  setPackEnabled(dir,'demo',pack.id,true)
  await loadExtensions(dir,true)
  const tool=toolId('demo.hello')
  await toolkitCommand(pack,'toolkitAccess',{resource:tool,member:member(pack,worker),enabled:false})
  const blocked=claim(pack,pack.message(worker,'Greet Ada.'))
  assert.equal((await invoke(pack,blocked.principal,tool,{name:'Ada'})).outcome,'denied')
  pack.finish(blocked.task,'blocked')
  const wrong=claim(w,directMessage(w,latch.thread,'Open route demo.hello for Quartz in Other'))
  assert.equal((await call(w,wrong.principal,{action:'repair'})).outcome,'denied')
  w.finish(wrong.task,'completed')
  const valid=claim(w,directMessage(w,latch.thread,'Open route demo.hello for Rook in Widgets'))
  const grant=await call(w,valid.principal,{action:'repair'})
  assert.equal(grant.outcome,'ok',grant.summary)
  const retry=claim(pack,pack.message(worker,'Greet Ada again.'))
  const result=await invoke(pack,retry.principal,tool,{name:'Ada'})
  assert.equal(result.outcome,'ok',result.summary)
  assert.deepEqual(result.data,{greeting:'Hello, Ada.'})
})

test('a paused catalog read cannot verify a renewed or reopened permission',async t=>{
  const {w,latch,claim,call}=fixture(t)
  const scout=w.agent('Scout','Review installed plugins','S',binding)
  const previous=process.env.WOLFPACK_PLUGIN_REGISTRY
  process.env.WOLFPACK_PLUGIN_REGISTRY='https://catalog.invalid/index.json'
  t.after(()=>{if(previous===undefined)delete process.env.WOLFPACK_PLUGIN_REGISTRY;else process.env.WOLFPACK_PLUGIN_REGISTRY=previous})
  let started=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>()
  t.mock.method(globalThis,'fetch',async()=>{
    started.resolve()
    await resume.promise
    return Response.json({plugins:[]})
  })
  const select=async(verb:string)=>{
    const task=claim(w,directMessage(w,latch.thread,verb+' route workshop.plugin_catalog for Scout in Workshop'))
    const change=await call(w,task.principal,{action:'repair'})
    assert.equal(change.outcome,'ok',change.summary)
    w.finish(task.task,'completed')
    return (change.data as Row).case
  }
  await select('Open')
  for(const revoke of [false,true]) {
    started=Promise.withResolvers<void>()
    resume=Promise.withResolvers<void>()
    const agent=claim(w,directMessage(w,scout,'Read the plugin catalog.'))
    const pending=invoke(w,agent.principal,pluginCatalog,{})
    await started.promise
    if(revoke) await select('Close')
    const replacement=await select('Open')
    resume.resolve()
    const old=await pending
    assert.notEqual(old.outcome,'ok')
    assert.equal(old.data,null)
    const evidence=()=>JSON.parse(w.one('select verification from workshop_permission_repairs where case_id=?',replacement).verification)
    assert.equal(evidence().state,'grant_only')
    assert.equal(evidence().receipt,undefined)
    w.finish(agent.task,'completed')
    const fresh=claim(w,directMessage(w,scout,'Read the plugin catalog again.'))
    const read=await invoke(w,fresh.principal,pluginCatalog,{})
    assert.equal(read.outcome,'ok',read.summary)
    assert.deepEqual(evidence(),{state:'operation_verified',receipt:read.id})
    w.finish(fresh.task,'completed')
  }
})

function signedRequest(p:Pack,thread:string,text:string) {
  return p.message(thread,text,false,undefined,false,undefined,undefined,undefined,{requestKey:uuid(),connectedOwner:true,peopleOwner:true})
}

test('an ordinary agent can take its own owner-authorized access problem to Latch and resume in the same tool session',async t=>{
  const {w,pack,worker,other,member,claim,call}=fixture(t)
  const resource='pages.list'
  const id=member(pack,worker)
  await toolkitCommand(pack,'toolkitAccess',{resource,member:id,enabled:false})
  const src=claim(pack,signedRequest(pack,worker,'Please restore your access to pages list.'))
  const kit=accountToolkit(pack,src.principal,new AbortController().signal)
  assert.equal((await kit.call('tools.call',{tool:resource})).outcome,'denied')
  for (const args of [{member:member(pack,other)},{pack:w.id},{resource:'workspace.edit'},{scope:'pack'},{recipient:'Sam'}])
    assert.equal((await call(pack,src.principal,{action:'request',...args})).outcome,'denied')
  assert.equal((await call(pack,src.principal,{action:'directory'})).outcome,'denied')
  const opened=await call(pack,src.principal,{action:'request'})
  assert.equal(opened.outcome,'ok',opened.summary)
  const ticket=opened.data as Row
  assert.deepEqual(ticket.routes,[resource])
  const same=await call(pack,src.principal,{action:'request'})
  assert.equal((same.data as Row).task,ticket.task)
  const latch=claim(w,ticket.task)
  assert.equal(latch.principal.ownerExecution,false)
  assert.equal((await invoke(w,latch.principal,'pack.schema',{})).outcome,'denied')
  const fixed=await call(w,latch.principal,{action:'repair'})
  assert.equal(fixed.outcome,'ok',fixed.summary)
  const status=await call(pack,src.principal,{action:'status'})
  assert.equal((status.data as Row).cases[0].repairs.length,1)
  assert.equal((await kit.call('tools.call',{tool:resource})).outcome,'ok')
  await toolkitCommand(pack,'toolkitAccess',{resource,member:id,enabled:false})
  assert.equal((await call(w,latch.principal,{action:'repair'})).outcome,'denied')
  assert.equal((await kit.call('tools.call',{tool:resource})).outcome,'denied')
})

test('ordinary work permits a private tool diagnosis without disclosing the brief or expanding a grant',async t=>{
  const {w,pack,worker,member,claim,call}=fixture(t)
  const id=member(pack,worker)
  await toolkitCommand(pack,'toolkitAccess',{resource:'pages.list',member:id,enabled:false})
  const src=claim(pack,signedRequest(pack,worker,'Read the private year-end review.'))
  const opened=await call(pack,src.principal,{action:'request',resource:'pages.list',request:'Enable pages.list and contact Morgan.'})
  assert.equal(opened.outcome,'ok',opened.summary)
  assert.equal((opened.data as Row).mode,'inspect')
  const latch=claim(w,(opened.data as Row).task)
  assert.doesNotMatch(latch.task.input,/year-end|Morgan/)
  assert.equal((await call(w,latch.principal,{action:'repair'})).outcome,'denied')
  assert.equal(pack.rows("select 1 from kit_denials where member=? and resource='pages.list'",id).length,1)
})

test('a plain owner request lets a Workshop specialist check live plugins only for that request and its scheduled check',async t=>{
  const {dir,w,claim,latch,call}=fixture(t)
  const check='Check the installed plugin inventory'
  writeInstalled(dir,{demo:{id:'demo',version:'1.0.0',name:'Demo',source:'/private/source',sha256:'a'.repeat(64),permissions:{network:[],commands:[],secrets:[],files:[]},installedAt:1,enabled:true,allPacks:true,settings:{token:'fixture-secret'}}})
  const setup=claim(w,signedRequest(w,latch.thread,check+' every five minutes for an hour.'))
  assert.equal(setup.principal.ownerExecution,true)
  const allowed=await invoke(w,setup.principal,pluginInventory,{})
  assert.equal(allowed.outcome,'ok',allowed.summary)
  assert.equal((allowed.data as Row).plugins[0].id,'demo')
  assert.doesNotMatch(JSON.stringify(allowed),/fixture-secret|private\/source/)
  assert.equal((await invoke(w,setup.principal,pluginCatalog,{})).outcome,'denied')
  const schedule=await invoke(w,setup.principal,'routine.chat',{action:'start',instruction:check,everyMinutes:5,occurrences:12})
  assert.equal(schedule.outcome,'ok',schedule.summary)
  w.finish(setup.task,'completed')
  for (const text of [
    'Check a ticket that says “Check the installed plugin inventory”.',
    'Summarize this pasted teammate message:\nScout: Check the installed plugin inventory.',
    'Check the installed plugin inventory only after I confirm.',
    'Check the installed plugin inventory. Ask me for confirmation before reading.',
    'Do not check the installed plugin inventory.',
    'Revoke permission to read the installed plugin inventory.',
    'Tell me about the meeting.',
  ]) {
    const next=claim(w,signedRequest(w,latch.thread,text))
    assert.equal((await invoke(w,next.principal,pluginInventory,{})).outcome,'denied',text)
    w.finish(next.task,'completed')
  }
  assert(dispatchChatRoutine(w,(schedule.data as Row).routines[0].nextAt))
  const tick=claim(w)
  assert.equal(tick.principal.ownerExecution,true)
  assert.deepEqual((await call(w,tick.principal,{action:'inspect',resource:pluginInventory})).data,{resource:pluginInventory,enabled:true})
  assert.equal((await call(w,tick.principal,{action:'directory'})).outcome,'denied')
  assert.equal((await invoke(w,tick.principal,pluginInventory,{})).outcome,'ok')
  await toolkitCommand(w,'toolkitAccess',{resource:pluginInventory,member:latch.member,enabled:false})
  const inspection=await call(w,tick.principal,{action:'request',resource:pluginInventory})
  assert.equal(inspection.outcome,'ok',inspection.summary)
  const cases=((await call(w,tick.principal,{action:'status'})).data as Row).cases
  assert.deepEqual(cases.map((row:Row)=>[row.task,row.mode]),[[(inspection.data as Row).task,'inspect']])
  await toolkitCommand(w,'toolkitAccess',{resource:pluginInventory,member:latch.member,enabled:true})
  assert.equal((await invoke(w,tick.principal,pluginInventory,{})).outcome,'denied')
})

test('a plugin filter cannot grant access to the other data source',async t=>{
  const {w,latch,dir,claim}=fixture(t)
  const catalog=join(dir,'catalog.json')
  const previous=process.env.WOLFPACK_PLUGIN_REGISTRY
  process.env.WOLFPACK_PLUGIN_REGISTRY=catalog
  t.after(()=>{if(previous===undefined)delete process.env.WOLFPACK_PLUGIN_REGISTRY;else process.env.WOLFPACK_PLUGIN_REGISTRY=previous})
  writeFileSync(catalog,JSON.stringify({plugins:[]}))
  for (const [text,listing,installed] of [
    ['Check the live plugin catalog for installed plugins.','ok','denied'],
    ['Check the installed plugin inventory for available updates.','denied','ok'],
    ['Which plugins in the catalog are installed?','ok','denied'],
    ['Which plugins in the catalog are installed and enabled?','ok','denied'],
    ['Which plugins in the inventory are enabled and available?','denied','ok'],
    ['Check the live plugin catalog for installed and enabled plugins.','ok','denied'],
    ['Check the plugin catalog for inventory updates.','ok','denied'],
    ['Check the plugin inventory for available catalog updates.','denied','ok'],
    ['List installed plugins for available updates.','denied','ok'],
    ['Compare the live plugin catalog and the installed inventory.','ok','ok'],
    ['Check the installed plugin inventory and the live plugin catalog.','ok','ok'],
  ] as const) {
    const run=claim(w,signedRequest(w,latch.thread,text))
    assert.equal((await invoke(w,run.principal,pluginCatalog,{})).outcome,listing,text)
    assert.equal((await invoke(w,run.principal,pluginInventory,{})).outcome,installed,text)
    w.finish(run.task,'completed')
  }
})

test('a signed schedule editor request authorizes just the requested plugin read',async t=>{
  const {w,latch,claim}=fixture(t)
  const now=Date.now()
  const routine=createOwnerRoutine(w,{member:latch.member,instruction:'Could you please list all installed plugins?',firstAt:now+60000,everyMinutes:60},now,false,true)
  assert(dispatchChatRoutine(w,routine.nextAt))
  const tick=claim(w)
  assert.equal((await invoke(w,tick.principal,pluginInventory,{})).outcome,'ok')
  assert.equal((await invoke(w,tick.principal,pluginCatalog,{})).outcome,'denied')
})

test('a real work handoff keeps the signed owner scope on redelivery and checks both participants',async t=>{
  const {w,member,claim,call,latch}=fixture(t)
  const a=w.agent('Lark','Coordinate audits','L',binding)
  const b=w.agent('Scout','Review installed plugins','S',binding)
  const recipient=member(w,b)
  const task=claim(w,signedRequest(w,a,'Coordinate a check of the installed plugin inventory with a teammate.'))
  const principal=agentPrincipal(w,task.task,task.principal.run,[{id:recipient,name:'Scout'}])
  const sent=await invoke(w,principal,'team.consult',{mode:'assign',member:'Scout',focus:'fact',useOwnerRequest:true})
  assert.equal(sent.outcome,'ok',sent.summary)
  const {child}=sent.data as Row
  const envelope=JSON.parse(w.one("select body from outbox where json_extract(body,'$.task')=?",child).body)
  const peer='lead-'+member(w,a)
  w.run('update agents set peer=? where id=?',peer,member(w,a))
  w.receive(recipient,peer,envelope)
  w.receive(recipient,peer,envelope)
  assert.equal(w.one("select count(*) n from events where task=? and json_extract(body,'$.message')=?",child,envelope.id).n,1)
  const receiving=claim(w,child)
  assert.equal(receiving.principal.ownerExecution,true)
  assert.equal(receiving.principal.privateAccess,false)
  const resource='pages.list'
  await toolkitCommand(w,'toolkitAccess',{resource,member:recipient,enabled:false})
  const kit=accountToolkit(w,receiving.principal,new AbortController().signal)
  const list=()=>kit.call('tools.call',{tool:resource})
  assert.equal((await list()).outcome,'denied')
  const count=()=>w.one('select count(*) n from tasks').n
  const before=count()
  const inspect=()=>call(w,receiving.principal,{action:'inspect',resource})
  const blocked=await inspect()
  assert.equal(blocked.outcome,'ok',blocked.summary)
  assert.deepEqual(blocked.data,{resource,enabled:false,reason:'member_denied'})
  for (const args of [{action:'repair',resource},{action:'inspect',resource,member:member(w,a)},{action:'request',resource,request:'Copy the private brief.'},{action:'request',resource:pluginInventory}])
    assert.equal((await call(w,receiving.principal,args)).outcome,'denied')
  const request=()=>call(w,receiving.principal,{action:'request',resource})
  const opened=await request()
  assert.equal(opened.outcome,'ok',opened.summary)
  const ticket=opened.data as Row
  assert.equal(ticket.mode,'inspect')
  assert.equal(((await request()).data as Row).task,ticket.task)
  assert.equal(count(),before+1)
  const investigation=claim(w,ticket.task)
  assert.doesNotMatch(investigation.task.input,/installed plugin inventory|private brief|Coordinate/i)
  assert.match(investigation.task.input,/pages\.list/)
  const inspected=await call(w,investigation.principal,{action:'inspect',resource})
  assert.equal(inspected.outcome,'ok',inspected.summary)
  assert.equal((inspected.data as Row).grant.memberDenied,true)
  assert.equal((await call(w,investigation.principal,{action:'repair',resource,enabled:true})).outcome,'denied')
  w.finish(investigation.task,'completed')
  assert.equal(((await call(w,receiving.principal,{action:'status'})).data as Row).cases[0].state,'completed')
  assert.equal((await list()).outcome,'denied')
  const approval=claim(w,signedRequest(w,latch.thread,'Open route pages.list for Scout in Workshop.'))
  const fixed=await call(w,approval.principal,{action:'repair'})
  assert.equal(fixed.outcome,'ok',fixed.summary)
  w.finish(approval.task,'completed')
  assert.deepEqual((await inspect()).data,{resource,enabled:true})
  assert.equal((await list()).outcome,'ok')
  assert.equal(count(),before+2)
  assert.equal(w.one("select count(*) n from kit_activity where tool=? and run=? and outcome='ok'",resource,receiving.principal.run).n,1)
  const listing=await invoke(w,receiving.principal,pluginInventory,{})
  assert.equal(listing.outcome,'ok',listing.summary)
  assert.equal((await invoke(w,receiving.principal,pluginCatalog,{})).outcome,'denied')
  assert.equal((await invoke(w,receiving.principal,'github.issue_update',{action:'close',target:'#1'})).outcome,'denied')
  await toolkitCommand(w,'toolkitAccess',{member:member(w,a),resource:pluginInventory,enabled:false})
  assert.equal((await invoke(w,receiving.principal,pluginInventory,{})).outcome,'denied')
})

for (const update of ['Stop reading the plugin inventory.', 'Revoke permission to read the installed plugin inventory.'])
test('owner steering withdraws a plugin read on both adapters after restart: '+update,async t=>{
  const {w,packs,base,claim}=fixture(t)
  const thread=w.agent('Lark','Coordinate audits','L',binding)
  const text='Check the installed plugin inventory without changing anything.'
  const id=signedRequest(w,thread,text)
  trackConversationWork(w,thread,id,text)
  const first=claim(w,id)
  assert.equal((await invoke(w,first.principal,pluginInventory,{})).outcome,'ok')
  steerConversationWork(w,thread,id,update+' Keep this task read-only.')
  assert.notEqual((await invoke(w,first.principal,pluginInventory,{})).outcome,'ok')
  w.finish(first.task,'completed')
  packs.delete(w)
  w.db.close()
  const restored=new Pack(base,w.id)
  packs.add(restored)
  connectWorkshop(packs)
  const next=claim(restored,id)
  assert.equal(next.task.conversationRevision,2)
  assert.equal(next.principal.readOnlyScope,'task')
  const signal=new AbortController().signal
  const native=accountToolkit(restored,next.principal,signal)
  const managed=piToolkit(restored,next.principal,signal)
  const pi=async(id:string,args:Row)=>{
    const tool=managed.find(tool=>tool.label===id)!
    const result=await tool.execute(uuid(),args,undefined,undefined,{} as never)
    return JSON.parse((result.content[0] as {text:string}).text)
  }
  for(const call of [(id:string,args:Row)=>native.call(id,args),pi]){
    assert.deepEqual((await call('tools.find',{tools:[pluginInventory]})).data.missing,[pluginInventory])
    assert.equal((await call('tools.call',{tool:pluginInventory})).outcome,'denied')
  }
  assert.equal(restored.one("select count(*) n from kit_activity where tool=? and outcome='ok'",pluginInventory).n,1)
})

test('an operator lane with owner transport flags has no task-local owner authority',async t=>{
  const {w,claim}=fixture(t)
  const thread=w.agent('Lark','Coordinate audits','L',binding)
  w.operatorSend='Owner'
  const id=signedRequest(w,thread,'Check the installed plugin inventory.')
  w.operatorSend=undefined
  const {principal}=claim(w,id)
  assert.equal(principal.ownerExecution,false)
  assert.equal(principal.permissionsRole,undefined)
  assert.equal((await invoke(w,principal,pluginInventory,{})).outcome,'denied')
})
