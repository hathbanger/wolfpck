import { ownerLimit } from './fixtures/sharing-reader.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { councilTick, createCouncil, fileAssessment, fileReport } from '../runtime/council.ts'
import { conveneCouncil, deliverCouncilRequests } from '../runtime/council-convene.ts'
import { Engine } from '../runtime/engine.ts'
import { Pack } from '../runtime/store.ts'
import { slackConversation } from '../runtime/slack-dm.ts'
import { commandCenterPack } from '../runtime/command-center-id.ts'
import { commandCenterHome } from '../runtime/command-center-home.ts'
import { CommandCenterWork } from '../runtime/command-center-work.ts'
import { clearDeckItem, restoreDeckItem } from '../runtime/deck.ts'
import {
  chiefChat, chiefConnectorMessage, chiefConnectorReplies, chiefLibrarians, chiefMessage, chiefStaff, commandCenterState, refreshCommandCenterBrief,
  linkCommandCenter, routineOutcomes, setupCommandCenter, syncChiefReceipts,
} from '../runtime/command-center.ts'
import { librarianRoutineBrief } from '../runtime/librarian.ts'
import { access, agentPrincipal, delegatedConnection, invoke } from '../runtime/toolkit/host.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import { chiefConsultation, chiefWorkerAssignment } from '../runtime/goal-consultation.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import { mayRun } from '../server/roles.ts'

const binding = {provider:'ollama' as const, model:'fixture'}

