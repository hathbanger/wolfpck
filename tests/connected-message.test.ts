import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { xMessageRecipient } from '../runtime/x-dm-intent.ts'
import { Pack } from '../runtime/store.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { telegramOwnerMessage } from '../runtime/telegram-owner.ts'
import { agentPrincipal, bindDiagnostics, invoke, connectedDeliveryRequests, connectedDeliveryAuthorized } from '../runtime/toolkit/host.ts'
import { connectedMessageIntent, connectedMessageRecipients, connectedScheduleIntent } from '../runtime/connected-message.ts'
import { connectedMessageSender, connectedMessageResolver, connectedReply, type OutboundConnection } from '../server/connected-message.ts'

test('outbound intent binds the named recipient and preserves exact owner wording',()=>{
  const send = 'will you message Morgan a funny joke through Router'
  assert.deepEqual(connectedMessageIntent(send),{recipient:'Morgan',literal:undefined,channel:undefined,via:'Router',canCompose:true})
  assert.equal(connectedMessageIntent('Router, message @guest on Telegram: “Exact <wording>.”','Router')?.literal,'Exact <wording>.')
  assert.equal(connectedMessageIntent('Message Morgan about the schedule on Slack')?.recipient,'Morgan')
  assert.deepEqual(connectedMessageIntent('Please ask Router to message Morgan a funny joke'),connectedMessageIntent(send))
  assert.equal(connectedMessageIntent('Have Router message Morgan through Someone Else'),undefined)
  assert.equal(connectedMessageIntent('Message Morgan on Slack')?.canCompose,false)
  assert.equal(connectedMessageIntent('Send a joke to Morgan')?.recipient,'Morgan')
  assert.equal(connectedMessageIntent('Send my report to Morgan on Telegram about traffic')?.recipient,'Morgan')
  assert.equal(connectedMessageIntent('Send my report to Morgan on Telegram about traffic')?.channel,'telegram')
  assert.equal(connectedScheduleIntent('Send my report to Morgan on Telegram every day')?.everyMinutes,1440)
  assert.equal(connectedMessageIntent('Message Morgan: Say hello.')?.literal,'Say hello.')
  for (const text of [
    'Draft a message to Morgan on Telegram.',
    'Do not message Morgan on Slack.',
    'Message Morgan through Router after I approve.',
    '“Message Morgan on Telegram: hello” was the example.',
    'Could you look up Morgan in the directory?',
    'Message Morgan on Telegram but let me review it first.',
  ]) assert.equal(connectedMessageIntent(text),undefined,text)
})

test('words that describe exact text after the colon are not part of the recipient',()=>{
  const link='https://pages.example.test/p/abc'
  assert.deepEqual(connectedMessageIntent('Send me the CLI report you published earlier on Slack: '+link),
    {recipient:'me',literal:link,canCompose:false,via:undefined,channel:'slack'})
  assert.equal(connectedMessageIntent('Send Morgan and Ana the link on Telegram: '+link)?.recipient,'Morgan and Ana')
  assert.equal(connectedMessageIntent('Send me on Slack: '+link)?.recipient,'me')
  assert.equal(connectedMessageIntent('Send my report to Morgan on Telegram: '+link)?.recipient,'Morgan')
  assert.equal(connectedMessageIntent('Send me the report you published earlier on Slack'),undefined,'without exact text the request stays with the agent')
})

const exactSelfDM = 'Will you send me that link in a dm on slack?'

test('contextual self-DMs bind me and one explicit provider without composing or redirecting',()=>{
  assert.deepEqual(connectedMessageIntent(exactSelfDM),{
    recipient:'me',literal:undefined,canCompose:false,via:undefined,channel:'slack',contextualLink:true,
  })
  assert.equal(connectedMessageIntent('Please DM me the page on Telegram.')?.channel,'telegram')
  assert.equal(connectedMessageIntent('Message me that report in a Slack DM.')?.recipient,'me')
  for (const text of [
    '“Will you send me that link in a dm on slack?”',
    'Do not send me that link in a DM on Slack.',
    'Send me that link in a DM on Slack if approved.',
    'Send me that link in a DM on Slack and Telegram.',
    'Send me that link in a DM on Slack and Morgan.',
    'Send me that link in a public Slack channel.',
    'Have Nova send me that link in a DM on Slack.',
  ]) assert.equal(connectedMessageIntent(text),undefined,text)
})

