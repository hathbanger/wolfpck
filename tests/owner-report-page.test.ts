import test from 'node:test'
import { commandSpec } from '../runtime/command-surface.ts'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Pack } from '../runtime/store.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { Engine } from '../runtime/engine.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { captureOwnerReportReply, ownerPageOutcome, ownerReportDelivery, ownerReportDirective, ownerReportReceiptOnly, readOwnerReportPage } from '../runtime/owner-report-page.ts'
import { packQuery } from '../runtime/pack-query.ts'
import { listPages, publishOwnerPage, publishPage } from '../runtime/pages.ts'
import { reportNotifications } from '../runtime/report-notifications.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { chiefChat, chiefConnectorMessage, chiefConnectorReplies, chiefMessage, setupCommandCenter } from '../runtime/command-center.ts'
import { slackReplyParts } from '../server/slack-format.ts'
import { apiRoutes } from '../server/api.ts'
import { router, type Req, type Res } from '../server/http.ts'

const binding = { provider: 'ollama', model: 'owner-report-fixture' } as const

function workerReply(text: string) {
  const chunk = (delta: object, finish_reason: string | null) =>
    'data: ' +
    JSON.stringify({
      id: uuid(),
      object: 'chat.completion.chunk',
      created: 1,
      model: binding.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) +
    '\n\n'
  return {
    type: 'text/event-stream',
    content:
      chunk({ role: 'assistant', content: text }, null) +
      chunk({}, 'stop') +
      'data: [DONE]\n\n',
  }
}

test('owner Page completion preserves the entire result and one chat reply in the original task', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-owner-page-'))
  const p = new Pack(dir, uuid(), 'Factory default with no saved preference')
  const outside = new Pack(dir, uuid(), 'Unrelated Pack')
  t.after(() => { p.db.close(); outside.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = p.agent('New Agent','Assistant','A',binding)
  const reportFeed=reportNotifications(), messages=desktopMessages()
  reportFeed.watch(p);messages.watch(p)
  const request = 'Give me a report on yesterday’s rollout.'
  const original = p.tx(() => acceptConversationMessage(p,thread,uuid(),request,{connectedOwner:true}))
  assert.equal(original.worker,true)
  p.tx(() => trackConversationWork(p,thread,original.id,request))
  const late = p.tx(() => acceptConversationMessage(p,thread,uuid(),'Do this one in a page plz.',{connectedOwner:true}))
  assert.equal(late.worker,false)
  const task = p.tx(()=>p.claim())!
  const full = '# Rollout report\n\n' + Array.from({length:44},(_,index)=>`- Verified finding ${index} from the rollout fixture.`).join('\n')
  const engine = new Engine(new Set([p]),async () => workerReply(full))
  await engine.run(p,task,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',task.id).state,'completed')
  assert.equal(p.rows('select id from tasks where thread=?',thread).length,1)
  const replies = p.rows("select body from events where task=? and author=? and kind='text'",task.id,task.owner)
  assert.equal(replies.length,1)
  const reply = JSON.parse(replies[0].body)
  assert.match(reply.text,/^\[Open the full result on your Wolfpack Page\]/)
  const page = readOwnerReportPage(p,reply.ownerPage)!
  assert.equal(page.task,task.id)
  assert.equal(page.root,task.root)
  assert.equal(page.segment,reply.segment)
  assert.notEqual(page.source,late.id)
  assert.equal(page.result,full)
  assert.equal(readOwnerReportPage(outside,reply.ownerPage),undefined)
  assert.deepEqual(listPages(p),[])
  const delivery=reportFeed.collect(p)
  assert.equal(delivery.length,1)
  assert.equal(delivery[0].token,page.id)
  assert.equal(delivery[0].notice.thread,thread)
  assert.equal(delivery[0].notice.event,p.one("select id from events where task=? and author=? and kind='text'",task.id,task.owner).id)
  assert.ok(!JSON.stringify(delivery[0].notice).includes(page.id))
  reportFeed.acknowledge(p,page.id)
  assert.equal(messages.collect(p).find(n=>n.event===delivery[0].notice.event)?.push,false)
  assert.deepEqual(reportNotifications().collect(p),[])
  const inline=p.tx(()=>acceptConversationMessage(p,thread,uuid(),'Could you just paste that?',{
    replyTo:delivery[0].notice.event,connectedOwner:true,
  }))
  assert.equal(inline.worker,false)
  const copied=JSON.parse(p.one("select body from events where task=? and author=? and json_extract(body,'$.selectedResult')=?",task.id,task.owner,delivery[0].notice.event).body)
  assert.equal(copied.text,full)
  assert.equal(copied.ownerPage,undefined)
  assert.deepEqual(reportNotifications().collect(p),[])
  await assert.rejects(packQuery(p,'select result from owner_report_pages'),/authorized read-only query/)

  const scope = { thread }
  assert.deepEqual(readOwnerReportPage(p, page.id, scope), page)
  assert.equal(readOwnerReportPage(outside, page.id, scope), undefined)
  assert.equal(readOwnerReportPage(p, page.id, { thread: uuid() }), undefined)

  const sourceBody = p.one('select body from events where id=?', page.source).body
  p.run("update events set body=json_remove(body,'$.ownerReportAuthorized') where id=?", page.source)
  assert.equal(readOwnerReportPage(p, page.id, scope), undefined)
  assert.equal(readOwnerReportPage(p, page.id)?.result, full, 'legacy desktop read remains compatible')
  p.run("update events set body=json_set(body,'$.chiefConnector','slack:TTEST123:UOWNER123') where id=?",page.source)
  assert.equal(readOwnerReportPage(p,page.id,scope),undefined,'a connector marker in another Pack is insufficient')
  p.run('update events set body=? where id=?', sourceBody, page.source)

  p.run('insert into hidden_messages values(?)', page.source)
  assert.equal(readOwnerReportPage(p, page.id, scope), undefined)
  p.run('delete from hidden_messages where event=?', page.source)
  p.run('insert into source_context values(?,?,?,?)', page.segment, 'missing-doc', 'expired-version', 'Fixture')
  assert.equal(readOwnerReportPage(p, page.id, scope), undefined)

})

for (const fixture of [
  {label:'a short non-report stays in chat',request:'What is the deployment status?',result:'Deploy is healthy.',deliver:false,blocked:false},
  {label:'an explicitly requested short report still gets an authenticated Page',request:'Give me a short report on our latest Workshop improvement-pulse status. Return the complete result on an authenticated Wolfpack Page.',result:'Outcome: The latest check completed.\n\nTen checks recorded.',deliver:true,blocked:false},
  {label:'a concise report explicitly requested in chat stays there',request:'Give me a concise report on the deployment in chat only.',result:'Deploy is healthy.',deliver:false,blocked:false},
  {label:'simple image extraction in two code blocks stays in chat even above the Page threshold',request:'wat up chief simple request, will you grab all the sentences out of this pic and all the actions and separate them into two code blocks',result:'**Sentences**\n```text\n'+'Fixture sentence was extracted. '.repeat(60)+'\n```\n**Actions**\n```text\n'+'Fixture action was extracted. '.repeat(60)+'\n```',deliver:false,blocked:false},
  {label:'an explicit authenticated Page can still contain two code blocks',request:'Give me a report in two code blocks on an authenticated Wolfpack Page.',result:'**Sentences**\n```text\nFixture sentence.\n```\n**Actions**\n```text\nFixture action.\n```',deliver:true,blocked:false},
  {label:'explicit detail stays in chat',request:'Give me a report on the deployment and put it in chat only.',result:'Verified stage. '.repeat(130).trim(),deliver:false,blocked:false},
  {label:'a long comparison stays in chat without a report request',request:'Compare both rollout plans.',result:'Verified stage. '.repeat(130).trim(),deliver:false,blocked:false},
  {label:'moving a long reply into chat keeps credentials private',request:'Compare both rollout plans.',result:'Stage passed. '.repeat(130)+'Bearer example.invalidValue',expected:'Stage passed. '.repeat(130)+'[redacted]',deliver:false,blocked:false},
  {label:'an explicit question about outstanding work gets the direct answer',request:'Which checks have you not run?',result:'I haven’t run the Mac tests.',deliver:false,blocked:false},
  {label:'a failed Page save blocks completion without echoing the result',request:'Give me a report on the deployment.',result:'Fixture: Bearer ' + 'example.invalidValue',deliver:false,blocked:true},
]) test(fixture.label, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-page-policy-'))
  const p = new Pack(dir, uuid(), 'Report policy')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = p.agent('Worker','Assistant','W',binding)
  const accepted = p.tx(() => acceptConversationMessage(p,thread,uuid(),fixture.request,{fresh:true,connectedOwner:true}))
  const task = p.tx(()=>p.claim())!
  assert.equal(task.id,accepted.id)
  const engine = new Engine(new Set([p]),async () => workerReply(fixture.result))
  await engine.run(p,task,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',task.id).state,fixture.blocked?'blocked':'completed')
  const reply = JSON.parse(p.one("select body from events where task=? and author=? and kind='text'",task.id,task.owner).body)
  assert.equal(!!reply.ownerPage,fixture.deliver)
  if (fixture.deliver) assert.equal(readOwnerReportPage(p,reply.ownerPage)?.result,fixture.result)
  if (fixture.blocked) assert.match(reply.text,/No report was delivered/)
  if (!fixture.blocked && !fixture.deliver) {
    assert.equal(reply.text,fixture.expected ?? fixture.result)
    assert.equal(p.rows('select 1 from owner_report_pages where task=?',task.id).length,0)
  }
})

test('Chief keeps requested two-block output in the chat and can return an exact selected Page without another task', async t => {
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-chief-inline-report-'))
  const packs=new Set<Pack>()
  const center=setupCommandCenter(dir,packs), chief=chiefChat(center)!
  t.after(()=>{for(const p of packs)p.db.close();rmSync(dir,{recursive:true,force:true})})
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const content='**Sentences**\n```text\n'+'Fixture sentence was extracted. '.repeat(60)+'\n```\n**Actions**\n```text\n'+'Fixture action was extracted. '.repeat(60)+'\n```'
  const run=async(text:string)=>{
    const id=center.tx(()=>chiefMessage(center,chief.thread,uuid(),text,{ownerComposer:true,reportAuthorized:true}))
    const engine=new Engine(packs,async()=>workerReply(content))
    await engine.run(center,center.claim()!,new AbortController())
    return {id,event:center.one("select id,body from events where task=? and author=? and kind='text'",id,chief.member)}
  }
  const simple=await run('wat up chief simple request, will you grab all the sentences out of this pic and all the actions and separate them into two code blocks')
  assert.equal(JSON.parse(simple.event.body).text,content)
  assert.equal(center.rows('select id from owner_report_pages where task=?',simple.id).length,0)
  const published=await run('Give me a report on an authenticated Wolfpack Page.')
  const saved=JSON.parse(published.event.body).ownerPage
  assert.equal(readOwnerReportPage(center,saved,{thread:chief.thread})?.result,content)
  const count=center.one('select count(*) n from tasks where thread=?',chief.thread).n
  const key=uuid(),text='Please put your exact two saved code blocks of sentences and actions here in this chat only.'
  const replay=()=>center.tx(()=>chiefMessage(center,chief.thread,key,text,{replyTo:published.event.id,ownerComposer:true,reportAuthorized:true}))
  assert.equal(replay(),published.id)
  assert.equal(replay(),published.id)
  assert.equal(center.one('select count(*) n from tasks where thread=?',chief.thread).n,count)
  const inline=center.rows("select body from events where task=? and author=? and json_extract(body,'$.selectedResult')=?",published.id,chief.member,published.event.id)
  assert.equal(inline.length,1)
  assert.equal(JSON.parse(inline[0].body).text,content)
  assert.equal(JSON.parse(inline[0].body).ownerPage,undefined)
  assert.equal(center.rows('select id from owner_report_pages where task=?',published.id).length,1)
  // An unauthenticated or hidden original receipt cannot replay the Page.
  const denied=center.tx(()=>chiefMessage(center,chief.thread,uuid(),text,{replyTo:published.event.id,ownerComposer:true,reportAuthorized:false}))
  assert.notEqual(denied,published.id)
  assert.equal(center.rows("select 1 from events where task=? and author=? and kind='text'",denied,chief.member).length,0)
  const revise=center.tx(()=>chiefMessage(center,chief.thread,uuid(),'Please show me that here with the dates corrected.',{replyTo:published.event.id,ownerComposer:true,reportAuthorized:true}))
  assert.notEqual(revise,published.id)
  assert.equal(center.rows("select 1 from events where task=? and author=? and kind='text'",revise,chief.member).length,0)
})

test('Chief answers quick Slack requests inline and returns a saved same-thread report without another model call', async t => {
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-chief-slack-inline-'))
  const packs=new Set<Pack>()
  const center=setupCommandCenter(dir,packs), chief=chiefChat(center)!
  t.after(()=>{for(const p of packs)p.db.close();rmSync(dir,{recursive:true,force:true})})
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const fetch=globalThis.fetch
  t.mock.method(globalThis,'fetch',async (input:RequestInfo|URL,init?:RequestInit)=>{
    if (String(input).endsWith('/api/show')) return Response.json({capabilities:['completion','vision']})
    if (String(input).endsWith('/api/ps')) return Response.json({models:[]})
    return fetch(input,init)
  })
  const sentences='Fixture sentence was extracted.\n'.repeat(90).trimEnd()
  const actions='Fixture action was extracted.\n'.repeat(90).trimEnd()
  const content='**Sentences**\n```text\n'+sentences+'\n```\n**Actions**\n```text\n'+actions+'\n```'
  const source='slack:TTEST123:UOWNER123'
  const run=async(origin:string,reply:string,expectModel=true)=>{
    const task=center.claim()!
    assert.equal(task.id,center.one('select task from events where id=?',origin).task)
    let calls=0
    await new Engine(packs,async(_op,args)=>{
      calls++
      assert.match(String(args.body),/do it yourself and return the requested result immediately/)
      return workerReply(reply)
    }).run(center,task,new AbortController())
    assert.equal(center.one('select state from tasks where id=?',task.id).state,'completed',JSON.stringify(center.rows("select body from events where task=? and kind='error'",task.id)))
    assert.equal(calls,expectModel?1:0)
    return {task,reply:chiefConnectorReplies(center,source,[origin])}
  }
  const quick=chiefConnectorMessage(center,source,uuid(),'What does this screenshot say?',undefined,[{
    name:'slack-image.png',bytes:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2wAAAABJRU5ErkJggg==',
  }])
  const direct=await run(quick,content)
  assert.equal(direct.reply[0].text,content)
  assert.equal(center.rows('select id from owner_report_pages where task=?',direct.task.id).length,0)
  const actualBlocks=slackReplyParts(direct.reply[0].text).flatMap(part=>part.blocks.flatMap(block=>
    block.type==='rich_text' ? block.elements.flatMap(element=>element.type==='rich_text_preformatted' ? element.elements.map(fragment=>fragment.text) : []) : []))
  assert.equal(actualBlocks.join(''),sentences+actions)
  const pageOrigin=chiefConnectorMessage(center,source,uuid(),'Give me a report on an authenticated Wolfpack Page.')
  const page=await run(pageOrigin,content)
  assert.equal(page.reply[0].text,content)
  assert.equal(center.rows('select id from owner_report_pages where task=?',page.task.id).length,1)
  const key=uuid(), request='Could you just paste that?'
  const followup=chiefConnectorMessage(center,source,key,request,pageOrigin)
  assert.equal(chiefConnectorMessage(center,source,key,request,pageOrigin),followup)
  const recovered=await run(followup,'Model must not reconstruct the saved result.',false)
  assert.equal(recovered.reply[0].text,content)
  assert.equal(center.rows('select id from owner_report_pages where task=?',recovered.task.id).length,0)
  const structured = '42 of 45 Atlas smoke checks passed.\n\n**Evidence:** Two validation checks timed out and one formatting check failed.\n\n**Impact:** No production impact was measured.\n\n**Next steps:** Rerun the timeout cases and inspect the formatting diff.'
  const receiptRequest = 'For this fictional Atlas smoke test, write a short report on an authenticated Wolfpack Page with four sections. In this Slack thread, initially send just a one-line outcome and confirmation that the report is saved. I will ask for the complete text separately.'
  const receiptOrigin=chiefConnectorMessage(center,source,uuid(),receiptRequest)
  const receipt=await run(receiptOrigin,structured)
  assert.equal(receipt.reply[0].text,'42 of 45 Atlas smoke checks passed. Saved to your Wolfpack Page.')
  const receiptPage=center.one('select id from owner_report_pages where task=?',receipt.task.id).id
  assert.equal(readOwnerReportPage(center,receiptPage,{thread:chief.thread})?.result,structured)
  const copyOrigin=chiefConnectorMessage(center,source,uuid(),request,receiptOrigin)
  const copy=await run(copyOrigin,'Model must not reconstruct the saved result.',false)
  assert.equal(copy.reply[0].text,structured)
  assert.equal(center.rows('select id from owner_report_pages where task=?',copy.task.id).length,0)
  const linkOrigin=chiefConnectorMessage(center,source,uuid(),'Write a short report on a private Wolfpack Page. Send just the link.')
  const linkReply=await run(linkOrigin,structured)
  assert.equal(linkReply.reply[0].text,'Open your saved Page in Chief’s Wolfpack chat.')
  assert.deepEqual(chiefConnectorReplies(center,'slack:TOTHER:UOWNER123',[receiptOrigin,copyOrigin]),[])
  const noPageOrigin=chiefConnectorMessage(center,source,uuid(),'Write a short report in this chat only. Do not create a private Wolfpack Page. Reply with only a short summary.')
  const noPage=await run(noPageOrigin,'Short inline summary.')
  assert.equal(noPage.reply[0].text,'Short inline summary.')
  assert.equal(center.rows('select id from owner_report_pages where task=?',noPage.task.id).length,0)
  const revise=chiefConnectorMessage(center,source,uuid(),'Please show me that here with the dates corrected.',pageOrigin)
  assert.equal((await run(revise,'Corrected dates.')).reply[0].text,'Corrected dates.')
  assert.deepEqual(chiefConnectorReplies(center,'slack:TOTHER:UOWNER123',[pageOrigin,followup]),[])
  const wrongSource='slack:TOTHER:UOWNER123'
  const unauthorized=chiefConnectorMessage(center,wrongSource,uuid(),request,pageOrigin)
  const denied=await run(unauthorized,'I need the relevant context.')
  assert.deepEqual(denied.reply,[])
  assert.equal(chiefConnectorReplies(center,wrongSource,[unauthorized])[0].text,'I need the relevant context.')
})

test('contextual report requests preserve explicit chat and private Page delivery directives', () => {
  assert.equal(ownerReportDirective('For this rollout, write a short report on an authenticated Wolfpack Page.'),'page')
  assert.equal(ownerReportDirective('Using the supplied facts, prepare a report on a private Wolfpack Page. Reply with only a short summary in this chat.'),'page')
  assert.equal(ownerReportDirective('For this rollout, write a short report in chat only.'),'chat')
  assert.equal(ownerReportDirective('Write a short report in this chat only. Do not create a private Wolfpack Page. Reply with only a short summary.'),'chat')
  assert.equal(ownerReportDirective('Write a short report. Never create an authenticated Wolfpack Page. Reply with only a short summary.'),'chat')
  assert.equal(ownerReportDirective('Write a short report on a private Wolfpack Page. Do not create a public Wolfpack Page.'),'page')
  assert.equal(ownerReportDirective('Given these results, do not write a report.'),undefined)
  assert.equal(ownerReportDirective('For this translation exercise, translate "write a report on a Wolfpack Page".'),undefined)
  assert.equal(ownerReportReceiptOnly('In this Slack thread, initially send just a one-line outcome.'),true)
  assert.equal(ownerReportReceiptOnly('Don’t send just the link; send only a short summary here.'),true)
  assert.equal(ownerReportReceiptOnly('Send only a short summary here. Actually, just the link.'),false)
  assert.equal(ownerReportReceiptOnly('Do not send just a one-line outcome; send the full report.'),false)
  assert.equal(ownerReportReceiptOnly('Translate "send only a short summary".'),false)
  assert.equal(ownerReportReceiptOnly('Document that the supervisor asked to send only a short summary.'),false)
})

for (const source of ['slack:TTEST123:UOWNER123','telegram:123:456']) test(`Chief's pinned ${source.split(':')[0]} owner report is readable by the owner device and notifies once`,async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-chief-connector-page-'))
  const packs=new Set<Pack>()
  const center=setupCommandCenter(dir,packs),chief=chiefChat(center)!
  t.after(()=>{for(const p of packs)p.db.close();rmSync(dir,{recursive:true,force:true})})
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const feed=reportNotifications();feed.watch(center)
  const origin=chiefConnectorMessage(center,source,uuid(),'Give me a short report on an authenticated Wolfpack Page.')
  const task=center.claim()!
  const content='Outcome: Eighteen of twenty fixture tests passed.\n\nTwo fixture failures were payment parsing and token validation.'
  await new Engine(packs,async()=>workerReply(content)).run(center,task,new AbortController())
  assert.equal(center.one('select state from tasks where id=?',task.id).state,'completed')
  const reply=chiefConnectorReplies(center,source,[origin])[0]
  assert.equal(reply.text,content)
  const id=center.one('select id from owner_report_pages where task=?',task.id).id
  assert.equal(readOwnerReportPage(center,id,{thread:chief.thread})?.result,content)
  assert.equal(readOwnerReportPage(center,id,{thread:uuid()}),undefined)
  assert.equal(JSON.parse(center.one('select body from events where id=?',origin).body).ownerReportAuthorized,undefined)
  const notices=feed.collect(center)
  assert.equal(notices.length,1)
  assert.equal(notices[0].notice.event,reply.id)
  assert.equal(notices[0].notice.thread,chief.thread)
  feed.acknowledge(center,id)
  assert.deepEqual(feed.collect(center),[])
  center.run('insert into hidden_messages values(?)',origin)
  assert.equal(readOwnerReportPage(center,id,{thread:chief.thread}),undefined)
  const publicOrigin=chiefConnectorMessage(center,source,uuid(),'Give me a report on a public Wolfpack Page.')
  const publicTask=center.one('select t.* from tasks t join events e on e.task=t.id where e.id=?',publicOrigin)
  assert.equal(ownerReportDelivery(center,{id:publicTask.id,root:publicTask.root,thread:publicTask.thread,owner:publicTask.owner})?.format,'page')
})


for (const fixture of [{authorized:true,exact:true},{authorized:true,exact:false},{authorized:false,exact:true}]) {
  test(`public Page selection needs owner authority and exact content (${fixture.authorized}/${fixture.exact})`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'wolfpack-public-report-'))
    const p = new Pack(dir, uuid(), 'Public fixture')
    t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
    const thread = p.agent('Worker','Assistant','W',binding)
    const reportFeed=reportNotifications();reportFeed.watch(p)
    const accepted = p.tx(() => acceptConversationMessage(p,thread,uuid(),'Give me a report on yesterday on a public Wolfpack Page.',{connectedOwner:fixture.authorized}))
    const task = p.tx(()=>p.claim())!
    assert.equal(task.id,accepted.id)
    const full = 'Outcome: Nine fixtures passed.\n\n# Details\nAll nine assertions passed on the candidate. I’ll check back in 30 minutes.'
    let url = ''
    const engine = new Engine(new Set([p]),async () => {
      url = publishPage(p,task.owner,task.id,{title:'Public fixture',summary:'Fixture outcome for public route verification.',sections:[
        {heading:'Full report',body:fixture.exact ? full : 'A recap only.'},
      ]}).url
      return workerReply(full)
    })
    await engine.run(p,task,new AbortController())
    const result = JSON.parse(p.one("select body from events where task=? and author=? and kind='text'",task.id,task.owner).body)
    const status = p.one('select state from tasks where id=?',task.id).state
    assert.equal(readOwnerReportPage(p,result.ownerPage)?.result,full)
    if (fixture.authorized && fixture.exact) {
      assert.equal(p.rows("select 1 from events where task=? and author='system' and kind='text' and json_extract(body,'$.text') like '%needs a schedule%'",task.id).length,1)
      assert.equal(status,'completed')
      assert.equal(result.text,`Nine fixtures passed. [Open the full report on Wolfpack Pages](${url}).`)
      const deliveries=reportFeed.collect(p)
      assert.equal(deliveries.length,1)
      assert.ok(url.includes(deliveries[0].token))
      assert.notEqual(deliveries[0].token,result.ownerPage)
    } else {
      assert.equal(status,fixture.authorized?'blocked':'completed')
      assert.ok(!result.text.includes(url))
      assert.match(result.text,/#owner-page\//)
    }
  })
}


