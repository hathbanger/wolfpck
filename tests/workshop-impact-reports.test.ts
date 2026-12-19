import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import { impactMetrics, impactReportRoutes, setImpactReport, syncImpactReports } from '../runtime/workshop/impact-reports.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { workshopAlpha } from '../runtime/workshop/alpha.ts'
import { chiefChat, setupCommandCenter } from '../runtime/command-center.ts'
import { defineDurableGoal, recordDurableGoalCheck } from '../runtime/durable-goals.ts'
import { mayRun } from '../server/roles.ts'
import { launch, exited } from './fixtures/wolfpackd.ts'

const binding = {provider:'ollama' as const, model:'fixture'}
const day=86_400_000, now=Date.UTC(2026,11,14,12), end=Date.UTC(2026,11,14)
function setup(t:test.TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'workshop-impact-'))
  const p=new Pack(dir,randomUUID(),'Product'), other=new Pack(dir,randomUUID(),'Other')
  const thread=p.agent('Rivet','Alpha','R',binding), otherThread=p.agent('Scout','Support','S',binding)
  const member=String(p.one('select owner from threads where id=?',thread).owner)
  setPackAlpha(p,member)
  other.agent('Pilot','Alpha','P',binding)
  const packs=new Set([p,other]), center=setupCommandCenter(dir,packs)
  const w=createWorkshop(dir,packs,process.cwd())
  installSkillTables(w);installReviews(w)
  t.after(()=>{for(const pack of packs)pack.db.close();rmSync(dir,{recursive:true,force:true})})
  return {p,other,thread,otherThread,member,packs,center,w,chief:chiefChat(center)!}
}
function messages(p:Pack,thread:string) {
  return p.rows("select id,body from events where thread=? and json_type(body,'$.workshopImpactReport')='object'",thread)
}

test('Workshop reports wait for its own registered Alpha and deliver once after setup',t=>{
  const {w,packs,center,chief}=setup(t)
  setAutonomy(w,w,true)
  setImpactReport(w,w,true)
  syncImpactReports(w,packs,now)
  assert.equal(impactReportRoutes(w).find(row=>row.pack===w.id)?.alphaDelivered,0)
  const mason=workshopAlpha(w)
  syncImpactReports(w,packs,now)
  syncImpactReports(w,packs,now)
  assert.equal(impactReportRoutes(w).find(row=>row.pack===w.id)?.alphaDelivered,1)
  assert.equal(messages(w,mason.thread).length,1)
  assert.equal(messages(center,chief.thread).length,1)
})

test('weekly Workshop report uses explicit opt-in, current Alpha and Chief, with restart-safe receiving receipts',t=>{
  const {p,other,thread,otherThread,packs,center,w,chief}=setup(t)
  setAutonomy(w,p,true);setAutonomy(w,other,true)
  syncImpactReports(w,packs,now)
  assert.equal(messages(p,thread).length,0)
  assert.equal(messages(center,chief.thread).length,0)
  assert.equal(mayRun('operator','workshopImpactReports',w.id),false)
  assert.equal(mayRun('admin','workshopImpactReports',w.id),true)
  assert.equal(setImpactReport(w,p,true)[0].enabled,1)
  w.run('insert into dexter_observations values(?,?,?,?,?,?,?,?)',p.id,1,end-day,'handoff','private-correlation','received','team.consult','private-document')
  w.run('insert into dexter_observations values(?,?,?,?,?,?,?,?)',other.id,1,end-day,'handoff','other-correlation','failed','team.consult','private-other')
  syncImpactReports(w,packs,now)
  const alpha=messages(p,thread), chiefMessages=messages(center,chief.thread)
  assert.equal(alpha.length,1);assert.equal(chiefMessages.length,1)
  assert.equal(messages(p,otherThread).length,0)
  const text=JSON.parse(alpha[0].body).text
  assert.match(text,/Handoffs received 1 \/ 0, failed 0 \/ 0/)
  assert.doesNotMatch(text,/private-correlation|private-document|private-other/)
  assert.equal(JSON.parse(chiefMessages[0].body).text,text)
  assert.equal(impactReportRoutes(w)[0].lastPeriod,end)
  assert.equal(impactReportRoutes(w)[0].alphaDelivered,1)
  assert.equal(impactReportRoutes(w)[0].chiefDelivered,1)
  w.run("delete from workshop_impact_receipts where role='chief'")
  syncImpactReports(w,packs,now)
  assert.equal(messages(center,chief.thread).length,1)
  assert.equal(w.one('select count(*) n from workshop_impact_receipts').n,2)
  setPackAlpha(p,String(p.one('select owner from threads where id=?',otherThread).owner))
  syncImpactReports(w,packs,now)
  assert.equal(messages(p,otherThread).length,0)
  syncImpactReports(w,packs,now+7*day)
  assert.equal(messages(p,otherThread).length,1)
  assert.equal(messages(center,chief.thread).length,2)
  setImpactReport(w,p,false)
  syncImpactReports(w,packs,now+14*day)
  assert.equal(messages(center,chief.thread).length,2)
})

