import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { createServer } from 'node:http'
import { type AddressInfo } from 'node:net'
import { claimPersonInvite, createPersonInvite, reviewPerson } from '../runtime/people.ts'
import { channelPageIntent } from '../runtime/slack-channel-page.ts'
import { router } from '../server/http.ts'
import { pageRoutes, pageStore } from '../server/pages/routes.ts'
import { viewerAuth } from '../server/viewer-auth/routes.ts'
import { viewerAuthStore } from '../server/viewer-auth/store.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { createCouncil } from '../runtime/council.ts'
import { conveneCouncil, deliverCouncilRequests } from '../runtime/council-convene.ts'
import { Engine } from '../runtime/engine.ts'
import { slackChannelInput } from '../runtime/slack-attachments.ts'
import { acknowledgeSlackChannelReport, slackChannelMessage, slackChannelReplies, slackChannelReports, slackChannelScope, slackChannelTask, slackPairedOwner } from '../runtime/slack-channel.ts'
import { linkedOwnerContext, slackConversation } from '../runtime/slack-dm.ts'
import { Pack } from '../runtime/store.ts'
import { sessionAllows, type Principal } from '../runtime/toolkit/contracts.ts'
import { invoke } from '../runtime/toolkit/host.ts'
import { setPackPageAccess } from '../runtime/pages.ts'
import { slackBridge, slackChannelMention, slackInbox } from '../server/slack.ts'
import { extractText } from 'unpdf'

const channel = {id:'C123',app:'A123',bot:'U123',repository:'example/project',councils:[],access:'operator' as const}
const makeEvent = (event: object = {}, payload: object = {}) => ({type:'events_api',envelope_id:'envelope-1',payload:{
  team_id:'T123',api_app_id:channel.app,event_id:'Ev123',...payload,event:{
    type:'app_mention',channel:channel.id,user:'U234',ts:'123.456',thread_ts:'120.456',
    text:'<@U123> review <https://github.com/example/project/pull/42|PR #42>',...event,
  },
}})

test('only explicit human mentions in the bound Slack app, workspace and channel are admitted', () => {
  const expected = {channel:channel.id,user:'U234',ts:'123.456',root:'120.456',text:'review https://github.com/example/project/pull/42'}
  assert.deepEqual(slackChannelMention(makeEvent(),'T123',channel),expected)
  for (const payload of [{team_id:'T999'},{api_app_id:'A999'},{is_ext_shared_channel:true}])
    assert.equal(slackChannelMention(makeEvent({},payload),'T123',channel),undefined)
  for (const event of [{channel:'C999'},{text:'ordinary chat'},{type:'message'},{bot_id:'B123'},
    {user:channel.bot},{team:'T999'},{thread_ts:'invalid'}])
    assert.equal(slackChannelMention(makeEvent(event),'T123',channel),undefined)
  assert.equal(runtimeCommands.has('slackChannelMessage'),false)
  assert.equal(runtimeCommands.has('slackChannelReplies'),false)
})

test('a tagged channel request dispatches eyes before work and recovers a lost reaction response', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-channel-'))
  const config = {team:'T123',pack:randomUUID(),thread:randomUUID(),pairingHash:'0'.repeat(64),pairingExpires:1,channel}
  for (const [file,body] of [['slack.json',JSON.stringify(config)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(dir,file),body,{mode:0o600})
  const socket = new EventTarget()
  let listening = false
  const acks: string[] = []
  t.mock.method(globalThis,'WebSocket',function () {
    listening = true
    return Object.assign(socket,{send:(value:string)=>acks.push(value),close() { socket.dispatchEvent(new Event('close')) }})
  })
  const posts: Record<string,unknown>[] = []
  const reactions: Record<string,unknown>[] = []
  const firstReaction = Promise.withResolvers<Response>()
  t.mock.method(globalThis,'fetch',async (url:string, init?:RequestInit)=>{
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:config.team,user_id:channel.bot})
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    if (url.endsWith('reactions.add')) {
      reactions.push(JSON.parse(String(init?.body)))
      return reactions.length===1 ? firstReaction.promise : Response.json({ok:false,error:'already_reacted'})
    }
    assert.ok(url.endsWith('chat.postMessage'))
    posts.push(JSON.parse(String(init?.body)))
    return Response.json({ok:true,channel:channel.id,ts:'130.456'})
  })
  const origin = randomUUID(), id = randomUUID()
  const requests: Record<string,unknown>[] = []
  const bridge = slackBridge(dir,async (action,args)=>{
    if (action==='slackChannelMessage') {
      assert.equal(reactions.length,1,'eyes dispatch precedes runtime admission')
      requests.push(args)
      return origin
    }
    if (action==='slackChannelReports') return []
    assert.equal(action,'slackChannelReplies')
    assert.deepEqual(args.origins,[origin])
    return [{id,origin,text:'Reviewed the fixture head.'}]
  },()=>true)
  t.after(()=>{ bridge.close(); rmSync(dir,{recursive:true,force:true}) })
  for (let count=0;!listening && count<40;count++) await delay(50)
  assert.ok(listening)
  for (const event of [makeEvent({type:'message'}),makeEvent({text:'HathBot, please review this'})])
    socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(event)}))
  assert.equal(reactions.length,0)
  assert.equal(requests.length,0)
  for (let replay=0;replay<2;replay++) socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(makeEvent())}))
  assert.deepEqual(reactions,[{channel:channel.id,timestamp:'123.456',name:'eyes'}])
  assert.equal(requests.length,1,'work starts without waiting for the reaction response')
  for (let count=0;!posts.length && count<70;count++) await delay(50)
  assert.equal(acks.length,4)
  assert.equal(requests.length,1)
  assert.deepEqual({user:requests[0].user,root:requests[0].root,channel:requests[0].channel,app:requests[0].app},
    {user:'U234',root:'120.456',channel:channel.id,app:channel.app})
  assert.equal(posts.length,1)
  assert.equal(posts[0].channel,channel.id)
  assert.equal(posts[0].thread_ts,'120.456')
  const db = new DatabaseSync(join(dir,'server.sqlite'),{readOnly:true})
  try {
    assert.equal(db.prepare('select ts from slack_channel_delivery where event=?').get(id)?.ts,'130.456')
    const pending = () => db.prepare('select reaction_pending from slack_dm_turns where channel=?').get(channel.id)?.reaction_pending
    assert.equal(pending(),1)
    firstReaction.reject(Error('Fixture lost the Slack response after delivery'))
    for (let count=0;pending() && count<120;count++) await delay(50)
    assert.equal(pending(),0)
    assert.equal(reactions.length,2)
    assert.deepEqual(reactions[0],reactions[1])
    assert.equal(requests.length,1)
  }
  finally { db.close() }
})

test('a rejected owner DM cannot starve a completed tagged Slack channel reply', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-isolate-ingress-'))
  const config = {team:'T123',pack:randomUUID(),thread:randomUUID(),pairingHash:'0'.repeat(64),pairingExpires:1,channel}
  for (const [file,body] of [['slack.json',JSON.stringify(config)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(dir,file),body,{mode:0o600})
  const db = new DatabaseSync(join(dir,'server.sqlite'))
  db.exec("create table slack_owners(team text primary key,user text not null); insert into slack_owners values('T123','U234')")
  db.close()
  const socket = new EventTarget()
  let listening=false, rejected=0, admitted=0, protectedReply=false, resultAllowed=true, guardCalls=0
  const origin=randomUUID(),id=randomUUID(),protectedId=randomUUID()
  const posts:Record<string,unknown>[]=[]
  t.mock.method(globalThis,'WebSocket',function () { listening=true; return Object.assign(socket,{send(){},close(){}}) })
  t.mock.method(globalThis,'fetch',async (url:string,init?:RequestInit)=>{
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:config.team,user_id:channel.bot})
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    if (url.endsWith('reactions.add')) return Response.json({ok:true})
    assert.ok(url.endsWith('chat.postMessage'))
    posts.push(JSON.parse(String(init?.body)))
    if (posts.length===2) { resultAllowed=false; return Response.json({ok:false,error:'invalid_blocks'}) }
    return Response.json({ok:true,channel:channel.id,ts:'130.456'})
  })
  const bridge=slackBridge(dir,async(action)=>{
    if (action==='slackDMMessage') { rejected++; throw Error('Fixture malformed DM') }
    if (action==='slackChannelMessage') { admitted++; return origin }
    if (action==='slackChannelReports') return []
    if (action==='slackChannelResultAccess') {guardCalls++;return resultAllowed}
    assert.equal(action,'slackChannelReplies')
    return [{id,origin,text:'Channel result delivered.'},...(protectedReply ? [{id:protectedId,origin,text:'**Scoped result.**',ownerResult:true}] : [])]
  },()=>true)
  t.after(()=>{bridge.close();rmSync(dir,{recursive:true,force:true})})
  for(let i=0;!listening&&i<40;i++) await delay(50)
  socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(makeEvent({type:'message',channel_type:'im',channel:'D123',text:'Malformed owner DM',ts:'119.456',thread_ts:undefined}))}))
  for(let i=0;!rejected&&i<40;i++) await delay(50)
  assert.ok(rejected)
  socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(makeEvent({}, {event_id:'Ev124'}))}))
  for(let i=0;!posts.length&&i<100;i++) await delay(50)
  assert.equal(admitted,1)
  assert.equal(posts.length,1)
  assert.equal(posts[0].text,'Channel result delivered.')
  assert.equal(posts[0].thread_ts,'120.456')
  protectedReply=true
  bridge.changed(config.pack)
  for(let i=0;guardCalls<3&&i<100;i++) await delay(50)
  assert.ok(guardCalls>=3,'The rich-text fallback rechecked authorization')
  await delay(100)
  assert.equal(posts.length,2,'Revoked result never receives a plain-text fallback POST')
})