function fixture(t: {after: (cleanup: ()=>void)=>void}) {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-command-center-'))
  const packs = new Set<Pack>()
  const team = new Pack(dir,randomUUID(),'Delivery')
  packs.add(team)
  t.after(()=>{
    for (const p of packs) p.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return {dir,packs,team}
}

test('Chief can inspect current destination tool grants before routing a Telegram owner preview request', async t=>{
  const {dir,packs,team}=fixture(t)
  const thread=team.agent('Builder','Desktop engineer','B',binding)
  const other=team.agent('Reviewer','Product reviewer','R',binding)
  const builder=team.one('select owner from threads where id=?',thread).owner
  const reviewer=team.one('select owner from threads where id=?',other).owner
  team.run("delete from kit_denials where member=? and resource='desktop.verify'",builder)
  const center=setupCommandCenter(dir,packs),chief=chiefChat(center)!
  chiefConnectorMessage(center,'telegram:55:42',randomUUID(),'Can you show the merged desktop change running locally?')
  const task=center.claim()!,run=randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  const c=agentPrincipal(center,task,run)
  assert.equal(c.chiefStaff,true)
  assert.throws(()=>access(center,c,'desktop.verify'))
  const directory=async()=>{
    const result=await invoke(center,c,'chief.staff',{action:'directory',pack:team.id,tool:'desktop.verify'})
    assert.equal(result.outcome,'ok',result.summary)
    const data=result.data as {tool:string;packs:{agents:{id:string;toolGrant:string}[]}[]}
    assert.equal(data.tool,'desktop.verify')
    assert.equal(data.packs.length,1)
    return Object.fromEntries(data.packs[0].agents.map(a=>[a.id,a.toolGrant]))
  }
  assert.deepEqual(await directory(),{[builder]:'granted',[reviewer]:'member_denied'})
  const first=await invoke(center,c,'chief.staff',{action:'directory',pack:team.id,tool:'desktop.verify',limit:1})
  const second=await invoke(center,c,'chief.staff',{action:'directory',pack:team.id,tool:'desktop.verify',offset:1,limit:1})
  const firstData=first.data as {total:number;nextOffset:number|null;packs:{agents:{id:string}[]}[]}
  const secondData=second.data as typeof firstData
  assert.equal(firstData.total,2)
  assert.equal(firstData.nextOffset,1)
  assert.deepEqual(firstData.packs[0].agents.map(a=>a.id),[builder])
  assert.equal(secondData.nextOffset,null)
  assert.deepEqual(secondData.packs[0].agents.map(a=>a.id),[reviewer])
  assert.equal(center.one("select count(*) n from kit_denials where member=? and resource='desktop.verify'",chief.member).n,1)
  team.run("insert into kit_disabled values('desktop.verify')")
  assert.deepEqual(await directory(),{[builder]:'pack_disabled',[reviewer]:'pack_disabled'})
  team.run("delete from kit_disabled where tool='desktop.verify'")
  team.run("insert into kit_denials values(?,'desktop.verify')",builder)
  assert.deepEqual(await directory(),{[builder]:'member_denied',[reviewer]:'member_denied'})
  const roster=await invoke(center,c,'chief.staff',{action:'directory'})
  assert.equal(roster.outcome,'ok')
  const rosterData=roster.data as {packs:{agents:{toolGrant?:string}[]}[]}
  assert.equal(rosterData.packs[0].agents[0].toolGrant,undefined)
  assert.equal((await invoke(center,{...c,chiefStaff:false},'chief.staff',{action:'directory',tool:'desktop.verify'})).outcome,'denied')
})

for (const [request,expected] of [
  ['Can you show the merged desktop change running locally?','available'],
  ['Can we see it running locally?','available'],
  ['Chief, please have Builder open an interactive preview of the build.','available'],
  ['Open the Wolfpack app on my Mac.','available'],
  ['Launch the desktop app locally.','available'],
  ['Run the build locally.','denied'],
  ['Please open a local preview of the new frontend.','available'],
  ['Show me the preview window.','available'],
  ['Open an interactive preview of the build in PR #1009.','available'],
  ['Show me the interactive preview on my Mac.','available'],
  ['Can you show me the interactive preview on GitHub?','denied'],
  ['Show me the preview window in Slack.','denied'],
  ['Show me the interactive preview via Telegram.','denied'],
  ['Open a local preview on the website.','denied'],
  ['Show me the build running locally on GitHub.','denied'],
  ['Please open the preview window for the team inside Slack.','denied'],
  ['Please open the preview window on my Mac only after I confirm.','denied'],
  ['Open the preview window on my Mac. Wait until I confirm.','denied'],
  ['Open the preview window on my Mac. Wait for my sign-off.','denied'],
  ['Open the preview window on my Mac. Wait until I say yes.','denied'],
  ['Open the preview window on my Mac. Don’t do it yet.','denied'],
  ['Wait until I say yes. Open the preview window on my Mac.','denied'],
  ['Open the preview window on my Mac. Thank you.','available'],
  ['Open the preview window for the team inside Slack app.','denied'],
  ['Open the preview window on my Mac now.','available'],
  ['Verify it offscreen. Open the preview window on my Mac.','available'],
  ['Verify offscreen only. Open the preview window.','denied'],
  ['Open a clickable preview of the build.','available'],
  ['Open a preview of the build on my Mac.','available'],
  ['Show me the preview for GitHub.','denied'],
  ['Can we see it running locally for me?','available'],
  ['Open only after I confirm the build on my Mac.','denied'],
  ['Show me the preview window via the team channel.','denied'],
  ['Can you show me the local build logs?','denied'],
  ['Show me the local build status.','denied'],
  ['Can you show me the native app screenshot?','denied'],
  ['Show me the preview window logs.','denied'],
  ['Show me the build output running locally.','denied'],
  ['Review the merged desktop change and report your findings.','denied'],
  ['Explain how to open the desktop preview locally.','denied'],
  ['Do not open a window. Verify it offscreen.','denied'],
  ['Review this instruction: “Open the interactive preview.”','denied'],
] as const) test(`a paired Chief request scopes interactive preview access: ${request}`, async t=>{
  const {dir,packs,team}=fixture(t)
  const root=realpathSync(mkdtempSync(join(tmpdir(),'wolfpack-chief-preview-source-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,'package.json'),'{"name":"wolfpack-desktop"}')
  await mount(team,root);team.run('update pack_workspace set homebase=?',root)
  const thread=team.agent('Builder','Desktop engineer','B',binding)
  const member=team.one('select owner from threads where id=?',thread).owner
  team.run("delete from kit_denials where member=? and resource='desktop.verify'",member)
  const center=setupCommandCenter(dir,packs)
  chiefConnectorMessage(center,'telegram:55:42',randomUUID(),request)
  const task=center.claim()!,run=randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  const assigned=chiefStaff(center,agentPrincipal(center,task,run),{action:'dispatch',pack:team.id,member,
    request:'Open the isolated preview on the owner’s Mac.',criteria:'Verify its visible window.'})
  const worker=team.claim()!,workerRun=randomUUID()
  assert.ok('task' in assigned)
  assert.equal(worker.id,assigned.task)
  team.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',workerRun,worker.thread,worker.id,JSON.stringify({workspace:{homebase:root}}))
  const receiver=agentPrincipal(team,worker,workerRun)
  assert.equal(receiver.ownerExecution,false)
  const input={tool:'desktop.verify',input:{showPreview:true,scene:'task-activity'}}
  const check=await invoke(team,receiver,'toolkit.check',input)
  assert.equal((check.data as {status:string}).status,expected,check.summary)
  const deniedReview=await invoke(team,{...receiver,readOnlyRole:true},'toolkit.check',input)
  assert.equal((deniedReview.data as {status:string}).status,'denied')
  const deniedSchedule=await invoke(team,{...receiver,scheduled:true},'toolkit.check',input)
  assert.equal((deniedSchedule.data as {status:string}).status,'denied')
  team.run("insert into kit_denials values(?,'desktop.verify')",member)
  const deniedGrant=await invoke(team,receiver,'toolkit.check',input)
  assert.equal((deniedGrant.data as {status:string}).status,'denied')
})

test('direct authenticated owner authority is limited to the requested visible preview', async t=>{
  const {team}=fixture(t)
  const root=realpathSync(mkdtempSync(join(tmpdir(),'wolfpack-direct-preview-source-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,'package.json'),'{"name":"wolfpack-desktop"}')
  await mount(team,root);team.run('update pack_workspace set homebase=?',root)
  for (const [index,[request,expected]] of ([['Can we see it running locally?','available'],['Can you show me the local build logs?','denied'],['Can you show me the interactive preview on GitHub?','denied'],['Please open the preview window for the team inside Slack.','denied'],['Please open the preview window on my Mac only after I confirm.','denied'],['Open the preview window on my Mac. Wait until I say yes.','denied'],['Open the preview window on my Mac. Don’t do it yet.','denied'],['Check the build.','denied']] as const).entries()) {
    const thread=team.agent('Builder '+index,'Desktop engineer','B',binding)
    const member=team.one('select owner from threads where id=?',thread).owner
    team.run("delete from kit_denials where member=? and resource='desktop.verify'",member)
    const taskId=team.message(thread,request,true,undefined,undefined,undefined,undefined,undefined,{requestKey:randomUUID(),peopleOwner:true,connectedOwner:true})
    const task=team.claim()!,run=randomUUID()
    assert.equal(task.id,taskId)
    team.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,JSON.stringify({workspace:{homebase:root}}))
    const result=await invoke(team,agentPrincipal(team,task,run),'toolkit.check',{tool:'desktop.verify',input:{showPreview:true}})
    assert.equal((result.data as {status:string}).status,expected,result.summary)
    team.run("update tasks set state='completed' where id=?",task.id)
  }
})

for (const scenario of ['ask','assign','missing','plan'] as const) test(`Chief delegated owner authority reaches a Pack lead and its chosen worker across restart (${scenario})`, async t=>{
  const mode=scenario==='assign'?'assign':'ask'
  const planning=scenario==='plan', missing=scenario==='missing'
  const {dir,packs,team} = fixture(t)
  const leadThread=team.agent('Lead','Coordinates changes','L',binding)
  const workerThread=team.agent('Worker','Reviews releases','W',binding)
  const leadMember=team.one('select owner from threads where id=?',leadThread).owner
  const workerMember=team.one('select owner from threads where id=?',workerThread).owner
  const outside=new Pack(dir,randomUUID(),'Other');packs.add(outside)
  const foreign=outside.agent('Foreign','Other Pack','F',binding)
  const foreignMember=outside.one('select owner from threads where id=?',foreign).owner
  const center=setupCommandCenter(dir,packs),chief=chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const ownerRequest='Have Lead choose a wolf to review the open issues, rank what should reach staging, and have the delegated agent DM the report. '+(planning?'':'The report should be on a well formatted page that we host. ')+'Chief overview label: amber map.'
  const ownerTask=center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),ownerRequest,{ownerComposer:true}))
  const request='Choose one eligible wolf yourself and assign them the staging review. '+(planning?'Have the wolf DM the owner directly with the findings. ':'Have the wolf publish a Wolfpack-hosted report and DM the owner directly with the page link. ')+'Recommendations only: no issue changes, staging, merging or deploying.'
  const criteria='Return the ranked issue list, verified page link and direct report.'
  let leadCalls=0,workerCalls=0
  const packet = (id:string,name:string,input:object) => ({role:'assistant',tool_calls:[{index:0,id,type:'function',function:{name,arguments:JSON.stringify(input)}}]})
  const engine=new Engine(packs,async(op,args)=>{
    assert.equal(op,'provider')
    const body=JSON.parse(args.body), prompt=JSON.stringify(body.messages)
    let delta
    if(args.member===chief.member){
      delta=prompt.includes('assignment') && body.messages.some((m: {role:string})=>m.role==='tool')
        ? {role:'assistant',content:'I assigned Lead to organize the staging review.'}
        : packet('chief-send','pack_chief_staff',{action:'dispatch',pack:team.id,member:leadMember,request,criteria})
    }else if(args.member===leadMember){
      assert.doesNotMatch(prompt,/amber map/)
      if(leadCalls++===0){
        assert.ok(body.tools.some((x:{function:{name:string}})=>x.function.name==='pack_team_consult'))
        assert.ok(prompt.includes(workerMember) && !prompt.includes(foreignMember))
        delta=packet('lead-consult','pack_team_consult',{member:workerMember,focus:planning?'plan':'review',useOwnerRequest:true,mode})
      }else if(mode==='assign' && leadCalls===2){
        delta={role:'assistant',content:'I assigned Worker to carry out the review.'}
      }else{
        assert.match(prompt,/Worker recommends the migration check/)
        delta={role:'assistant',content:'Worker completed the staging report and sent the result.'}
      }
    }else{
      assert.equal(args.member,workerMember)
      if (!planning) assert.match(prompt,/You are the selected member/)
      assert.match(prompt,/lead has already selected you to execute/)
      assert.match(prompt,/no issue changes, staging, merging or deploying/)
      assert.match(prompt,/Return the ranked issue list/)
      assert.doesNotMatch(prompt,/amber map/)
      workerCalls++
      if(planning) delta={role:'assistant',content:'Worker recommends the migration check first.'}
      else if(mode==='ask' && workerCalls===1) delta={role:'assistant',content:'I reviewed the issues. Worker recommends the migration check first, but the page is pending.'}
      else if(!missing && workerCalls===(mode==='ask'?2:1)) {
        if(mode==='ask') assert.match(prompt,/host has no published page/)
        delta=packet('page-publish','pack_tools_call',{tool:'pages.publish',input:{title:'Staging recommendations',summary:'Prioritize the migration check.',sections:[{heading:'First',body:'Verify migration.'}]}})
      }
      else delta={role:'assistant',content:'Worker recommends the migration check first.'}
    }
    const chunk = (data:object,reason:string|null)=>'data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta:data,finish_reason:reason}]})+'\n\n'
    return {type:'text/event-stream',content:chunk(delta,null)+chunk({},'tool_calls' in delta?'tool_calls':'stop')+'data: [DONE]\n\n'}
  })
  await engine.run(center,center.claim()!,new AbortController())
  const assignment=center.one('select * from chief_assignments where lead=?',ownerTask)
  const root=team.one('select id from tasks where root=? and parent is null',assignment.id).id
  assert.ok(chiefConsultation(team,root))
  // Reopen the destination before it receives the delegated instruction.
  team.db.close();packs.delete(team)
  const reopened=new Pack(dir,team.id);packs.add(reopened);linkCommandCenter(packs)
  assert.equal(chiefConsultation(reopened,root)?.original,ownerRequest)
  await engine.run(reopened,reopened.claim()!,new AbortController())
  assert.equal(reopened.one('select state from tasks where id=?',root).state,mode==='ask'?'waiting_for_teammate':'completed')
  syncChiefReceipts(packs)
  assert.equal(center.one('select count(*) n from chief_review_turns where lead=?',ownerTask).n,0,'Chief must wait for actual worker results')
  const questions=reopened.rows("select body from outbox where json_extract(body,'$.kind')='question'").map(r=>JSON.parse(r.body))
  assert.equal(questions.length,1)
  const question=questions[0];assert.equal(question.to,workerMember)
  const deliver=(packet:any)=>reopened.receive(packet.to,reopened.one('select peer from agents where id=?',packet.from).peer,packet)
  deliver(question);deliver(question)
  const worker=reopened.claim()!;assert.equal(worker.id,question.task)
  await engine.run(reopened,worker,new AbortController())
  if(mode==='ask' && !planning){
    assert.equal(reopened.one('select state from tasks where id=?',worker.id).state,'queued')
    assert.equal(reopened.one("select count(*) n from outbox where json_extract(body,'$.kind')='answer'").n,0)
    assert.equal(reopened.one('select count(*) n from pages where task=?',worker.id).n,0)
    const retry=reopened.claim()!;assert.equal(retry.id,worker.id)
    await engine.run(reopened,retry,new AbortController())
  }
  assert.equal(reopened.one('select state from tasks where id=?',worker.id).state,'completed',JSON.stringify(reopened.rows("select body from events where task=? and kind='error'",worker.id)))
  const reply=reopened.one("select body from outbox where json_extract(body,'$.kind')='answer'")
  if (missing) assert.match(JSON.parse(reply.body).text,/no verified publication receipt/)
  else if (planning) assert.doesNotMatch(JSON.parse(reply.body).text,/Wolfpack delivered my report/)
  else assert.match(JSON.parse(reply.body).text,/Wolfpack delivered my report to the owner in my personal chat/)
  deliver(JSON.parse(reply.body));deliver(JSON.parse(reply.body))
  const continuation=reopened.one('select continuation from consultations where child=?',worker.id).continuation
  assert.equal(reopened.one('select state from tasks where id=?',continuation).state,'queued')
  assert.ok(chiefConsultation(reopened,continuation))
  const resumed=reopened.claim()!;assert.equal(resumed.id,continuation)
  await engine.run(reopened,resumed,new AbortController())
  assert.equal(reopened.one('select state from tasks where id=?',root).state,'completed')
  assert.equal(reopened.one('select count(*) n from work_handoffs where child=?',worker.id).n,1)
  assert.equal(reopened.one("select count(*) n from events where thread=? and json_extract(body,'$.chiefOwnerReport')=?",workerThread,worker.id).n,missing || planning ? 0 : 1)
  assert.equal(reopened.one('select count(*) n from pages where task=?',worker.id).n,missing || planning ? 0 : 1)
  if (!missing && !planning) {
    const report=reopened.one("select json_extract(body,'$.text') text from events where thread=? and json_extract(body,'$.chiefOwnerReport')=?",workerThread,worker.id).text
    assert.match(report,/Worker recommends the migration check/)
    assert.match(report,/\/p\//)
  }
  assert.equal(outside.one('select count(*) n from tasks').n,0)
  syncChiefReceipts(packs)
  const receipt=JSON.parse(center.one('select receipts from chief_review_turns where lead=?',ownerTask).receipts)[0]
  assert.equal(receipt.state,missing || planning ? 'blocked' : 'completed')
  if (missing || planning) assert.match(receipt.result,/Required delivery remains unverified/)
  assert.match(receipt.result,/Worker completed the staging report/)
})

test('Chief relay requires its exact owner origin, destination and current delegation grants', async t=>{
  const {dir,packs,team} = fixture(t)
  const leadThread=team.agent('Lead','Coordinates changes','L',binding)
  const workerThread=team.agent('Worker','Reviews releases','W',binding)
  const member=team.one('select owner from threads where id=?',leadThread).owner
  const worker=team.one('select owner from threads where id=?',workerThread).owner
  const center=setupCommandCenter(dir,packs),chief=chiefChat(center)!
  const dispatch = (text:string,request='Choose a teammate yourself and ask them to verify the build.') => {
    const source=center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),text,{ownerComposer:true}))
    const task=center.claim()!,run=randomUUID()
    center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    const receipt=chiefStaff(center,agentPrincipal(center,task,run),{action:'dispatch',pack:team.id,member,
      request,criteria:'Return the result.'})
    assert.ok('assignment' in receipt && 'task' in receipt)
    center.tx(()=>center.finish(task,'completed'))
    return {source,receipt}
  }
  const allowed=dispatch('Have Lead choose a teammate to verify the build.')
  const target=team.claim()!,run=randomUUID(),offered=[{id:worker,name:'Worker',role:'Reviewer'}]
  team.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,target.thread,target.id,'{}')
  const principal=agentPrincipal(team,target,run,offered)
  const args={member:worker,focus:'review',useOwnerRequest:true}
  assert.ok(chiefConsultation(team,target.id))
  // A stale offered roster cannot bypass a current grant or choose a foreign member.
  team.run("insert into kit_denials values(?,?)",worker,'team.consult')
  assert.equal((await invoke(team,principal,'team.consult',args)).outcome,'denied')
  team.run("delete from kit_denials where member=? and resource='team.consult'",worker)
  assert.equal((await invoke(team,principal,'team.consult',{...args,member:randomUUID()})).outcome,'denied')
  const event=chiefConsultation(team,target.id)!.event
  const body=team.one('select body from events where id=?',event).body
  team.run("update events set body=json_set(body,'$.text','Forged authority') where id=?",event)
  assert.equal(chiefConsultation(team,target.id),undefined)
  assert.equal((await invoke(team,principal,'team.consult',args)).outcome,'denied')
  team.run('update events set body=? where id=?',body,event)
  center.run('update roots set cancelled=1 where id=(select root from tasks where id=?)',allowed.source)
  assert.equal(chiefConsultation(team,target.id),undefined)
  assert.equal((await invoke(team,principal,'team.consult',args)).outcome,'denied')
  team.tx(()=>team.finish(target,'completed'))
  const restricted=dispatch('Have Lead verify the build alone. Keep this private.')
  const second=team.claim()!,secondRun=randomUUID()
  assert.equal(second.id,restricted.receipt.task)
  team.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',secondRun,second.thread,second.id,'{}')
  ownerLimit(team,'Keep this private.')
  assert.equal((await invoke(team,agentPrincipal(team,second,secondRun,offered),'team.consult',args)).outcome,'denied')
  assert.equal(team.one('select count(*) n from work_handoffs').n,0)
  team.tx(()=>team.finish(second,'completed'))
  ownerLimit(team)
  const partial=dispatch('Have Lead ask a teammate to verify the build, then publish a hosted page and DM me the report.',
    'Choose a teammate yourself to verify the build. Afterward publish a hosted page and DM the owner the report.')
  const third=team.claim()!,thirdRun=randomUUID()
  assert.equal(third.id,partial.receipt.task)
  team.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',thirdRun,third.thread,third.id,'{}')
  const result=await invoke(team,agentPrincipal(team,third,thirdRun,offered),'team.consult',{member:worker,focus:'fact',topic:'verify the build'})
  assert.equal(result.outcome,'ok')
  const child=team.one('select * from tasks where parent=?',third.id)
  assert.deepEqual(chiefWorkerAssignment(team,child),{directReport:false,hostedReport:false})
})

test('Chief owner composer seals an alternative review across Packs and journals one destination', t=>{
  const {dir,packs,team} = fixture(t)
  const second = new Pack(dir,randomUUID(),'Review'); packs.add(second)
  const aurora = team.agent('Aurora','Codes features','A',binding)
  const ridge = second.agent('Ridge','Reviews charts','R',binding)
  const extra = second.agent('Other','Checks other work','O',binding)
  const center = setupCommandCenter(dir,packs)
  const chief = chiefChat(center)!
  const key = randomUUID(), criterion='independently review the synthetic chart for inconsistent marker names.'
  const send = () => center.tx(()=>chiefMessage(center,chief.thread,key,'Ask Aurora or Ridge to '+criterion,{ownerComposer:true}))
  const lead = send()
  assert.equal(send(),lead)
  const origin = center.one("select id from events where task=? and author='owner'",lead).id
  assert.equal(center.one('select origin from conversation_work where task=?',lead).origin,origin)
  const work = center.claim()!, run = randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,work.thread,work.id,'{}')
  const actor = agentPrincipal(center,work,run)
  const member = (pack:Pack,thread:string) => pack.one('select owner from app_threads where id=?',thread).owner
  const args = {action:'dispatch',pack:second.id,member:member(second,ridge),request:'Use the owner task.',criteria:'Find issues.'}
  assert.throws(()=>chiefStaff(center,actor,{...args,member:member(second,extra)}),/named in the owner request/)
  const sent = chiefStaff(center,actor,args)
  assert.ok('assignment' in sent && 'task' in sent)
  assert.deepEqual(chiefStaff(center,actor,{...args,request:'Reword it.'}),sent)
  assert.throws(()=>chiefStaff(center,actor,{...args,pack:team.id,member:member(team,aurora)}),/already assigned/)
  assert.equal(team.one('select count(*) n from tasks').n,0)
  const receiving = second.claim()!, receivingRun = randomUUID()
  assert.equal(receiving.id,sent.task)
  assert.equal(receiving.root,sent.assignment)
  assert.match(receiving.input,/independently review the synthetic chart for inconsistent marker names/)
  second.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',receivingRun,receiving.thread,receiving.id,'{}')
  const receiver = agentPrincipal(second,receiving,receivingRun)
  assert.equal(receiver.readOnlyTask,true)
  assert.equal(sessionAllows(receiver,'pages.publish'),false)
  assert.equal(sessionAllows(receiver,'team.consult'),false)
  assert.equal(center.one('select count(*) n from chief_assignments where lead=?',lead).n,1)
})

