import {attachFiles} from '../runtime/chat-uploads.ts'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { requestsPersonSuggestion } from '../runtime/consultation.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { claimPersonInvite, createPersonInvite, lookupDossiers, lookupPeople, mentionedPeople, peopleDirectory, peoplePending, personFactStatement, rememberPerson, reviewedOwnerProfile, reviewFact, reviewPerson, xPersonRequest } from '../runtime/people.ts'
import { slackConversation } from '../runtime/slack-dm.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, bindDiagnostics, invoke } from '../runtime/toolkit/host.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { mayRun, roleFor } from '../server/roles.ts'
import { telegramInbox, telegramUpdate } from '../server/telegram.ts'

test('trusted clients can route People invites without widening the admin-only role', () => {
  assert.ok(runtimeCommands.has('peopleInvite'), 'the shared desktop and daemon command list must include peopleInvite')
  assert.equal(mayRun('admin', 'peopleInvite'), true)
  for (const role of ['operator', 'member', 'viewer'] as const) assert.equal(mayRun(role, 'peopleInvite'), false)
})

test('Telegram sightings stay pending, can be merged, and share only approved fields in each Pack', t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-people-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'server'))
  const game = {id:uuid(),name:'Game'}, docs = {id:uuid(),name:'Docs'}, unrelated = {id:uuid(),name:'Unrelated'}
  const packs = [game,docs,unrelated]
  const packIds = packs.map(pack=>pack.id)
  const first = {pack:game.id, context:'Game playtester', email:'', telegram:'', github:'player-fixture',x:'player_x'}
  const second = {pack:docs.id, context:'Reviews docs', email:'person@example.test', telegram:'', github:''}
  const human = {name:'Charlie Example',aliases:['Charlie','Cee'],memberships:[first,second]}
  const {id} = reviewPerson(root,{action:'save',fields:human},packs)
  const inbox = telegramInbox(join(root,'server','server.sqlite'),'500',{
    pack:game.id, member:uuid(), users:['12'], invites:[], brief:'',owner:{user:'34',repository:'example/game'},
  })
  t.after(()=>inbox.close())
  const see = (update_id: number, user: number, username: string) => {
    return inbox.receive(telegramUpdate({
      update_id, message:{message_id:update_id, chat:{id:user,type:'private'},from:{id:user,is_bot:false,username},text:'Hello'},
    })!)
  }
  assert.equal(see(1,13,'unlisted_fixture'),false)
  assert.equal(see(2,12,'charlie_fixture'),true)
  assert.equal(peoplePending(root,packIds),1)
  const [pending] = peopleDirectory(root,packs).suggestions
  assert.equal(pending.fields.memberships[0].pack,game.id)
  assert.equal(pending.fields.memberships[0].telegram,'charlie_fixture')
  assert.deepEqual(lookupPeople(root,game.id,'charlie_fixture'),[])
  assert.equal(lookupPeople(root,game.id,'Cee')[0].email,'')
  assert.equal(lookupPeople(root,docs.id,'Charlie')[0].email,'person@example.test')
  assert.deepEqual(lookupPeople(root,unrelated.id,'Charlie'),[])
  assert.equal(lookupPeople(root,game.id,'@PLAYER_X')[0].name,'Charlie Example')
  assert.equal(lookupPeople(root,game.id,'Cee')[0].x,'player_x')
  assert.equal(lookupPeople(root,docs.id,'Cee')[0].x,undefined)
  assert.deepEqual(lookupPeople(root,docs.id,'@PLAYER_X'),[])
  assert.throws(()=>reviewPerson(root,{action:'save',id,version:2,suggestion:pending.id,fields:human},packs),/changed/)
  assert.equal(peoplePending(root,packIds),1)
  reviewPerson(root,{action:'save',id,version:1,suggestion:pending.id,fields:{
    ...human,memberships:[{...first,telegram:'charlie_fixture'},second],
  }},packs)
  assert.equal(lookupPeople(root,game.id,'@CHARLIE_FIXTURE')[0].github,'player-fixture')
  assert.deepEqual(lookupPeople(root,docs.id,'@charlie_fixture'),[])
  assert.equal(see(3,12,'charlie_fixture'),true)
  assert.equal(peoplePending(root,packIds),0)
  assert.equal(see(4,12,'charlie_second'),true)
  const changed = peopleDirectory(root,packs).suggestions[0]
  reviewPerson(root,{action:'dismiss',suggestion:changed.id},packs)
  assert.equal(see(5,12,'charlie_second'),true)
  assert.equal(peoplePending(root,packIds),0)
  const person = peopleDirectory(root,packs).people[0]
  reviewPerson(root,{action:'save',id,version:person.version,fields:{...human,memberships:[second]}},packs)
  assert.deepEqual(lookupPeople(root,game.id,'Charlie'),[])
  assert.equal(lookupPeople(root,docs.id,'Charlie')[0].context,'Reviews docs')
  reviewPerson(root,{action:'delete',id,version:3},packs)
  assert.deepEqual(lookupPeople(root,docs.id,'Charlie'),[])
  assert.equal(roleFor('peopleDirectory'),'admin')
  assert.equal(roleFor('peopleReview'),'admin')
})