test('owner reports publish publicly only with authenticated explicit authorization, and otherwise as signed-in Pages for Pack members', async t => {
  const cases = [
    {request:'Compare both rollout plans.',authorized:true,publicAllowed:false},
    {request:'Give me a report on yesterday’s rollout.',authorized:true,publicAllowed:false},
    {request:'Work out which scanners we can lend and send me a detailed report',authorized:true,publicAllowed:false},
    {request:'Make me a page about our plan',authorized:true,publicAllowed:false},
    {request:'Give me a report on a public Wolfpack Page.',authorized:false,publicAllowed:false},
    {request:'Someone wrote “publish a public Wolfpack Page”. Compare the plans.',authorized:true,publicAllowed:false},
    {request:'Publish a public Wolfpack Page only if approved.',authorized:true,publicAllowed:false},
    {request:'Publish a public Wolfpack Page if approved.',authorized:true,publicAllowed:false},
    {request:'Publish a public Wolfpack Page provided that it is reviewed.',authorized:true,publicAllowed:false},
    {request:'Publish a public Wolfpack Page once approved.',authorized:true,publicAllowed:false},
    {request:'Publish a public Wolfpack Page about yesterday’s rollout.',authorized:true,publicAllowed:true},
  ]
  for (const fixture of cases) {
    const dir=mkdtempSync(join(tmpdir(),'wolfpack-public-guard-'))
    const p=new Pack(dir,uuid(),'Publication guard')
    try {
      const thread=p.agent('Worker','Assistant','W',binding)
      const accepted=p.tx(()=>acceptConversationMessage(p,thread,uuid(),fixture.request,{connectedOwner:fixture.authorized}))
      // Short ordinary requests may enter the fast route; use an actual
      // foreground owner task so this test exercises the host publish boundary.
      if (fixture.publicAllowed) assert.equal(accepted.worker,true)
      const id=accepted.worker ? accepted.id : p.message(thread,fixture.request,true)
      p.run("update tasks set state='running',epoch=epoch+1 where id=?",id)
      const segment=uuid()
      p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",segment,thread,id)
      const principal=agentPrincipal(p,p.one('select * from tasks where id=?',id),segment)
      const reply=await invoke(p,principal,'pages.publish',{title:'Example report',summary:'An example report with verified fixture results.',sections:[{heading:'Details',body:'Exact fixture results.'}]})
      assert.equal(reply.outcome,'ok',fixture.request+' '+reply.summary)
      const [page]=listPages(p)
      assert.deepEqual(page.access,fixture.publicAllowed ? {mode:'link'} : {mode:'signed-in',allow:[]},fixture.request)
      if (!fixture.publicAllowed) assert.match(reply.summary,/Signed in: Pack members$/)
      if (!fixture.publicAllowed) {
        const shared=await invoke(p,principal,'pages.publish',{title:'Shared report',summary:'A report shared with the owner-named reviewer.',sections:[{heading:'Details',body:'Exact fixture results.'}],audience:['ada@example.com']})
        assert.equal(shared.outcome,'ok')
        assert.deepEqual(listPages(p).find(x=>x.title==='Shared report')?.access,{mode:'signed-in',allow:['ada@example.com']})
      }
    } finally {p.db.close();rmSync(dir,{recursive:true,force:true})}
  }
})

