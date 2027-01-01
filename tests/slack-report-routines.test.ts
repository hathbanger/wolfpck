import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { dispatchChatRoutine, routineHandoffOrigin, stopChatRoutine } from '../runtime/chat-routines.ts'
import { controlOwnerRoutine } from '../runtime/owner-routines.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { slackReportBridge } from '../server/slack-reports.ts'
import { registerSlackReportRoutine, settleSlackReport, slackReportJobs, slackReportQueue } from '../runtime/slack-report-routines.ts'

const winter = Date.parse('2026-12-19T15:00:00Z')
const lastPst = Date.parse('2027-03-13T15:00:00Z')
const firstPdt = Date.parse('2027-03-14T14:00:00Z')

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'wp-slack-report-'))
  mkdirSync(join(dir,'server'))
  const base = join(dir,'packs'), id = randomUUID()
  let p = new Pack(base,id,'Report Pack')
  const thread = p.agent('Writer','Report author','W',{provider:'ollama',model:'test'})
  const target = {team:'T123',thread,channel:'C123',name:'test-report',app:'A123',bot:'U123'}
  const config = join(dir,'server','slack.json')
  const reset = (channel = 'C123') => writeFileSync(config,JSON.stringify({team:target.team,pack:id,thread,
    channel:{id:channel,app:target.app,bot:target.bot,access:'operator',repository:'example/reports'}}),{mode:0o600})
  reset()
  const instruction = 'Publish one fresh authorized report Page.'
  p.message(thread,'Publish the report to #test-report every day at 07:00 America/Los_Angeles.')
  const task = p.claim()!
  const event = p.one("select id from events where task=? and author='owner' and kind='text'",task.id).id
  p.finish(task,'completed')
  const grant = {task:task.id,event,member:task.owner,destination:target,clock:'07:00',zone:'America/Los_Angeles',instruction}
  const pageBase = process.env.WOLFPACK_PAGE_BASE
  process.env.WOLFPACK_PAGE_BASE = 'https://reports.example'
  t.after(() => {
    if (pageBase === undefined) delete process.env.WOLFPACK_PAGE_BASE
    else process.env.WOLFPACK_PAGE_BASE = pageBase
    p.db.close();rmSync(dir,{recursive:true,force:true})
  })
  return {get p() {return p}, grant, target, reset,
    reopen() {p.db.close();p=new Pack(base,id)},
    page(tick:string,at:number) {
      const token = randomBytes(24).toString('hex')
      const claimed = p.claim()!
      assert.equal(claimed.id,tick)
      p.run('insert into pages(token,member,task,title,body,published,revoked) values(?,?,?,?,?,?,null)',token,task.owner,tick,'Daily report','{}',at)
      p.finish(claimed,'completed')
      return token
    },
  }
}

test('owner-bound Slack report ticks follow the stored Pacific clock across restart and DST',t=>{
  const f = fixture(t)
  const schedule = registerSlackReportRoutine(f.p,f.grant,winter-60_000)
  assert.equal(schedule.nextAt,winter)
  assert.equal(registerSlackReportRoutine(f.p,f.grant,winter-100).id,schedule.id)
  assert.throws(()=>registerSlackReportRoutine(f.p,{...f.grant,clock:'08:00'},winter),/already has a different/)
  assert.throws(()=>registerSlackReportRoutine(f.p,{...f.grant,event:randomUUID()},winter),/FOREIGN KEY|authorization|already exists/)
  assert.equal(dispatchChatRoutine(f.p,winter-1),undefined)
  const tick = dispatchChatRoutine(f.p,winter)!
  f.page(tick,winter+1)
  assert.equal(routineHandoffOrigin(f.p,tick,'connections.send'),undefined)
  f.reopen()
  assert.equal(dispatchChatRoutine(f.p,winter),undefined)
  const spring = dispatchChatRoutine(f.p,lastPst)!
  assert.equal(f.p.one('select next_at from chat_routines where id=?',schedule.id).next_at,firstPdt)
  f.page(spring,lastPst+1)
  assert.equal(dispatchChatRoutine(f.p,firstPdt-1),undefined)
  assert.ok(dispatchChatRoutine(f.p,firstPdt))
  assert.equal(f.p.one('select count(*) n from chat_routine_ticks where routine=?',schedule.id).n,3)
})