test('Slack channel turns retain their requester, stay separate from owner and DM history, and expire on revocation', t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-channel-runtime-'))
  const p = new Pack(join(dir,'packs'),randomUUID(),'Slack test')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  mkdirSync(join(dir,'server'))
  const thread = p.agent('HathBot','Fixture bot','H',{provider:'ollama',model:'fixture'})
  const file = join(dir,'server','slack.json')
  const config = {team:'T123',pack:p.id,thread,channel}
  writeFileSync(file,JSON.stringify(config),{mode:0o600})
  const scope = {team:config.team,thread,channel:channel.id,root:'120.456',user:'U234',app:channel.app}
  const ownerDM = slackConversation(p,scope.team,thread)
  p.event(thread,null,'owner','text',{text:'Private owner marker'})
  p.event(ownerDM,null,'owner','text',{text:'Private DM marker'})
  const key = randomUUID()
  const origin = slackChannelMessage(p,scope,key,'Review this PR')!
  assert.equal(slackChannelMessage(p,scope,key,'Review this PR'),origin)
  const current = slackChannelTask(p,key)!
  assert.equal(current.scope.user,'U234')
  assert.equal(current.policy?.access,'operator')
  const {thread: shared,task,author} = p.one('select thread,task,author from events where id=?',origin)
  assert.equal(author,'system')
  assert.deepEqual(linkedOwnerContext(p,shared,'Private marker'),[])
  assert.deepEqual(linkedOwnerContext(p,thread,'Review this PR').map(item=>item.text),['Private DM marker'])
  const member = p.one('select owner from threads where id=?',shared).owner
  p.event(shared,task,member,'text',{text:'Here are the findings.'})
  assert.deepEqual(slackChannelReplies(p,scope,[origin]).map(reply=>reply.text),['Here are the findings.'])
  assert.deepEqual(slackChannelReplies(p,{...scope,root:'122.456'},[origin]),[])
  const second = slackChannelMessage(p,{...scope,root:'122.456',user:'U567'},randomUUID(),'Run the council')
  assert.notEqual(p.one('select thread from events where id=?',second).thread,shared)
  const c: Principal = {actor:'agent',member,session:shared,root:key,run:randomUUID(),audience:[member],
    slackOperator:{repository:channel.repository,councils:[randomUUID()]},externalConversation:true,privateAccess:false,guard() {}}
  for (const id of ['github.issue_update','github.repository','council.convene'] as const) assert.equal(sessionAllows(c,id),true)
  for (const id of ['workspace.edit','computer.run','connections.send','pages.publish','team.consult'] as const)
    assert.equal(sessionAllows(c,id),false)
  writeFileSync(file,JSON.stringify({...config, channel:undefined}))
  assert.equal(slackChannelTask(p,key)?.policy,undefined)
  assert.equal(slackChannelMessage(p,scope,randomUUID(),'Another task'),null)
  assert.deepEqual(slackChannelReplies(p,scope,[origin]),[])
})

test('a managed channel turn uses the scoped toolkit and returns a reply without private model context', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-channel-engine-'))
  const p = new Pack(join(dir,'packs'),randomUUID(),'Slack test')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = p.agent('HathBot','Fixture','H',{provider:'ollama',model:'fixture'})
  mkdirSync(join(dir,'server'))
  const scope = {team:'T123',thread,channel:channel.id,root:'120.456',user:'U234',app:channel.app}
  writeFileSync(join(dir,'server','slack.json'),JSON.stringify({team:scope.team,pack:p.id,thread,channel}),{mode:0o600})
  p.event(thread,null,'owner','text',{text:'PRIVATE-OWNER-CONTEXT'})
  const origin = slackChannelMessage(p,scope,randomUUID(),'Review the requested pull request.')!
  const requests: string[] = []
  const engine = new Engine(new Set([p]),async (operation,args)=>{
    assert.equal(operation,'provider')
    requests.push(args.body)
    const chunk = (delta:object,finish_reason:string|null) => 'data: '+JSON.stringify({
      id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',
      choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk({role:'assistant',content:'Fixture review complete.'},null)+
      chunk({},'stop')+'data: [DONE]\n\n'}
  })
  const task = p.claim()!
  await engine.run(p,task,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',task.id).state,'completed',
    JSON.stringify(p.rows("select body from events where task=? and kind='error'",task.id)))
  assert.equal(requests.length,1)
  assert.doesNotMatch(requests[0],/PRIVATE-OWNER-CONTEXT|pack_workspace_edit|pack_computer_run|pack_connections_send/)
  assert.match(requests[0],/U234/)
  assert.match(requests[0],/pack_github_issue_update/)
  assert.deepEqual(slackChannelReplies(p,scope,[origin]).map(reply=>reply.text),['Fixture review complete.'])
})

test('a channel request on Claude Code gets the scoped toolkit, and a notes request gets no tools', {skip:process.platform!=='darwin'}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-channel-claude-'))
  const p = new Pack(join(dir,'packs'),randomUUID(),'Slack test')
  const saved = {HOME:process.env.HOME,WOLFPACK_EXPERIMENT_NATIVE_CLAUDE:process.env.WOLFPACK_EXPERIMENT_NATIVE_CLAUDE}
  t.after(()=>{
    for (const [key,value] of Object.entries(saved)) if (value===undefined) delete process.env[key]; else process.env[key] = value
    p.db.close();rmSync(dir,{recursive:true,force:true})
  })
  const bin = join(dir,'.local','bin'), log = join(dir,'calls')
  mkdirSync(bin,{recursive:true})
  writeFileSync(join(bin,'fake.mjs'),`
    import { appendFileSync, readFileSync } from 'node:fs'
    const args = process.argv.slice(2), prompt = readFileSync(0,'utf8')
    appendFileSync(${JSON.stringify(log)},JSON.stringify({args,prompt})+'\\n')
    const packet = args.includes('--json-schema')
    console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Claude notes answer.',
      ...(packet && {structured_output:{reply:'Claude review complete.',tool:'',arguments:''}})}))`)
  writeFileSync(join(bin,'claude'),`#!/bin/sh\nexec '${process.execPath}' '${join(bin,'fake.mjs')}' "$@"\n`,{mode:0o700})
  process.env.HOME = dir
  process.env.WOLFPACK_EXPERIMENT_NATIVE_CLAUDE = '0'
  const thread = p.agent('HathBot','Fixture','H',{provider:'claude-code',model:'sonnet'})
  const notes = {id:'C567',name:'general-strategy'}
  mkdirSync(join(dir,'server'))
  writeFileSync(join(dir,'server','slack.json'),JSON.stringify({team:'T123',pack:p.id,thread,channel:{...channel,notes}}),{mode:0o600})
  p.event(thread,null,'owner','text',{text:'PRIVATE-OWNER-CONTEXT'})
  const engine = new Engine(new Set([p]),async ()=>assert.fail('Claude Code does not use the provider broker'))
  const replies = []
  for (const id of [channel.id,notes.id]) {
    const scope = {team:'T123',thread,channel:id,root:'120.456',user:'U234',app:channel.app}
    const origin = slackChannelMessage(p,scope,randomUUID(),'Review the requested pull request.')!
    const task = p.claim()!
    await engine.run(p,task,new AbortController())
    assert.equal(p.one('select state from tasks where id=?',task.id).state,'completed',
      JSON.stringify(p.rows("select body from events where task=? and kind='error'",task.id)))
    replies.push(...slackChannelReplies(p,scope,[origin]).map(reply=>reply.text))
  }
  assert.deepEqual(replies,['Claude review complete.','Claude notes answer.'])
  const calls = readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.equal(calls.length,2)
  assert.match(calls[0].prompt,/github.issue_update/)
  for (const {prompt} of calls) assert.doesNotMatch(prompt,/PRIVATE-OWNER-CONTEXT|workspace.edit|computer.run/)
  assert.doesNotMatch(calls[1].prompt,/github.issue_update/)
  for (const {args} of calls) {
    assert.equal(args[args.indexOf('--tools')+1],'')
    for (const flag of ['--restricted','--strict-mcp-config']) assert.ok(args.includes(flag),flag)
    assert.ok(!args.includes('--mcp-config'))
  }
  assert.equal(p.one("select count(*) n from segments where json_extract(binding,'$.provider')='claude-code'").n,2)

  const scope = {team:'T123',thread,channel:channel.id,root:'121.456',user:'U234',app:channel.app}
  const origin = slackChannelMessage(p,scope,randomUUID(),'Review the requested pull request.')!
  const task = p.claim()!
  writeFileSync(join(bin,'claude'),`#!/bin/sh\nrm '${join(dir,'server','slack.json')}'\nexec '${process.execPath}' '${join(bin,'fake.mjs')}' "$@"\n`,{mode:0o700})
  await engine.run(p,task,new AbortController())
  assert.notEqual(p.one('select state from tasks where id=?',task.id).state,'completed')
  assert.equal(p.rows("select 1 from events where task=? and author=? and kind='text'",task.id,task.owner).length,0)
  assert.ok(origin)
})