test('personal chat keeps the full case with the lead and tool dispatch requires owner provenance', async t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-people-chat-'))
  const pack = new Pack(join(root,'packs'),uuid(),'Test Pack')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true})})
  const binding = {provider:'ollama',model:'fixture'} as const
  const thread = pack.agent('Summit','Lead','S',binding)
  const owner = pack.one('select owner from threads where id=?',thread).owner
  pack.agent('Flint','Teammate','F',binding)
  const text = 'Use the ones you make! You have the tools to use the computer. Will you please ask Charlie for his gh handle so we can test?'
  const first = acceptConversationMessage(pack,thread,uuid(),text,{})
  assert.equal(first.worker,true)
  const task = pack.one('select * from tasks where id=?',first.id)
  assert.equal(task.owner,owner)
  assert.equal(task.input,text)
  assert.equal(task.parent,null)
  pack.run("update tasks set state='interrupted' where id=?",first.id)
  assert.doesNotThrow(()=>pack.retry(first.id))
  assert.equal(pack.one('select input from tasks where id=?',first.id).input,text)
  assert.throws(()=>acceptConversationMessage(pack,thread,uuid(),'Will you please ask @Charlie for his gh handle?',{}),/Choose an agent/)
  const teammate = acceptConversationMessage(pack,thread,uuid(),'Ask Flint to run tests.',{})
  assert.equal(pack.one('select name from agents where id=(select owner from tasks where id=?)',teammate.id).name,'Flint')

  const choices = [{id:pack.id,name:'Test Pack'}]
  async function runContactTool(input: string, tool: 'people.suggest'|'people.lookup', args: unknown, admin: boolean, existing?: string) {
    const id = existing ?? acceptConversationMessage(pack,thread,uuid(),input,{},true).id
    if (admin) pack.run("update events set body=json_set(body,'$.peopleOwner',1) where task=? and author='owner'",id)
    const row = pack.one('select * from tasks where id=?',id)
    pack.run("update tasks set state='running' where id=?",id)
    const segment = uuid()
    pack.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",segment,thread,id)
    try { return await invoke(pack,agentPrincipal(pack,row,segment),tool,args) }
    finally { pack.run("update tasks set state='completed' where id=?",id) }
  }
  assert.equal(requestsPersonSuggestion('Charlie Example goes by Cee.'),true)
  assert.equal(requestsPersonSuggestion('Charlie Example’s email is person@example.test.'),true)
  assert.equal(requestsPersonSuggestion('“Charlie Example goes by Cee.” is the example.'),false)
  assert.equal(requestsPersonSuggestion('Do you know if Charlie Example goes by Cee?'),false)
  const supplied = {name:'Charlie Example', aliases:['Charlie'],github:'charlie-fixture'}
  const remember = 'Remember this contact. Charlie Example goes by Charlie and GitHub charlie-fixture.'
  assert.equal((await runContactTool(remember,'people.suggest',supplied,false)).outcome,'denied')
  assert.equal((await runContactTool('Review the build.', 'people.suggest',supplied,true)).outcome,'denied')
  assert.equal((await runContactTool(remember,'people.suggest',supplied,true)).outcome,'ok')
  assert.deepEqual(lookupPeople(root,pack.id,'Charlie'),[])
  const [suggestion] = peopleDirectory(root,choices).suggestions
  reviewPerson(root,{action:'save',suggestion:suggestion.id,fields:suggestion.fields},choices)
  assert.equal((await runContactTool(text,'people.lookup',{query:'Charlie'},false,first.id)).outcome,'denied')
  const result = await runContactTool('Who is Charlie?','people.lookup',{query:'Charlie'},true)
  assert.equal(result.outcome,'ok')
  assert.deepEqual(result.data,{matches:[{
    name:'Charlie Example',aliases:['Charlie'],accounts:[],github:'charlie-fixture',context:'',telegram:'',email:'',facts:[],
  }]})
})


