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
  return {dir,base,server,pack,outside,alpha,worker,other,member,center,chief,w,latch,claim,call,request}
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