test('the contextual self-DM sends one exact stored link and receives one pinned provider receipt',async t=>{
  const {Engine} = await import('../runtime/engine.ts')
  const {publishPage,revokePage} = await import('../runtime/pages.ts')
  const {reviewPerson,reviewedOwnerProfile} = await import('../runtime/people.ts')
  const base=mkdtempSync(join(tmpdir(),'wp-contextual-self-link-')), pack=new Pack(join(base,'packs'),uuid(),'Acme')
  const home=pack.agent('HathBot','Alpha','H',{provider:'ollama',model:'fixture'})
  const member=pack.one('select owner from threads where id=?',home).owner
  const before=process.env.WOLFPACK_PAGE_BASE
  process.env.WOLFPACK_PAGE_BASE='https://reports.example.test'
  t.after(()=>{
    if (before===undefined) delete process.env.WOLFPACK_PAGE_BASE
    else process.env.WOLFPACK_PAGE_BASE=before
    pack.db.close();rmSync(base,{recursive:true,force:true})
  })
  pack.message(home,'Fixture report',true)
  const report=pack.claim()!
  const page=publishPage(pack,member,report.id,{title:'Fixture report',summary:'One fictional result.',sections:[{heading:'Result',body:'Fictional.'}]})
  pack.event(home,report.id,member,'text',{text:`Report: [read it](${page.url})`})
  pack.finish(report,'completed')
  const request = (channel:string, quote?:string) => {
    pack.message(home,exactSelfDM.replace('slack',channel),true,undefined,false,undefined,quote,undefined,{connectedOwner:true,requestKey:uuid()})
    return pack.claim()!
  }
  const task=request('slack')
  assert.equal(connectedDeliveryRequests(pack,task.id,home,false,false,false)[0]?.literal,page.url)
  const choices=[{id:pack.id,name:'Acme'}]
  const contact=reviewPerson(base,{action:'save',fields:{name:'Fixture Owner',aliases:['Hath'],
    memberships:[{pack:pack.id,context:'',email:'',telegram:'',github:''}]}},choices)
  assert.equal(reviewedOwnerProfile(base,pack.id),undefined,'Aliases alone are not owner identity.')
  assert.throws(()=>reviewPerson(base,{action:'setOwner',id:contact.id,version:2},choices),/person changed/)
  reviewPerson(base,{action:'setOwner',id:contact.id,version:1},choices)
  assert.deepEqual(reviewedOwnerProfile(base,pack.id),{name:'Fixture Owner',aliases:['Hath']})
  assert.equal(reviewedOwnerProfile(base,uuid()),undefined)
  const cardID=pack.askOwner(task,'Did you mean your own DM?')
  pack.run("update tasks set state='waiting_for_input' where id=?",task.id)
  pack.answerAssignmentQuestion({...pack.one('select * from cards where id=?',cardID),thread:home},'@hath')
  const resumed=pack.claim()!
  assert.equal(resumed.id,task.id)
  const conversation:string[]=[]
  const route:OutboundConnection={channel:'slack',identity:'test-hathbot',scope:{pack:pack.id,member},
    async resolve(recipient){return recipient==='me'?[{id:'owner-fixture-dm'}]:[]},
    async send(id,text){conversation.push(id+':'+text);return 'fixture-ts-1'},
  }
  const trap=(channel:OutboundConnection['channel'],id:string):OutboundConnection=>({
    channel,identity:id,scope:{pack:channel==='slack'?uuid():pack.id,member},
    async resolve(){return [{id}]},async send(){assert.fail('wrong conversation')},
  })
  const routes=()=>[route,trap('telegram','other-provider'),trap('slack','foreign-pack')]
  const resolve=connectedMessageResolver(routes), send=connectedMessageSender(join(base,'receipts.sqlite'),routes,async args=>connectedDeliveryAuthorized(pack,args))
  let delivery:unknown
  bindDiagnostics(async(operation,args,signal)=>{
    if (operation==='connectedMessageResolve') return resolve(args,signal!)
    delivery=args
    return send(args,signal!)
  })
  const engine=new Engine(new Set([pack]),async()=>{throw Error('An existing exact link must not require a model call')})
  await engine.run(pack,resumed,new AbortController())
  assert.deepEqual(conversation,['owner-fixture-dm:'+page.url])
  assert.equal(pack.one('select state from tasks where id=?',task.id).state,'completed')
  assert.match(pack.one("select json_extract(body,'$.text') text from events where task=? and author=? and kind='text' order by rowid desc limit 1",task.id,member).text,/^Sent to you on /)
  assert.equal(pack.one('select native from segments where task=?',task.id).native,null)
  assert.equal(pack.one('select count(*) n from pages').n,1)
  const repeat=await send(delivery,new AbortController().signal)
  assert.equal(repeat.state,'sent')
  assert.equal(repeat.reference,'fixture-ts-1')
  assert.equal(conversation.length,1)
  const sentRequest=connectedDeliveryRequests(pack,resumed.id,home,false,false,false)[0]
  assert.equal(sentRequest.recipient,'me')
  assert.equal(sentRequest.literal,page.url)
  assert.equal(sentRequest.channel,'slack')
  const reportEvent=pack.one("select id from events where task=? and author=? and kind='text'",report.id,member).id
  const rejected=request('slack',reportEvent)
  const secondID=pack.askOwner(rejected,'Did you mean your own DM?')
  pack.run("update tasks set state='waiting_for_input' where id=?",rejected.id)
  pack.answerAssignmentQuestion({...pack.one('select * from cards where id=?',secondID),thread:home},'@someone-else')
  const rejectedResume=pack.claim()!
  assert.equal(rejectedResume.id,rejected.id)
  assert.equal(connectedDeliveryRequests(pack,rejected.id,home,false,false,false)[0]?.literal,undefined)
  assert.equal(revokePage(pack,page.token),true)
  assert.equal(connectedDeliveryRequests(pack,resumed.id,home,false,false,false)[0]?.literal,undefined)
  assert.equal(conversation.length,1)
})