test('an X recipient stays with the lead and quoted X requests or explicit handles do not need an alias lookup', t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-people-x-'))
  const pack = new Pack(join(root,'packs'),uuid(),'Test Pack')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true})})
  const thread = pack.agent('Lead','Lead','L',{provider:'ollama',model:'fixture'})
  pack.agent('Sender','Sender','S',{provider:'ollama',model:'fixture'})
  const request = 'yo lead wil you have sender dm Charlie Example on X? have lead send him a joke about production outages.'
  assert.deepEqual(xPersonRequest(request),{recipient:'Charlie Example',topic:'dm Charlie Example on X'})
  assert.equal(xPersonRequest('How can I DM Charlie on X?'),undefined)
  assert.equal(xPersonRequest('“Have Sender DM Charlie on X” is an example.'),undefined)
  assert.equal(xPersonRequest('Please DM @charlie_x on X.'),undefined)
  const {id,worker} = acceptConversationMessage(pack,thread,uuid(),request,{peopleOwner:true})
  assert.equal(worker,true)
  assert.equal(pack.one('select input from tasks where id=?',id).input,request)
  const body = JSON.parse(pack.one("select body from events where task=? and author='owner'",id).body)
  assert.equal(body.xRecipient,'Charlie Example')
  assert.equal(body.peopleOwner,1)
})