test('a scoped Slack council starts once and returns a completion without publishing a public page', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-council-'))
  const p = new Pack(join(dir,'packs'),randomUUID(),'Slack test')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const binding = {provider:'ollama' as const,model:'fixture'}
  const thread = p.agent('HathBot','Fixture','H',binding)
  const seats = [thread,p.agent('Reviewer','Fixture','R',binding),p.agent('Verifier','Fixture','V',binding)]
    .map((seat,index)=>({agent:p.one('select owner from threads where id=?',seat).owner,lens:['Chair','Review','Verify'][index]}))
  const council = createCouncil(p,{name:'Fixture Council',chair:seats[0].agent,members:seats})
  const scope = {team:'T123',thread,channel:channel.id,root:'120.456',user:'U234',app:channel.app}
  mkdirSync(join(dir,'server'))
  writeFileSync(join(dir,'server','slack.json'),JSON.stringify({team:scope.team,pack:p.id,thread,channel:{...channel,councils:[council]}}),{mode:0o600})
  const origin = slackChannelMessage(p,scope,randomUUID(),'Convene Fixture Council and attach Markdown.')!
  const task = p.claim()!
  const c: Principal = {actor:'agent',member:task.owner,session:task.thread,root:task.root,run:randomUUID(),
    audience:[task.owner],slackOperator:{repository:channel.repository,councils:[council]},
    externalConversation:true,privateAccess:false,guard:()=>p.guard(task)}
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',c.run,task.thread,task.id,'{}')
  const foreign = 'https://github.com/other/project/pull/42'
  const proposal = 'https://github.com/example/project/pull/42'
  assert.equal((await invoke(p,c,'github.issue_update',{target:foreign,action:'inspect'})).outcome,'denied')
  assert.equal((await invoke(p,c,'github.issue_update',{target:proposal,action:'review',body:'Publish the review'})).outcome,'setup_required')
  assert.equal((await invoke(p,c,'council.convene',{council,proposal:foreign})).outcome,'denied')
  const first = await invoke(p,c,'council.convene',{council,proposal})
  assert.equal(first.outcome,'ok',first.summary)
  const receipt = first.data as {session:string;watch:string}
  assert.equal(receipt.watch,'')
  assert.deepEqual((await invoke(p,c,'council.convene',{council,proposal})).data,first.data)
  const markdown = '# Result\n\nPrivate report body.'
  p.run('insert into council_reports values(?,?,1,?,?,?)',randomUUID(),receipt.session,markdown,seats[0].agent,Date.now())
  p.run("update council_sessions set phase='assessed' where id=?",receipt.session)
  deliverCouncilRequests(p)
  deliverCouncilRequests(p)
  const replies = slackChannelReplies(p,scope,[origin])
  assert.equal(replies.length,1)
  assert.match(replies[0].text,/filed its report in Wolfpack/)
  assert.doesNotMatch(replies[0].text,/Private report body|https:\/\//)
  assert.ok('id' in replies[0])
  const reports = slackChannelReports(p,scope)
  assert.deepEqual(reports,[{id:replies[0].id,origin,root:scope.root,file:{name:'council-report.md',text:markdown}}])
  acknowledgeSlackChannelReport(p,scope,replies[0].id,'confirmed')
  assert.deepEqual(slackChannelReports(p,scope),[])
  assert.equal(p.one('select count(*) n from pages').n,0)

  const issueScope = {...scope,root:'140.456'}
  const issueUrl = 'https://github.com/example/project/issues/42'
  const issueOrigin = slackChannelMessage(p,issueScope,randomUUID(),'Convene Fixture Council on '+issueUrl+' and attach the PDF.')!
  const issueTask = p.one('select t.* from tasks t join events e on e.task=t.id where e.id=?',issueOrigin)
  p.run("update tasks set state='running' where id=?",issueTask.id)
  const issuePrincipal = {...c,session:issueTask.thread,root:issueTask.root,run:randomUUID(),guard:()=>p.guard(issueTask)}
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',issuePrincipal.run,issueTask.thread,issueTask.id,'{}')
  const readIssue = async (target: {repository:string;number:number}) => {
    assert.deepEqual(target,{repository:'example/project',number:42})
    return {name:'Issue 42.md',body:'# Issue evidence\n\nFixture timeout.'}
  }
  await assert.rejects(conveneCouncil(p,issuePrincipal,{council,proposal:issueUrl},async()=>{throw Error('Missing issue')}),/Missing issue/)
  assert.equal(p.one('select count(*) n from council_sessions').n,1)
  const started = await conveneCouncil(p,issuePrincipal,{council,proposal:issueUrl},readIssue)
  assert.equal(started.watch,'')
  const session = p.one('select council,objective from council_sessions where id=?',started.session)
  assert.match(session.objective,/\/issues\/42/)
  assert.match(p.one('select text from council_artifacts where council=?',session.council).text,/Fixture timeout/)
  const now = Date.now()
  p.run('insert into council_reports values(?,?,1,?,?,?)',randomUUID(),started.session,markdown,seats[0].agent,now)
  p.run('insert into council_temperatures values(?,?,?,?,?)',started.session,seats[1].agent,42,'First read',now-1)
  p.run('insert into council_temperatures values(?,?,?,?,?)',started.session,seats[1].agent,72,'Rechecked the source',now)
  p.run('insert into council_assessments values(?,?,?,?,?,?)',started.session,seats[1].agent,'revise',
    JSON.stringify({summary:'Check under load.',findings:[{basis:'confirmed',claim:'One fixture timeout.',ref:'Issue 42'}]}),null,now)
  p.run("update council_sessions set phase='assessed' where id=?",started.session)
  deliverCouncilRequests(p)
  const [verdict] = slackChannelReports(p,issueScope)
  assert.equal(verdict.origin,issueOrigin)
  assert.equal(verdict.root,issueScope.root)
  assert.equal(verdict.file.name,'council-verdict.pdf')
  assert.match(verdict.file.text,/Private report body/)
  assert.match(verdict.file.text,/42 → 72 \/ 100/)
  assert.match(verdict.file.text,/Rechecked the source/)
  assert.match(verdict.file.text,/Check under load./)
  assert.equal(p.one('select count(*) n from council_issue_outputs').n,0)
  assert.equal(p.one('select count(*) n from pages').n,0)
})

test('a Slack tag with a deck delivers its flow diagram and forwarded source through the original thread', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-documents-'))
  const p = new Pack(join(dir,'packs'),randomUUID(),'Slack test')
  const thread = p.agent('HathBot','Fixture','H',{provider:'ollama',model:'fixture'})
  const config = {team:'T123',pack:p.id,thread,pairingHash:'0'.repeat(64),pairingExpires:1,channel}
  const server = join(dir,'server')
  mkdirSync(server)
  for (const [file,body] of [['slack.json',JSON.stringify(config)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(server,file),body,{mode:0o600})
  const deck = execFileSync('/usr/bin/python3',['-I','-c',String.raw`
import sys,zipfile
with zipfile.ZipFile(sys.stdout.buffer,'w',zipfile.ZIP_DEFLATED) as z:
    z.writestr('ppt/slides/slide1.xml',
      '<slide><sp><cNvPr id="1"/><t>Register marketplace agent</t></sp>'
      '<sp><cNvPr id="2"/><t>Verify TAP credentials</t></sp><cxnSp><cNvPr id="3"/>'
      '<stCxn id="1"/><endCxn id="2"/></cxnSp></slide>')
`])
  const socket = new EventTarget()
  const interactions:string[] = []
  const posts:Record<string,unknown>[] = []
  let listening = false
  t.mock.method(globalThis,'WebSocket',function () {
    listening = true
    return Object.assign(socket,{send() {},close() { socket.dispatchEvent(new Event('close')) }})
  })
  const fetchLoopback = globalThis.fetch
  t.mock.method(globalThis,'fetch',async (input:string|URL|Request, init?:RequestInit)=>{
    const url = input instanceof Request ? input.url : String(input)
    if (url.startsWith('http://127.0.0.1:')) return fetchLoopback(input,init)
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:config.team,user_id:channel.bot},
      {headers:{'x-oauth-scopes':'files:read,reactions:write,channels:history'}})
    if (url.includes('conversations.replies')) {
      const query = new URL(url).searchParams
      assert.equal(query.get('channel'),channel.id)
      assert.equal(query.get('ts'),'120.456')
      assert.equal(query.get('latest'),'123.456')
      interactions.push('history')
      return Response.json({ok:true,messages:[
        {ts:'120.456',user:'U345',text:'Check how marketplace registration should hand off to Acme CLI.'},
        {ts:'123.456',user:'U234',text:'CURRENT DUPLICATE'},
        {ts:'122.456',user:'U345',thread_ts:'110.456',text:'WRONG THREAD'},
      ]})
    }
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    if (url.endsWith('reactions.add')) {
      interactions.push('eyes')
      return Response.json({ok:true})
    }
    if (url.includes('files.info') || url.startsWith('https://files.slack.com/')) {
      verifySlackFileRequest(url,init)
      return url.startsWith('https://files.slack.com/')
        ? new Response(new Uint8Array(deck))
        : Response.json({ok:true,file:{id:'F123',size:deck.length,name:'TAP flow.pptx',
          mimetype:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          url_private:'https://files.slack.com/fixture'}})
    }
    assert.ok(url.endsWith('chat.postMessage'))
    posts.push(JSON.parse(String(init?.body)))
    return Response.json({ok:true,channel:channel.id,ts:'135.456'})
  })
  function verifySlackFileRequest(url:string,init?:RequestInit) {
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer xoxb-fixture')
    if (url.startsWith('https://files.slack.com/')) assert.equal(init?.redirect,'error')
    interactions.push(url.includes('files.info') ? 'info' : 'download')
  }
  const providerInputs:string[] = []
  const engine = new Engine(new Set([p]),async (operation,args)=>{
    assert.equal(operation,'provider')
    providerInputs.push(args.body)
    const chunk = (delta:object,finish_reason:string|null) => 'data: '+JSON.stringify({
      id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',
      choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk({role:'assistant',content:'Slide 1 connects registration to TAP verification.'},null)+
      chunk({},'stop')+'data: [DONE]\n\n'}
  })
  let taskCount=0
  let failure:unknown
  const bridge = slackBridge(server,async (action,args)=>{
    if (action==='slackChannelReports') return []
    const scope = slackChannelScope.parse(args)
    if (action==='slackChannelReplies') return slackChannelReplies(p,scope,args.origins as string[])
    assert.equal(action,'slackChannelMessage')
    taskCount++
    const origin = slackChannelMessage(p,{...scope,user:String(args.user),app:String(args.app)},
      String(args.key),String(args.text),slackChannelInput.parse(args))!
    const task = p.claim()!
    try {
      await engine.run(p,task,new AbortController())
      assert.equal(p.one('select state from tasks where id=?',task.id).state,'completed',
        JSON.stringify(p.rows("select body from events where task=? and kind='error'",task.id)))
    } catch (error) {
      failure ??= error
      throw error
    }
    return origin
  },()=>true)
  t.after(()=>{bridge.close();p.db.close();rmSync(dir,{recursive:true,force:true})})
  for (let count=0;!listening && count<40;count++) await delay(50)
  assert.ok(listening)
  const event = makeEvent({text:'<@U123> review this TAP flow',subtype:'file_share',files:[{id:'F123'}],
    attachments:[{is_share:true,text:'Focus on future Acme CLI integration.'}]})
  const payload = JSON.stringify(event)
  for (let count=0;count<2;count++) socket.dispatchEvent(new MessageEvent('message',{data:payload}))
  for (let count=0;!posts.length && count<100;count++) await delay(50)
  assert.ifError(failure)
  assert.deepEqual(interactions,['eyes','history','info','download'])
  assert.equal(taskCount,1)
  assert.equal(providerInputs.length,1)
  assert.match(providerInputs[0],/TAP flow\.pptx/)
  assert.match(providerInputs[0],/Register marketplace agent/)
  assert.match(providerInputs[0],/stCxn=1 endCxn=2/)
  assert.match(providerInputs[0],/Focus on future Acme CLI integration/)
  assert.match(providerInputs[0],/marketplace registration should hand off to Acme CLI/)
  assert.doesNotMatch(providerInputs[0],/xoxb-fixture|files\.slack\.com|WRONG THREAD|CURRENT DUPLICATE/)
  assert.deepEqual(posts.map(({channel,thread_ts,text})=>({channel,thread_ts,text})),
    [{channel:channel.id,thread_ts:'120.456',text:'Slide 1 connects registration to TAP verification.'}])
})