test('an explicit X DM stays on X at Telegram owner ingress', t=>{
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-connected-x-'))
  const pack = new Pack(dir,uuid(),'Widgets')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = pack.agent('Nova','Team lead','Q',{provider:'ollama',model:'fixture'})
  const member = pack.one('select owner from threads where id=?',thread).owner
  const scope = { source:'telegram:55:42', member, repository:'acme/widgets' }
  const text = 'yo will you send a dm to tim on X. make it a joke about a production outage'
  assert.deepEqual(xMessageRecipient(text),{recipient:'tim',topic:'send a dm to tim on X'})
  assert.equal(connectedMessageIntent(text),undefined)
  assert.equal(connectedMessageIntent('Send a joke to Tim through Vox on X'),undefined)
  assert.equal(xMessageRecipient('Send Tim a DM on X please')?.recipient,'Tim')
  assert.equal(xMessageRecipient('DM @0xSector on X Chat')?.recipient,'@0xSector')
  assert.equal(xMessageRecipient('Find the last message from Tim on X'),undefined)
  assert.equal(xMessageRecipient('“Send a DM to Tim on X.” is an example.'),undefined)
  const origin = telegramOwnerMessage(pack,scope,uuid(),text)
  const task = pack.one('select t.* from tasks t join events e on e.task=t.id where e.id=?',origin)
  assert.equal(agentPrincipal(pack,task,uuid()).connectedSend,false)
  assert.equal(connectedMessageIntent('Send a joke to Tim on Telegram')?.channel,'telegram')
})