test('Slack report delivery is one scoped claim per slot and records exact receiving evidence on the original task',t=>{
  const f = fixture(t)
  const s = registerSlackReportRoutine(f.p,f.grant,winter-100)
  const tick = dispatchChatRoutine(f.p,winter)!
  assert.deepEqual(slackReportJobs(f.p,f.target,winter+1),[])
  const token = f.page(tick,winter+5)
  assert.deepEqual(slackReportJobs(f.p,{...f.target,name:'replacement'},winter+10),[])
  const [job] = slackReportJobs(f.p,f.target,winter+10,tick)
  assert.equal(job.url,'https://reports.example/p/'+token)
  assert.equal(job.startedAt,undefined)
  f.reopen()
  assert.deepEqual(slackReportJobs(f.p,f.target,winter+11,tick),[])
  assert.equal(slackReportJobs(f.p,f.target,winter+11)[0].startedAt,winter+10)
  f.reset('C999')
  assert.deepEqual(slackReportJobs(f.p,f.target,winter+12),[])
  f.reset()
  stopChatRoutine(f.p,s.id)
  assert.deepEqual(slackReportJobs(f.p,f.target,winter+13),[])
  assert.equal(settleSlackReport(f.p,{...f.target,channel:'C999'},tick,1,{state:'confirmed',ts:'123.456'}),false)
  assert.equal(settleSlackReport(f.p,f.target,tick,1,{state:'confirmed',ts:'123.456'}),true)
  assert.equal(settleSlackReport(f.p,f.target,tick,1,{state:'confirmed',ts:'123.456'}),false)
  const receipt = f.p.one("select json_extract(body,'$.slackReportReceipt') receipt from events where task=? and json_type(body,'$.slackReportReceipt')='object'",f.grant.task)
  assert.deepEqual(JSON.parse(receipt.receipt),{routine:s.id,ownerEvent:f.grant.event,tick,scheduledAt:winter,
    team:f.target.team,channel:f.target.channel,ts:'123.456',permalink:'https://app.slack.com/archives/C123/p123456'})
  assert.deepEqual(slackReportQueue(f.p,f.target),[])
  for (const command of ['slackRoutineReportQueue','slackRoutineReportClaim','slackRoutineReportSettle'])
    assert.equal(runtimeCommands.has(command),false)
})

test('explicit provider rate limits back off; pause/resume drops an unsent old slot without changing the owner clock',t=>{
  const f = fixture(t)
  const s = registerSlackReportRoutine(f.p,f.grant,winter-100)
  const tick = dispatchChatRoutine(f.p,winter)!
  f.page(tick,winter+5)
  assert.equal(slackReportJobs(f.p,f.target,winter+10,tick).length,1)
  settleSlackReport(f.p,f.target,tick,1,{state:'retry',delay:120_000},winter+10)
  assert.deepEqual(slackReportJobs(f.p,f.target,winter+120_009,tick),[])
  assert.equal(slackReportJobs(f.p,f.target,winter+120_010).length,1)
  const paused = controlOwnerRoutine(f.p,s.id,{action:'pause',revision:0},winter+120_010)
  assert.equal(paused.status,'paused')
  assert.deepEqual(slackReportJobs(f.p,f.target,winter+120_011,tick),[])
  assert.throws(()=>controlOwnerRoutine(f.p,s.id,{action:'edit',revision:1,nextAt:winter+3600_000},winter),/bound to the owner request/)
  const resumed = controlOwnerRoutine(f.p,s.id,{action:'resume',revision:1},winter+120_012)
  assert.equal(resumed.nextAt,winter+86_400_000)
  assert.deepEqual(slackReportJobs(f.p,f.target,winter+120_013,tick),[])
})


