import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { dispatchChatRoutine, chatRoutineList } from '../runtime/chat-routines.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { chiefChat, setupCommandCenter } from '../runtime/command-center.ts'
import { publishPage } from '../runtime/pages.ts'
import { createWorkshop, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { workshopAlpha } from '../runtime/workshop/alpha.ts'
import { previousDeliveryReview, reviewDelivery, workshopDeliverables } from '../runtime/workshop/deliverables.ts'
import { routineLeadershipReports, syncRoutineLeadershipReports } from '../runtime/routine-page-reports.ts'
import { mayRun } from '../server/roles.ts'
import { launch, exited, serverEnv } from './fixtures/wolfpackd.ts'

test('owner-enabled report goes exactly once to the current Alpha and Chief, with recovery from an incomplete receipt', t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-routine-reports-'))
  const source=new Pack(dir,randomUUID(),'Wolfpack')
  const binding={provider:'ollama' as const,model:'fixture'}
  const vesperThread=source.agent('Vesper','Release lead','V',binding)
  const anvilThread=source.agent('Anvil','Alpha','A',binding)
  const otherThread=source.agent('Scout','Support','S',binding)
  const member=(thread:string)=>String(source.one('select owner from threads where id=?',thread).owner)
  const packs=new Set([source])
  const center=setupCommandCenter(dir,packs)
  const chief=chiefChat(center)!
  t.after(()=>{for(const pack of packs)pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const now=Date.now()
  const routine=createOwnerRoutine(source,{member:member(vesperThread),instruction:'Publish a daily release report.',everyMinutes:1440,firstAt:now},now)
  const task=dispatchChatRoutine(source,now)!
  const page=publishPage(source,member(vesperThread),task,{title:'Daily release report',summary:'Two verified releases shipped and one is pending.',sections:[{heading:'Release',body:'Verified evidence.'}]})
  const received=(pack:Pack,thread:string)=>pack.rows("select id,author,body from events where thread=? and json_extract(body,'$.routinePageReport.sourceTask')=?",thread,task)
  // Publishing alone is insufficient to authorize a cross-Pack delivery.
  syncRoutineLeadershipReports(packs)
  assert.equal(received(center,chief.thread).length,0)
  assert.equal(received(source,anvilThread).length,0)
  assert.equal(mayRun('operator','routineLeadershipReports',source.id),false)
  assert.equal(mayRun('admin','routineLeadershipReports',source.id),true)
  const route=routineLeadershipReports(source,routine.id,true)
  assert.equal(route.enabled,true)
  assert.equal(chatRoutineList(source,undefined,routine.id)[0].leadershipReport,1)
  // Alpha is not designated yet. Chief still gets the report.
  syncRoutineLeadershipReports(packs)
  assert.equal(received(center,chief.thread).length,1)
  setPackAlpha(source,member(anvilThread))
  syncRoutineLeadershipReports(packs)
  assert.equal(received(source,anvilThread).length,1)
  assert.equal(received(source,otherThread).length,0)
  assert.equal(received(source,anvilThread)[0].author,member(vesperThread))
  for(const [pack,thread] of [[source,anvilThread],[center,chief.thread]] as const) {
    const body=JSON.parse(received(pack,thread)[0].body)
    assert.equal(body.routinePageReport.token,page.token)
    assert.ok(body.text.includes(page.url))
    assert.ok(body.text.includes('Vesper · Wolfpack'))
  }
  assert.equal(routineLeadershipReports(source,routine.id).receipts.length,2)
  // Simulate interruption after the target commit but before the source receipt.
  source.run("delete from routine_leadership_deliveries where task=? and role='chief'",task)
  syncRoutineLeadershipReports(packs)
  syncRoutineLeadershipReports(packs)
  assert.equal(received(center,chief.thread).length,1)
  assert.equal(routineLeadershipReports(source,routine.id).receipts.length,2)
  assert.equal(source.rows('select token from pages where task=?',task).length,1)
  // A later Alpha selection must not resend an already-delivered occurrence.
  setPackAlpha(source,member(otherThread))
  syncRoutineLeadershipReports(packs)
  assert.equal(received(source,otherThread).length,0)
  source.run("update tasks set state='completed' where id=?",task)

  const evidence=()=>workshopDeliverables([...packs],{source:source.id,routine:routine.id}).items[0].outcome
  assert.equal(evidence().level,'confirmed')
  const later=publishPage(source,member(vesperThread),task,{title:'Later draft',summary:'A different Page from the same run.',sections:[{heading:'Draft',body:'Not sent.'}]})
  const original=workshopDeliverables([...packs],{source:source.id,routine:routine.id}).items[0]
  assert.equal(original.page?.url,page.url)
  assert.equal(original.outcome.level,'confirmed')
  const rated=reviewDelivery(source,{source:source.id,routine:routine.id,usefulness:{task,report:original.usefulness!.report,expected:null,verdict:'useful',reason:'time'}})
  reviewDelivery(source,{source:source.id,routine:routine.id,task,artifact:original.artifact,expected:null,focus:'proof'})
  const preference=previousDeliveryReview(source,routine.id,2)
  assert.equal(preference?.focus,'proof')
  const request=source.one("select e.id from chat_routines r join events e on e.task=r.request_task where r.id=? and e.author='owner' limit 1",routine.id)
  // Temporarily add a second route to this occurrence. The next interval uses the original schedule.
  source.db.exec('savepoint second_route')
  const target={team:'T123',thread:vesperThread,channel:'C123',name:'test-report',app:'A123',bot:'U123'}
  source.run("insert into slack_report_routines values(?,?,'09:00','UTC',?)",routine.id,request.id,JSON.stringify(target))
  source.run("insert into slack_report_deliveries values(?,?,'confirmed',?,0,1,'123.456')",task,later.token,now)
  const routed=workshopDeliverables([...packs],{source:source.id,routine:routine.id}).items[0]
  assert.equal(routed.page?.url,page.url)
  assert.deepEqual(routed.usefulness,rated)
  assert.equal(routed.slackPage?.url,later.url)
  assert.equal(routed.outcome.label,'All copies delivered')
  source.run("update slack_report_deliveries set state='uncertain' where tick=?",task)
  assert.equal(evidence().level,'attention')
  assert.deepEqual(workshopDeliverables([...packs],{source:source.id,routine:routine.id}).items[0].usefulness,rated)
  source.run("update slack_report_deliveries set state='confirmed' where tick=?",task)
  source.db.exec('rollback to second_route; release second_route')
  center.run('insert into hidden_messages(event) values(?)',received(center,chief.thread)[0].id)
  assert.equal(evidence().level,'attention')
  assert.match(evidence().reason,/Chief/)
  // A new daily occurrence follows the newly designated Alpha.
  const next=dispatchChatRoutine(source,now+1440*60000)!
  const nextPage=publishPage(source,member(vesperThread),next,{
    title:'Next daily release report',summary:'The next reporting window has one additional release.',
    sections:[{heading:'Release',body:'New verified evidence.'}],
  })
  syncRoutineLeadershipReports(packs)
  const nextReceipts=routineLeadershipReports(source,routine.id).receipts.filter(row=>row.task===next)
  assert.equal(nextReceipts.length,2)
  assert.equal(nextReceipts.find(row=>row.role==='alpha')?.thread,otherThread)
  assert.ok(nextReceipts.every(row=>row.token===nextPage.token))
  source.run("update tasks set state='completed' where id=?",next)

  // A late confirmation for run one cannot invalidate a preference already received by run two.
  source.run('insert into segments(id,task,thread,manifest) values(?,?,?,?)',randomUUID(),next,vesperThread,JSON.stringify({routineReview:preference}))
  const nextReport=workshopDeliverables([...packs],{source:source.id,routine:routine.id}).items[0]
  reviewDelivery(source,{source:source.id,routine:routine.id,usefulness:{task:next,report:nextReport.usefulness!.report,expected:null,verdict:'missed',reason:null}})
  const prior=()=>workshopDeliverables([...packs],{}).ratings!.find(item=>item.routine===routine.id && item.slot===2)?.prior
  assert.equal(prior()?.verdict,'useful')
  source.db.exec('savepoint late_confirmation')
  source.run("insert into slack_report_routines values(?,?,'09:00','UTC',?)",routine.id,request.id,JSON.stringify(target))
  source.run("insert into slack_report_deliveries values(?,?,'confirmed',?,0,1,'123.456')",task,later.token,now)
  assert.deepEqual(prior(),{slot:1,focus:'proof',verdict:'useful'})
  // Earlier versions stored the delivery state in the preference. The worker
  // received the same revision before the second route was confirmed.
  const legacy=createHash('sha256').update(JSON.stringify([task,'completed',null,null,null,'',original.page,0,null])).digest('hex')
  source.run('update routine_delivery_reviews set artifact=? where task=?',legacy,task)
  source.db.exec('savepoint old_report')
  source.run('delete from slack_report_deliveries where tick=?',task)
  assert.equal(previousDeliveryReview(source,routine.id,2)?.revision,preference?.revision)
  source.db.exec('rollback to old_report; release old_report')
  assert.deepEqual(prior(),{slot:1,focus:'proof',verdict:'useful'})
  source.run('update routine_delivery_reviews set revision=? where task=?',randomUUID(),task)
  assert.equal(prior(),null)
  source.db.exec('rollback to late_confirmation; release late_confirmation')

  // Disabling the route leaves normal Page publishing available, with no report delivery.
  routineLeadershipReports(source,routine.id,false)
  const third=dispatchChatRoutine(source,now+2*1440*60000)!
  publishPage(source,member(vesperThread),third,{
    title:'Third release report',summary:'This report was published while the route was disabled.',
    sections:[{heading:'Release',body:'Evidence for today.'}],
  })
  syncRoutineLeadershipReports(packs)
  assert.equal(routineLeadershipReports(source,routine.id).receipts.some(row=>row.task===third),false)
})

test('Workshop routine pages wait for Mason and deliver each occurrence exactly once', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-workshop-routine-reports-'))
  const packs = new Set<Pack>()
  const center = setupCommandCenter(dir, packs)
  const source = createWorkshop(dir, packs, process.cwd())
  const dexter = workshopIdentity(source)!
  const chief = chiefChat(center)!
  t.after(() => {
    for (const pack of packs) pack.db.close()
    rmSync(dir, {recursive: true, force: true})
  })
  const now = Date.now()
  const routine = createOwnerRoutine(source, {
    member: dexter.dexter, instruction: 'Publish an improvement pulse.', everyMinutes: 1440, firstAt: now,
  }, now)
  const task = dispatchChatRoutine(source, now)!
  const page = publishPage(source, dexter.dexter, task, {
    title: 'Workshop improvement pulse', summary: 'The current report includes aggregate evidence.',
    sections: [{heading: 'Checks', body: 'Fresh evidence.'}],
  })
  routineLeadershipReports(source, routine.id, true)
  const received = (pack: Pack, thread: string) => pack.rows(
    "select id,body from events where thread=? and json_extract(body,'$.routinePageReport.sourceTask')=?", thread, task,
  )
  syncRoutineLeadershipReports(packs)
  assert.equal(received(center, chief.thread).length, 1)
  assert.equal(received(source, dexter.thread).length, 0)
  assert.equal(routineLeadershipReports(source, routine.id).receipts.length, 1)
  const mason = workshopAlpha(source)
  syncRoutineLeadershipReports(packs)
  syncRoutineLeadershipReports(packs)
  assert.equal(received(source, mason.thread).length, 1)
  assert.equal(received(center, chief.thread).length, 1)
  assert.equal(received(source, dexter.thread).length, 0)
  assert.equal(JSON.parse(received(source, mason.thread)[0].body).routinePageReport.token, page.token)
  assert.equal(routineLeadershipReports(source, routine.id).receipts.length, 2)
  source.run("delete from routine_leadership_deliveries where task=? and role='alpha'", task)
  syncRoutineLeadershipReports(packs)
  assert.equal(received(source, mason.thread).length, 1)
  assert.equal(routineLeadershipReports(source, routine.id).receipts.length, 2)
})

test('leadership delivery uses the owner command and appears in Alpha and Chief receiving snapshots',async t=>{
  const root=mkdtempSync(join(tmpdir(),'wolfpack-page-routing-'))
  const dir=join(root,'packs');mkdirSync(dir)
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  const binding={provider:'ollama' as const, model:'fixture'}
  const thread=p.agent('Vesper','Release lead','V',binding)
  const alphaThread=p.agent('Anvil','Alpha','A',binding)
  const member=String(p.one('select owner from threads where id=?',thread).owner)
  const alphaMember=String(p.one('select owner from threads where id=?',alphaThread).owner)
  setPackAlpha(p,alphaMember)
  const packs=new Set([p])
  const center=setupCommandCenter(dir,packs)
  const chief=chiefChat(center)!
  const now=Date.now()
  const routine=createOwnerRoutine(p,{member,instruction:'Publish release report.',everyMinutes:1440,firstAt:now},now)
  const task=dispatchChatRoutine(p,now)!
  const report=publishPage(p,member,task,{title:'Release receipt',summary:'Latest release passed all required hosted checks.',sections:[{heading:'Checks',body:'Exact revision verified.'}]})
  p.run("update tasks set state='completed' where id=?",task)
  for(const pack of packs) pack.db.close()
  const server=launch(root,{...serverEnv,WOLFPACK_PUBLIC_URL:'https://pages.example.test'})
  t.after(async()=>{server.child.kill('SIGTERM');await exited(server.child);rmSync(root,{recursive:true,force:true})})
  const {port,publicPort}=await server.listening
  const url='http://127.0.0.1:'+port
  const token=readFileSync(join(root,'server/control.token'),'utf8').trim()
  const post=async(path:string,body:unknown,auth=token)=>fetch(url+path,{method:'POST',
    headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)})
  const command=async(action:string,args:unknown)=>{
    const response=await post('/v1/command',{action,args});const body=await response.json()
    assert.ok(response.ok,JSON.stringify(body));return body.result
  }
  const {code}=await (await post('/v1/pairing-codes',{role:'operator'})).json()
  const paired=await (await post('/v1/pair',{code,name:'Operator phone'},'')).json()
  const operator=paired.access ?? paired.token
  assert.equal((await post('/v1/command',{action:'routineLeadershipReports',args:{pack:p.id,id:routine.id,enabled:true}},operator)).status,403)
  assert.equal((await post('/v1/command',{action:'workshopMemoryFeedback',args:{pack:p.id}},operator)).status,403)
  const enabled=await command('routineLeadershipReports',{pack:p.id,id:routine.id,enabled:true})
  assert.equal(enabled.enabled,true)
  const first=Date.now()
  let receipts:any[]=[]
  while(Date.now()-first<25000){
    const state=await command('routineLeadershipReports',{pack:p.id,id:routine.id})
    receipts=state.receipts
    if(receipts.length===2)break
    await new Promise(resolve=>setTimeout(resolve,300))
  }
  assert.equal(receipts.length,2)
  const publicBase=JSON.parse(readFileSync(join(root,'server/server.json'),'utf8')).publicUrl
  const publishedUrl=publicBase+'/p/'+report.token
  const pageResponse=await fetch('http://127.0.0.1:'+publicPort+'/p/'+report.token)
  assert.equal(pageResponse.status,200)
  assert.ok((await pageResponse.text()).includes('Release receipt'))
  for(const [pack,receivingThread,role] of [[p.id,alphaThread,'alpha'],[center.id,chief.thread,'chief']]){
    const receipt=receipts.find(r=>r.role===role)
    assert.equal(receipt.thread,receivingThread)
    const snapshot=await command('snapshot',{pack})
    const event=snapshot.events.find((e:{id:string})=>e.id===receipt.event)
    assert.ok(event,'The report appears in the destination snapshot')
    assert.equal(event.thread,receivingThread)
    assert.ok(event.body.text.includes(publishedUrl))
    assert.ok(event.body.text.includes('Vesper · Wolfpack'))
  }
})