test('connector sends only through a matching Pack and keeps confirmed and uncertain sends deduplicated',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-connected-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const pack = uuid(), member = uuid(), other = uuid(), path = join(dir,'server.sqlite')
  const seen: string[] = []
  const route: OutboundConnection = {
    scope:{pack,member},channel:'telegram',identity:'test-bot',
    async resolve(recipient) {return recipient==='Guest' ? [{id:'42'}] : []},
    async send(id,text) {
      seen.push(id+':'+text)
      if (text==='uncertain') throw Error('Transport lost its response.')
      return text==='rejected' ? null : '123'
    },
  }
  const connection = connectedMessageSender(path,()=>[route])
  const send = (opts:object={})=>({origin:uuid(),scopes:[{pack,member}],recipient:'Guest',text:'Hi',...opts})
  const signal = new AbortController().signal
  assert.equal((await connection(send({scopes:[{pack:other}]}),signal)).state,'unavailable')
  assert.equal((await connection(send({scopes:[{pack,member:uuid()}]}),signal)).state,'unavailable')
  assert.equal((await connection(send({recipient:'Unknown'}),signal)).state,'unavailable')
  assert.equal(seen.length,0)
  const request = send()
  const results = await Promise.all([connection(request,signal),connection(request,signal)])
  assert.equal(results[0].state,'sent')
  assert.equal(results[0].reference,'123')
  const restarted = connectedMessageSender(path,()=>[route])
  assert.deepEqual(await restarted(request,signal),results[0])
  assert.equal((await restarted({...request,text:'changed'},signal)).reference,'123')
  assert.equal(connectedReply(path,'telegram','test-bot',pack,'42','123'),'Hi')
  assert.equal(connectedReply(path,'telegram','test-bot',other,'42','123'),undefined)
  assert.equal(connectedReply(path,'telegram','test-bot',pack,'47','123'),undefined)
  assert.equal(seen.length,1)
  const lost = send({text:'uncertain'})
  assert.equal((await connection(lost,signal)).state,'unconfirmed')
  assert.equal((await restarted(lost,signal)).state,'unconfirmed')
  assert.equal((await connection(send({text:'rejected'}),signal)).state,'rejected')
  assert.equal(seen.length,3)
  const ambiguous = connectedMessageSender(path,()=>[route,{...route,scope:{pack:other}}])
  assert.match((await ambiguous(send({scopes:[{pack},{pack:other}]}),signal)).reason!,/Several/)
  assert.equal(seen.length,3)
})