test('native report bridge verifies membership and reads the receiving side after a lost Slack ACK without posting twice',async t=>{
  const f = fixture(t)
  const s = registerSlackReportRoutine(f.p,f.grant,winter-100)
  const tick = dispatchChatRoutine(f.p,winter)!
  const token = f.page(tick,winter+5)
  let now = winter+10, isMember = false, channelName = f.target.name
  let pinnedName: string | undefined, infoMissingScope = false, historyAllowed = true, externalShared = false, historyCalls = 0
  const missingScope = Error('missing_scope'), unavailableHistory = Error('history unavailable')
  const {name,...connector} = f.target
  const posted: Record<string,unknown>[] = [], localReceipts = new Map<string,string>()
  const newBridge = () => slackReportBridge({
    pack:f.p.id, now:()=>now, reportOrigin:()=>({...connector,...(pinnedName && {channelName:pinnedName})}), closed:()=>false,
    savedReceipt:(key,channel)=>localReceipts.get(key+':'+channel),
    saveReceipt:(key,channel,ts)=>{localReceipts.set(key+':'+channel,ts)},
    classify:error=>error===missingScope ? {code:'missing_scope',retryAfter:0} : undefined, onFailure:()=>assert.fail('Unexpected transport failure'),
    async command(action,args) {
      switch(action) {
        case 'slackRoutineReportQueue':
          assert.deepEqual(args.connector,connector)
          return [{destination:f.target,jobs:slackReportJobs(f.p,f.target,now)}]
        case 'slackRoutineReportClaim':
          assert.deepEqual(args.destination,f.target)
          return slackReportJobs(f.p,f.target,now,String(args.tick))
        case 'slackRoutineReportSettle':
          assert.deepEqual(args.destination,f.target)
          assert.deepEqual(args.result,{state:'confirmed',ts:'1797692400.123456'})
          return settleSlackReport(f.p,f.target,String(args.tick),Number(args.attempt),{state:'confirmed',ts:'1797692400.123456'},now)
        default: assert.fail(action)
      }
    },
    async api(method,args) {
      assert.equal(args.channel,f.target.channel)
      switch(method) {
        case 'conversations.info':
          if (infoMissingScope) throw missingScope
          return {channel:{id:args.channel,name:channelName,is_member:isMember,is_archived:false,is_ext_shared:externalShared,context_team_id:f.target.team}}
        case 'chat.postMessage':
          assert.equal(args.thread_ts,undefined)
          assert.equal(args.text,'Scheduled report: https://reports.example/p/'+token)
          assert.equal(args.unfurl_links,true)
          posted.push({...args,user:f.target.bot,ts:'1797692400.123456'})
          throw Error('Slack stored the report but the response was lost.')
        case 'conversations.history':
          assert.equal(args.include_all_metadata,true)
          historyCalls++
          if (!historyAllowed) throw unavailableHistory
          return {messages:posted}
        default: assert.fail(method)
      }
    },
  })
  const input = {pack:f.p.id,thread:f.target.thread,recipient:'#'+name}
  let bridge = newBridge()
  assert.match((await bridge.resolveReportChannel(input,AbortSignal.timeout(1000))).failure ?? '',/membership/)
  await bridge.flushPageReports()
  assert.deepEqual(posted,[])
  isMember = true
  channelName = 'renamed'
  assert.match((await bridge.resolveReportChannel(input,AbortSignal.timeout(1000))).failure ?? '',/channel name/)
  channelName = name
  assert.deepEqual(await bridge.resolveReportChannel(input,AbortSignal.timeout(1000)),{destination:f.target})
  infoMissingScope = true
  assert.match((await bridge.resolveReportChannel(input,AbortSignal.timeout(1000))).failure ?? '',/lacks permission/)
  pinnedName = 'another-channel'
  assert.match((await bridge.resolveReportChannel(input,AbortSignal.timeout(1000))).failure ?? '',/lacks permission/)
  pinnedName = name
  historyAllowed = false
  assert.match((await bridge.resolveReportChannel(input,AbortSignal.timeout(1000))).failure ?? '',/could not verify/)
  historyAllowed = true
  assert.deepEqual(await bridge.resolveReportChannel(input,AbortSignal.timeout(1000)),{destination:f.target})
  now += 60_000
  await bridge.flushPageReports()
  assert.equal(posted.length,0)
  infoMissingScope = false
  externalShared = true
  now += 60_000
  await bridge.flushPageReports()
  assert.equal(posted.length,0)
  externalShared = false
  now += 60_000
  await bridge.flushPageReports()
  assert.equal(posted.length,1)
  assert.equal(localReceipts.size,0)
  assert.equal(f.p.one('select state from slack_report_deliveries where tick=?',tick).state,'sending')
  f.reopen()
  bridge = newBridge()
  infoMissingScope = true
  historyCalls = 0
  now += 60_000
  await bridge.flushPageReports()
  assert.equal(posted.length,1)
  assert.equal(historyCalls,1)
  assert.equal(localReceipts.size,1)
  assert.equal(f.p.one('select state from slack_report_deliveries where tick=?',tick).state,'confirmed')
  assert.equal(f.p.one("select json_extract(body,'$.slackReportReceipt.routine') routine from events where task=? and json_type(body,'$.slackReportReceipt')='object'",f.grant.task).routine,s.id)
})

test('a clock delivery records a restricted occurrence before advancing without sending',t=>{
  const f=fixture(t)
  const schedule=registerSlackReportRoutine(f.p,f.grant,winter-60_000)
  f.reset('C999')
  assert.equal(dispatchChatRoutine(f.p,winter),undefined)
  f.reopen()
  assert.equal(dispatchChatRoutine(f.p,winter),undefined)
  const holds=f.p.rows('select due,reason from routine_delivery_holds where routine=?',schedule.id)
  assert.equal(holds.length,1)
  assert.equal(holds[0].due,winter)
  assert.equal(holds[0].reason,'Restricted')
  assert.equal(f.p.rows('select task from chat_routine_ticks where routine=?',schedule.id).length,0)
})