test('Slack uploads the council PDF to the requesting thread once and reconciles a lost completion receipt', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-council-file-'))
  const config = {team:'T123',pack:randomUUID(),thread:randomUUID(),pairingHash:'0'.repeat(64),pairingExpires:1,channel}
  for (const [file,body] of [['slack.json',JSON.stringify(config)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(dir,file),body,{mode:0o600})
  const socket = new EventTarget()
  const posted:Record<string,unknown>[] = []
  const calls:string[] = []
  const markdown = '# Council verdict\n\nValidate the release receipt.\n\n## Council temperature\n\n**Temperature:** 42 → 72 / 100'
  const origin = randomUUID(), id = randomUUID()
  let allocatedLength = 0
  let uploadedPdf: Buffer | undefined
  let listening = false
  let shared = false
  let delivered = false
  t.mock.method(globalThis,'WebSocket',function () {
    listening = true
    return Object.assign(socket,{send() {},close() { socket.dispatchEvent(new Event('close')) }})
  })
  t.mock.method(globalThis,'fetch',async (url:string, init?:RequestInit)=>{
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:config.team,user_id:channel.bot})
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    if (url.endsWith('reactions.add')) return Response.json({ok:true})
    if (url.endsWith('files.getUploadURLExternal')) {
      calls.push('allocate')
      const args = new URLSearchParams(String(init?.body))
      assert.equal(args.get('filename'),'council-report.pdf')
      allocatedLength = Number(args.get('length'))
      return Response.json({ok:true,file_id:'F123',upload_url:'https://files.slack.com/upload/v1/fixture'})
    }
    if (url.startsWith('https://files.slack.com/upload/')) {
      calls.push('bytes')
      assert.equal(new Headers(init?.headers).get('authorization'),null)
      const bytes = Buffer.from(init!.body as Uint8Array)
      assert.equal(bytes.length,allocatedLength)
      assert.equal(bytes.subarray(0,5).toString(),'%PDF-')
      uploadedPdf = bytes
      return new Response('OK')
    }
    if (url.endsWith('files.completeUploadExternal')) {
      calls.push('complete')
      assert.deepEqual(JSON.parse(String(init?.body)),{
        files:[{id:'F123',title:'council-report.pdf'}],channel_id:channel.id,thread_ts:'120.456',
      })
      shared = true
      throw Error('Slack shared the report before the response was lost')
    }
    if (url.includes('files.info?')) {
      calls.push('verify')
      assert.ok(shared)
      return Response.json({ok:true,file:{id:'F123',shares:{public:{
        [channel.id]:[{ts:'130.456',thread_ts:'120.456'}],
      }}}})
    }
    assert.ok(url.endsWith('chat.postMessage'))
    posted.push(JSON.parse(String(init?.body)))
    return Response.json({ok:true,channel:channel.id,ts:'131.456'})
  })
  const bridge = slackBridge(dir,async (action,args)=>{
    if (action==='slackChannelMessage') return origin
    if (action==='slackChannelReports') return delivered ? [] : [
      {id,origin,root:'120.456',file:{name:'council-report.pdf',text:markdown}},
    ]
    if (action==='slackChannelReportDelivered') {
      assert.equal(args.id,id)
      assert.equal(args.status,'confirmed')
      delivered = true
      return
    }
    assert.deepEqual(args.origins,[origin])
    return [{id,origin,text:'The council filed its report.'}]
  },()=>true)
  t.after(()=>{bridge.close();rmSync(dir,{recursive:true,force:true})})
  for (let count=0;!listening && count<40;count++) await delay(50)
  assert.ok(listening)
  socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(makeEvent())}))
  for (let count=0;!delivered && count<120;count++) await delay(50)
  assert.deepEqual(calls,['allocate','bytes','complete','verify'])
  assert.ok(uploadedPdf)
  const pdf = await extractText(new Uint8Array(uploadedPdf),{mergePages:true})
  assert.equal(pdf.totalPages,1)
  assert.match(pdf.text,/Validate the release receipt/)
  assert.match(pdf.text,/42 to 72 \/ 100/)
  assert.deepEqual(posted.map(({channel,thread_ts})=>({channel,thread_ts})),
    [{channel:channel.id,thread_ts:'120.456'}])
  assert.match(String(posted[0].text),/The council filed its report./)
  const db = new DatabaseSync(join(dir,'server.sqlite'),{readOnly:true})
  try {
    assert.equal(db.prepare('select state from slack_channel_uploads where event=? and file=?').get(id,'F123')?.state,'confirmed')
  } finally { db.close() }
})