test('owner-approved recurring reports use named cross-Pack connections, one receipt per recipient and occurrence',async t=>{
  const {createOwnerRoutine} = await import('../runtime/owner-routines.ts')
  const {dispatchChatRoutine,stopChatRoutine} = await import('../runtime/chat-routines.ts')
  const {setupCommandCenter} = await import('../runtime/command-center.ts')
  const base = mkdtempSync(join(tmpdir(),'wp-outbound-routines-'))
  const source = new Pack(base,uuid(),'Reporting'), destination = new Pack(base,uuid(),'Widgets')
  const packs = new Set([source,destination]);setupCommandCenter(base,packs)
  t.after(()=>{bindDiagnostics(async()=>[]);for(const pack of packs) pack.db.close();rmSync(base,{recursive:true,force:true})})
  const model = {provider:'ollama' as const,model:'fixture'}
  const thread=source.agent('Bastion','Reporter','B',model), nova=destination.agent('Nova','Alpha','Q',model)
  const member=source.one('select owner from threads where id=?',thread).owner
  const sender=destination.one('select owner from threads where id=?',nova).owner
  const deliveries:{user:string,text:string}[]=[]
  const users:Record<string,string>={me:'42','@sector0x':'43'}
  const route:OutboundConnection={channel:'telegram',identity:'test-nova',scope:{pack:destination.id,member:sender},
    async resolve(recipient) {return users[recipient] ? [{id:users[recipient]}] : []},
    async send(user,text) {deliveries.push({user,text});return String(deliveries.length)},
  }
  const resolve=connectedMessageResolver(()=>[route]), send=connectedMessageSender(join(base,'receipts.sqlite'),()=>[route],async request=>connectedDeliveryAuthorized(source,request))
  bindDiagnostics(async(operation,args,signal)=> operation==='connectedMessageResolve' ? resolve(args,signal!) : send(args,signal!))
  const instruction='Have Nova send the report to me and @sector0x about daily traffic on Telegram\n\nRead the aggregate sources; publish the page and include its URL.'
  const now=Date.now(), first=now+5*60_000
  const routine=createOwnerRoutine(source,{member,instruction,everyMinutes:5,firstAt:first},now)
  function principal(task:any) {
    const run=uuid();source.run('insert into segments values(?,?,?,?,null,null,null,?)',run,task.thread,task.id,JSON.stringify(model),'{}')
    return agentPrincipal(source,task,run)
  }
  const tick=dispatchChatRoutine(source,first)!,task=source.claim()!,c=principal(task)
  assert.equal(task.id,tick);assert.equal(c.connectedSend,true)
  assert.deepEqual(connectedDeliveryRequests(source,tick,thread,false,false,true).map(x=>x.recipient),['me','@sector0x'])
  const deliver=async(recipient:string,text='Report https://example.test/day')=>invoke(source,c,'connections.send',{action:'send',recipient,text})
  assert.equal((await deliver('unapproved')).outcome,'denied')
  assert.equal(deliveries.length,0)
  assert.equal((await deliver('me')).outcome,'ok')
  assert.equal((await deliver('me','Different retry')).outcome,'ok')
  destination.run("insert into kit_denials values(?,'connections.send')",sender)
  assert.equal((await deliver('@sector0x')).outcome,'denied')
  destination.run("delete from kit_denials where member=? and resource='connections.send'",sender)
  assert.equal((await deliver('@sector0x')).outcome,'ok')
  assert.deepEqual(deliveries.map(d=>d.user),['42','43'])
  source.finish(task,'completed')
  const next=dispatchChatRoutine(source,first+5*60_000)!, later=source.claim()!,nextC=principal(later)
  assert.equal(next,later.id)
  users.me='99' // A changed identity cannot redirect an existing schedule.
  assert.equal((await invoke(source,nextC,'connections.send',{action:'send',recipient:'me',text:'Next report'})).outcome,'failed')
  users.me='42'
  assert.equal((await invoke(source,nextC,'connections.send',{action:'send',recipient:'me',text:'Next report'})).outcome,'ok')
  assert.equal(deliveries.length,3)
  stopChatRoutine(source,routine.id)
  assert.equal(connectedDeliveryRequests(source,next,thread,false,false,true).length,0)
  assert.equal((await invoke(source,nextC,'connections.send',{action:'send',recipient:'@sector0x',text:'Next report'})).outcome,'failed')
  assert.equal(deliveries.length,3)
})