test('dossier facts save with their source, supersede single values, defer conflicts with the owner and surface when a person is mentioned', async t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-dossiers-'))
  const pack = new Pack(join(root,'packs'),uuid(),'Team')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true})})
  const owner = {source:'owner' as const,label:'You, in Summit’s chat',learnedBy:'Summit'}
  const created = rememberPerson(root,pack.id,{person:'Sam Rivera',aliases:['Sam'],github:'samr',facts:[
    {kind:'birthday',value:'03-03'},{kind:'team',value:'Platform'},{kind:'preference',value:'Async updates over meetings'}]},owner,1000)
  assert.equal(created.person.created,true)
  assert.equal(created.added.length,3)
  assert.throws(()=>rememberPerson(root,pack.id,{person:'Sam',facts:[{kind:'birthday',value:'March 3'}]},owner),/MM-DD/)

  const moved = rememberPerson(root,pack.id,{person:'@samr',facts:[{kind:'team',value:'Payments'},{kind:'birthday',value:'03-03'}]},owner,2000)
  assert.equal(moved.person.created,false)
  assert.deepEqual([moved.updated.map(f=>f.value),moved.unchanged.map(f=>f.kind)],[['Payments'],['birthday']])
  const slack = rememberPerson(root,pack.id,{person:'Sam',facts:[{kind:'team',value:'Growth'},{kind:'project',value:'Ledger v2'}]},
    {source:'slack',label:'Slack #eng',learnedBy:'Bastion'},3000)
  assert.deepEqual([slack.pending.map(f=>f.value),slack.added.map(f=>f.value)],[['Growth'],['Ledger v2']])

  const [sam] = lookupDossiers(root,pack.id,'Sam')
  assert.deepEqual(sam.facts.filter(f=>f.kind==='team').map(f=>f.value),['Payments'])
  const directory = peopleDirectory(root,[{id:pack.id,name:'Team'}])
  const pending = directory.people[0].facts.find(f=>f.state==='pending')!
  assert.equal(pending.sourceLabel,'Slack #eng')
  reviewFact(root,{action:'accept',id:pending.id})
  assert.deepEqual(lookupDossiers(root,pack.id,'Sam')[0].facts.filter(f=>f.kind==='team').map(f=>f.value),['Growth'])

  const mentioned = mentionedPeople(root,pack.id,'Can you draft a note for sam about the launch?')
  assert.equal(mentioned[0].name,'Sam Rivera')
  assert.ok(mentioned[0].facts.some(f=>f.kind==='birthday' && f.value==='03-03' && f.source==='You, in Summit’s chat'))
  assert.deepEqual(mentionedPeople(root,pack.id,'Samples are ready.'),[])
  assert.equal(mentionedPeople(root,uuid(),'sam').length,0)

  assert.equal(personFactStatement('Sam’s birthday is March 3'),true)
  assert.equal(personFactStatement('Priya moved to the payments team'),true)
  assert.equal(personFactStatement('Run the tests again'),false)
  for (const fact of ['Sam works on billing','Priya is our design lead','@dana just joined','Jordan now reports to Sam','My time zone is Pacific'])
    assert.equal(personFactStatement(fact),true,fact)
  for (const request of [
    'Bro we gotta work on the harness. This agent is not very useful.',
    'Come up with a plan page for adding and running the new tool. It should deploy on merge',
    'This works on my machine','Add a time zone setting','Fix the birthday picker in Settings','Keep working on it',
  ]) assert.equal(personFactStatement(request),false,request)

  const binding = {provider:'ollama',model:'fixture'} as const
  const thread = pack.agent('Summit','Lead','S',binding)
  const accepted = acceptConversationMessage(pack,thread,uuid(),'Priya moved to the payments team.',{},true)
  assert.equal(pack.one("select json_extract(body,'$.personRequest') kind from events where task=? and author='owner'",accepted.id).kind,null)
  pack.run("update events set body=json_set(body,'$.peopleOwner',1) where task=? and author='owner'",accepted.id)
  const row = pack.one('select * from tasks where id=?',accepted.id)
  pack.run("update tasks set state='running' where id=?",accepted.id)
  const segment = uuid()
  pack.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",segment,thread,accepted.id)
  const saved = await invoke(pack,agentPrincipal(pack,row,segment),'people.remember',{person:'Priya Shah',aliases:['Priya'],facts:[{kind:'team',value:'Payments'}]})
  assert.equal(saved.outcome,'ok',saved.summary)
  assert.match(saved.summary,/Created Priya Shah’s dossier: 1 saved/)
  const card = pack.one("select body from events where thread=? and kind='dossier'",thread)
  assert.deepEqual(JSON.parse(card.body),{person:{id:(saved.data as {person:{id:string}}).person.id,name:'Priya Shah',created:true},facts:[{kind:'team',value:'Payments'}],pending:[]})
  const owned = acceptConversationMessage(pack,thread,uuid(),'Sam’s birthday is March 3.',{peopleOwner:true},true)
  assert.equal(pack.one("select json_extract(body,'$.personRequest') kind from events where task=? and author='owner'",owned.id).kind,'remember')
  assert.equal(roleFor('peopleFactReview'),'admin')
})