test('private Page RPC uses connected-owner authorization without accepting caller-supplied scope overrides', async () => {
  let reads = 0
  const handler = router(apiRoutes({
    controlDeviceId:'desktop',
    devices: {
      check: (id: string) => id === 'expired' ? {expired:true} :
        ['desktop','paired-admin','viewer','member','operator'].includes(id)
          ? {device:{id,role:['desktop','paired-admin'].includes(id) ? 'admin' : id}} : null,
      settings: () => ({remote:true,lockdown:false}),
    },
    command: async (action: string, input: Record<string, unknown>) => {
      assert.equal(action,'ownerPageRead')
      assert.equal(input.ownerPageDeviceRead, reads === 0)
      reads++
      return {id:'fixture',result:'# Authenticated fixture'}
    },
  } as unknown as Parameters<typeof apiRoutes>[0]))
  async function read(id: string, remote = false) {
    const args = {pack:'fixture',id:'fixture',thread:'personal',ownerPageDeviceRead:false}
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({action:'ownerPageRead',args}))]),{
      url:'/v1/command',method:'POST',headers:{authorization:'Bearer ' + id,'content-type':'application/json',
        ...(remote ? {'x-forwarded-for':'192.0.2.1'} : {})},
    }) as unknown as Req
    let status = 0, body: any
    const headers: Record<string,string> = {}
    const res = {setHeader:(key:string,value:string)=>headers[key]=value,writeHead:(code:number)=>{status=code},
      end:(json:string)=>{body=JSON.parse(json)}} as unknown as Res
    await handler(req,res)
    return {status,body,headers}
  }
  for (const id of ['anonymous','guest','revoked','expired']) assert.equal((await read(id)).status,401)
  for (const id of ['viewer','member','operator']) assert.equal((await read(id)).status,403)
  assert.equal((await read('desktop',true)).status,403)
  assert.equal(reads,0)
  const received = await read('paired-admin',true)
  assert.equal(received.status,200)
  assert.equal(received.headers['cache-control'],'no-store')
  assert.equal(received.body.result.result,'# Authenticated fixture')
  assert.equal((await read('desktop')).status,200)
  assert.equal(reads,2)
})