test('chat-created contact schedules retain the owner cadence and reject agent-created delivery instructions',async t=>{
  const {dispatchChatRoutine} = await import('../runtime/chat-routines.ts')
  const base=mkdtempSync(join(tmpdir(),'wp-contact-schedule-')),pack=new Pack(base,uuid(),'Report')
  t.after(()=>{pack.db.close();rmSync(base,{recursive:true,force:true})})
  const binding={provider:'ollama' as const,model:'fixture'},thread=pack.agent('Bastion','Report','B',binding)
  const text='In 5 minutes, have Nova send the report to me about daily traffic on Telegram'
  const schedule=connectedScheduleIntent(text)!
  assert.equal(schedule.everyMinutes,5);assert.equal(schedule.occurrences,1)
  assert.deepEqual(connectedMessageRecipients(connectedMessageIntent('Have Nova send the report to me and @sector0x on Telegram')!),['me','@sector0x'])
  function ownerMessage(input:string,auth:boolean) {
    const accepted=acceptConversationMessage(pack,thread,uuid(),input,{connectedOwner:auth,fresh:!auth})
    assert.equal(accepted.worker,true)
    const task=pack.claim()!,run=uuid();pack.run('insert into segments values(?,?,?,?,null,null,null,?)',run,thread,task.id,JSON.stringify(binding),'{}')
    return {task,c:agentPrincipal(pack,task,run)}
  }
  const {task,c}=ownerMessage(text,true)
  assert.equal(c.connectedSend,false) // The creation turn cannot send early.
  assert.equal((await invoke(pack,c,'routine.chat',{action:'start',everyMinutes:1,occurrences:1,instruction:schedule.instruction})).outcome,'denied')
  const made=await invoke(pack,c,'routine.chat',{action:'start',everyMinutes:5,occurrences:1,instruction:'Send to somebody else'})
  assert.equal(made.outcome,'ok');const r=(made.data as any).routines[0];assert.equal(r.instruction,schedule.instruction)
  pack.finish(task,'completed')
  const tick=dispatchChatRoutine(pack,r.nextAt)!,actual=pack.claim()!;assert.equal(actual.id,tick)
  assert.equal(agentPrincipal(pack,actual,uuid()).connectedSend,true)
  pack.finish(actual,'completed')
  const unauthorized=ownerMessage('Check the metrics later',false)
  const forged=await invoke(pack,unauthorized.c,'routine.chat',{action:'start',everyMinutes:5,occurrences:1,instruction:schedule.instruction})
  assert.equal(forged.outcome,'ok')
  pack.finish(unauthorized.task,'completed')
  const fake=dispatchChatRoutine(pack,(forged.data as any).routines[0].nextAt)!,fakeTask=pack.claim()!
  assert.equal(fakeTask.id,fake);assert.equal(agentPrincipal(pack,fakeTask,uuid()).connectedSend,false)
})


test('a paired Slack owner can select a named connection, but revoking the pairing invalidates the original request',async t=>{
  const {slackConversation} = await import('../runtime/slack-dm.ts')
  const {DatabaseSync} = await import('node:sqlite')
  const base=mkdtempSync(join(tmpdir(),'wp-slack-contact-owner-')),pack=new Pack(join(base,'packs'),uuid(),'Acme')
  t.after(()=>{pack.db.close();rmSync(base,{recursive:true,force:true})})
  const home=pack.agent('HathBot','Alpha','H',{provider:'ollama',model:'fixture'}),thread=slackConversation(pack,'T123',home)
  const server=join(base,'server');mkdirSync(server)
  writeFileSync(join(server,'slack.json'),JSON.stringify({team:'T123',pack:pack.id,thread:home}),{mode:0o600})
  const db=new DatabaseSync(join(server,'server.sqlite'))
  t.after(()=>db.close())
  db.exec('create table slack_owners(team text primary key,user text); create table slack_dm_turns(team text,pack text,thread text,key text,channel text,user text,origin text)')
  db.prepare('insert into slack_owners values(?,?)').run('T123','U123')
  const key=uuid(),text='Have Nova send me a message on Telegram: The report is ready.'
  pack.message(thread,text,true,undefined,false,undefined,undefined,undefined,{connectedOwner:true,requestKey:key})
  const task=pack.claim()!,origin=pack.one("select id from events where task=? and author='owner'",task.id).id
  pack.run("update events set body=json_set(body,'$.slackOwnerDM',1) where id=?",origin)
  db.prepare('insert into slack_dm_turns values(?,?,?,?,?,?,?)').run('T123',pack.id,home,key,'D123','U123',origin)
  assert.equal(agentPrincipal(pack,task,uuid()).connectedSend,true)
  db.prepare('update slack_owners set user=? where team=?').run('U999','T123')
  assert.equal(agentPrincipal(pack,task,uuid()).connectedSend,false)
})