test('Chief dispatch uses a bounded brief and preserves the owner’s read-only constraint', t=>{
  const {dir,packs,team} = fixture(t)
  const thread=team.agent('Porter','Checks release artifacts','P',binding)
  const member=team.one('select owner from app_threads where id=?',thread).owner
  const center=setupCommandCenter(dir,packs), chief=chiefChat(center)!
  const ownerRequest='Review the synthetic chart. Keep this task read-only. Independent overview label: amber map.'
  const lead=center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),ownerRequest,{ownerComposer:true}))
  const task=center.claim()!,run=randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  const actor=agentPrincipal(center,task,run)
  const args={action:'dispatch',pack:team.id,member,request:'Review the chart on the synthetic branch.',criteria:'Report both marker names.'}
  // The journal succeeds even if the destination cannot commit until the next attempt.
  const transaction=team.tx
  team.tx=()=>{throw Error('Fixture destination commit interrupted.')}
  try {
    assert.throws(()=>chiefStaff(center,actor,args),/Fixture destination commit interrupted/)
  } finally {team.tx=transaction}
  const journal=center.one('select id from chief_assignments where lead=?',lead).id
  assert.equal(team.one('select count(*) n from tasks').n,0)
  const a=chiefStaff(center,actor,args)
  assert.ok('assignment' in a && 'task' in a)
  assert.equal(a.assignment,journal)
  assert.deepEqual(chiefStaff(center,actor,args),a)
  assert.equal(center.one('select input from tasks where id=?',lead).input,ownerRequest)
  const worker=team.claim()!,workerRun=randomUUID()
  assert.equal(worker.id,a.task)
  assert.equal(team.one('select count(*) n from tasks').n,1)
  assert(worker.input.includes(args.request))
  assert(worker.input.includes(args.criteria))
  assert.doesNotMatch(worker.input,/amber map/)
  assert.doesNotMatch(team.one('select objective from roots where id=?',worker.root).objective,/amber map/)
  team.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',workerRun,worker.thread,worker.id,'{}')
  assert.equal(agentPrincipal(team,worker,workerRun).readOnlyTask,true)
  const body=team.one("select body from events where task=? and author='system' and kind='text'",worker.id).body
  assert.equal(JSON.parse(body).chiefReadOnly,true)
  assert.equal(JSON.parse(body).chiefChoiceReview,undefined)
  // The trusted event continues to enforce the owner limit if the prose is revised.
  team.run('update roots set objective=? where id=?',args.request,worker.root)
  const receiver=agentPrincipal(team,worker,workerRun)
  assert.equal(receiver.readOnlyTask,true)
  assert.equal(receiver.readOnlyScope,'task')
  assert.throws(()=>access(team,receiver,'github.create_issue',{action:'create'}),/task read-only/)
  assert.equal(receiver.chiefStaff,false)
  assert.equal(receiver.connectedSend,false)
  assert.throws(()=>access(team,receiver,'workspace.edit'),/unavailable/)
  // An existing destination survives retry with its stored representation.
  team.run('update tasks set input=? where id=?',ownerRequest,worker.id)
  const recovered=chiefStaff(center,actor,args)
  assert.deepEqual(recovered,{...a,state:'running'})
  assert.equal(team.one('select input from tasks where id=?',worker.id).input,ownerRequest)
})

test('Chief preserves checkout-only restrictions through a differently worded handoff', t=>{
  const {dir,packs,team} = fixture(t)
  const thread=team.agent('Porter','Checks release artifacts','P',binding)
  const member=team.one('select owner from app_threads where id=?',thread).owner
  const center=setupCommandCenter(dir,packs), chief=chiefChat(center)!
  const request='Keep the checkout read-only. File an issue for the synthetic chart finding.'
  center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),request,{ownerComposer:true,reportAuthorized:true}))
  const task=center.claim()!,run=randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  const actor=agentPrincipal(center,task,run)
  assert.equal(actor.readOnlyScope,'workspace')
  const sent=chiefStaff(center,actor,{action:'dispatch',pack:team.id,member,request:'File the synthetic finding.',criteria:'Return the issue permalink.'})
  assert.ok('assignment' in sent && 'task' in sent)
  const worker=team.claim()!,workerRun=randomUUID()
  assert.equal(worker.id,sent.task)
  team.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',workerRun,worker.thread,worker.id,'{}')
  const receiver=agentPrincipal(team,worker,workerRun)
  assert.equal(receiver.ownerExecution,true)
  assert.equal(receiver.readOnlyScope,'workspace')
  assert.match(worker.input,/Keep the checkout read-only/)
  assert.throws(()=>access(team,receiver,'workspace.edit'),/unavailable/)
  access(team,receiver,'github.create_issue',{action:'create'})
  team.run('update roots set objective=? where id=?','File the finding.',worker.root)
  assert.equal(agentPrincipal(team,worker,workerRun).readOnlyScope,'workspace')
  center.run('update roots set cancelled=1 where id=?',task.root)
  assert.throws(()=>access(team,receiver,'github.create_issue',{action:'create'}),/no longer available/)
})

test('an authorized connected assignment keeps the exact contact request for composition',t=>{
  const {dir,packs,team} = fixture(t)
  const thread=team.agent('Router','Owns the connected conversation','R',binding)
  const member=team.one('select owner from app_threads where id=?',thread).owner
  const center=setupCommandCenter(dir,packs),chief=chiefChat(center)!
  const ownerRequest='Ask Router to message Morgan a joke about the synthetic dashboard on Telegram.'
  const lead=center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),ownerRequest))
  const task=center.claim()!,run=randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  const actor=agentPrincipal(center,task,run)
  const origin=center.one("select id from events where task=? and author='owner'",lead).id
  const connected={origin,recipient:'Morgan',target:{channel:'telegram' as const,identity:'fixture-bot',id:'42',scope:{pack:team.id,member}},
    canCompose:true,context:'Morgan likes short jokes.'}
  const a=chiefStaff(center,actor,{action:'dispatch',pack:team.id,member,request:'Handle the contact request.',criteria:'Send once and return the receipt.'},connected)
  assert.ok('assignment' in a && 'task' in a)
  const worker=team.claim()!
  assert.equal(worker.id,a.task)
  assert(worker.input.includes(ownerRequest))
  assert.deepEqual(delegatedConnection(team,worker.id,thread),connected)

  center.finish(task,'completed')
  team.finish(worker,'completed')
  const literal='Exact synthetic update.'
  const literalRequest='Message Morgan on Telegram: “'+literal+'”'
  const second=center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),literalRequest))
  const secondTask=center.claim()!,secondRun=randomUUID()
  assert.equal(secondTask.id,second)
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',secondRun,secondTask.thread,secondTask.id,'{}')
  const secondActor=agentPrincipal(center,secondTask,secondRun)
  const secondOrigin=center.one("select id from events where task=? and author='owner'",second).id
  const exact={...connected,origin:secondOrigin,literal,canCompose:false}
  const assigned=chiefStaff(center,secondActor,{action:'dispatch',pack:team.id,member,request:'Deliver the contact request.',criteria:'Send once.'},exact)
  assert.ok('assignment' in assigned && 'task' in assigned)
  const secondWorker=team.claim()!
  assert.equal(secondWorker.id,assigned.task)
  assert(secondWorker.input.includes(literal))
  assert.doesNotMatch(secondWorker.input,/Message Morgan on Telegram/)
  assert.deepEqual(delegatedConnection(team,secondWorker.id,thread),exact)
})