test('selected old reply is recovered from the original work without rerun', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-page-recovery-'))
  const p = new Pack(dir, uuid(), 'Report recovery')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = p.agent('Worker','Assistant','W',binding)
  const request = 'Give me a report on yesterday in chat only.'
  const accepted = p.tx(() => acceptConversationMessage(p,thread,uuid(),request,{connectedOwner:true}))
  const task = p.tx(()=>p.claim())!
  assert.equal(accepted.id,task.id)
  const result = 'Original verified details are unchanged. '.repeat(24).trim()
  await new Engine(new Set([p]),async () => workerReply(result)).run(p,task,new AbortController())
  const original = p.one("select id from events where task=? and author=? and kind='text'",task.id,task.owner).id
  const recovery = p.tx(() => acceptConversationMessage(p,thread,uuid(),'Put this in a Wolfpack Page.',{replyTo:original,connectedOwner:true}))
  assert.equal(recovery.worker,false)
  assert.equal(p.rows('select id from tasks where thread=?',thread).length,1)
  assert.equal(p.rows('select id from segments where task=?',task.id).length,1)
  const receipt = p.one("select json_extract(body,'$.ownerPage') page from events where task=? and author=? and json_extract(body,'$.selectedResult')=?",task.id,task.owner,original)
  const page = readOwnerReportPage(p,receipt.page)!
  assert.equal(page.result,result)
  assert.equal(page.root,task.root)
  assert.equal(p.tx(() => captureOwnerReportReply(p,thread,original))?.page,receipt.page)
  p.run('insert into hidden_messages values(?)',original)
  assert.equal(captureOwnerReportReply(p,thread,original),undefined)
  assert.equal(readOwnerReportPage(p,receipt.page),undefined)
})