test('one person can hold several accounts, and any of them finds the same dossier and owner profile', t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-accounts-'))
  const pack = new Pack(join(root,'packs'),uuid(),'Team')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true})})
  const owner = {source:'owner' as const,label:'You'}
  const first = rememberPerson(root,pack.id,{person:'Andy Example',github:'andy-home',facts:[{kind:'role',value:'Founder'}]},owner)
  assert.deepEqual(first.accounts,[])
  const linked = rememberPerson(root,pack.id,{person:'Andy Example',accounts:['github:andy-work','email:andy@work.test','github:andy-home']},owner)
  assert.equal(linked.person.id,first.person.id)
  assert.deepEqual(linked.accounts,['github:andy-work','email:andy@work.test'])
  assert.deepEqual(rememberPerson(root,pack.id,{person:'@andy-work',accounts:['github:andy-work']},owner).accounts,[])
  assert.throws(()=>rememberPerson(root,pack.id,{person:'Andy Example',accounts:['gitlab:andy']},owner),/github:login/)

  for (const query of ['andy-work','github:andy-work','andy@work.test','andy-home'])
    assert.equal(lookupDossiers(root,pack.id,query)[0]?.name,'Andy Example',query)
  assert.equal(mentionedPeople(root,pack.id,'Review the PR from @andy-work please')[0]?.name,'Andy Example')
  assert.equal(mentionedPeople(root,pack.id,'Ping @andy-workshop').length,0)

  const [person] = peopleDirectory(root,[{id:pack.id,name:'Team'}]).people
  reviewPerson(root,{action:'setOwner',id:person.id,version:person.version},[{id:pack.id,name:'Team'}])
  assert.deepEqual(reviewedOwnerProfile(root,pack.id),{name:'Andy Example',aliases:[],accounts:['github:andy-home','github:andy-work','email:andy@work.test']})

  const { token } = createPersonInvite(root,person.id)
  claimPersonInvite(root,token,{provider:'github',subject:'42',login:'andy-laptop',email:'andy@home.test'})
  const after = lookupDossiers(root,pack.id,'andy-laptop')[0]
  assert.deepEqual(after.accounts,['github:andy-work','email:andy@work.test','github:andy-laptop'])
  assert.equal(after.email,'andy@home.test')
})