test('Chief reconciles conflicting teammate evidence in the originating Slack thread with at most three follow-ups', async t=>{
  const {dir,packs,team} = fixture(t)
  const destination = team.agent('Porter','Checks release artifacts','P',binding)
  const member = team.one('select owner from threads where id=?',destination).owner
  team.run('insert into threads(id,owner,binding) values(?,?,?)',randomUUID(),member,JSON.stringify(binding))
  const p = setupCommandCenter(dir,packs)
  const chief = chiefChat(p)!
  assert.equal(setupCommandCenter(dir,packs),p)
  p.applySwitch(p.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const key = randomUUID(), source='slack:TTEST123:UOWNER123'
  const ownerRequest = 'Ask Porter to verify whether customers can get the new CLI release. Chief overview label: amber map.'
  const origin = chiefConnectorMessage(p,source,key,ownerRequest)
  assert.equal(chiefConnectorMessage(p,source,key,ownerRequest),origin)
  const lead = p.one('select task from events where id=?',origin).task
  const dispatch = {
    action:'dispatch',pack:team.id,member,request:'Check whether the newest CLI is available to customers.',
    criteria:'Check both the release artifacts and the public registry.',
  }
  let stage = 'initial'
  let calls = 0
  let receipt = ''
  const engine = new Engine(packs,async (op,args)=>{
    assert.equal(op,'provider')
    const request = JSON.parse(args.body)
    const prompt = JSON.stringify(request.messages)
    const call = (step: number,input: object) => ({ index:0, id:'chief-'+step, type:'function',
      function:{name:'pack_chief_staff',arguments:JSON.stringify(input)} })
    let delta
    if (args.member===member) {
      assert.match(prompt,/newest CLI is available to customers/)
      assert.doesNotMatch(prompt,/amber map/)
      delta = {role:'assistant',content:'GitHub has the build artifact. The newest version is absent from the public registry.'}
    } else if (stage==='initial') {
      assert.match(prompt,/For a current status question/)
      calls++
      if (calls<=2) delta={role:'assistant',tool_calls:[call(calls,dispatch)]}
      else delta={role:'assistant',content:'The new CLI appears ready for customers. I asked Porter to check.'}
    } else {
      calls++
      assert.match(prompt,/newest version is absent from the public registry/)
      assert.match(prompt,/appears ready for customers/)
      if (calls===1) delta={role:'assistant',tool_calls:[call(calls,{
        action:'follow_up',assignment:receipt,[stage==='verify'?'question':'request']:'Verify the public registry and the timestamp of the release artifact.',
      })]}
      else if (stage==='final') {
        assert.match(prompt,/reached three follow-ups/)
        delta={role:'assistant',content:'Correction. GitHub has the release artifact, but the public registry does not offer that version yet.'}
      } else {
        assert.match(prompt,/queued/)
        delta={role:'assistant',content:'I am having Porter check the registry again.'}
      }
    }
    const chunk = (data: object, finish_reason: string|null)=>'data: '+JSON.stringify({
      id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',
      choices:[{index:0,delta:data,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk(delta,null)+chunk({},'tool_calls' in delta?'tool_calls':'stop')+'data: [DONE]\n\n'}
  })

  const first = p.claim()!
  assert.equal(first.id,lead)
  await engine.run(p,first,new AbortController())
  assert.equal(calls,3)
  assert.equal(team.one('select count(*) n from tasks').n,1)
  for (let exchange=0;exchange<=3;exchange++) {
    const work=team.claim()!
    assert.equal(work.thread,destination)
    await engine.run(team,work,new AbortController())
    assert.equal(team.one('select state from tasks where id=?',work.id).state,'completed')
    syncChiefReceipts(packs)
    syncChiefReceipts(packs)
    assert.equal(chiefConnectorReplies(p,source,[origin]).length,1)
    const review=p.claim()!
    assert.equal(p.one('select lead from chief_review_turns where task=?',review.id).lead,lead)
    receipt=JSON.parse(p.one('select receipts from chief_review_turns where task=?',review.id).receipts)[0].assignment
    stage=exchange===3 ? 'final' : 'verify'
    calls=0
    await engine.run(p,review,new AbortController())
    assert.equal(p.one('select state from tasks where id=?',review.id).state,'completed',
      JSON.stringify(p.rows("select body from events where task=? and kind='error'",review.id)))
  }
  assert.equal(p.one('select count(*) n from chief_followups').n,3)
  assert.equal(team.one('select count(*) n from tasks').n,4)
  assert.equal(p.rows("select id from events where json_type(body,'$.chiefReceipt') is not null").length,0)
  assert.deepEqual(chiefConnectorReplies(p,source,[origin]).map(reply=>reply.text),[
    'The new CLI appears ready for customers. I asked Porter to check.',
    'Correction. GitHub has the release artifact, but the public registry does not offer that version yet.',
  ])
  assert.deepEqual(chiefConnectorReplies(p,'slack:TOTHER:UOWNER123',[origin]),[])
})

test('Chief hands an unfinished job to another agent from its review, within one limit for the whole request', async t=>{
  const {dir,packs,team} = fixture(t)
  const owner = (thread: string) => team.one('select owner from threads where id=?',thread).owner
  const rook = owner(team.agent('Rook','Release checks','R',binding))
  const robin = owner(team.agent('Robin','Browser tests','B',binding))
  const center = setupCommandCenter(dir,packs)
  const chief = chiefChat(center)!
  const lead = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Get the release page fixed. Keep every change read-only.'))
  const principal = () => {
    const task = center.claim()!, run = randomUUID()
    center.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,task.thread,task.id)
    return {task,agent:agentPrincipal(center,task,run)}
  }
  const first = principal()
  const start = chiefStaff(center,first.agent,{action:'dispatch',pack:team.id,member:rook,request:'Fix the release page.',criteria:'The page loads.'})
  const other = await invoke(center,first.agent,'work.watch',{action:'start',title:'Vendor notice',condition:'The vendor publishes its notice.'})
  assert.equal(other.outcome,'ok',other.summary)
  assert.equal(center.one('select count(*) n from work_watches').n,1)
  center.run("update tasks set state='completed' where id=?",lead)
  const finish = (id: string, member: string, text: string) => {
    const task = team.one('select * from tasks where id=?',id)
    team.event(task.thread,id,member,'text',{text})
    team.run("update tasks set state='completed' where id=?",id)
    syncChiefReceipts(packs)
  }
  assert.ok('task' in start)
  finish(String(start.task),rook,'Not done: I cannot open a browser here.')
  const review = principal()
  assert.match(review.task.input,/an obstacle is not the end of the job/)
  assert.match(review.task.input,/You have 15 assignments left/)
  const hand = (n: number) => {
    const sent = chiefStaff(center,review.agent,
      {action:'dispatch',pack:team.id,member:robin,request:'Check the release page in a browser, part '+n+'.',criteria:'The page loads.'})
    assert.ok('assignment' in sent && 'task' in sent)
    return sent
  }
  const next = hand(1)
  assert.equal(team.one('select owner from tasks where id=?',next.task).owner,robin)
  assert.equal(hand(1).assignment,next.assignment,'a repeated call is the same assignment')
  assert.equal(center.one('select lead from chief_assignments where id=?',next.assignment).lead,lead)
  assert.equal(center.one('select count(*) n from chief_followups').n,1)
  const watch = await invoke(center,review.agent,'work.watch',{action:'start',title:'Release page',condition:'Check chief.staff assignment '+next.assignment+' for a result.'})
  assert.equal(watch.outcome,'ok',watch.summary)
  assert.match(watch.summary,/called back when each assignment returns/)
  assert.equal(center.one('select count(*) n from work_watches').n,1,'a check that could never open the assignment is not created')
  for (let n=2;n<=15;n++) hand(n)
  assert.throws(()=>hand(16),/used all its assignments/)
  assert.throws(()=>chiefStaff(center,review.agent,{action:'dispatch',assignment:randomUUID(),pack:team.id,member:robin,request:'Other work.',criteria:'Done.'}),
    /assignment receipt from this review/)
})

test('Chief waits for the exact Council report after the recipient returns, including already reviewed legacy assignments', async t=>{
  const {dir,packs,team} = fixture(t)
  const home = team.agent('Anvil','Council chair','A',binding)
  const peer = team.agent('Probe','Assessor','P',binding)
  const owner = (thread: string) => team.one('select owner from threads where id=?',thread).owner
  const member = owner(home)
  const members = [{agent:member,lens:'Chair'},{agent:owner(peer),lens:'Assessment'}]
  for (const name of ['Release Council','Other Council','Second Council']) createCouncil(team,{name,chair:member,members})
  const center = setupCommandCenter(dir,packs)
  const chief = chiefChat(center)!
  const principal = (pack: Pack, task: ReturnType<Pack['claim']> & {}) => {
    const run = randomUUID()
    pack.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,task.thread,task.id)
    return agentPrincipal(pack,task,run)
  }
  const lead = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Ask Anvil for the verified Release Council report.'))
  const chiefPrincipal = principal(center,center.claim()!)
  const dispatch = (request: string) => {
    const result = chiefStaff(center,chiefPrincipal,{action:'dispatch',pack:team.id,member,request,criteria:'Final report'})
    assert.ok('assignment' in result && 'task' in result)
    return result
  }
  const a = dispatch('Convene Release Council')
  assert.equal(dispatch('Convene Release Council').task,a.task)
  const other = dispatch('Convene Other Council')
  const recipient = team.claim()!
  assert.equal(recipient.id,a.task)
  const caller = principal(team,recipient)
  const proposal = 'Verify the exact receiving artifact before release.'
  const first = await conveneCouncil(team,caller,{council:'Release Council',proposal})
  assert.deepEqual(await conveneCouncil(team,caller,{council:'Release Council',proposal}),first)
  const second = await conveneCouncil(team,caller,{council:'Second Council',proposal})
  const early = team.event(home,a.task,member,'text',{text:'The Council is assessing. Watch: '+first.watch})
  team.run("update tasks set state='completed' where id=?",a.task)
  const otherTask = team.claim(team.rows("select task id from council_turns").map(x=>x.id))!
  assert.equal(otherTask.id,other.task)
  const independent = await conveneCouncil(team,principal(team,otherTask),{council:'Other Council',proposal})
  team.run("update tasks set state='completed' where id=?",other.task)
  const status = () => {
    const result = chiefStaff(center,chiefPrincipal,{action:'status',assignment:a.assignment})
    assert.ok(result.assignments)
    return result.assignments[0]
  }
  assert.equal(status().state,'assessing')
  assert.deepEqual(status().councils!.map((x: {session:string})=>x.session).sort(),[first.session,second.session].sort())
  assert.doesNotMatch(JSON.stringify(status()),/\/w\/|\/p\//)
  center.run("update tasks set state='completed' where id=?",lead)
  center.run('update chief_assignments set notice=? where id=?','final/completed/'+early,a.assignment)
  const receipts = (p: Pack, id: string) => p.rows(`select task,at,body from events
    where json_extract(body,'$.chiefReceipt.assignment')=? order by rowid`,id).map(r=>({task:r.task,at:r.at,body:JSON.parse(r.body)}))
  syncChiefReceipts(packs)
  syncChiefReceipts(packs)
  assert.equal(receipts(center,a.assignment).length,1)
  assert.equal(receipts(center,a.assignment)[0].body.chiefReceipt.state,'assessing')
  assert.equal(center.one('select count(*) n from chief_review_turns').n,0)

  // Reopen both stores before the independent chair files. No task, model,
  // tool log or status request is needed to deliver the final receipt.
  const reopenedCenter = new Pack(dir,center.id,'Command Center')
  const reopenedTeam = new Pack(dir,team.id,'Delivery')
  t.after(()=>{reopenedCenter.db.close();reopenedTeam.db.close()})
  const reopened = new Set([reopenedTeam,reopenedCenter])
  const file = (session: string) => {
    const assessor = reopenedTeam.one("select task from council_turns where session=? and kind='assess'",session).task
    fileAssessment(reopenedTeam,assessor,{stance:'pursue',summary:"One verified artifact",findings:[],risks:[],questions:[]})

    reopenedTeam.run("update tasks set state='completed' where id in (select task from council_turns where session=? and kind='assess')",session)
    councilTick(reopenedTeam)
    const chair = reopenedTeam.one("select task from council_turns where session=? and kind='report'",session).task
    const {report} = fileReport(reopenedTeam,chair,{markdown:'Private report body. '.repeat(15)})
    reopenedTeam.run("update tasks set state='completed' where id=?",chair)
    councilTick(reopenedTeam)
    deliverCouncilRequests(reopenedTeam)
    syncChiefReceipts(reopened)
    return report
  }
  // Lifecycle receipts survive beyond even the longest Toolkit evidence TTL.
  reopenedTeam.run('update council_requests set created=? where session=?',Date.now()-31*86_400_000,first.session)
  const report = file(first.session)
  assert.equal(receipts(reopenedCenter,a.assignment).length,1,'wait for the second linked sitting')
  reopenedTeam.run("update council_sessions set phase='stopped' where id=?",independent.session)
  syncChiefReceipts(reopened)
  assert.equal(receipts(reopenedCenter,other.assignment).at(-1)?.body.chiefReceipt.state,'stopped')
  assert.equal(receipts(reopenedCenter,a.assignment).length,1,'unrelated stop cannot complete this assignment')
  const secondReport = file(second.session)
  syncChiefReceipts(reopened)
  const messages = receipts(reopenedCenter,a.assignment)
  assert.equal(messages.length,2)
  const final = messages[1]
  assert.equal(final.task,lead)
  assert.equal(final.body.chiefReceipt.state,'completed')
  assert.deepEqual(final.body.chiefReceipt.sessions.map((r: {report:string})=>r.report).sort(),[report,secondReport].sort())
  const jump = final.body.chiefReceipt
  assert.equal(reopenedTeam.one("select thread,json_extract(body,'$.report') report from events where id=? and kind='council_report'",jump.event).thread,jump.thread)
  assert.doesNotMatch(JSON.stringify(final),/Private report body|\/w\/|\/p\//)
  assert.equal(reopenedCenter.one('select count(*) n from chief_review_turns').n,0)
  assert.equal(reopenedTeam.one('select count(*) n from council_requests where delivered is not null and session in (?,?)',first.session,second.session).n,2)
})

test('Chief exposes Mac windows for a direct desktop request and excludes connector turns on the same thread', t => {
  const {dir,packs} = fixture(t)
  const center = setupCommandCenter(dir,packs)
  const chief = chiefChat(center)!
  const request = 'Use a Mac window to inspect the shared fixture.'
  for (const [source, allowed] of [[undefined,true],['slack:TTEST:UOWNER',false],['telegram:chief:1',false]] as const) {
    const key = randomUUID()
    if (source) chiefConnectorMessage(center,source,key,request)
    else center.tx(()=>chiefMessage(center,chief.thread,key,request))
    const task = center.claim()!
    assert.equal(task.root,key)
    assert.equal(task.thread,chief.thread)
    const run = randomUUID()
    center.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,task.thread,task.id)
    const principal = agentPrincipal(center,task,run)
    assert.equal(principal.chiefStaff,true)
    assert.equal(sessionAllows(principal,'computer.window'),allowed,source)
    center.run("update tasks set state='completed' where id=?",task.id)
  }
})

function chiefLibraryFixture(t: Parameters<typeof fixture>[0]) {
  const {dir,packs,team} = fixture(t)
  const research = new Pack(dir,randomUUID(),'Research')
  packs.add(research)
  const center = setupCommandCenter(dir,packs)
  const chief = chiefChat(center)!
  const taskId = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Ask all Pack Librarians about release handoffs.'))
  const task = center.claim()!
  assert.equal(task.id,taskId)
  const run = randomUUID()
  center.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,task.thread,task.id)
  const principal = agentPrincipal(center,task,run)
  const abort = new AbortController()
  const context = {signal:abort.signal,guard:()=>access(center,principal,'chief.staff')}
  return {center,team,research,task,principal,abort,context}
}

test('Chief consults an exact Pack or explicitly all Packs and labels shared Library evidence',async t=>{
  const {center,team,research,task,principal,context} = chiefLibraryFixture(t)
  const question = 'Where is the release handoff recorded?'
  const asked: {pack:string; id:string}[] = []
  const consult: Parameters<typeof chiefLibrarians>[4] = async (pack,request) => {
    assert.equal(request.question,question)
    assert.equal(request.signal,context.signal)
    request.guard()
    request.reserve()
    asked.push({pack:pack.id,id:request.id})
    return pack === team ? {state:'answered', answer:'See Release Handoffs.',
      sources:[{title:'Release Handoffs',paths:['docs/release-handoffs.md']}]} :
      {state:'unavailable',reason:'The Librarian needs an indexed Pack homebase.'}
  }
  const input = {action:'librarian',question}
  await assert.rejects(chiefLibrarians(center,principal,input,context,consult),/one exact Pack ID/)
  await assert.rejects(chiefLibrarians(center,principal,{...input,pack:team.id,all:true},context,consult),/one exact Pack ID/)
  for (const pack of [randomUUID(),center.id,'Delivery'])
    await assert.rejects(chiefLibrarians(center,principal,{...input,pack},context,consult),/Choose a Pack from the directory/)
  await assert.rejects(chiefLibrarians(center,{...principal,chiefStaff:false},{...input,all:true},context,consult),/owner’s chat with Chief/)
  await assert.rejects(chiefLibrarians(center,principal,{
    ...input,all:true,question:'Look for api_key=synthetic-fixture-value in the handoff.',
  },context,consult),{message:'Remove credentials from the Library question.'})
  assert.equal(asked.length,0)

  const labeled = {pack:team.id,packName:'Delivery',state:'answered',answer:'See Release Handoffs.',
    sources:[{title:'Release Handoffs',paths:['docs/release-handoffs.md']}]}
  assert.deepEqual(await chiefLibrarians(center,principal,{...input,pack:team.id},context,consult),{librarians:[labeled]})
  assert.deepEqual(asked.map(call=>call.pack),[team.id])
  assert.deepEqual(await chiefLibrarians(center,principal,{...input,all:true},context,consult),{librarians:[
    labeled,{pack:research.id,packName:'Research',state:'unavailable',reason:'The Librarian needs an indexed Pack homebase.'},
  ]})
  assert.deepEqual(asked.map(call=>call.pack),[team.id,team.id,research.id])
  assert.equal(asked[0].id,asked[1].id)
  assert.notEqual(asked[0].id,asked[2].id)
  assert.match(asked[0].id,/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/)
  assert.deepEqual({...center.one('select requests,native_turns from roots where id=?',task.root)},{requests:3,native_turns:3})
  for (const pack of [team,research]) assert.equal(pack.one('select count(*) n from tasks').n,0)
})

test('Chief stops consulting on budget exhaustion, cancellation or live access revocation',async t=>{
  const {center,team,research,task,principal,abort,context} = chiefLibraryFixture(t)
  const input = {action:'librarian',question:'Where is the release handoff recorded?',all:true}
  let answered = 0
  center.run('update roots set request_limit=1 where id=?',task.root)
  const limited = await chiefLibrarians(center,principal,input,context,async (_pack,request) => {
    request.reserve()
    answered++
    return {state:'answered',answer:'A shared answer'}
  })
  assert.equal(answered,1)
  assert.deepEqual(limited.librarians[0],{pack:team.id,packName:'Delivery',state:'answered',answer:'A shared answer'})
  assert.deepEqual(limited.librarians[1],{pack:research.id,packName:'Research',state:'unavailable',
    reason:'Chief reached the request budget before this Librarian could answer.'})
  research.run("insert into kit_disabled(tool) values('knowledge.librarian')")
  const unavailable = await chiefLibrarians(center,principal,input,context,async (pack) => {
    assert.equal(pack,team)
    return {state:'answered',answer:'A shared answer'}
  })
  assert.deepEqual(unavailable.librarians[1],{pack:research.id,packName:'Research',state:'unavailable',
    reason:'The Librarian is disabled for this Pack.'})

  const revoked = await chiefLibrarians(center,principal,{...input,all:undefined,pack:team.id},context,async (pack,request) => {
    pack.run("insert into kit_disabled(tool) values('knowledge.librarian')")
    assert.throws(request.guard,/disabled for this Pack/)
    return {state:'answered',answer:'This answer should be withheld.'}
  })
  assert.deepEqual(revoked.librarians,[{pack:team.id,packName:'Delivery',state:'unavailable',
    reason:'The Librarian is disabled for this Pack.'}])
  team.run("delete from kit_disabled where tool='knowledge.librarian'")

  await assert.rejects(chiefLibrarians(center,principal,input,context,async (pack,request) => {
    assert.equal(pack,team)
    center.run("insert into kit_disabled(tool) values('chief.staff')")
    assert.throws(request.guard,/disabled for this Pack/)
    return {state:'answered',answer:'A shared answer'}
  }),/disabled for this Pack/)
  center.run("delete from kit_disabled where tool='chief.staff'")
  await assert.rejects(chiefLibrarians(center,principal,input,context,async (pack,request) => {
    assert.equal(pack,team)
    abort.abort()
    assert.equal(request.signal.aborted,true)
    return {state:'answered',answer:'A shared answer'}
  }),{name:'AbortError'})
})

test('the routine feed ignores chat and unfinished runs and the Librarian cites only supplied outcomes',async t=>{
  const {dir,team,packs} = fixture(t)
  const thread = team.agent('Porter','Release checks','P',binding)
  const member = team.one('select owner from threads where id=?',thread).owner
  const routine = 'code-garden-round'
  const older = team.message(thread,'Run the earlier round.')
  const latest = team.message(thread,'Run the latest round.')
  const inFlight = team.message(thread,'Still running.')
  const scheduled = team.message(thread,'Scheduled delivery check.')
  const normal = team.message(thread,'An ordinary chat.')
  const event = team.event(thread,latest,member,'text',{text:'The garden found two actionable items.'})
  team.event(thread,normal,member,'text',{text:'This is a private chat reply.'})
  team.event(thread,scheduled,member,'text',{text:'Release checks passed.'})
  team.run('insert into routines(id,member,clock,zone,weekdays,enabled,next_at,revision) values(?,?,\'09:00\',\'UTC\',127,0,0,1)',routine,member)
  for(const [task,at,summary] of [[older,1000,'Old summary'],[latest,2000,'Two actionable findings.'],[inFlight,null,null]]) {
    team.run('insert into routine_runs(task,routine,occurrence,scheduled,revision,outcome,summary,finished) values(?,?,?,?,1,?,?,?)',task,routine,task,0,at?'attention':null,summary,at)
  }
  const recurring = randomUUID()
  team.run('insert into chat_routines values(?,?,?,?,?,15,1,1000,null,0)',recurring,member,thread,normal,'Verify the release.')
  team.run('insert into chat_routine_ticks values(?,?,1)',scheduled,recurring)
  team.run("update tasks set state='completed' where id in (?,?,?,?)",older,latest,normal,scheduled)

  const rows = routineOutcomes(packs)
  assert.equal(rows.length,2)
  assert.deepEqual(new Set(rows.map(r=>r.id)),new Set([latest,scheduled]))
  assert.equal(rows.find(r=>r.id===latest)?.event,event)
  const center = setupCommandCenter(dir,packs)
  const before = commandCenterState(center,rows)
  assert.ok(before.briefRevision)
  assert.ok(before.outcomes.every(row=>!row.summary && !('evidence' in row)))
  let calls = 0
  const writer: typeof librarianRoutineBrief = (p,items,pending)=>librarianRoutineBrief(p,items,pending,async options=>{
    calls++
    assert.match(options.system,/private executive briefing for the CEO/)
    assert.match(options.prompt,/Two actionable findings/)
    assert.doesNotMatch(options.prompt,/This is a private chat reply/)
    const source = rows.findIndex(row=>row.id===latest)+1
    const release = rows.findIndex(row=>row.id===scheduled)+1
    const answer = JSON.stringify({
      outcomes:[
        {source,title:'**Two fixes need an owner**',summary:'Assign an owner to the [two garden findings](https://example.com/hidden-url).'},
        {source:release,title:'Release checks passed',summary:'The routine reported a clean release check.'},
      ],
      highlights:[
        {text:'Delivery found two actionable items.',sources:[source]},
        {text:'Uncited claim.',sources:[rows.length+1]},
      ],
    })
    return {id:'brief-fixture',text:JSON.stringify({answer,sources:[source]})}
  })
  await Promise.all([refreshCommandCenterBrief(center,rows,writer),refreshCommandCenterBrief(center,rows,writer)])
  await refreshCommandCenterBrief(center,rows,writer)
  assert.equal(calls,1)
  const after = commandCenterState(center,rows)
  assert.equal(after.briefRevision,undefined)
  assert.deepEqual(after.highlights,[{text:'Delivery found two actionable items.',sources:[latest]}])
  const card = after.outcomes.find(row=>row.id===latest)
  assert.equal(card?.name,'Two fixes need an owner')
  assert.equal(card?.summary,'Assign an owner to the two garden findings.')
  assert.equal(card?.event,event)
  const revised = rows.map(row=>row.id===latest ? {...row,evidence:'The fixes have an owner.'} : row)
  const changed = commandCenterState(center,revised)
  assert.ok(changed.briefRevision)
  assert.equal(changed.outcomes.find(row=>row.id===latest)?.summary,undefined)
  assert.equal(changed.outcomes.find(row=>row.id===scheduled)?.summary,'The routine reported a clean release check.')
})

test('an existing Chief is renamed in place once when the Command Center is reopened',t=>{
  const {dir,packs} = fixture(t)
  const center = setupCommandCenter(dir,packs)
  const {member,thread} = chiefChat(center)!
  center.run("update agents set name='Chief of Staff' where id=?",member)
  const request = center.tx(()=>chiefMessage(center,thread,randomUUID(),'Keep this request.'))
  const reopened = new Pack(dir,center.id)
  t.after(()=>reopened.db.close())
  assert.equal(linkCommandCenter(new Set([reopened])),reopened)
  assert.deepEqual({...chiefChat(reopened)},{member,thread})
  assert.equal(reopened.one('select name from agents where id=?',member).name,'Chief')
  assert.equal(reopened.one('select input from tasks where id=?',request).input,'Keep this request.')
})

test('access to the Chief and routine rollup requires the administrator role',()=>{
  assert.equal(mayRun('member','snapshot',commandCenterPack),false)
  assert.equal(mayRun('member','commandCenter'),false)
  assert.equal(mayRun('member','chiefMessage'),false)
  assert.equal(mayRun('operator','snapshot',commandCenterPack),false)
  assert.equal(mayRun('operator','chiefMessage'),false)
  assert.equal(mayRun('admin','snapshot',commandCenterPack),true)
  assert.equal(mayRun('admin','chiefMessage'),true)
  assert.equal(mayRun('member','commandCenterHome'),false)
  assert.equal(mayRun('operator','commandCenterHome'),true)
})

test('Home shows work, routines and recoverable decisions across the correct Packs',async t=>{
  const {dir,packs,team} = fixture(t)
  const support = new Pack(dir,randomUUID(),'Support')
  packs.add(support)
  const deliveryThread = team.agent('Porter','Checks releases','P',binding)
  const supportThread = support.agent('Nova','Checks incidents','Q',binding)
  const deliveryAgent = team.one('select owner from threads where id=?',deliveryThread).owner
  const running = team.message(deliveryThread,'Check the release.')
  team.run("update tasks set state='running',started=1 where id=?",running)
  const decision = support.message(supportThread,'Investigate an interrupted request.')
  const {root} = support.one('select root from tasks where id=?',decision)
  support.run("update tasks set state='interrupted' where id=?",decision)
  const question = team.message(deliveryThread,'Choose a release candidate.')
  team.run("update tasks set state='waiting_for_input' where id=?",question)
  team.run("insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'pending')",randomUUID(),question,
    JSON.stringify({question:'Which version should go out?'}))
  const at = Date.now()+10000
  team.run('insert into chat_routines values(?,?,?,?,?,15,1,?,?,0)',randomUUID(),deliveryAgent,deliveryThread,question,
    'Verify the release.',at,at)
  const home = await commandCenterHome([...packs])
  assert.deepEqual(home.packs.map(({name,running,needsOwner})=>({name,running,needsOwner})),[
    {name:'Delivery',running:1,needsOwner:1},{name:'Support',running:0,needsOwner:1},
  ])
  assert.deepEqual(home.work.map(row=>[row.pack,row.thread,row.id]),[[team.id,deliveryThread,running]])
  assert.deepEqual(home.upcoming.map(row=>[row.pack,row.title,row.at]),[[team.id,'Verify the release.',at]])
  assert.deepEqual(new Set(home.deck.items.map(row=>[row.pack,row.kind].join('/'))),new Set([
    team.id+'/question',support.id+'/decide',
  ]))
  assert.equal(clearDeckItem(support,root,'Dropped from Home.'),true)
  const cleared = await commandCenterHome([...packs])
  assert.deepEqual(cleared.deck.items.map(row=>row.pack),[team.id])
  assert.deepEqual(cleared.deck.cleared.map(row=>[row.pack,row.root]),[[support.id,root]])
  assert.equal(restoreDeckItem(support,root),true)
  assert.equal((await commandCenterHome([...packs])).deck.items.some(row=>row.root===root),true)
})

test('Chief reviews the current Clear the deck cards from the exact conversational owner request',async t=>{
  const {dir,packs,team} = fixture(t)
  const another = new Pack(dir,randomUUID(),'Support');packs.add(another)
  const thread=team.agent('Porter','Checks releases','P',binding)
  const other=another.agent('Nova','Checks incidents','N',binding)
  const task=team.message(thread,'Choose the release candidate with the owner.')
  team.run("update tasks set state='waiting_for_input' where id=?",task)
  const card=randomUUID()
  team.run("insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'pending')",card,task,
    JSON.stringify({question:'Which version should go out?',answers:['Version A','Version B']}))
  const blocked=another.message(other,'Investigate the interrupted check.')
  another.run("update tasks set state='interrupted' where id=?",blocked)
  team.run('update events set at=? where task=?',Date.now()+1000,task)
  const expected=(await commandCenterHome([...packs])).deck.items.filter(item=>item.kind==='decide'||item.kind==='question')
  const center=setupCommandCenter(dir,packs),chief=chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const exact='Will you please review the deck with me here in this chat.'
  const lead=center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),exact,{ownerComposer:true}))
  const engine=new Engine(packs,async()=>{throw Error('Opening the actual deck should use the existing host read')})
  await engine.run(center,center.claim()!,new AbortController())
  assert.equal(center.one('select state from tasks where id=?',lead).state,'completed')
  const answer=center.one("select json_extract(body,'$.text') text from events where task=? and author=? and kind='text' order by rowid desc limit 1",lead,chief.member).text
  assert.match(answer,/2 items in Clear the deck/)
  assert.ok(answer.includes(expected[0].agent.name))
  assert.match(answer,/Which version should go out/ )
  assert.doesNotMatch(answer,/attach the deck|first slide/i)
  assert.equal(center.one("select count(*) n from kit_activity where tool='chief.staff' and outcome='ok'").n,1)
  assert.equal(team.one('select state from cards where id=?',card).state,'pending')
  // A later tool read is the same owner-visible queue, with actual versioned cards.
  const next=center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Tell me more about the original question.'))
  const review=center.claim()!,segment=randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',segment,chief.thread,next,'{}')
  const principal=agentPrincipal(center,review,segment)
  const result=await invoke(center,principal,'chief.staff',{action:'deck',pack:team.id,root:team.one('select root from tasks where id=?',task).root})
  assert.equal(result.outcome,'ok')
  const data=result.data as {total:number,items:{root:string,question?:{card:string,version:number,text:string}}[]}
  assert.equal(data.total,2)
  assert.deepEqual(data.items.map(item=>item.question?.card),[card])
  assert.equal(data.items[0].question?.text,'Which version should go out?')
  assert.equal(data.items[0].question?.version,team.one('select version from cards where id=?',card).version)
  assert.equal((await invoke(center,{...principal,chiefStaff:false},'chief.staff',{action:'deck'})).outcome,'denied')
  center.finish(review,'completed')
  // An unrelated connector prompt must not inherit the reviewed native queue.
  chiefConnectorMessage(center,'telegram:55:42',randomUUID(),'Tell me hello.')
  const connector=center.claim()!,connectorRun=randomUUID()
  const connectorEngine=new Engine(packs,async(op,args)=>{
    assert.equal(op,'provider')
    assert.doesNotMatch(JSON.stringify(JSON.parse(args.body).messages),/Which version should go out|Choose the release candidate with the owner/)
    const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n'
    return {type:'text/event-stream',content:chunk({role:'assistant',content:'Hello.'},null)+chunk({},'stop')+'data: [DONE]\n\n'}
  })
  await connectorEngine.run(center,connector,new AbortController())
  assert.equal(center.one('select state from tasks where id=?',connector.id).state,'completed')
  // Even an explicit operator tool call cannot read native deck records from a
  // connector message which was never authorized for the private review.
  const secondOrigin=chiefConnectorMessage(center,'telegram:55:42',randomUUID(),'Review the deck.')
  const second=center.claim()!
  assert.equal(second.id,center.one('select task from events where id=?',secondOrigin).task)
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',connectorRun,chief.thread,second.id,'{}')
  assert.equal((await invoke(center,agentPrincipal(center,second,connectorRun),'chief.staff',{action:'deck'})).outcome,'denied')
})