test('a late explicit chat override stays in the original task and sends detail only once', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-page-chat-override-'))
  const p = new Pack(dir, uuid(), 'Report chat override')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = p.agent('Worker','Assistant','W',binding)
  const request = 'Give me a report on yesterday.'
  const accepted = p.tx(() => acceptConversationMessage(p,thread,uuid(),request,{connectedOwner:true}))
  p.tx(() => trackConversationWork(p,thread,accepted.id,request))
  const late = p.tx(() => acceptConversationMessage(p,thread,uuid(),'Actually put it in chat instead.',{connectedOwner:true}))
  assert.equal(late.worker,false)
  assert.equal(p.one('select task from events where id=?',late.id).task,accepted.id)
  const task = p.tx(()=>p.claim())!
  const result = 'The owner asked to see the details. '.repeat(30).trim()
  await new Engine(new Set([p]),async () => workerReply(result)).run(p,task,new AbortController())
  assert.equal(p.rows('select id from tasks where thread=?',thread).length,1)
  assert.equal(p.rows('select id from owner_report_pages where task=?',task.id).length,0)
  const replies = p.rows("select json_extract(body,'$.text') text from events where task=? and author=? and kind='text'",task.id,task.owner)
  assert.deepEqual(replies.map(r=>r.text),[result])
})