test('private notes only answer in their source channel and reject an unshared Canvas', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-strategy-notes-'))
  const p = new Pack(join(dir,'packs'),randomUUID(),'Slack test')
  const thread = p.agent('HathBot','Fixture','H',{provider:'ollama',model:'fixture'})
  const notes = {id:'C567',name:'general-strategy'}
  const config = {team:'T123',pack:p.id,thread,pairingHash:'0'.repeat(64),pairingExpires:1,channel:{...channel,notes}}
  const server = join(dir,'server')
  mkdirSync(server)
  for (const [file,body] of [['slack.json',JSON.stringify(config)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(server,file),body,{mode:0o600})
  const socket = new EventTarget()
  const interactions:string[] = []
  const posts:Record<string,unknown>[] = []
  let listening = false
  t.mock.method(globalThis,'WebSocket',function () {
    listening = true
    return Object.assign(socket,{send() {},close() { socket.dispatchEvent(new Event('close')) }})
  })
  const fetchLoopback = globalThis.fetch
  t.mock.method(globalThis,'fetch',async (input:string|URL|Request, init?:RequestInit)=>{
    const url = input instanceof Request ? input.url : String(input)
    if (url.startsWith('http://127.0.0.1:')) return fetchLoopback(input,init)
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:config.team,user_id:channel.bot})
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    if (url.endsWith('reactions.add')) {
      assert.equal(JSON.parse(String(init?.body)).channel,notes.id)
      interactions.push('eyes')
      return Response.json({ok:true})
    }
    const note={id:'F123',title:'Huddle AI notes for general strategy',created:1797533918,
      mimetype:'application/vnd.slack-docs',groups:[notes.id]}
    if (url.includes('files.list?')) {
      assert.equal(new URL(url).searchParams.get('channel'),notes.id)
      interactions.push('list')
      return Response.json({ok:true,files:[note]})
    }
    if (url.includes('files.info?')) {
      assert.equal(new URL(url).searchParams.get('file'),'F999')
      interactions.push('verify-link')
      return Response.json({ok:true,file:{...note,id:'F999',groups:['C999']}})
    }
    if (url.endsWith('canvases.getContent')) {
      assert.equal(new URLSearchParams(String(init?.body)).get('canvas_id'),'F123')
      interactions.push('read')
      return Response.json({ok:true,content:'## Notes\nUse the existing verification identity.\n## Transcript\nPRIVATE TRANSCRIPT MARKER'})
    }
    assert.ok(url.endsWith('chat.postMessage'))
    posts.push(JSON.parse(String(init?.body)))
    return Response.json({ok:true,channel:notes.id,ts:'135.456'})
  })
  const providerInputs:string[] = []
  const engine = new Engine(new Set([p]),async (operation,args)=>{
    assert.equal(operation,'provider')
    providerInputs.push(args.body)
    const chunk = (delta:object,finish_reason:string|null) => 'data: '+JSON.stringify({
      id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',
      choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk({role:'assistant',content:'Fixture notes answer.'},null)+
      chunk({},'stop')+'data: [DONE]\n\n'}
  })
  const bridge = slackBridge(server,async (action,args)=>{
    if (action==='slackChannelReports') return []
    const scope = slackChannelScope.parse(args)
    if (action==='slackChannelReplies') return slackChannelReplies(p,scope,args.origins as string[])
    const origin = slackChannelMessage(p,{...scope,user:String(args.user),app:String(args.app)},
      String(args.key),String(args.text),slackChannelInput.parse(args))!
    await engine.run(p,p.claim()!,new AbortController())
    return origin
  },()=>true)
  t.after(()=>{bridge.close();p.db.close();rmSync(dir,{recursive:true,force:true})})
  for (let count=0;!listening && count<40;count++) await delay(50)
  assert.ok(listening)
  const send = (event:object) => socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(makeEvent(event))}))
  send({channel:'C999',text:'<@U123> Show the notes'})
  send({channel:notes.id,text:'Show the notes'})
  assert.deepEqual(interactions,[])
  send({channel:notes.id,text:'<@U123> Summarize the AI huddle notes'})
  for (let count=0;!posts.length && count<100;count++) await delay(50)
  send({channel:notes.id,ts:'124.456',text:'<@U123> Read https://app.slack.com/docs/T123/F999'})
  for (let count=0;posts.length<2 && count<100;count++) await delay(50)
  assert.deepEqual(interactions,['eyes','list','read','eyes','verify-link'])
  assert.match(providerInputs[0],/Use the existing verification identity/)
  assert.match(providerInputs[0],/docs\/T123\/F123/)
  assert.doesNotMatch(providerInputs[0],/PRIVATE TRANSCRIPT MARKER|pack_github_issue_update|pack_council_convene|xoxb-fixture/)
  assert.match(providerInputs[1],/canvas was not verified in this private channel/)
  assert.deepEqual(posts.map(({channel,thread_ts})=>({channel,thread_ts})),
    Array(2).fill({channel:notes.id,thread_ts:'120.456'}))
})

test('only the pinned Sentry app gets one reaction and one summary under the original alert thread', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-sentry-'))
  const sentry = {id:'C567',app:'A567',bot:'B567',organization:'example',environment:'staging'}
  const config = {team:'T123',pack:randomUUID(),thread:randomUUID(),pairingHash:'0'.repeat(64),pairingExpires:1,
    channel:{...channel,sentry}}
  for (const [file,body] of [['slack.json',JSON.stringify(config)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(dir,file),body,{mode:0o600})
  const sockets:EventTarget[] = []
  const actions:string[] = []
  let posted:Record<string,unknown> | undefined
  t.mock.method(globalThis,'WebSocket',function () {
    const socket = new EventTarget()
    sockets.push(socket)
    return Object.assign(socket,{send() {},close() { socket.dispatchEvent(new Event('close')) }})
  })
  t.mock.method(globalThis,'fetch',async (url:string, init?:RequestInit)=>{
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:config.team,user_id:channel.bot},
      {headers:{'x-oauth-scopes':'groups:history,reactions:write'}})
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    if (url.endsWith('reactions.add')) {
      actions.push('eyes')
      assert.deepEqual(JSON.parse(String(init?.body)),{channel:sentry.id,timestamp:'123.456',name:'eyes'})
      return Response.json({ok:true})
    }
    if (url.includes('conversations.replies?')) {
      actions.push('verify')
      assert.equal(new URL(url).searchParams.get('ts'),'120.456')
      return Response.json({ok:true,messages:[{...posted,user:channel.bot,ts:'135.456'}]})
    }
    assert.ok(url.endsWith('chat.postMessage'))
    actions.push('reply')
    assert.equal(posted,undefined)
    posted = JSON.parse(String(init?.body))
    throw Error('Slack accepted the thread reply before the response was lost')
  })
  const command = async (action:string) => {
    assert.equal(action,'slackChannelReports')
    return []
  }
  let bridge = slackBridge(dir,command,()=>true)
  t.after(()=>{bridge.close();rmSync(dir,{recursive:true,force:true})})
  for (let count=0;!sockets.length && count<40;count++) await delay(50)
  assert.ok(sockets.length)
  const alert = {
    type:'message',subtype:'thread_broadcast',app_id:sentry.app,bot_id:sentry.bot,channel:sentry.id,text:'',
    blocks:[
      {type:'section',text:{type:'mrkdwn',text:'<https://example.sentry.io/issues/12345/?environment=staging&amp;alert_type=issue|*Stylesheet blocked*>'}},
      {type:'section',text:{type:'mrkdwn',text:'component: `web:csp_report` environment: `staging`'}},
      {type:'context',elements:[
        {type:'mrkdwn',text:'State: *Ongoing* Events: *123*'},
        {type:'mrkdwn',text:'Project: <https://example.sentry.io/issues/?project=42|acme-web> Short ID: ACME-WEB-BC'},
      ]},
    ],
  }
  const dispatch = (socket:EventTarget,event:object) =>
    socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(makeEvent(event))}))
  for (const wrong of [
    {...alert,channel:'C999'}, {...alert,app_id:'A999'}, {...alert,bot_id:'B999'},
    {...alert,subtype:'message_changed'}, {...alert,blocks:[]},
  ]) dispatch(sockets[0],wrong)
  assert.equal(actions.length,0)
  dispatch(sockets[0],alert)
  dispatch(sockets[0],alert)
  for (let count=0;!actions.includes('verify') && count<120;count++) await delay(50)
  assert.deepEqual(actions,['eyes','reply','verify'])
  assert.equal(posted?.channel,sentry.id)
  assert.equal(posted?.thread_ts,'120.456')
  assert.match(String(posted?.text),/ACME-WEB-BC.+Stylesheet blocked/)
  assert.match(String(posted?.text),/123 recorded events/)
  bridge.close()
  bridge = slackBridge(dir,command,()=>true)
  for (let count=0;sockets.length<2 && count<40;count++) await delay(50)
  assert.equal(sockets.length,2)
  dispatch(sockets[1],alert)
  await delay(150)
  assert.deepEqual(actions,['eyes','reply','verify'])
})

