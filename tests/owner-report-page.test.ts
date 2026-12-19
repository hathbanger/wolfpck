import test from 'node:test'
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
import { captureOwnerReportReply, readOwnerReportPage } from '../runtime/owner-report-page.ts'
import { packQuery } from '../runtime/pack-query.ts'
import { listPages, publishPage } from '../runtime/pages.ts'
import { reportNotifications } from '../runtime/report-notifications.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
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
  await assert.rejects(packQuery(p,'select result from owner_report_pages'),/authorized read-only query/)

  const scope = { thread }
  assert.deepEqual(readOwnerReportPage(p, page.id, scope), page)
  assert.equal(readOwnerReportPage(outside, page.id, scope), undefined)
  assert.equal(readOwnerReportPage(p, page.id, { thread: uuid() }), undefined)

  const sourceBody = p.one('select body from events where id=?', page.source).body
  p.run("update events set body=json_remove(body,'$.ownerReportAuthorized') where id=?", page.source)
  assert.equal(readOwnerReportPage(p, page.id, scope), undefined)
  assert.equal(readOwnerReportPage(p, page.id)?.result, full, 'legacy desktop read remains compatible')
  p.run('update events set body=? where id=?', sourceBody, page.source)

  p.run('insert into hidden_messages values(?)', page.source)
  assert.equal(readOwnerReportPage(p, page.id, scope), undefined)
  p.run('delete from hidden_messages where event=?', page.source)
  p.run('insert into source_context values(?,?,?,?)', page.segment, 'missing-doc', 'expired-version', 'Fixture')
  assert.equal(readOwnerReportPage(p, page.id, scope), undefined)

})

for (const fixture of [
  {label:'a short non-report stays in chat',request:'What is the deployment status?',result:'Deploy is healthy.',deliver:false,blocked:false},
  {label:'explicit detail stays in chat',request:'Give me a report on the deployment and put it in chat only.',result:'Verified stage. '.repeat(130).trim(),deliver:false,blocked:false},
  {label:'a substantial non-report gets an owner Page',request:'Compare both rollout plans.',result:'Verified stage. '.repeat(130).trim(),deliver:true,blocked:false},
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
  if (!fixture.blocked && !fixture.deliver) assert.equal(reply.text,fixture.result)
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
    const full = 'Outcome: Nine fixtures passed.\n\n# Details\nAll nine assertions passed on the candidate.'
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


test('owner report publication requires authenticated explicit public authorization at the host tool boundary', async t => {
  const cases = [
    {request:'Compare both rollout plans.',authorized:true,publicAllowed:false},
    {request:'Give me a report on yesterday’s rollout.',authorized:true,publicAllowed:false},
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
      assert.equal(reply.outcome==='ok',fixture.publicAllowed,fixture.request+' '+reply.summary)
      assert.equal(listPages(p).length,fixture.publicAllowed ? 1 : 0)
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