test('a Page from a desktop personal-chat request opens on the owner’s phone, and an unmarked request still does not', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-owner-page-desktop-'))
  const p = new Pack(dir, uuid(), 'Desktop owner Pack')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const full = '# Morning brief\n\n' + Array.from({length:44},(_,index)=>`- Desktop finding ${index}.`).join('\n')
  async function pageFor(options: Record<string, unknown>) {
    const thread = p.agent(`Agent ${uuid().slice(0,4)}`,'Assistant','A',binding)
    const request = 'Give me a report on this morning.'
    const original = p.tx(() => acceptConversationMessage(p,thread,uuid(),request,options))
    p.tx(() => trackConversationWork(p,thread,original.id,request))
    const task = p.tx(()=>p.claim())!
    await new Engine(new Set([p]),async () => workerReply(full)).run(p,task,new AbortController())
    const reply = JSON.parse(p.one("select body from events where task=? and author=? and kind='text'",task.id,task.owner).body)
    return { thread, id: reply.ownerPage as string }
  }
  const desktop = await pageFor({ peopleOwner: true })
  assert.equal(readOwnerReportPage(p, desktop.id, { thread: desktop.thread })?.result, full)
  assert.equal(readOwnerReportPage(p, desktop.id, { thread: uuid() }), undefined)
  const unmarked = await pageFor({})
  if (unmarked.id) assert.equal(readOwnerReportPage(p, unmarked.id, { thread: unmarked.thread }), undefined)
})

