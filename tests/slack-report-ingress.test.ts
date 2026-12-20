import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { Engine } from '../runtime/engine.ts'
import { publishPage } from '../runtime/pages.ts'
import { slackReportIngress, slackReportIntent } from '../runtime/slack-report-ingress.ts'
import { Pack } from '../runtime/store.ts'
import { slackReportBridge } from '../server/slack-reports.ts'

const winter = Date.parse('2026-12-19T15:00:00Z')
const text = 'Please publish a fresh 24-hour closed-issues Wolfpack Page in #team-report every day at 7 AM Pacific.'
const report = { title:'Closed issues', summary:'Fixture: no issues closed.', sections:[{heading:'Sources',body:'Fixture tracker.'}] }

function packFixture() {
  const dir = mkdtempSync(join(tmpdir(),'wp-owner-slack-report-'))
  mkdirSync(join(dir,'server'))
  const base = join(dir,'packs'), id = randomUUID()
  const p = new Pack(base,id,'Report Pack')
  const thread = p.agent('Writer','Report author','W',{provider:'ollama',model:'test'})
  const member = p.one('select owner from threads where id=?',thread).owner
  const destination = {team:'T123',thread,channel:'C123',name:'team-report',app:'A123',bot:'U123'}
  writeFileSync(join(dir,'server','slack.json'),JSON.stringify({team:destination.team,pack:id,thread,
    channel:{id:destination.channel,app:destination.app,bot:destination.bot,access:'operator',repository:'example/reports'}}),{mode:0o600})
  const priorBase = process.env.WOLFPACK_PAGE_BASE
  process.env.WOLFPACK_PAGE_BASE = 'https://reports.example'
  const cleanup = () => {
    if (priorBase === undefined) delete process.env.WOLFPACK_PAGE_BASE
    else process.env.WOLFPACK_PAGE_BASE = priorBase
    rmSync(dir,{recursive:true,force:true})
  }
  return {p,base,id,thread,member,destination,cleanup}
}

const fake = [
  `Fake request: ${text}`, `"${text}"`, `> ${text}`, `Do not ${text.slice(7)}`,
  text.replace('#team-report','#team-report or #other'), `${text}\nThis is just an example.`,
  text.replace('7 AM','13 AM'),
]

test('closed-issues Page intent is an entire direct request with one exact channel and clock',() => {
  const expected = {recipient:'#team-report',clock:'07:00',zone:'America/Los_Angeles'}
  assert.deepEqual(slackReportIntent(text),expected)
  assert.deepEqual(slackReportIntent(text.replace('Pacific','PST')),expected)
  assert.deepEqual(slackReportIntent('Every day at 07:00 America/Los_Angeles, generate a fresh 24h closed issues Page and post it to #team-report.'),expected)
  for (const invalid of fake) assert.equal(slackReportIntent(invalid),undefined,invalid)
})