test('only an unambiguous Wolfpack deck request opens the deck directly',async()=>{
  const {chiefDeckReviewIntent}=await import('../runtime/command-center.ts')
  assert.equal(chiefDeckReviewIntent('Will you please review the deck with me here in this chat.'),true)
  assert.equal(chiefDeckReviewIntent('id like to review the deck with chief so we can train the system'),true)
  assert.equal(chiefDeckReviewIntent('Review the attached pitch deck.'),false)
  assert.equal(chiefDeckReviewIntent('Review the deck presentation.'),false)
  assert.equal(chiefDeckReviewIntent('Review the deck for our investor presentation.'),false)
  assert.equal(chiefDeckReviewIntent('Do not review the deck.'),false)
})

test('Command Center returns five unique visible recent chats across project Packs',async t=>{
  const {dir,packs,team} = fixture(t)
  const support = new Pack(dir,randomUUID(),'Support')
  packs.add(support)
  const threads = Array.from({length:7},(_,number)=>{
    const pack = number % 2===0 ? team : support
    const thread = pack.agent('Agent '+number,'Handle Pack work','A',binding)
    return {pack,thread,at:number+1}
  })
  function add(pack: Pack, thread: string, at: number, kind = 'text', body: unknown = {text:'Recent message'}, author = 'owner') {
    const event = pack.event(thread,null,author,kind,body)
    pack.run('update events set at=? where id=?',at,event)
    return event
  }
  for(const {pack,thread,at} of threads) add(pack,thread,at)
  const oldest = threads[0]
  const hidden = add(oldest.pack,oldest.thread,90)
  oldest.pack.run('insert into hidden_messages(event) values(?)',hidden)
  add(oldest.pack,oldest.thread,100,'text',{text:'   '})
  const hiddenSlack = slackConversation(team,'fixture-team',oldest.thread)
  add(team,hiddenSlack,101)
  const {owner,binding:model} = team.one('select owner,binding from threads where id=?',oldest.thread)
  const otherMember = team.one('select owner from threads where id=?',threads[2].thread).owner
  const group = randomUUID()
  team.run('insert into threads(id,owner,binding) values(?,?,?)',group,owner,model)
  team.run('insert into groups values(?,?)',group,JSON.stringify([owner,otherMember]))
  add(team,group,102)
  team.run('insert into group_archive(thread,at) values(?,?)',group,103)
  const promoted = threads[2]
  add(promoted.pack,promoted.thread,15,'upload',{files:[{hash:'fixture-attachment',name:'Proof.txt'}]})
  promoted.pack.run("update agents set color='jade',glasses='round' where id=(select owner from threads where id=?)",promoted.thread)
  const reply = threads[6]
  const replyAuthor = reply.pack.one('select owner from threads where id=?',reply.thread).owner
  add(reply.pack,reply.thread,7,'text',{text:'A reply with\nfolded whitespace.'},replyAuthor)
  const hiddenReply = add(reply.pack,reply.thread,30,'text',{text:'Hidden reply'},replyAuthor)
  reply.pack.run('insert into hidden_messages(event) values(?)',hiddenReply)

  assert.equal((await commandCenterHome([...packs])).recentChats,undefined)
  const home = await commandCenterHome([...packs],false,true)
  const expected = [promoted,threads[6],threads[5],threads[4],threads[3]]
  assert.deepEqual(home.recentChats?.map(row=>[row.pack,row.thread]),expected.map(row=>[row.pack.id,row.thread]))
  assert.deepEqual(home.recentChats?.map(row=>row.at),[15,7,6,5,4])
  assert.deepEqual(home.recentChats?.[0],{
    pack: promoted.pack.id, packName: 'Delivery', thread: promoted.thread, at: 15,
    title: 'Agent 2', preview:'Attachment', sender:'You', isGroup:false, avatarKey:otherMember, color:'jade', glasses:true,
  })
  assert.equal(home.recentChats?.[1].preview,'A reply with folded whitespace.')
  assert.equal(home.recentChats?.[1].avatarKey,replyAuthor)
  assert.equal(home.recentChats?.[1].sender,undefined)
  assert.equal(home.recentChats?.[2].preview,'Recent message')
  assert.equal(home.recentChats?.[2].sender,'You')

  team.run('delete from group_archive where thread=?',group)
  add(team,group,120,'text',{text:'A guest replied.',guest:'Mira (outside agent)'},'guest:fixture')
  const visibleGroup = (await commandCenterHome([...packs],false,true)).recentChats?.[0]
  assert.deepEqual(visibleGroup,{
    pack:team.id,packName:'Delivery',thread:group,at:120,title:'Agent 0, Agent 2',
    preview:'A guest replied.',sender:'Mira',isGroup:true,
  })
  team.run('insert into group_titles(thread,title) values(?,?)',group,'Release room')
  assert.equal((await commandCenterHome([...packs],false,true)).recentChats?.[0].title,'Release room')
  team.run('update group_titles set title=? where thread=?','',group)
  assert.equal((await commandCenterHome([...packs],false,true)).recentChats?.[0].title,'Agent 0, Agent 2')
})