test('a paired Slack owner literal replays through the live tool even after a historical denial',async t=>{
  const {Engine} = await import('../runtime/engine.ts')
  const {setupCommandCenter} = await import('../runtime/command-center.ts')
  const {slackConversation} = await import('../runtime/slack-dm.ts')
  const {DatabaseSync} = await import('node:sqlite')
  const base=mkdtempSync(join(tmpdir(),'wp-slack-literal-replay-'))
  const source=new Pack(join(base,'packs'),uuid(),'Atlas'),destination=new Pack(join(base,'packs'),uuid(),'Widgets')
  const packs=new Set([source,destination]);setupCommandCenter(join(base,'packs'),packs)
  const model={provider:'ollama' as const,model:'fixture'}
  const home=source.agent('HathBot','Alpha','H',model),thread=slackConversation(source,'T123',home)
  const nova=destination.agent('Nova','Alpha','Q',model)
  const sender=destination.one('select owner from threads where id=?',nova).owner
  const server=join(base,'server');mkdirSync(server)
  writeFileSync(join(server,'slack.json'),JSON.stringify({team:'T123',pack:source.id,thread:home}),{mode:0o600})
  const db=new DatabaseSync(join(server,'server.sqlite'))
  t.after(()=>{db.close();bindDiagnostics(async()=>[]);for(const pack of packs)pack.db.close();rmSync(base,{recursive:true,force:true})})
  db.exec('create table slack_owners(team text primary key,user text); create table slack_dm_turns(team text,pack text,thread text,key text,channel text,user text,origin text)')
  db.prepare('insert into slack_owners values(?,?)').run('T123','U123')
  const text='Have Nova send me a message on Telegram: The report is ready.'
  function request() {
    const key=uuid()
    source.message(thread,text,true,undefined,false,undefined,undefined,undefined,{connectedOwner:true,requestKey:key})
    const task=source.claim()!,origin=source.one("select id from events where task=? and author='owner'",task.id).id
    source.run("update events set body=json_set(body,'$.slackOwnerDM',1) where id=?",origin)
    db.prepare('insert into slack_dm_turns values(?,?,?,?,?,?,?)').run('T123',source.id,home,key,'D123','U123',origin)
    return task
  }
  const earlier=request()
  source.event(thread,earlier.id,earlier.owner,'text',{text:'The connection is outside this Slack DM’s scope.'})
  source.finish(earlier,'completed')
  const current=request(), sent:string[]=[]
  const route:OutboundConnection={channel:'telegram',identity:'test-nova',scope:{pack:destination.id,member:sender},
    async resolve(recipient){return recipient==='me'?[{id:'42'}]:[]},
    async send(id,text){sent.push(id+':'+text);return '123'},
  }
  const resolve=connectedMessageResolver(()=>[route]),send=connectedMessageSender(join(base,'receipts.sqlite'),()=>[route],async request=>connectedDeliveryAuthorized(source,request))
  bindDiagnostics(async(operation,args,signal)=>operation==='connectedMessageResolve'?resolve(args,signal!):send(args,signal!))
  const engine=new Engine(packs,async()=>{throw Error('An exact literal must not require a model call')})
  await engine.run(source,current,new AbortController())
  assert.deepEqual(sent,['42:The report is ready.'])
  assert.equal(source.one('select state from tasks where id=?',current.id).state,'completed')
  const reply=source.one("select json_extract(body,'$.text') text from events where task=? and author=? and kind='text' order by rowid desc limit 1",current.id,current.owner).text
  assert.equal(reply,'Sent to you on Telegram.')
  assert.equal(source.one('select native from segments where task=?',current.id).native,null,'A host-only delivery is not a resumable model session.')
  assert.equal(source.one("select count(*) n from kit_activity where root=? and tool='connections.send' and outcome='ok'",current.root).n,1)
})