test('authenticated ordinary message reaches native Slack receiver for the exact fresh slot only', {timeout:12_000}, async t => {
  const f = packFixture()
  f.p.db.close()
  t.mock.timers.enable({apis:['Date'],now:winter-500})
  t.mock.method(Server.prototype,'listen',function (this:Server,path:string) {
    assert.match(path,/^\/tmp\/wolfpack-.*\.sock$/)
    return this
  })
  let engine!: Engine
  let command!: (action:string,args:Record<string,unknown>)=>Promise<any>
  let shutdown: ()=>void|Promise<void> = ()=>{}
  const posted: Record<string,unknown>[] = [], settled: Record<string,unknown>[] = []
  let verified = 0
  const {name,...connector} = f.destination
  const bridge = slackReportBridge({
    pack:f.id, reportOrigin:()=>connector, closed:()=>false,
    savedReceipt:()=>undefined, saveReceipt:(key,channel,ts)=>{settled.push({key,channel,ts})},
    classify:()=>undefined, onFailure:()=>assert.fail('Unexpected receiver failure'),
    command:(action,args)=>command(action,args),
    async api(method,args) {
      assert.equal(args.channel,f.destination.channel)
      if (method === 'conversations.info') {
        verified++
        return {channel:{id:args.channel,name,is_member:true,is_archived:false,context_team_id:f.destination.team}}
      }
      if (method === 'conversations.history') return {messages:[]}
      assert.equal(method,'chat.postMessage')
      assert.equal(args.thread_ts,undefined)
      posted.push(args)
      return {channel:f.destination.channel,ts:'1797692400.123456'}
    },
    now:()=>Date.now(),
  })
  const {startRuntime} = await import('../runtime/service.ts')
  t.after(async()=>{
    await shutdown()
    for (const p of engine?.packs ?? []) p.db.close()
    f.cleanup()
  })
  await startRuntime(f.base,{
    onCommand:fn=>{command=fn}, onShutdown:fn=>{shutdown=fn}, onResume:()=>{}, ready:()=>{}, notice:()=>{}, changed:()=>{},
    broker:async (op,args,signal)=>{
      if (op === 'slackResolveReportChannel') return bridge.resolveReportChannel(args,signal ?? AbortSignal.timeout(1000))
      return {}
    },
  },undefined,(packs,broker)=>{
    engine = new Engine(packs,broker)
    t.mock.method(engine,'tick',async()=>{})
    return engine
  })
  const p = [...engine.packs].find(p=>p.id===f.id)!
  const key = randomUUID(), input = {pack:f.id,thread:f.thread,key,text,connectedOwner:true}
  const task = await command('message',input)
  assert.equal(await command('message',input),task)
  for (const denied of [
    {...input,connectedOwner:false}, {...input,copiedQuote:{id:randomUUID(),text,sender:'Owner'}},
    ...fake.map(text=>({...input,text})),
  ]) await command('message',{...denied,key:randomUUID()})
  assert.equal(p.one('select count(*) n from slack_report_requests').n,1)
  for (let i=0; i<120 && !p.rows('select 1 from slack_report_routines').length; i++) await delay(50)
  const schedule = p.one(`select s.*, r.request_task, r.next_at from slack_report_routines s join chat_routines r on r.id=s.routine`)
  assert.equal(schedule.request_task,task)
  const original = p.one(`select id,json_extract(body,'$.requestKey') key from events where task=? and author='owner'`,task)
  assert.equal(original.key,key)
  assert.equal(schedule.owner_event,original.id)
  assert.equal(schedule.next_at,winter)
  assert.equal(p.one('select state from tasks where id=?',task).state,'completed')
  assert.equal(verified,1)
  assert.equal(dispatchChatRoutine(p,winter-1),undefined)
  await bridge.flushPageReports()
  assert.equal(posted.length,0)

  t.mock.timers.setTime(winter+1)
  const tick = dispatchChatRoutine(p,Date.now())!
  const slot = p.one('select input from tasks where id=?',tick).input
  assert.match(slot,/daily at 07:00 America\/Los_Angeles/)
  assert.match(slot,/GitHub issues closed in example\/reports/)
  assert.match(slot,/2026-12-18T15:00:00.000Z to 2026-12-19T15:00:00.000Z/)
  assert.equal(p.one('select scheduled_at from chat_routine_tick_schedule where task=?',tick).scheduled_at,winter)
  const page = publishPage(p,f.member,tick,report)
  p.run("update tasks set state='completed' where id=?",tick)
  t.mock.timers.setTime(winter+61_000)
  await bridge.flushPageReports()
  assert.equal(posted.length,1)
  assert.equal(posted[0].text,'Scheduled report: '+page.url)
  assert.equal(settled[0].channel,f.destination.channel)
  const receipt = JSON.parse(p.one(`select json_extract(body,'$.slackReportReceipt') receipt from events
    where task=? and json_type(body,'$.slackReportReceipt')='object'`,task).receipt)
  assert.deepEqual([receipt.ownerEvent,receipt.tick,receipt.scheduledAt,receipt.ts],[original.id,tick,winter,'1797692400.123456'])
  assert.equal(await command('message',input),task)
  t.mock.timers.setTime(winter+122_000)
  await bridge.flushPageReports()
  assert.equal(posted.length,1)
  assert.equal(p.one('select count(*) n from slack_report_routines').n,1)
})

