import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomUUID as uuid } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { Engine } from '../runtime/engine.ts'
import { telegramOwnerMessage, telegramOwnerReplies } from '../runtime/telegram-owner.ts'
import { pageAccessFor, publishPage, revokePage, setPageAccess } from '../runtime/pages.ts'
import { assignPageLead, pageInteract } from '../runtime/page-interactions.ts'
import { requestedConfidentiality, requestedWolfpage, typedPage } from '../runtime/wolfpage.ts'
import { ownerReportDirective } from '../runtime/owner-report-page.ts'
import { packQuery, packSchema } from '../runtime/pack-query.ts'
import { roleFor } from '../server/roles.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { wolfpageRequest } from '../runtime/report-intent.ts'
import { pageJson, pageMarkdown, pageHtml } from '../server/pages/render.ts'

const binding = {provider:'ollama',model:'fixture'} as const
const plan = '# Room attribution\n\nAttribute signed requests to the resolved room.\n\n## Steps\n1. Record identifiers\n2. Sum visits\n\n## Decisions\n- Choose a launch date'
const poll = '# Which path first?\n\n## Choices\n- Mobile\n- CLI'
function fixture(t: TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'wolfpage-'))
  let p=new Pack(dir,uuid(),'Factory')
  const thread=p.agent('Briar','Guide testing','B',binding)
  const member=p.one('select owner from threads where id=?',thread).owner
  const reopen=()=>{
    p.db.close()
    p=new Pack(dir,p.id,'Factory')
    return p
  }
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  return {p,thread,member,reopen}
}
async function run(p:Pack,text:string) {
  const engine=new Engine(new Set([p]),async()=>{
    const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({
      id:uuid(),object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk({role:'assistant',content:text},null)+chunk({},'stop')+'data: [DONE]\n\n'}
  })
  const task=p.claim()!
  await engine.run(p,task,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',task.id).state,'completed',JSON.stringify(p.rows("select kind,body from events where task=? order by rowid desc limit 3",task.id)))
}
const reader=(subject:string,owner=false)=>({ownerPage:false as const,viewer:{subject,provider:'github' as const,login:subject},owner})

test('verified Telegram owner gets a private Wolfplan link on the originating turn, with no plan text or guest elevation',async t=>{
  const {p,member}=fixture(t)
  const request='Wanna scope this out?? Come back with a Wolfpage plan'
  assert.equal(ownerReportDirective(request),'page')
  const scope={source:'telegram:123:212',repository:'example/widgets',member}
  const key=uuid()
  const origin=telegramOwnerMessage(p,scope,key,request)
  await run(p,plan)
  const page=p.one('select * from pages')
  assert.deepEqual(pageAccessFor(p,page.token),{mode:'signed-in',allow:[]})
  assert.deepEqual(JSON.parse(page.body).plan,{steps:['Record identifiers','Sum visits'],decisions:['Choose a launch date']})
  assert.equal(telegramOwnerMessage(p,scope,key,request),origin)
  const replies=telegramOwnerReplies(p,scope,[origin])
  assert.equal(replies.length,1)
  assert.ok(replies[0].text.includes('/p/'+page.token))
  assert.doesNotMatch(replies[0].text,/room|identifiers|launch date/i)
  assert.equal(p.rows('select * from pages').length,1)
  const guest=telegramOwnerMessage(p,{...scope,level:'read'},uuid(),request)
  const task=p.one('select t.* from tasks t join events e on t.id=e.task where e.id=?',guest)
  assert.equal(requestedWolfpage(p,{id:task.id,root:task.root,owner:task.owner,thread:task.thread}),undefined)
})

test('personal chat delivers a single signed-in Wolfpoll, with clean HTML and Markdown',async t=>{
  const {p,thread}=fixture(t)
  const request='omg lets also make a wolfpoll!!!!'
  const result=p.tx(()=>acceptConversationMessage(p,thread,uuid(),request,{connectedOwner:true}))
  assert.equal(result.worker,true)
  p.tx(()=>trackConversationWork(p,thread,result.id,request))
  await run(p,poll)
  const row=p.one('select * from pages')
  const body=JSON.parse(row.body)
  assert.deepEqual(body.poll.choices,['Mobile','CLI'])
  assert.deepEqual(pageAccessFor(p,row.token),{mode:'signed-in',allow:[]})
  assert.equal(p.rows('select * from owner_report_pages').length,0)
  const page={...body,token:row.token,author:'Briar',published:Date.now()}
  const links={url:'https://example.test',markdown:'',json:''}
  assert.match(pageHtml(page,links,'test',true),/data-choice="1"/)
  assert.match(pageMarkdown(page,links),/Wolfpoll[\s\S]*Mobile/)
  assert.equal(typedPage('poll',poll.replace('CLI','mobile')),undefined)
  assert.equal(typedPage('poll','Please give me the choices'),undefined)
  assert.equal(ownerReportDirective('Please do not create a Wolfpoll'),undefined)
  assert.equal(ownerReportDirective('Explain the word "Wolfplan"'),undefined)
})

test('voting persists across restart, prevents stale retries, hides identities and respects closing and revocation',async t=>{
  const f=fixture(t)
  let p=f.p
  const {token}=publishPage(p,f.member,null,typedPage('poll',poll))
  const act=(id:string,action:object)=>pageInteract(p,token,reader(id,id==='owner'),action,async()=>assert.fail())
  const vote={action:'vote',key:uuid(),choice:0}
  await assert.rejects(act('ada',vote))
  setPageAccess(p,token,{mode:'signed-in',allow:['github:ada','github:bob']})
  await act('ada',vote)
  await act('bob',{...vote,key:uuid()})
  await act('ada',{...vote,key:uuid(),choice:1})
  p=f.reopen()
  const state=await act('ada',vote)
  assert.ok('poll' in state)
  assert.deepEqual(state.poll,{closed:false,canClose:false,choice:1,counts:[1,1]})
  assert.doesNotMatch(JSON.stringify(state),/\b(?:ada|bob)\b|github/)
  await assert.rejects(act('ada',{...vote,choice:1}))
  await assert.rejects(act('ada',{...vote,key:uuid(),choice:2}))
  const close={action:'close',key:uuid()}
  await assert.rejects(act('bob',close))
  await act('owner',close)
  await act('owner',close)
  await assert.rejects(act('ada',{...vote,key:uuid()}))
  revokePage(p,token)
  await assert.rejects(act('owner',{action:'read'}))
})

test('an earlier mention cannot override a confidential creation request in personal chat', async t=>{
  const {p,thread}=fixture(t)
  const request='Wolfpoll is the format. Come back with a confidential Wolfpoll'
  const result=p.tx(()=>acceptConversationMessage(p,thread,uuid(),request,{connectedOwner:true}))
  p.tx(()=>trackConversationWork(p,thread,result.id,request))
  await run(p,poll)
  const body=JSON.parse(p.one('select body from pages').body)
  assert.equal(body.confidential,true)
  assert.equal(body.poll.question,'Which path first?')
})

test('a standard preview requires an explicit creation modifier for a Wolfplan',()=>{
  assert.equal(requestedConfidentiality('Make a confidential Wolfpoll. Make a non-confidential Wolfpoll'),true)
  assert.equal(requestedConfidentiality('Make a Wolfpoll. Keep it confidential.'),true)
  assert.equal(requestedConfidentiality('The Wolfplan is first. Make a confidential Wolfpoll.'),true)
  assert.equal(requestedConfidentiality('Make a Wolfplan. Non-confidential Wolfplan is just a label.'),undefined)
  assert.equal(requestedConfidentiality('Make a Wolfplan discussing “standard preview” or non-confidential projects'),undefined)
  assert.equal(requestedConfidentiality('Make a Wolfplan about what users mean by "not confidential"'),undefined)
  assert.equal(requestedConfidentiality('Please make a non-confidential Wolfplan about reports'),false)
  assert.equal(requestedConfidentiality('Draft a confidential Wolfpoll for a choice'),true)
  assert.equal(requestedConfidentiality('Come back with a confidential Wolfpoll'),true)
  assert.equal(requestedConfidentiality('Please put it into a confidential Wolfpoll'),true)
  assert.equal(requestedConfidentiality('Make a Wolfplan. Explain “Make a non-confidential Wolfplan”'),undefined)
  assert.equal(ownerReportDirective('Make a non-confidential Wolfplan'), 'page')
})

test('private discussion follows the active lead, preserves just this reader’s history and rechecks access',async t=>{
  const {p,member}=fixture(t)
  const {token}=publishPage(p,member,null,typedPage('plan',plan),{mode:'signed-in',allow:['github:ada','github:bob']})
  const other=p.one('select owner from threads where id=?',p.agent('Lens','Review','L',binding)).owner
  const ask={action:'ask',key:uuid(),text:'What should I record?'}
  const read={action:'read'}
  const never=async()=>assert.fail('duplicate turn')
  const first=await pageInteract(p,token,reader('ada'),ask,async req=>{
    assert.equal(req.member,member)
    assert.match(req.page,/Sum visits/)
    assert.equal(req.history.length,0)
    return 'Record identifiers'
  })
  assert.equal(first.messages.length,1)
  assert.deepEqual(first,await pageInteract(p,token,reader('ada'),ask,never))
  assert.deepEqual((await pageInteract(p,token,reader('bob'),read,never)).messages,[])
  assignPageLead(p,token,other)
  const next=await pageInteract(p,token,reader('ada'),{...ask,key:uuid(),text:'Why?'},async req=>{
    assert.equal(req.member,other)
    assert.equal(req.history.length,0)
    return 'To identify rooms.'
  })
  assert.equal(next.messages[0].author,'Lens')
  await assert.rejects(pageInteract(p,token,reader('ada'),{...ask,key:uuid()},async()=>{
    setPageAccess(p,token,{mode:'signed-in',allow:[]})
    return 'Do not deliver'
  }))
  assert.equal(p.rows('select * from page_dialogue where answer is not null').length,2)
  assert.deepEqual((await packQuery(p,'select body,access,title from pages')).rows,[{body:null,access:null,title:null}])
  for(const name of ['page_notes', 'page_leads','page_turns','page_work','page_inbox','page_embeds','page_rooms','page_dialogue','page_ballots','page_actions']){
    await assert.rejects(packQuery(p,'select * from '+name))
    assert.ok(!packSchema(p).tables.some(table=>table.table===name))
  }
  assert.equal(roleFor('ownerPageAsk'),'admin')
  assert.equal(roleFor('pageLeadSet'),'admin')
  assert.ok(!runtimeCommands.has('hostedPageInteract'))
})

const release = `# A better handoff

The builder receives a copy of the original brief.

## Version
v1.2.3

## Status
Rolling out

## What changed
1. Keep the **original brief**.
2. Preserve the caption.

## Verification
- Sent a file in a disposable Pack.

## Next steps
- Confirm receipt in production.`

test('a personal request creates one signed-in WolfRelease with the rollout and evidence in each format',async t=>{
  const f=fixture(t)
  const {p,thread}=f
  const request='can i get a wolfrelease page? ltes make that a new wolfpage template.'
  for (const text of [request,'Make a WolfRelease for the Telegram fixes','Create a WolfPage release for v1.2.3']) {
    assert.equal(wolfpageRequest(text),'release')
    assert.equal(ownerReportDirective(text),'page')
  }
  for (const text of ['What is a WolfRelease?', 'Do not make a WolfRelease','Explain "Make a WolfRelease"','> Make a WolfRelease','Please release this']) {
    assert.equal(wolfpageRequest(text),undefined)
  }
  const result=p.tx(()=>acceptConversationMessage(p,thread,uuid(),request,{connectedOwner:true}))
  assert.equal(result.worker,true)
  p.tx(()=>trackConversationWork(p,thread,result.id,request))
  await run(p,release+'\n\n## Limits\nNo receipt yet.')
  const saved=f.reopen()
  assert.equal(saved.rows('select * from pages').length,1)
  assert.equal(saved.rows('select * from owner_report_pages').length,0)
  const row=saved.one('select * from pages')
  assert.deepEqual(pageAccessFor(saved,row.token),{mode:'signed-in',allow:[]})
  const body=JSON.parse(row.body)
  assert.equal(body.confidential,true)
  assert.deepEqual(body.sections,[{heading:'Limits',body:'No receipt yet.'}])
  assert.deepEqual(body.release,{version:'v1.2.3',status:'rolling out',changes:['Keep the **original brief**.','Preserve the caption.'],
    verification:['Sent a file in a disposable Pack.'],next:['Confirm receipt in production.']})
  const page={...body,token:row.token,author:'Briar',published:Date.now()}
  const links={url:'https://example.test',markdown:'',json:''}
  assert.deepEqual(pageJson(page,links).release,body.release)
  for(const output of [pageHtml(page,links,'test',true),pageMarkdown(page,links)]) {
    for(const text of ['WolfRelease','rolling out','v1.2.3','original brief','disposable Pack','Confirm receipt','No receipt yet.']) assert.ok(output.includes(text),text)
  }
})

test('WolfRelease keeps unknown rollout states honest, requires evidence and rejects mixed templates',t=>{
  const {p,member}=fixture(t)
  const minimal=typedPage('release',release.replace(/## Version[\s\S]*?## What/,'## What').split('## Next')[0])
  assert.ok(minimal)
  assert.equal(minimal.release?.status,'unconfirmed')
  assert.deepEqual(minimal.sections,[])
  const unchecked=typedPage('release',release.replace('- Sent a file','- [ ] Send a file'))
  assert.deepEqual(unchecked?.release?.verification,['[ ] Send a file in a disposable Pack.'])
  const page=publishPage(p,member,null,minimal)
  assert.deepEqual(page.access,{mode:'signed-in',allow:[]})
  assert.throws(()=>publishPage(p,member,null,{...minimal,plan:{steps:['Do it'],decisions:[]}}))
  assert.throws(()=>publishPage(p,member,null,{...minimal,poll:{question:'Vote?',choices:['Y','N']}}))
  assert.throws(()=>publishPage(p,member,null,{...minimal,release:undefined}))
  for (const text of [release.split('## Verification')[0],release.replace('Rolling out','merged'),
    release+'\n\n## Status\nLive',release.replace('## Next steps','Except in production.\n\n## Next steps')]) {
    assert.equal(typedPage('release',text),undefined)
  }
})

test('Telegram gets a single WolfRelease link without the release contents',async t=>{
  const {p,member}=fixture(t)
  const scope={source:'telegram:123:212',repository:'example/widgets',member}
  const key=uuid()
  const request='Make an owner-only WolfRelease for the last deploy. Do not deploy anything.'
  const origin=telegramOwnerMessage(p,scope,key,request)
  await run(p,release)
  assert.equal(telegramOwnerMessage(p,scope,key,request),origin)
  const replies=telegramOwnerReplies(p,scope,[origin])
  assert.equal(replies.length,1)
  const row=p.one('select * from pages')
  assert.ok(replies[0].text.includes('/p/'+row.token))
  assert.match(replies[0].text,/WolfRelease/)
  assert.doesNotMatch(replies[0].text,/brief|caption|v1\.2\.3/)
  assert.equal(JSON.parse(row.body).confidential,true)
})

test('a deployment veto keeps the private Page request and a publication veto cancels it',()=>{
  for (const text of [
    'Make a WolfRelease for the last deploy. Do not deploy anything.',
    "Make a WolfRelease for the last deploy, but don't deploy.",
    'Do not deploy. Create an owner-only WolfRelease.',
    'I want a WolfRelease for the last deploy.',
    'Do not deploy anything\nMake a WolfRelease',
    'Make a WolfRelease. Don’t deploy it.',
    'Make a WolfRelease. Don’t deploy yet.',
  ]) {
    assert.equal(wolfpageRequest(text),'release',text)
    assert.equal(ownerReportDirective(text),'page',text)
  }
  assert.equal(requestedConfidentiality('Create an owner-only non-confidential WolfRelease.'),true)
  for(const text of [
    'I want the WolfRelease page to load faster',
    'I want the Wolfplan template to support dark mode',
    'I want the Wolfpoll deleted',
    'Do not make a WolfRelease. Do not deploy.',
    'Make a WolfRelease. Do not deploy or publish it.',
    'Make a WolfRelease, but don’t save it. Do not deploy.',
    'Make a WolfRelease. Do not deploy. Chat only.',
    'Do not deploy. “Make a WolfRelease.”',
  ]) assert.equal(wolfpageRequest(text),undefined,text)
})