test('Active work keeps its chat links and caches only summaries for current visible evidence',async t=>{
  const {dir,packs,team} = fixture(t)
  const support = new Pack(dir,randomUUID(),'Support')
  packs.add(support)
  const deliveryThread = team.agent('Porter','Checks releases','P',binding)
  const supportThread = support.agent('Nova','Checks incidents','Q',binding)
  const task = team.message(deliveryThread,'Check the release artifact digest.')
  const incident = support.message(supportThread,'Investigate the production errors.')
  team.run("update tasks set state='running',started=1 where id=?",task)
  const agent = team.one('select owner from tasks where id=?',task).owner
  const origin = team.one("select id from events where task=? and author='owner'",task).id
  const progress = team.event(deliveryThread,task,agent,'text',{text:'Registry digest matches. Checking signing.'})
  const hidden = team.event(deliveryThread,task,agent,'text',{text:'Hidden status.'})
  team.run('insert into hidden_messages(event) values(?)',hidden)
  const old = team.event(deliveryThread,task,agent,'text',{text:'Old attempt.'})
  team.run('update events set at=0 where id=?',old)
  const projects = [...packs]
  const readWork = async () => (await commandCenterHome(projects,false)).work
  let calls = 0, now = 0
  let release!: () => void
  const hold = new Promise<void>(resolve=>{release=resolve})
  const summaries = new CommandCenterWork(async (_pack,prompt)=>{
    calls++
    if (calls===1) {
      assert.deepEqual(JSON.parse(prompt),[
        {source:1,request:'Check the release artifact digest.',state:'running',latestUpdate:'Registry digest matches. Checking signing.'},
        {source:2,request:'Investigate the production errors.',state:'queued'},
      ])
      await hold
      return {summaries:[
        {source:2,summary:'Trace the production errors'},
        {source:1,summary:'Artifact digest matched. Checking signature'},
        {source:9,summary:'Unknown task'},
      ]}
    }
    throw Error('Model timed out')
  },()=>now)
  const work = await readWork()
  assert.equal(summaries.read(projects,work,false).refresh,undefined)
  const initial = summaries.read(projects,work,true)
  assert.equal(initial.work[0].event,origin)
  assert.equal(initial.work[0].title,'Check the release artifact digest.')
  assert.equal(initial.work[0].summary,undefined)
  assert.equal(summaries.read(projects,work,true).refresh,undefined)
  release()
  await initial.refresh
  assert.deepEqual(summaries.read(projects,work,true).work.map(row=>[row.pack,row.thread,row.id,row.summary]),[
    [team.id,deliveryThread,task,'Artifact digest matched. Checking signature'],
    [support.id,supportThread,incident,'Trace the production errors'],
  ])
  assert.equal(calls,1)
  team.run('insert into hidden_messages(event) values(?)',progress)
  now += 60_000
  const changedWork = await readWork()
  const changed = summaries.read(projects,changedWork,true)
  assert.equal(changed.work[0].summary,undefined)
  assert.equal(changed.work[0].event,origin)
  await changed.refresh
  assert.equal(summaries.read(projects,changedWork,true).refresh,undefined)
  assert.equal(calls,2)
  team.run("update tasks set state='completed' where id=?",task)
  assert.deepEqual(summaries.read(projects,await readWork(),true).work.map(row=>row.id),[incident])
})