test('existing completed owner task recovers only its exact approved card, once across restart',async t=>{
  const f = packFixture()
  let p = f.p
  t.after(()=>{p.db.close();f.cleanup()})
  const sourceTask = p.message(f.thread,'Generate the closed issues report.',true)
  p.run("update tasks set state='completed' where id=?",sourceTask)
  const old = publishPage(p,f.member,sourceTask,report)
  const sourceReply = p.event(f.thread,sourceTask,f.member,'text',{text:'The report is published: '+old.url})
  const task = p.message(f.thread,text,true)
  const event = p.one("select id from events where task=? and author='owner'",task).id
  const card = p.card(p.one('select * from tasks where id=?',task),'input',{question:'Approve the requested daily Slack report?'})
  p.run("update tasks set state='completed',input='Continue after the clarification' where id=?",task)
  const submit = (answer:string) => p.tx(()=>{
    p.run("update cards set state='submitted',answer=? where id=?",JSON.stringify({answer}),card)
    p.run("delete from events where json_extract(body,'$.request')=?",card)
    p.event(f.thread,task,'owner','text',{text:answer,request:card})
  })
  const readinessRoutine = randomUUID(), readinessInstruction = 'Check whether the requested Slack report is ready.'
  p.run('insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at,next_at) values(?,?,?,?,?,1440,?,?)',readinessRoutine,f.member,f.thread,task,readinessInstruction,winter,winter)
  p.run('insert into work_watches(routine,title,condition) values(?,?,?)',readinessRoutine,'Report readiness','Verify the owner-authorized workflow.')
  const approval = 'Approved by the owner. Publish a fresh 24-hour report with a Page link once per day in #team-report at 07:00 America/Los_Angeles.'
  const grant = {task,event,card,sourceTask,sourceReply,approvalDigest:createHash('sha256').update(approval).digest('hex'),readinessRoutine,readinessDigest:createHash('sha256').update(readinessInstruction).digest('hex'),recipient:'#team-report',clock:'07:00' as const,zone:'America/Los_Angeles' as const}
  let resolves = 0
  const makeSync = () => slackReportIngress(async(op,args)=>{
    resolves++
    assert.equal(op,'slackResolveReportChannel')
    assert.deepEqual(args,{pack:f.id,thread:f.thread,recipient:grant.recipient})
    return resolves<=5 ? {destination:{...f.destination,name:'ambiguous'}} : {destination:f.destination}
  },grant,()=>now)
  let now = winter-601_000
  let sync = makeSync()
  await sync(p)
  submit('No')
  await sync(p)
  assert.equal(resolves,0)
  submit(approval)
  p.run('update cards set version=2 where id=?',card)
  await sync(p)
  assert.equal(resolves,0)
  p.run('update cards set version=1 where id=?',card)
  await sync(p)
  assert.equal(p.rows('select 1 from slack_report_routines').length,0)
  p.db.close();p=new Pack(f.base,f.id)
  sync=makeSync()
  for (let attempt=1; attempt<5; attempt++) {
    now += 60_000*attempt
    await sync(p)
  }
  assert.equal(p.one('select attempts from slack_report_requests').attempts,5)
  assert.equal(p.rows('select 1 from slack_report_routines').length,0)
  await sync(p)
  assert.equal(resolves,5)
  writeFileSync(join(f.base,'../server/slack.json'),JSON.stringify({team:f.destination.team,pack:f.id,thread:f.thread,
    channel:{id:f.destination.channel,name:f.destination.name,app:f.destination.app,bot:f.destination.bot,access:'operator',repository:'example/reports'}}),{mode:0o600})
  await sync(p)
  await sync(p)
  assert.equal(resolves,6)
  assert.deepEqual({...p.one('select event,task,card,source_page from slack_report_requests')},
    {event,task,card,source_page:old.token})
  const receipt = JSON.parse(p.one(`select json_extract(body,'$.slackReportSchedule') receipt from events
    where task=? and json_type(body,'$.slackReportSchedule')='object'`,task).receipt)
  assert.deepEqual([receipt.ownerEvent,receipt.nextAt,receipt.routine],[event,winter,readinessRoutine])
  assert.equal(p.one('select count(*) n from chat_routines where request_task=?',task).n,1)
  assert.equal(p.rows('select 1 from work_watches where routine=?',readinessRoutine).length,0)
  assert.equal(p.one('select input from tasks where id=?',task).input,'Continue after the clarification')
  assert.equal(p.one('select count(*) n from cards where task=?',task).n,1)
})