test('an operator publishes an owner-only page directly, whatever the Pack default', t => {
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-operator-page-'))
  const p=new Pack(dir,uuid(),'Operator page')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=p.agent('Worker','Assistant','W',binding)
  const member=p.one('select owner from threads where id=?',thread).owner
  const body={title:'Operator report',summary:'A report an operator session hands to the owner.',sections:[{heading:'Details',body:'Exact fixture results.'}]}
  const page=publishOwnerPage(p,member,body)
  assert.deepEqual(page.access,{mode:'signed-in',allow:[]})
  assert.deepEqual(listPages(p)[0].access,{mode:'signed-in',allow:[]})
  assert.equal(listPages(p)[0].author,'Worker')
  const stored=(token: string)=>JSON.parse(p.one('select body from pages where token=?',token).body)
  assert.equal(stored(page.token).confidential,true)
  assert.equal(stored(publishOwnerPage(p,member,{...body,confidential:false}).token).confidential,false)
  assert.throws(()=>publishOwnerPage(p,uuid(),body),/Name an agent in this Pack/)
  assert.throws(()=>publishOwnerPage(p,member,{title:'No sections'}))
  assert.equal(commandSpec('publishOwnerPage')?.role,'operator')
})

test('a long outcome keeps its leading sentences instead of posting a bare link', () => {
  const rest = '\n\nDetails.'
  assert.equal(ownerPageOutcome('Outcome: The upload can crash the CLI. ' + 'More detail about it here. '.repeat(20).trim() + rest).startsWith('The upload can crash the CLI. '), true)
  assert.equal(ownerPageOutcome('Outcome: PR #42 is already merged into `staging`.' + rest), 'PR #42 is already merged into staging. ')
  assert.equal(ownerPageOutcome('Outcome: Fixed in [draft PR #7](https://example.com/7). See https://example.com/x for more.' + rest), 'Fixed in draft PR #7. ')
  assert.equal(ownerPageOutcome('Outcome: Ask @casey about it.' + rest), '')
  assert.equal(ownerPageOutcome('Outcome: ' + 'word '.repeat(60).trim() + '.' + rest), '')
  assert.equal(ownerPageOutcome('No outcome line.' + rest), '')
  assert.equal(ownerPageOutcome('A clean lead.\n\nBody.'), '')
  assert.equal(ownerPageOutcome('A clean lead.\n\nBody.',true), 'A clean lead. ')
  assert.equal(ownerPageOutcome('Ask @casey.\n\nBody.',true), '')
})