test('verified Slack owner routes one exact PDF and bounded task to a named Pack lead, with replay-safe receiving proof', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-alpha-handoff-'))
  const base = join(dir,'packs')
  const p = new Pack(base,randomUUID(),'Acme CLI'), target = new Pack(base,randomUUID(),'Widgets')
  const packs = new Set([p,target])
  const {setupCommandCenter,alphaHandoff,alphaReplyAccess,syncAlphaReceipts} = await import('../runtime/command-center.ts')
  setupCommandCenter(base,packs)
  t.after(()=>{for (const pack of packs) pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = p.agent('HathBot','Source lead','H',{provider:'ollama',model:'fixture'})
  const dest = target.agent('Nova','Destination lead','Q',{provider:'ollama',model:'fixture'})
  const member = target.one('select owner from threads where id=?',dest).owner
  const notes = {id:'C567',name:'general-strategy'}
  const server = join(dir,'server')
  mkdirSync(server)
  const config = {team:'T123',pack:p.id,thread,channel:{...channel,notes,alphaHandoffs:[{pack:target.id,member}]}}
  const cfg = join(server,'slack.json')
  writeFileSync(cfg,JSON.stringify(config),{mode:0o600})
  const db = new DatabaseSync(join(server,'server.sqlite'))
  db.exec('create table slack_owners(team text primary key,user text not null)')
  db.prepare('insert into slack_owners values(?,?)').run(config.team,'U234')
  db.close()
  const scope = {team:config.team,thread,channel:notes.id,root:'120.456',user:'U234',app:channel.app}
  const {councilReportPdf} = await import('../server/council-report-pdf.ts')
  const pdf = await councilReportPdf('# Reference\n\nFive agent payments reached the test network.')
  const sources = {files:[{name:'Tempo.pdf',text:'Five agent payments reached the test network.'}],documents:[{name:'Tempo.pdf',bytes:pdf.toString('base64')}]}
  const root = randomUUID()
  const origin = slackChannelMessage(p,scope,root,'Send this to Nova and have him DM me five findings.',sources)!
  const source = p.one('select thread,task from events where id=?',origin)
  const agent = p.one('select owner from threads where id=?',source.thread).owner
  const run = randomUUID()
  p.run('insert into segments values(?,?,?,?,?,?,NULL,?)',run,source.thread,source.task,'{}','fixture',null,'{}')
  const principal:Principal = {actor:'agent',member:agent,session:source.thread,root,run,audience:[agent],
    externalConversation:true,privateAccess:false,slackNotesOnly:true,slackAlphaHandoff:true,guard(){}}
  assert.equal(sessionAllows(principal,'chief.staff'),false)
  assert.equal(sessionAllows(principal,'github.issue_update'),false)
  assert.equal(sessionAllows(principal,'pack.handoff'),true)
  assert.deepEqual(alphaHandoff(p,principal,{action:'directory'}),{leads:[{pack:target.id,packName:'Widgets',member,thread:dest,name:'Nova'}]})
  const request = {action:'dispatch',pack:target.id,member,request:'Review the selected PDF and DM Andrew five opportunities.',criteria:'Five evidence-based findings in the owner DM.'}
  const result = alphaHandoff(p,principal,request) as {task:string;assignment:string;attachments:number}
  assert.equal(result.attachments,1)
  const repeat = alphaHandoff(p,principal,{...request,request:'Repeat it'}) as {task:string}
  assert.equal(repeat.task,result.task)
  assert.equal(slackChannelMessage(p,scope,root,'Send this to Nova',sources),origin)
  assert.equal(target.one('select count(*) n from tasks where root=?',result.assignment).n,1)
  const incoming = target.one('select input,thread from tasks where id=?',result.task)
  assert.equal(incoming.thread,dest)
  assert.match(incoming.input,/Five agent payments reached the test network/)
  const upload = target.one(`select b.bytes from events e join json_each(e.body,'$.files') f
    join chat_file_bytes b on b.hash=json_extract(f.value,'$.hash') where e.task=? and e.kind='upload'`,result.task)
  assert.deepEqual(Buffer.from(upload.bytes),pdf)
  assert.throws(()=>alphaHandoff(p,principal,{...request,member:randomUUID()}),/configured Pack lead/)
  const guestRoot = randomUUID()
  const guest = slackChannelMessage(p,{...scope,user:'U567'},guestRoot,'Send this to Nova',sources)!
  assert.equal(p.rows('select id from events where task=(select task from events where id=?) and kind=?',guest,'upload').length,0)
  assert.throws(()=>alphaHandoff(p,{...principal,root:guestRoot},request),/no active owner-authorized/)
  const task = target.claim()!
  assert.equal(task.id,result.task)
  const {agentLiveMessage} = await import('../runtime/live-messages.ts')
  const card = agentLiveMessage(target,dest,member,{operation:{action:'create',requestId:randomUUID(),body:{
    title:'Five opportunities',status:'succeeded',details:'Private subcontracting; sponsor-funded milestones; capped tool tabs; private revenue splits; shared maintenance pool.',
  }}},[member],task.id) as {id:string}
  // The earlier app had no task link on created cards. Its exact invocation
  // and unique revision receipt establish this legacy result.
  const destRun = randomUUID(), destNative = randomUUID(), invocation = randomUUID(), legacyRequest = randomUUID()
  target.run('insert into segments values(?,?,?,?,?,?,NULL,?)',destRun,dest,task.id,'{}',destNative,null,'{}')
  const cardBefore = Date.now()
  const legacy = agentLiveMessage(target,dest,member,{operation:{action:'create',requestId:legacyRequest,body:{
    title:'Legacy result',status:'succeeded',details:'Earlier exact card receipt.',
  }}},[member]) as {id:string}
  const at = target.one('select updated from live_messages where id=?',legacy.id).updated
  target.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
    values(?,'agent',?,'fixture',?,?,?,'chat.live_message','Wolfpack',1,?,?,'ok')`,
    invocation,member,dest,destRun,result.assignment,Math.min(cardBefore,at),at)
  const profile = realpathSync(dir)+'.codex-work'
  t.after(()=>rmSync(profile,{recursive:true,force:true}))
  const day = new Date(at)
  const sessions = join(profile,target.id,member,dest,'app-server','sessions',String(day.getFullYear()),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0'))
  mkdirSync(sessions,{recursive:true})
  const trace = join(sessions,'rollout-fixture-'+destNative+'.jsonl')
  const requestLine = JSON.stringify({type:'response_item',payload:{type:'function_call',name:'pack_tools_call',call_id:'call-legacy',arguments:JSON.stringify({tool:'chat.live_message',input:{operation:{action:'create',requestId:legacyRequest}}})}})
  const resultLine = JSON.stringify({type:'response_item',payload:{type:'function_call_output',call_id:'call-legacy',output:JSON.stringify({id:invocation,outcome:'ok',summary:'Live message operation completed.',data:{id:legacy.id,revision:1}})}})
  writeFileSync(trace,requestLine+'\n'+resultLine+'\n')
  // The explicit card was created before the legacy tool started. Make their
  // receipt timestamps distinct even on a fast test machine.
  target.run('update live_message_revisions set updated=? where message=?',cardBefore-1,card.id)
  target.event(dest,task.id,member,'text',{text:'Five verified findings in Nova’s personal chat.'})
  target.finish(task,'completed')
  syncAlphaReceipts(packs)
  syncAlphaReceipts(packs)
  const receipts = slackChannelReplies(p,scope,[origin])
  assert.equal(receipts.filter(reply=>reply.text==='Nova replied in the Widgets Pack DM.').length,1)
  assert.ok(!JSON.stringify(receipts).includes('Five verified findings'))
  const ownerTurn = (text:string, requestScope=scope) => {
    const root = randomUUID()
    const origin = slackChannelMessage(p,requestScope,root,text,sources)!
    const source = p.one('select thread,task from events where id=?',origin)
    const run = randomUUID()
    p.run('insert into segments values(?,?,?,?,?,?,NULL,?)',run,source.thread,source.task,'{}','fixture',null,'{}')
    return {origin,principal:{...principal,root,session:source.thread,run}}
  }
  const followup = ownerTurn('Will you post that here?')
  const unrelatedCardTask = target.message(dest,'Unrelated private task')
  const unrelatedTask = target.claim()!
  assert.equal(unrelatedTask.id,unrelatedCardTask)
  const unrelatedCard = agentLiveMessage(target,dest,member,{operation:{action:'create',requestId:randomUUID(),body:{
    title:'Unrelated private card',status:'succeeded',details:'Do not return this content in the original Slack thread.',
  }}},[member],unrelatedTask.id) as {id:string}
  target.finish(unrelatedTask,'completed')
  const resultRead = alphaHandoff(p,followup.principal,{action:'result',assignment:result.assignment}) as {text:string;cards:string[]}
  assert.match(resultRead.text,/Five verified findings/)
  assert.match(resultRead.text,/Private subcontracting; sponsor-funded milestones; capped tool tabs; private revenue splits; shared maintenance pool/)
  assert.match(resultRead.text,/Earlier exact card receipt/)
  writeFileSync(trace,requestLine+'\n')
  assert.deepEqual(alphaReplyAccess(p,followup.origin),{ownerResult:true,available:false})
  assert.throws(()=>alphaHandoff(p,followup.principal,{action:'result',assignment:result.assignment}),/result changed during this request/)
  writeFileSync(trace,requestLine+'\n'+resultLine+'\n')
  assert.deepEqual(alphaReplyAccess(p,followup.origin),{ownerResult:true,available:true})
  assert.doesNotMatch(resultRead.text,/Unrelated private card/)
  assert.ok(!resultRead.cards.includes(unrelatedCard.id))
  assert.deepEqual(new Set(resultRead.cards),new Set([card.id,legacy.id]))
  assert.equal(target.one('select count(*) n from tasks where root=?',result.assignment).n,1)
  const statusTurn = ownerTurn('Is the handoff done?')
  assert.ok('handoffs' in alphaHandoff(p,statusTurn.principal,{action:'results'}))
  assert.throws(()=>alphaHandoff(p,statusTurn.principal,{action:'result',assignment:result.assignment}),/Ask for the earlier handoff result/)
  for (const text of ['Do not give me the handoff result.','Do not tell me those findings.']) {
    const holdTurn = ownerTurn(text)
    assert.throws(()=>alphaHandoff(p,holdTurn.principal,{action:'result',assignment:result.assignment}),/Ask for the earlier handoff result/)
  }
  const unrelatedRead = ownerTurn('Ask the Acme CLI Librarian where our MPP docs live and give me the path.')
  assert.throws(()=>alphaHandoff(p,unrelatedRead.principal,{action:'result',assignment:result.assignment}),/Ask for the earlier handoff result/)
  const list = alphaHandoff(p,followup.principal,{action:'results'}) as {handoffs: {assignment:string}[]}
  assert.deepEqual(list.handoffs.map(row=>row.assignment),[result.assignment])
  const foreign = ownerTurn('Will you post that here?',{...scope,root:'121.456'})
  assert.throws(()=>alphaHandoff(p,foreign.principal,{action:'result',assignment:result.assignment}),/unavailable in this Slack thread/)
  const guestRead = ownerTurn('Will you post that here?',{...scope,user:'U567'})
  assert.throws(()=>alphaHandoff(p,guestRead.principal,{action:'result',assignment:result.assignment}),/no active owner-authorized/)
  assert.equal(slackPairedOwner(p,scope),true)
  assert.equal(slackPairedOwner(p,{...scope,user:'U567'}),false)
  const reader = {...followup.principal,slackProjectReader:true}
  for (const tool of ['knowledge.librarian','knowledge.guide','knowledge.search','source.read','docs.lookup','code.inspect','project.context'] as const) {
    assert.equal(sessionAllows(reader,tool),true)
    assert.equal(sessionAllows(followup.principal,tool),false)
  }
  assert.equal(sessionAllows(reader,'computer.run'),false)
  assert.equal(sessionAllows(reader,'github.issue_update'),false)
  assert.equal(sessionAllows(reader,'chief.staff'),false)
  for (const text of ['What do you think of Nova?', 'Summarize: “Send this to Nova.”','Do not send this to Nova.']) {
    const unrelated = ownerTurn(text)
    assert.throws(()=>alphaHandoff(p,unrelated.principal,request),/explicitly name/)
  }
  const retry = ownerTurn('Please send this to Nova.')
  const waiting = alphaHandoff(p,retry.principal,request) as {task:string;assignment:string}
  const noReply = target.claim()!
  assert.equal(noReply.id,waiting.task)
  target.finish(noReply,'completed')
  const retryAt = Date.now()
  syncAlphaReceipts(packs,retryAt)
  syncAlphaReceipts(packs,retryAt)
  assert.deepEqual(slackChannelReplies(p,scope,[retry.origin]).map(reply=>reply.text),['Nova finished the task, but a DM reply is still unconfirmed.'])
  const decoyThread = target.agent('Decoy','Another member','D',{provider:'ollama',model:'fixture'})
  const decoy = target.one('select owner from threads where id=?',decoyThread).owner
  target.event(dest,noReply.id,decoy,'text',{text:'A reply from another member.'})
  syncAlphaReceipts(packs,retryAt+1000)
  assert.equal(slackChannelReplies(p,scope,[retry.origin]).length,1)
  target.event(dest,noReply.id,member,'text',{text:'A late genuine Nova reply.'})
  syncAlphaReceipts(packs,retryAt+3000)
  syncAlphaReceipts(packs,retryAt+3000)
  assert.deepEqual(slackChannelReplies(p,scope,[retry.origin]).map(reply=>reply.text),['Nova finished the task, but a DM reply is still unconfirmed.','Nova replied in the Widgets Pack DM.'])
  const automatic = ownerTurn('Ask Nova for a public capability, then post the actual short answer in this thread.')
  const auto = alphaHandoff(p,automatic.principal,{...request,request:'Verify a public capability',criteria:'One source-linked answer'}) as {task:string;assignment:string}
  const autoTask = target.claim()!
  assert.equal(autoTask.id,auto.task)
  agentLiveMessage(target,dest,member,{operation:{action:'create',requestId:randomUUID(),body:{
    title:'Internal draft',status:'succeeded',details:'Intermediate private working notes.',
  }}},[member],autoTask.id)
  const received = target.event(dest,autoTask.id,member,'text',{text:'Bot portraits use a public handle. https://bots.widgets.example/'})
  target.finish(autoTask,'completed')
  syncAlphaReceipts(packs);syncAlphaReceipts(packs)
  const returned = slackChannelReplies(p,scope,[automatic.origin])
  assert.equal(returned.length,1)
  assert.match(returned[0].text,/Bot portraits use a public handle/)
  assert.doesNotMatch(returned[0].text,/Intermediate private working notes/)
  assert.deepEqual(alphaReplyAccess(p,automatic.origin),{ownerResult:true,available:true})
  target.run('insert into hidden_messages(event) values(?)',received)
  assert.deepEqual(alphaReplyAccess(p,automatic.origin),{ownerResult:true,available:false})
  const {connectedDeliveryRequests} = await import('../runtime/toolkit/host.ts')
  const outbound = ownerTurn('Have Nova send me a message on Telegram: Contact smoke.')
  const outboundTask = p.one('select task from events where id=?',outbound.origin).task
  assert.deepEqual(connectedDeliveryRequests(p,outboundTask,outbound.principal.session,false,false,false).map(value=>[value.recipient,value.via,value.channel]),[['me','Nova','telegram']])
  assert.equal(sessionAllows({...outbound.principal,connectedSend:true,slackProjectReader:true},'connections.send'),true)
  assert.equal(sessionAllows({...outbound.principal,connectedSend:true,slackProjectReader:false},'connections.send'),false)
  const guestSend = ownerTurn('Have Nova send me a message on Telegram: pretend owner.',{...scope,user:'U567'})
  const guestTask = p.one('select task from events where id=?',guestSend.origin).task
  assert.equal(connectedDeliveryRequests(p,guestTask,guestSend.principal.session,false,false,false).length,0)
  writeFileSync(cfg,JSON.stringify({...config,channel:{...channel,notes}}))
  assert.throws(()=>alphaHandoff(p,principal,request),/no active owner-authorized/)
  assert.throws(()=>alphaHandoff(p,followup.principal,{action:'result',assignment:result.assignment}),/no active owner-authorized/)
  assert.equal(slackPairedOwner(p,scope),true)
  assert.deepEqual(alphaReplyAccess(p,followup.origin),{ownerResult:true,available:false})
})

test('paired owner mentioning HathBot in notes thread reads the parent PDF instead of unrelated huddle notes', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-alpha-slack-ingress-'))
  const notes = {id:'C567',name:'general-strategy'}
  const config = {team:'T123',pack:randomUUID(),thread:randomUUID(),pairingHash:'0'.repeat(64),pairingExpires:1,
    channel:{...channel,notes,alphaHandoffs:[{pack:randomUUID(),member:randomUUID()}]}}
  for (const [file,body] of [['slack.json',JSON.stringify(config)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(dir,file),body,{mode:0o600})
  const db = new DatabaseSync(join(dir,'server.sqlite'))
  db.exec('create table slack_owners(team text primary key,user text not null)')
  db.prepare('insert into slack_owners values(?,?)').run(config.team,'U234')
  db.close()
  const {councilReportPdf} = await import('../server/council-report-pdf.ts')
  const pdf = await councilReportPdf('# Reference\n\nTempo PDF contains 16 autonomous actions.')
  const {readPdfText} = await import('../server/slack-pdf.ts')
  assert.match((await readPdfText(pdf,16000,new AbortController().signal)).text,/16 autonomous actions/)
  assert.equal((await readPdfText(pdf,10,new AbortController().signal)).truncated,true)
  const socket = new EventTarget()
  let listening=false
  t.mock.method(globalThis,'WebSocket',function () {
    listening=true
    return Object.assign(socket,{send(){},close(){socket.dispatchEvent(new Event('close'))}})
  })
  const calls:string[] = []
  t.mock.method(globalThis,'fetch',async (input:string|URL|Request)=>{
    const url = input instanceof Request ? input.url : String(input)
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:config.team,user_id:channel.bot},{headers:{'x-oauth-scopes':'groups:history,files:read,reactions:write'}})
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    if (url.endsWith('reactions.add')) {calls.push('eyes');return Response.json({ok:true})}
    if (url.includes('conversations.replies')) {
      calls.push('parent')
      return Response.json({ok:true,messages:[{ts:'120.456',user:'U999',text:'Tempo report',files:[{id:'F123'}]},
        {ts:'119.456',user:'U999',text:'UNRELATED',files:[{id:'F999'}]}]})
    }
    if (url.includes('files.info')) {
      assert.equal(new URL(url).searchParams.get('file'),'F123')
      calls.push('info')
      return Response.json({ok:true,file:{id:'F123',size:pdf.length,name:'Tempo.pdf',mimetype:'application/pdf',url_private:'https://files.slack.com/fixture'}})
    }
    if (url.startsWith('https://files.slack.com/')) {calls.push('download');return new Response(new Uint8Array(pdf))}
    assert.fail('Unexpected Slack API '+new URL(url).pathname)
  })
  const accepted:Record<string,unknown>[]=[]
  const bridge = slackBridge(dir,async (action,args)=>{
    if (action==='slackChannelMessage') {accepted.push(args);return randomUUID()}
    if (action==='slackChannelReplies' || action==='slackChannelReports') return []
    assert.fail(action)
  },()=>true)
  t.after(()=>{bridge.close();rmSync(dir,{recursive:true,force:true})})
  for (let count=0;!listening && count<40;count++) await delay(50)
  assert.ok(listening)
  const payload = JSON.stringify(makeEvent({channel:notes.id,text:'<@U123> send this to Nova and have him DM me five findings'}))
  for (let replay=0;replay<2;replay++) socket.dispatchEvent(new MessageEvent('message',{data:payload}))
  for(let count=0;!accepted.length && count<100;count++) await delay(50)
  assert.equal(accepted.length,1)
  assert.deepEqual(calls,['eyes','parent','info','download'])
  const sources = slackChannelInput.parse(accepted[0])
  assert.match(sources.files?.[0].text ?? '',/16 autonomous actions/)
  assert.deepEqual(Buffer.from(sources.documents![0].bytes,'base64'),pdf)
  assert.doesNotMatch(JSON.stringify(sources.threadContext),/UNRELATED/)
})

const weekend = 'deliver us a weekend summary Wolfpage for Acme CLI / acme-mono for users w Acme CLI access here'
const draft = '# Weekend brief\n\nThe release candidate passed the checks.\n\n## Verification limits\n\nPrivate builds remain unverified.'

function reportFixture(t:TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'wp-slack-page-'))
  const server=join(dir,'server')
  const p=new Pack(join(dir,'packs'),randomUUID(),'Acme CLI')
  const thread=p.agent('HathBot','Fixture','H',{provider:'ollama',model:'test'})
  const scope={team:'T123',thread,channel:channel.id,root:'120.456',user:'U234',app:channel.app}
  const cfg={team:scope.team,pack:p.id,thread,pairingHash:'0'.repeat(64),pairingExpires:1,channel}
  mkdirSync(server)
  for(const [file,body] of [['slack.json',JSON.stringify(cfg)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(server,file),body,{mode:0o600})
  const db=new DatabaseSync(join(server,'server.sqlite'))
  db.exec("create table slack_owners(team text primary key,user text not null);insert into slack_owners values('T123','U234')")
  const prior=process.env.WOLFPACK_PAGE_BASE
  process.env.WOLFPACK_PAGE_BASE='https://pages.example'
  const prompts:string[]=[]
  const model={reply:()=>draft}
  const engine=new Engine(new Set([p]),async (method,args)=>{
    assert.equal(method,'provider')
    prompts.push(args.body)
    const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({
      id:'test',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk({role:'assistant',content:model.reply()},null)+chunk({},'stop')+'data: [DONE]\n\n'}
  })
  async function turn(text:string,who:Parameters<typeof slackChannelMessage>[1]=scope,key:string=randomUUID()) {
    const origin=slackChannelMessage(p,who,key,text)!
    const task=p.claim()!
    await engine.run(p,task,new AbortController())
    return {origin,reply:slackChannelReplies(p,who,[origin])[0]}
  }
  t.after(()=>{
    if (prior===undefined) delete process.env.WOLFPACK_PAGE_BASE
    else process.env.WOLFPACK_PAGE_BASE=prior
    db.close()
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return {p,dir,server,db,scope,prompts,model,turn,cfg}
}

test('the paired Slack mention delivers one clickable Wolfpage to its thread and only verified Pack readers see the report',async t=>{
  const {p,dir,server,db,scope,prompts,turn}=reportFixture(t)
  setPackPageAccess(p,{mode:'signed-in',allow:['github:reader','github:outsider','github:unclaimed','@pack.test']})
  for (const [name,pack] of [['Reader',p.id],['Domain',p.id],['Denied',p.id],['Outsider',randomUUID()],['Unclaimed',p.id]]) {
    const {id}=reviewPerson(dir,{action:'save',fields:{name,aliases:[],memberships:[{pack,context:'',email:'',github:name,telegram:''}]}},[{id:pack,name:'Fixture'}])
    if(name!=='Unclaimed') claimPersonInvite(dir,createPersonInvite(dir,id).token,{provider:'github',subject:name,login:name})
  }
  const socket=new EventTarget()
  const posts:Record<string,unknown>[]=[]
  let listening=false
  t.mock.method(globalThis,'WebSocket',function(){
    listening=true
    return Object.assign(socket,{send(){},close(){socket.dispatchEvent(new Event('close'))}})
  })
  const localFetch=globalThis.fetch
  t.mock.method(globalThis,'fetch',async (url:string, init?:RequestInit)=>{
    if (String(url).startsWith('http://127.0.0.1:')) return localFetch(url,init)
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:scope.team,user_id:channel.bot})
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    if (url.endsWith('reactions.add')) return Response.json({ok:true})
    if (url.includes('conversations.replies')) return Response.json({ok:true,messages:[]})
    assert.ok(url.endsWith('chat.postMessage'))
    posts.push(JSON.parse(String(init?.body)))
    return Response.json({ok:true,channel:channel.id,ts:'135.456'})
  })
  let failure:unknown
  const bridge=slackBridge(server,async(action,args)=>{
    if(action==='slackChannelReports') return []
    const location=slackChannelScope.parse(args)
    if(action==='slackChannelReplies') return slackChannelReplies(p,location,args.origins as string[])
    try {
      assert.equal(action,'slackChannelMessage')
      return (await turn(String(args.text),{...location,user:String(args.user),app:String(args.app)},String(args.key))).origin
    } catch (error) { failure=error; throw error }
  },()=>true)
  try {
    for(let i=0;!listening && i<50;i++) await delay(50)
    assert.ok(listening)
    const data=JSON.stringify(makeEvent({text:'<@U123> '+weekend}))
    for(let i=0;i<2;i++) socket.dispatchEvent(new MessageEvent('message',{data}))
    for(let i=0;!posts.length && !failure && i<100;i++) await delay(50)
    assert.ifError(failure)
    assert.equal(posts.length,1)
    assert.equal(posts[0].channel,scope.channel)
    assert.equal(posts[0].thread_ts,scope.root)
    assert.equal(posts[0].unfurl_links,true)
    assert.doesNotMatch(JSON.stringify(posts),/Weekend brief|Private builds/)
    assert.equal(prompts.length,1,JSON.stringify([posts,p.rows("select body from events where kind='error'")]))
    assert.match(prompts[0],/signed-in Wolfpage/)
    assert.doesNotMatch(prompts[0],/pack_pages_publish|pack_connections_send/)
    assert.equal(db.prepare('select count(*) n from slack_channel_delivery').get()?.n,1)
  } finally { bridge.close() }
  const pages=p.rows('select token from pages')
  assert.equal(pages.length,1)
  const path='/p/'+pages[0].token
  const url='https://pages.example'+path
  assert.ok(JSON.stringify(posts[0].blocks).includes('"url":"'+url+'"'))
  assert.ok((await turn('why not a wolfpage report?')).reply.text.includes(url))
  assert.equal(prompts.length,1)
  assert.equal(p.one('select count(*) n from pages').n,1)
  const auth=viewerAuthStore(server,()=>Buffer.alloc(32,7))
  const store=pageStore(join(dir,'packs'))
  const base=()=>'https://pages.example'
  const http=createServer(router(pageRoutes(store,base,undefined,viewerAuth(auth,{publicUrl:base}))))
  try {
    await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve))
    const page='http://127.0.0.1:'+(http.address() as AddressInfo).port+path
    const preview=await (await localFetch(page)).text()
    assert.match(preview,/og:title" content="Private page"/)
    assert.doesNotMatch(preview,/Weekend brief|Private builds/)
    assert.equal((await localFetch(page+'.json')).status,401)
    for (const name of ['Outsider','Unclaimed','Denied','Domain','Reader']) {
      const session=auth.createSession({provider:'github',subject:name,login:name,...(name==='Domain' && {email:'res@pack.test'})})
      const headers={cookie:'__Host-wolfpack_viewer='+session.secret}
      const response=await localFetch(page+'.md',{headers})
      const admitted=['Reader','Domain'].includes(name)
      assert.equal(response.status,admitted?200:403)
      if(admitted) {
        assert.match(await response.text(),/Private builds remain unverified/)
        const body=await (await localFetch(page+'.json',{headers})).json()
        assert.equal(body.title,'Weekend brief')
        assert.equal('access' in body,false)
      }
    }
  } finally { http.close(); store.close(); auth.close() }
})

test('Slack Wolfpages require a direct owner request and current grants, with no draft fallback',async t=>{
  for (const text of ['> '+weekend,'"'+weekend+'"','Don’t create a Wolfpage','Explain a Wolfpage','Write a Wolfpage plan','Write about a Wolfpage','Create an issue about a Wolfpage if approved'])
    assert.equal(channelPageIntent(text),undefined,text)
  const {p,scope,model,prompts,turn}=reportFixture(t)
  assert.match((await turn(weekend,{...scope,user:'U345'})).reply.text,/paired Slack owner/)
  p.run("insert into kit_disabled values('pages.publish')")
  assert.match((await turn(weekend)).reply.text,/disabled for this Pack/)
  assert.equal(prompts.length,0)
  p.run("delete from kit_disabled where tool='pages.publish'")
  model.reply=()=>{
    p.run("insert into kit_denials select owner,'pages.publish' from threads where id=?",scope.thread)
    return draft
  }
  assert.match((await turn(weekend)).reply.text,/disabled Wolfpage publishing for this agent/)
  p.run("delete from kit_denials where resource='pages.publish'")
  model.reply=()=>'Here is an incomplete private draft.'
  assert.match((await turn(weekend)).reply.text,/kept the draft out/)
  assert.equal(p.rows('select * from pages').length,0)
  model.reply=()=>draft.replace('## Verification','### Verification')
  const created=await turn('Please create a Wolfpage report.')
  assert.match(created.reply.text,/Owner only/)
  assert.deepEqual(JSON.parse(p.one('select access from pages').access),{mode:'signed-in',allow:[]})
  assert.doesNotMatch((await turn('Where is my Wolfpage?',{...scope,root:'420.999'})).reply.text,/https:/)
  p.run('update pages set revoked=1')
  assert.doesNotMatch((await turn('Where is my Wolfpage?')).reply.text,/https:/)
  assert.equal(p.rows('select * from pages').length,1)
  const outOfScope=await turn('Create a Wolfpage for users with Other Pack access here')
  assert.match(outOfScope.reply.text,/Owner only/)
})

test('a Wolfpage follow-up can recover only a previously requested and delivered inline report',async t=>{
  const {p,scope,server,cfg,prompts,turn}=reportFixture(t)
  const inbox=slackInbox(join(server,'server.sqlite'),cfg)
  try {
    for(const [index,mode] of ['missing','other sender','other request','confirmed'].entries()) {
      const source={...scope,root:'123.'+(450+index),user:mode==='other sender'?'U345':scope.user}
      const text=mode==='other request'?'Give me an inline report.':weekend
      inbox.receive({...source,ts:source.root,text})
      const key=inbox.queued()[0].key
      const origin=slackChannelMessage(p,source,key,text)!
      inbox.accepted(key,origin)
      const task=p.claim()!
      const answer=p.tx(()=>{
        const id=p.event(task.thread,task.id,task.owner,'text',{text:draft+'\n\n**Delivery:** Provided inline because publishing is unavailable.'})
        p.finish(task,'completed')
        return id
      })
      if(mode!=='missing') inbox.channelDelivery(answer,0,scope.channel,'130.456')
      const result=await turn('why not a wolfpage report?',{...scope,root:source.root})
      if(mode==='confirmed') {
        const saved=p.one('select task,token,body from pages')
        assert.equal(saved.task,task.id)
        assert.ok(result.reply.text.includes('/p/'+saved.token))
        assert.match(saved.body,/Private builds remain unverified/)
        assert.doesNotMatch(saved.body,/Provided inline/)
      } else {
        assert.doesNotMatch(result.reply.text,/https:|Private builds/)
        assert.equal(p.rows('select * from pages').length,0)
      }
    }
    assert.equal(prompts.length,0)
  } finally { inbox.close() }
})