test('verified goal metrics use completed host checks and preserve unmeasured cost',t=>{
  const {p,thread,member,w}=setup(t)
  setAutonomy(w,p,true)
  const root=randomUUID()
  p.run('insert into roots(id,objective) values(?,?)',root,'private evidence')
  const task=p.task(root,member,thread,'private request')
  p.run("update tasks set started=?,state='completed' where id=?",end-day-10_000,task)
  const event=p.event(thread,task,member,'text',{text:'private evidence'})
  p.run('update events set at=? where id=?',end-day,event)
  defineDurableGoal(p,root,'check evidence',[{id:'proof',kind:'deterministic'}])
  recordDurableGoalCheck(p,root,0,[{check:'proof',event,verdict:'met'}])
  p.run(`insert into model_usage(id,at,member,task,root,surface,provider,model,input,cached,output,reasoning,total,ms,outcome,measured,cost)
    values(?,?,?,?,?,'engine','fixture','m',100,0,20,0,120,100,'ok',1,null)`,randomUUID(),end-day,member,task,root)
  const metrics=impactMetrics(w,p,end-7*day,end)
  assert.equal(metrics.verifiedGoals,1)
  assert.equal(metrics.elapsedPerGoal,10)
  assert.equal(metrics.tokensPerGoal,120)
  assert.equal(metrics.costPerGoal,null)
  p.run('update model_usage set measured=0 where task=?',task)
  assert.equal(impactMetrics(w,p,end-7*day,end).tokensPerGoal,null)
  assert.equal(impactMetrics(w,p,end-14*day,end-7*day).verifiedGoals,0)
})


test('owner command delivers a weekly report through the daemon to both receiving snapshots',async t=>{
  const root=mkdtempSync(join(tmpdir(),'workshop-impact-daemon-'))
  const dir=join(root,'packs');mkdirSync(dir)
  const p=new Pack(dir,randomUUID(),'Impact Pack')
  const alpha=p.agent('Rivet','Alpha','R',binding)
  setPackAlpha(p,p.one('select owner from threads where id=?',alpha).owner)
  const packs=new Set([p]), center=setupCommandCenter(dir,packs), chief=chiefChat(center)!
  const w=createWorkshop(dir,packs,process.cwd());installSkillTables(w);installReviews(w)
  setAutonomy(w,p,true)
  const thread=workshopIdentity(w)!.thread
  for(const pack of packs)pack.db.close()
  const server=launch(root)
  t.after(async()=>{server.child.kill('SIGTERM');await exited(server.child);rmSync(root,{recursive:true,force:true})})
  const {port}=await server.listening
  const token=readFileSync(join(root,'server/control.token'),'utf8').trim()
  const post=async(path:string,body:unknown,auth=token)=>fetch('http://127.0.0.1:'+port+path,{method:'POST',headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)})
  const command=async(action:string,args:unknown)=>{
    const response=await post('/v1/command',{action,args});const body=await response.json()
    assert.ok(response.ok,JSON.stringify(body));return body.result
  }
  const args={pack:w.id,thread,source:p.id,enabled:true}
  const {code}=await (await post('/v1/pairing-codes',{role:'operator'})).json()
  const paired=await (await post('/v1/pair',{code,name:'Operator phone'},'')).json()
  assert.equal((await post('/v1/command',{action:'workshopImpactReports',args},paired.access ?? paired.token)).status,403)
  const enabled=await command('workshopImpactReports',args)
  assert.equal(enabled.find((r:{pack:string})=>r.pack===p.id).enabled,1)
  const first=Date.now()
  let received:any[]=[]
  while(Date.now()-first<25000){
    const snapshots=await Promise.all([command('snapshot',{pack:p.id}),command('snapshot',{pack:center.id})])
    received=snapshots.map((snapshot,index)=>snapshot.events.find((event:any)=>event.thread===[alpha,chief.thread][index]&&event.body.workshopImpactReport?.sourcePack===p.id))
    if(received.every(Boolean))break
    await new Promise(resolve=>setTimeout(resolve,300))
  }
  assert.ok(received.every(Boolean),'both Alpha and Chief received the report')
  assert.equal(received[0].body.text,received[1].body.text)
  assert.match(received[0].body.text,/Workshop impact · Impact Pack/)
  const state=await command('workshopState',{pack:w.id,thread})
  assert.ok(state.impactReports.find((r:{pack:string})=>r.pack===p.id).lastPeriod)
})