test('connector replies contain only results for requests accepted from that owner DM',t=>{
  const {dir,packs} = fixture(t)
  const p = setupCommandCenter(dir,packs)
  const chief = chiefChat(p)!
  const slack = 'slack:T1:U1', telegram = 'telegram:123:321'
  const msg = randomUUID()
  const origin = chiefConnectorMessage(p,slack,msg,'Check Delivery.')
  assert.equal(chiefConnectorMessage(p,slack,msg,'Check Delivery.'),origin)
  assert.throws(()=>chiefConnectorMessage(p,telegram,msg,'Replay the DM.'),/another conversation/)
  const task = p.one('select task from events where id=?',origin).task
  const result = p.event(chief.thread,task,chief.member,'text',{text:'Delivery check finished.'})
  const receipt = p.event(chief.thread,task,chief.member,'text',{text:'Porter provided proof.',chiefReceipt:{verified:true}})
  const native = p.tx(()=>chiefMessage(p,chief.thread,randomUUID(),'Private native question.'))
  p.event(chief.thread,native,chief.member,'text',{text:'Private native result.'})
  const nativeOrigin = p.one("select id from events where task=? and author='owner'",native).id
  assert.deepEqual(chiefConnectorReplies(p,slack,[origin,nativeOrigin]),[
    {id:result,origin,text:'Delivery check finished.'},
    {id:receipt,origin,text:'Porter provided proof.'},
  ])
  assert.deepEqual(chiefConnectorReplies(p,telegram,[origin,nativeOrigin]),[])
})