test('Chief dispatches an exact owner message to the owning Pack, which sends and records the receipt',async t=>{
  const {Engine} = await import('../runtime/engine.ts')
  const {setupCommandCenter,chiefChat,chiefMessage} = await import('../runtime/command-center.ts')
  const base=mkdtempSync(join(tmpdir(),'wp-chief-literal-'))
  const team=new Pack(base,uuid(),'Widgets'),packs=new Set([team])
  const model={provider:'ollama' as const,model:'fixture'}
  const thread=team.agent('Nova','Alpha','Q',model)
  const member=team.one('select owner from threads where id=?',thread).owner
  const center=setupCommandCenter(base,packs),chief=chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(model))
  t.after(()=>{bindDiagnostics(async()=>[]);for(const pack of packs)pack.db.close();rmSync(base,{recursive:true,force:true})})
  const sent:string[]=[]
  const route:OutboundConnection={channel:'telegram',identity:'test-nova',scope:{pack:team.id,member},
    async resolve(recipient){return recipient==='me'?[{id:'42'}]:[]},
    async send(id,text){sent.push(id+':'+text);return '123'},
  }
  const resolve=connectedMessageResolver(()=>[route]),send=connectedMessageSender(join(base,'receipts.sqlite'),()=>[route],async request=>connectedDeliveryAuthorized(team,request))
  bindDiagnostics(async(operation,args,signal)=>operation==='connectedMessageResolve'?resolve(args,signal!):send(args,signal!))
  const engine=new Engine(packs,async()=>{throw Error('An exact literal must not require a model call')})
  const lead=center.tx(()=>chiefMessage(center,chief.thread,uuid(),'Have Nova send me a message on Telegram: Exact synthetic update.',{ownerComposer:true}))
  await engine.run(center,center.claim()!,new AbortController())
  assert.equal(sent.length,0,'Chief must delegate before delivery')
  const assignment=center.one('select id,pack,member from chief_assignments where lead=?',lead)
  assert.equal(assignment.pack,team.id);assert.equal(assignment.member,member)
  const worker=team.claim()!
  assert.equal(worker.root,assignment.id)
  await engine.run(team,worker,new AbortController())
  assert.deepEqual(sent,['42:Exact synthetic update.'])
  assert.equal(team.one('select state from tasks where id=?',worker.id).state,'completed')
  assert.equal(team.one("select count(*) n from kit_activity where root=? and tool='connections.send' and outcome='ok'",worker.root).n,1)
  const reply=team.one("select json_extract(body,'$.text') text from events where task=? and author=? and kind='text' order by rowid desc limit 1",worker.id,member).text
  assert.equal(reply,'Sent to you on Telegram.')
})

test('verified account aliases share one occurrence receipt and the same report body, with final authorization',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wp-connected-aliases-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const pack=uuid(),member=uuid(),group=uuid(),sent:string[]=[]
  let authorized=true
  const route:OutboundConnection={channel:'telegram',identity:'test',scope:{pack,member},
    async resolve(recipient) {return recipient==='me' || recipient==='Andrew' ? [{id:'42'}] : [{id:'43'}]},
    async send(id,text) {sent.push(id+':'+text);return String(sent.length)},
  }
  const send=connectedMessageSender(join(dir,'server.sqlite'),()=>[route],async()=>authorized)
  const signal=new AbortController().signal
  const request=(recipient:string,text='Report')=>({origin:uuid(),scopes:[{pack,member}],recipient,text,channel:'telegram',deliveryGroup:group})
  const first=await send(request('me'),signal),alias=await send(request('Andrew'),signal)
  assert.equal(first.state,'sent');assert.equal(alias.receipt,first.receipt);assert.deepEqual(sent,['42:Report'])
  assert.equal((await send(request('Tim','Changed'),signal)).state,'rejected')
  authorized=false
  assert.equal((await send(request('Tim'),signal)).state,'rejected');assert.equal(sent.length,1)
  authorized=true
  assert.equal((await send(request('Tim'),signal)).state,'sent');assert.deepEqual(sent,['42:Report','43:Report'])
})