test('an owner chat can create a teammate invite link and DM it on Slack, and the Slack member is linked to the contact', async t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-slack-dm-'))
  const pack = new Pack(join(root,'packs'),uuid(),'Team')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true});bindDiagnostics(async()=>{throw Error('unbound')})})
  process.env.WOLFPACK_PAGE_BASE = 'https://pages.example.test'
  t.after(()=>{delete process.env.WOLFPACK_PAGE_BASE})
  const binding = {provider:'ollama',model:'fixture'} as const
  const thread = pack.agent('HathBot','Lead','H',binding)
  const calls: {op:string,args:Record<string,unknown>}[] = []
  bindDiagnostics(async (op,args)=>{
    calls.push({op,args})
    if (op==='slackMessageAction') return {summary:'Slack confirmed',verified:true}
    if (op==='slackChannelPost') return {channel:'C0HATHBOT1',ts:'1700000000.000200',permalink:'https://app.slack.com/archives/C0HATHBOT1/p1700000000000200',duplicate:false}
    if (op!=='slackDirectMessage') throw Error('unexpected '+op)
    return (args.input as {to:string}).to==='nobody@example.test' ? {failure:'No active Slack member uses that email.'} : {user:'U0MATT0001',channel:'D0MATT0001',ts:'1700000000.000100'}
  })
  async function run(text: string, tool: 'people.invite'|'slack.dm'|'slack.post'|'slack.edit'|'slack.delete'|'slack.upload'|'slack.read'|'slack.channels'|'slack.status'|'slack.reply'|'slack.react', args: unknown, owner = true,attach=false) {
    const id = attach ? pack.one('select task from events where id=?',attachFiles(pack,{thread,key:uuid(),caption:text,peopleOwner:owner,files:[{name:'report.txt',bytes:Buffer.from('done').toString('base64')}]})).task :
      acceptConversationMessage(pack,thread,uuid(),text,{},true).id
    if (owner) pack.run("update events set body=json_set(body,'$.peopleOwner',1) where task=? and author='owner'",id)
    const row = pack.one('select * from tasks where id=?',id)
    pack.run("update tasks set state='running' where id=?",id)
    const segment = uuid()
    pack.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",segment,thread,id)
    try { return await invoke(pack,agentPrincipal(pack,row,segment),tool,args) }
    finally { pack.run("update tasks set state='completed' where id=?",id) }
  }
  const ask = 'Make Matt Austin an invite link and DM it to him on Slack. His email is matt@example.test.'
  assert.equal((await run(ask,'people.invite',{person:'Matt Austin',email:'matt@example.test'},false)).outcome,'denied')
  const invite = await run(ask,'people.invite',{person:'Matt Austin',email:'matt@example.test'})
  assert.equal(invite.outcome,'ok',invite.summary)
  const {url} = invite.data as {url:string}
  assert.match(url,/^https:\/\/pages\.example\.test\/invite\/[A-Za-z0-9_-]{43}$/)

  assert.equal((await run(ask,'slack.dm',{to:'Matt Austin',text:'x'},false)).outcome,'denied')
  const sent = await run(ask,'slack.dm',{to:'Matt Austin',text:`Hey Matt, fill in your Wolfpack profile: ${url}`})
  assert.equal(sent.outcome,'ok',sent.summary)
  assert.equal(sent.summary,'Slack delivered the direct message to Matt Austin.')
  assert.deepEqual(calls.at(-1),{op:'slackDirectMessage',args:{pack:pack.id,input:{to:'matt@example.test',text:`Hey Matt, fill in your Wolfpack profile: ${url}`}}})
  assert.ok(lookupDossiers(root,pack.id,'Matt Austin')[0].accounts.includes('slack:U0MATT0001'))
  await run(ask,'slack.dm',{to:'Matt Austin',text:'Second note'})
  assert.equal((calls.at(-1)!.args.input as {to:string}).to,'U0MATT0001')

  const channel = {channel:'#HathBot',text:'**Report** https://pages.example.test/p/x'}
  assert.equal((await run('Send this to HathBot channel','slack.post',channel,false)).outcome,'denied')
  const posted = await run('Send this to HathBot channel','slack.post',channel)
  assert.equal(posted.outcome,'ok',posted.summary)
  assert.match(posted.summary,/Slack posted the message to #HathBot · https:\/\/app\.slack\.com/)
  assert.equal(calls.at(-1)?.op,'slackChannelPost')
  const permalink=(posted.data as {permalink:string}).permalink
  const actions={
    edit:{permalink,text:'Edited report'},delete:{permalink},read:{permalink},status:{},channels:{},
    react:{permalink,emoji:'eyes'},reply:{permalink,text:'Thanks'},upload:{channel:'C0HATHBOT1',filename:'report.txt',content:'Done'}
  }
  for(const [action,args] of Object.entries(actions)){
    const tool=('slack.'+action) as `slack.${keyof typeof actions}`
    const before=calls.length
    assert.equal((await run('Use '+tool,tool,args,false)).outcome,'denied')
    assert.equal(calls.length,before)
    const result=await run('Use '+tool,tool,args)
    assert.equal(result.outcome,'ok',result.summary)
    assert.equal(calls.at(-1)?.op,'slackMessageAction')
    assert.deepEqual(calls.at(-1)?.args.input,{action,...args})
  }
  const attachment={channel:'C0HATHBOT1',filename:'report.txt'}
  const shared=await run('Share the attached report','slack.upload',attachment,true,true)
  assert.equal(shared.outcome,'ok',shared.summary)
  assert.deepEqual(calls.at(-1)?.args.input,{...attachment,action:'upload',bytes:Buffer.from('done').toString('base64')})
  assert.equal((await run('Send it again','slack.upload',attachment)).outcome,'failed')
  const unknown = await run(ask,'slack.dm',{to:'Zed Nobody',text:'hi'})
  assert.equal(unknown.outcome,'failed')
  assert.match(unknown.summary,/No contact matches Zed Nobody/)
  const refused = await run(ask,'slack.dm',{to:'nobody@example.test',text:'hi'})
  assert.equal(refused.outcome,'failed')
  assert.match(refused.summary,/No active Slack member/)

  for (const to of ['me','@me','myself','the owner']) {
    const self = await run('Send me the report on Slack','slack.dm',{to,text:'Your report'})
    assert.equal(self.outcome,'ok',self.summary)
    assert.deepEqual(calls.at(-1),{op:'slackDirectMessage',args:{pack:pack.id,input:{self:true,text:'Your report'}}})
    assert.equal((self.data as {to:string}).to,'owner')
  }
  assert.equal((await run('Send me the report on Slack','slack.dm',{to:'me',text:'x'},false)).outcome,'denied')

  rememberPerson(root,pack.id,{person:'Matt Austin',aliases:['owner']},{source:'owner'})
  for (const to of ['owner','@owner']) {
    const namedOwner = await run('Send the note to Matt on Slack','slack.dm',{to,text:'This is for Matt'})
    assert.equal(namedOwner.outcome,'ok',namedOwner.summary)
    assert.deepEqual(calls.at(-1),{op:'slackDirectMessage',args:{pack:pack.id,input:{to:'U0MATT0001',text:'This is for Matt'}}})
  }

  rememberPerson(root,pack.id,{person:'Andrew Owner'},{source:'owner'})
  const before = calls.length
  const named = await run('Send me the report on Slack','slack.dm',{to:'Andrew Owner',text:'x'})
  assert.equal(named.outcome,'failed')
  assert.match(named.summary,/send to me/)
  assert.equal(calls.length,before,'A display-name match never becomes a self DM')
})