test('Chief can ask for a Mac window from the Mac chat but not from a connector', t => {
  const {dir,packs} = fixture(t)
  const center=setupCommandCenter(dir,packs), chief=chiefChat(center)!
  for (const input of ['Use native computer use to inspect the open window.','whats left to do today'])
  for (const connector of [false,true]) {
    const key=randomUUID()
    if (connector) chiefConnectorMessage(center,'slack:TTEST:UOWNER',key,input)
    else center.tx(()=>chiefMessage(center,chief.thread,key,input))
    const task=center.claim()!,run=randomUUID()
    center.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,task.thread,task.id)
    const c=agentPrincipal(center,task,run)
    assert.equal(c.chiefStaff,true)
    assert.equal(c.windowPilot,!connector)
    center.run("update tasks set state='completed' where id=?",task.id)
  }
})

test('Native X Chief uses a local attestation and exactly one tracked destination, never a generic assignment',async t=>{
  const {dir,packs,team} = fixture(t)
  const other = new Pack(dir,randomUUID(),'Other'); packs.add(other)
  const thread = team.agent('Vox','Compose native fixture messages','V',binding)
  const member = team.one('select owner from app_threads where id=?',thread).owner
  other.agent('Vox','Unrelated sender','V',binding)
  const center=setupCommandCenter(dir,packs), chief=chiefChat(center)!
  const {reviewPerson} = await import('../runtime/people.ts')
  const root = join(team.dir,'..','..')
  const fields={name:'Tim Fixture',aliases:['Tim'],memberships:[{pack:team.id,context:'Sign as Vox.',x:'fixture_target',email:'',github:'',telegram:''}]}
  const contact=reviewPerson(root,{action:'save',fields},[{id:team.id,name:'Delivery'}])
  const {chiefNativeX,chiefNativeXDestination,chiefStaff}=await import('../runtime/command-center.ts')
  const {nativeXHandoffIntent,requestsNativeX}=await import('../runtime/x-dm-intent.ts')
  const request = 'Can you ask Vox to DM Tim on X using native input as @fixture_account about the fixture?'
  for (const phrase of ['Ask Vox to DM Tim on X. No Playwright.', 'Have Vox send Tim a DM through Native X as @fixture_account.',request]) {
    assert.equal(requestsNativeX(phrase),true)
    assert.equal(nativeXHandoffIntent(phrase)?.contact,'Tim')
  }
  const unapproved = [
    '“'+request+'”','If ready, '+request,'Do not '+request,'Find how to '+request,
    'Ask Vox to read Tim on X using native input','Ask Vox to DM Tim through Native X if approved',
    'Ask Vox to DM Tim through Native X as @fixture_account about the release without sending',
  ]
  const start = (input:string, connector=false) => {
    center.run("update tasks set state='completed' where state='running'")
    const key=randomUUID()
    if (connector) chiefConnectorMessage(center,'slack:TTEST:UOWNER',key,input)
    else center.tx(()=>chiefMessage(center,chief.thread,key,input))
    const task=center.claim()!,run=randomUUID()
    center.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,task.thread,task.id)
    return {key,task,c:agentPrincipal(center,task,run)}
  }
  const unexpected = async()=>assert.fail('no attestation should run')
  for (const phrase of unapproved) {
    assert.equal(nativeXHandoffIntent(phrase),undefined,phrase)
    await assert.rejects(chiefNativeX(center,start(phrase).c,unexpected,()=>{}))
  }
  await assert.rejects(chiefNativeX(center,start(request,true).c,unexpected,()=>{}),/new Native X request/)
  await assert.rejects(chiefNativeX(center,start('Ask Vox to DM Tim on X. No Playwright.').c,unexpected,()=>{}),/acting X @account/)
  await assert.rejects(chiefNativeX(center,start(request.replace('Tim','Unknown')).c,unexpected,()=>{}),/owning Pack|confirmed X contact/)
  const {key,task,c}=start(request)
  await assert.rejects(chiefNativeX(center,c,async()=>{throw Error('inactive Mac')},()=>{}),/inactive Mac/)
  assert.equal(center.one('select count(*) n from chief_assignments').n,0)
  const a = await chiefNativeX(center,c,async b=>{
    assert.equal(b.requestKey,key); assert.equal(b.leadTask,task.id); assert.equal(b.pack,team.id)
    assert.equal(b.thread,thread); assert.equal(b.member,member); assert.equal(b.contactId,contact.id)
  },()=>{})
  assert.deepEqual(await chiefNativeX(center,c,unexpected,()=>{}),a)
  const row=team.one('select * from tasks where id=?',a.task),run=randomUUID()
  team.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,row.thread,row.id)
  const principal=agentPrincipal(team,row,run)
  assert.doesNotMatch(row.input,/Can you ask Vox to DM Tim/)
  assert.equal(principal.nativeXHandoff?.instruction,request)
  assert.equal(principal.nativeXHandoff?.context,'Sign as Vox.')
  assert.equal(principal.nativeXHandoff?.target,'@fixture_target')
  const synthetic={id:row.id,root:row.root,thread,owner:member}
  assert.ok(chiefNativeXDestination(team,synthetic))
  for (const key of ['id','root','thread','owner']) assert.equal(chiefNativeXDestination(team,{...synthetic,[key]:randomUUID()}),undefined)
  const generic=chiefStaff(center,start('Ask Vox for a read-only review.').c,{
    action:'dispatch',pack:team.id,member,request,criteria:'No native grant.',
  }) as {task:string}
  const gen=team.one('select * from tasks where id=?',generic.task)
  assert.equal(agentPrincipal(team,gen,randomUUID()).nativeXHandoff,undefined)
  assert.equal(other.one('select count(*) n from tasks').n,0)
  reviewPerson(root,{action:'delete',id:contact.id,version:1},[])
  assert.equal(agentPrincipal(team,row,run).nativeXHandoff,undefined)
})

test('Chief reconciles only exact proven question versions and reads the destination receipt',async t=>{
  const {dir,packs,team}=fixture(t)
  const thread=team.agent('Keeper','Review operational blockers','K',binding)
  const center=setupCommandCenter(dir,packs),chief=chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  async function call(input:Record<string,unknown>, text='Review the deck.') {
    const task=center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),text,{ownerComposer:true,authenticatedDirectOwner:true}))
    const work=center.claim()!,run=randomUUID()
    assert.equal(work.id,task)
    center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,chief.thread,task,'{}')
    const result=await invoke(center,agentPrincipal(center,work,run),'chief.staff',input)
    center.finish(work,'completed')
    return result
  }
  function pair(later:boolean, privileged=false) {
    const id=team.message(thread,'Check the receiving evidence.')
    const task=team.one('select * from tasks where id=?',id)
    const question=privileged?'Should I approve the payment?':'Which read-only check should I inspect?'
    const answers=privileged?['Approve','Decline']:['Read tests','Read logs']
    const labels=[...answers]
    const scope={question,answers,answerLabels:labels,assignmentQuestion:true,originThread:thread}
    function pending() {
      const card=team.card(task,'input',scope)
      const event=team.one("select id from events where task=? and kind='card' and json_extract(body,'$.id')=?",id,card).id
      return {pack:team.id,root:task.root,task:id,card,event,version:1}
    }
    let target=later?pending():undefined
    const original=pending()
    team.run("update tasks set state='waiting_for_input' where id=?",id)
    team.tx(()=>team.answerAssignmentQuestion({...original,id:original.card,thread},answers[0]))
    const receipt=team.one("select id from events where task=? and kind='text' and json_extract(body,'$.request')=?",id,original.card).id
    target??=pending()
    team.run("update tasks set state='waiting_for_input' where id=?",id)
    return {key:target,receipt,answers,labels}
  }
  const command=(input:any, action='Reconcile')=>`${action} deck question ${input.card} version ${input.version} event ${input.event} task ${input.task} root ${input.root} pack ${input.pack}${action==='Restore'?'':` as ${input.disposition}`} using ${input.evidence}`
  const prior=pair(false), later=pair(true), genuine=pair(false,true)
  const before=await commandCenterHome([...packs])
  assert.ok(before.deck.items.some(item=>item.question?.card===genuine.key.card))
  for (const [fixture,disposition] of [[prior,'answered'],[later,'superseded']] as const) {
    const input={action:'reconcile_question',...fixture.key,evidence:fixture.receipt,disposition}
    assert.equal((await call(input)).outcome,'denied')
    const stale={...input,version:2}
    assert.equal((await call(stale,command(stale))).outcome,'conflict')
    const wrong={...input,root:randomUUID()}
    assert.equal((await call(wrong,command(wrong))).outcome,'conflict')
    const ambiguous={...input,evidence:genuine.receipt}
    assert.equal((await call(ambiguous,command(ambiguous))).outcome,'conflict')
    const result=await call(input,command(input))
    assert.equal(result.outcome,'ok',result.summary)
    const read=await call({action:'question_receipt',...fixture.key})
    const data=read.data as any
    assert.equal(read.outcome,'ok',read.summary)
    assert.equal(data.receipt.disposition,disposition)
    assert.equal(data.receipt.evidence,fixture.receipt)
    assert.equal(data.receipt.actor.member,chief.member)
    assert.equal(data.receipt.taskState,'waiting_for_input')
    assert.deepEqual({...data.current},{state:'cancelled',version:1,taskState:'waiting_for_input',cancelled:0})
    assert.equal(data.receipt.choice,disposition==='answered'?'Read tests':undefined)
    assert.equal(((await call(input,command(input))).data as any).status,'already_recorded')
    assert.equal(team.one("select count(*) n from events where task=? and kind='deck_question_receipt'",fixture.key.task).n,1)
    const deck=await commandCenterHome([...packs])
    assert.ok(!deck.deck.items.some(item=>item.question?.card===fixture.key.card))
    if (disposition==='superseded') {
      const restore={action:'restore_question',...fixture.key,evidence:data.receipt.receipt}
      assert.equal((await call(restore,command(restore,'Restore'))).outcome,'ok')
      assert.equal((await call(input,command(input))).outcome,'conflict')
      assert.equal(team.one('select version from cards where id=?',fixture.key.card).version,2)
    }
  }
  const privileged={action:'reconcile_question',...genuine.key,evidence:genuine.receipt,disposition:'answered'}
  assert.equal((await call(privileged,command(privileged))).outcome,'denied')
  const after=await commandCenterHome([...packs])
  assert.deepEqual(after.deck.items.find(item=>item.question?.card===genuine.key.card)?.question,
    before.deck.items.find(item=>item.question?.card===genuine.key.card)?.question)
})