test('the paired Slack DM can post to a channel and message people, but another Slack conversation cannot', async t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-slack-dm-tools-'))
  const pack = new Pack(join(root,'packs'),uuid(),'Team')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true});bindDiagnostics(async()=>{throw Error('unbound')})})
  const home = pack.agent('HathBot','Lead','H',{provider:'ollama',model:'fixture'})
  const thread = slackConversation(pack,'T123',home)
  const calls: {op:string,args:Record<string,any>}[] = []
  bindDiagnostics(async (op,args)=>{
    calls.push({op,args})
    return op==='slackChannelPost' ? {channel:'C0HATHBOT1',ts:'1.2',permalink:'https://app.slack.com/archives/C0HATHBOT1/p12',duplicate:false}
      : {user:'U0MATT0001',channel:'D0MATT0001',ts:'1.3'}
  })
  async function run(tool: 'slack.dm'|'slack.post', args: unknown, owner: boolean) {
    const id = acceptConversationMessage(pack,thread,uuid(),'Send this on Slack',{},true).id
    if (owner) pack.run("update events set body=json_set(body,'$.slackOwnerDM',1) where task=? and author='owner'",id)
    pack.run("update tasks set state='running' where id=?",id)
    const segment = uuid()
    pack.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",segment,thread,id)
    try { return await invoke(pack,agentPrincipal(pack,pack.one('select * from tasks where id=?',id),segment),tool,args) }
    finally { pack.run("update tasks set state='completed' where id=?",id) }
  }
  const post = {channel:'C0HATHBOT1',text:'Hello'}, dm = {to:'U0MATT0001',text:'Hello'}
  assert.equal((await run('slack.post',post,false)).outcome,'denied')
  assert.equal((await run('slack.dm',dm,false)).outcome,'denied')
  assert.equal(calls.length,0)
  const posted = await run('slack.post',post,true)
  assert.equal(posted.outcome,'ok',posted.summary)
  assert.equal(calls[0].args.scope.home,home)
  assert.equal((await run('slack.dm',dm,true)).outcome,'ok')
})
