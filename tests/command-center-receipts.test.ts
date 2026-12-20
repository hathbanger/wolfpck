import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { alphaHandoff, chiefChat, chiefConnectorMessage, chiefConnectorReplies, chiefStaff,
  setupCommandCenter, syncAlphaReceipts, syncChiefReceipts } from '../runtime/command-center.ts'
import { conversationTask, conversationTasks, trackConversationWork } from '../runtime/conversation-work.ts'
import { Engine } from '../runtime/engine.ts'
import { slackChannelMessage, slackChannelReplies } from '../runtime/slack-channel.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import type { Principal } from '../runtime/toolkit/contracts.ts'

const binding = {provider:'ollama' as const, model:'fixture'}

function fixture(t: {after: (cleanup: ()=>void)=>void}) {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-receipt-recovery-'))
  const base = join(dir,'packs')
  const packs = new Set<Pack>()
  const open = (id:string,name:string) => {
    const p = new Pack(base,id,name)
    packs.add(p)
    return p
  }
  const close = (p:Pack) => { packs.delete(p); p.db.close() }
  t.after(()=>{
    for (const p of packs) p.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return {dir,base,packs,open,close}
}

function member(p:Pack, thread:string) {
  return p.one('select owner from threads where id=?',thread).owner as string
}

for (const scenario of ['recover','revoked','uncertain','legacy'] as const) test(`Chief summary uses the original assignment and an exact owner-visible reply (${scenario})`, async t=>{
  const {base,packs,open,close} = fixture(t)
  const team = open(randomUUID(),'Delivery')
  const recipient = team.agent('Anvil','Destination lead','A',binding)
  const foreign = open(randomUUID(),'Outside')
  const decoy = foreign.agent('Decoy','Unrelated private chat','D',binding)
  let center = setupCommandCenter(base,packs)
  const chief = chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const source = 'slack:fixture-owner'
  const origin = chiefConnectorMessage(center,source,randomUUID(),'Ask Anvil for the status of the public release.')
  const lead = center.claim()!, run = randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,chief.thread,lead.id,'{}')
  const principal = agentPrincipal(center,lead,run)
  const dispatched = chiefStaff(center,principal,{action:'dispatch',pack:team.id,member:member(team,recipient),
    request:'Verify the public release.',criteria:'Return the public status.'}) as {assignment:string;task:string}
  center.finish(lead,'completed')
  const received = team.claim()!
  assert.equal(received.id,dispatched.task)
  const receivedReply = team.event(recipient,received.id,received.owner,'text',{text:'The public release is ready.'})
  team.finish(received,'completed')
  const otherTask = foreign.tx(()=>{
    foreign.run('insert into roots(id,objective) values(?,?)',dispatched.assignment,'private decoy')
    return foreign.task(dispatched.assignment,member(foreign,decoy),decoy,'private decoy')
  })
  foreign.event(decoy,otherTask,member(foreign,decoy),'text',{text:'PRIVATE-OTHER-PACK'})
  if (scenario==='recover') {
    const wrongThread = team.agent('Bystander','Unrelated thread','B',binding)
    team.tx(()=>{
      for (let i=0;i<248;i++) {
        const root = randomUUID(), text = `History ${i}`
        team.run('insert into roots(id,objective) values(?,?)',root,text)
        const task = team.task(root,received.owner,recipient,text,'completed')
        const request = team.event(recipient,task,'owner','text',{text})
        trackConversationWork(team,recipient,task,text,request)
        team.event(recipient,task,received.owner,'text',{text:`History reply ${i}`})
      }
    })
    const history = conversationTasks(team,recipient,received.owner)
    assert.equal(history.length,249)
    const wanted = history.find(row=>row.id===received.id)
    assert.equal(wanted?.result,receivedReply)
    for (const row of [wanted!,...history.slice(0,16)]) {
      assert.deepEqual(conversationTask(team,recipient,received.owner,row.id),row)
    }
    assert.equal(conversationTask(team,recipient,received.owner,randomUUID()),undefined)
    assert.equal(conversationTask(team,wrongThread,received.owner,received.id),undefined)
    assert.equal(conversationTask(team,recipient,member(team,wrongThread),received.id),undefined)
  }
  const now = Date.now()
  let indexedPlan: string | undefined
  const rows = team.rows
  if (scenario==='recover') team.rows = (sql,...args)=>{
    if (sql.includes('from conversation_work w join tasks t')) {
      assert.deepEqual(args,[received.id,recipient,received.owner])
      const plan = rows.call(team,'explain query plan '+sql,...args).map(row=>row.detail as string)
      indexedPlan = plan.find(line=>/\bSEARCH w USING INDEX .*\(task=\?\)/.test(line))
      assert.ok(indexedPlan,plan.join('\n'))
      assert.ok(!plan.some(line=>/\bSCAN w\b/.test(line)),plan.join('\n'))
    }
    return rows.call(team,sql,...args)
  }
  try {
    syncChiefReceipts(packs,now)
    syncChiefReceipts(packs,now)
  } finally {
    team.rows = rows
  }
  if (scenario==='recover') {
    assert.ok(indexedPlan,'receipt sweep must use the indexed projection')
    t.diagnostic(`destinationState: ${indexedPlan}; 249 scoped rows in full projection`)
  }
  const journal = () => center.one('select review,reply,attempts from chief_receipt_summaries where assignment=?',dispatched.assignment)
  const finalNotice = () => center.one('select notice from chief_assignments where id=?',dispatched.assignment).notice
  const review = center.claim()!
  const status = () => (chiefStaff(center,{...principal,guard(){}},{action:'status',assignment:dispatched.assignment}) as {
    assignments:{state:string;summary:{state:string;task:string;event?:string}}[]
  }).assignments[0]
  assert.equal(finalNotice(),'','Queuing synthesis must not mark the recipient result delivered')
  assert.equal(journal().review,review.id)
  assert.equal(journal().reply,null)
  assert.equal(status().state,'completed')
  assert.deepEqual(status().summary,{state:'pending',task:review.id})
  assert.equal(chiefConnectorReplies(center,source,[origin]).length,0)
  const snap = JSON.parse(center.one('select receipts from chief_review_turns where task=?',review.id).receipts)[0]
  assert.equal(snap.event,receivedReply)
  assert.doesNotMatch(review.input,/PRIVATE-OTHER-PACK/)
  if (scenario==='revoked') {
    center.run('insert into hidden_messages(event) values(?)',origin)
    let modelCalls=0
    const engine = new Engine(packs,async ()=>{modelCalls++; throw Error('Must not call a model')})
    await engine.run(center,review,new AbortController())
    syncChiefReceipts(packs,now+6000)
    assert.equal(modelCalls,0)
    assert.equal(journal().reply,null)
    assert.equal(finalNotice(),'')
    assert.equal(chiefConnectorReplies(center,source,[origin]).length,0)
    t.diagnostic('Revoked origin: zero model calls and zero owner-visible replies')
    return
  }
  center.finish(review,'blocked')
  if (scenario==='uncertain') {
    center.run("insert into operations(id,task,kind,args,state) values(?,?,?,'{}','unknown')",randomUUID(),review.id,'fixture.effect')
    syncChiefReceipts(packs,now+6000)
    assert.equal(center.one('select state from tasks where id=?',review.id).state,'blocked')
    assert.equal(journal().attempts,0)
    assert.equal(journal().reply,null)
    assert.equal(finalNotice(),'')
    t.diagnostic('Unknown operation: zero automatic retries and no final receipt')
    return
  }
  if (scenario==='legacy') {
    center.run('delete from chief_receipt_summaries')
    center.run('update chief_assignments set notice=? where id=?','task-final/completed/'+receivedReply,dispatched.assignment)
    close(center)
    center = open(center.id,'Command Center')
    assert.equal(setupCommandCenter(base,packs),center)
    assert.equal(journal().review,review.id)
    assert.equal(journal().reply,null)
    assert.equal(finalNotice(),'')
  }
  syncChiefReceipts(packs,now)
  assert.equal(center.claim()!.id,review.id)
  // Reopen while the same review is claimed; only the synthesis may retry.
  close(center)
  center = open(center.id,'Command Center')
  assert.equal(setupCommandCenter(base,packs),center)
  syncChiefReceipts(packs,now+4999)
  assert.equal(center.claim(),undefined)
  syncChiefReceipts(packs,now+5000)
  const resumed = center.claim()!
  assert.equal(resumed.id,review.id)
  assert.equal(resumed.root,review.root)
  assert.equal(resumed.thread,chief.thread)
  assert.equal(journal().attempts,2)
  let modelCalls=0
  const engine = new Engine(packs,async ()=>{
    modelCalls++
    const content = `data: ${JSON.stringify({choices:[{index:0,delta:{role:'assistant',content:'Verified: the public release is ready.'},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`
    return {type:'text/event-stream',content}
  },async input=>{
    // Exercise the real Engine request and receipt path without opening a Pi
    // loopback transport in this receipt-specific, network-denied fixture.
    assert.doesNotMatch(input.prompt,/PRIVATE-OTHER-PACK/)
    mkdirSync(input.dir,{recursive:true})
    const id=randomUUID(), file=join(input.dir,'fixture.jsonl')
    writeFileSync(file,'')
    input.opened?.(file,id)
    const response=await input.request('{}')
    assert.equal(response.type,'text/event-stream')
    const payload=JSON.parse(response.content.split('\n')[0].slice('data: '.length))
    return {text:payload.choices[0].delta.content as string,id,file,leaf:'fixture',usage:undefined}
  })
  await engine.run(center,resumed,new AbortController())
  syncChiefReceipts(packs,now+10_000)
  syncChiefReceipts(packs,now+20_000)
  assert.equal(modelCalls,1,JSON.stringify(center.rows("select body from events where task=? and kind='error'",review.id)))
  const replies = chiefConnectorReplies(center,source,[origin]) as {id:string;text:string}[]
  assert.deepEqual(replies.map(row=>row.text),['Verified: the public release is ready.'])
  assert.equal(journal().reply,replies[0].id)
  assert.deepEqual(center.rows(`select id,thread from events where task=? and author=? and kind='text'`,review.id,member(center,chief.thread))
    .map(row=>[row.id,row.thread]),[[replies[0].id,chief.thread]])
  assert.deepEqual(status().summary,{state:'verified',task:review.id,event:replies[0].id})
  assert.equal(chiefConnectorReplies(center,'slack:foreign-owner',[origin]).length,0)
  assert.equal(finalNotice(),'task-final/completed/'+receivedReply)
  assert.equal(center.one('select count(*) n from chief_review_turns').n,1)
  assert.equal(team.one('select count(*) n from tasks where root=?',dispatched.assignment).n,1)
  assert.deepEqual(team.rows("select id,thread from events where task=? and author=? and kind='text'",received.id,received.owner)
    .map(row=>[row.id,row.thread]),[[receivedReply,recipient]])
  // Revocation after verification hides the status and the connector reply while retaining the receipt for audit.
  for (const revoke of ['hidden','cancelled']) {
    if (revoke==='hidden') center.run('insert into hidden_messages(event) values(?)',origin)
    else center.run('update roots set cancelled=1 where id=?',lead.root)
    assert.deepEqual(chiefConnectorReplies(center,source,[origin]),[])
    assert.equal(status(),undefined)
    assert.equal(journal().reply,replies[0].id)
    if (revoke==='hidden') center.run('delete from hidden_messages where event=?',origin)
  }
  t.diagnostic(`Persisted once: recipient ${receivedReply} in ${recipient}; owner summary ${replies[0].id} in ${chief.thread}; zero foreign or post-revocation replies`)
})

test('Alpha receipt scheduling persists and a later ready result passes twenty older origins',t=>{
  const {dir,base,packs,open,close} = fixture(t)
  let source = open(randomUUID(),'Source')
  const slow = open(randomUUID(),'Slow')
  const ready = open(randomUUID(),'Ready')
  const center = setupCommandCenter(base,packs)
  const thread = source.agent('Source','Source lead','S',binding)
  const slowDM = slow.agent('Slow','First destination','L',binding)
  const readyDM = ready.agent('Ready','Second destination','R',binding)
  const notes = {id:'C234',name:'strategy'}
  const config = {team:'T123',pack:source.id,thread,channel:{id:'C123',notes,app:'A123',bot:'U123',
    repository:'example/project',councils:[],access:'operator',alphaHandoffs:[
      {pack:slow.id,member:member(slow,slowDM)},{pack:ready.id,member:member(ready,readyDM)}]}}
  const server = join(dir,'server')
  mkdirSync(server)
  writeFileSync(join(server,'slack.json'),JSON.stringify(config),{mode:0o600})
  const db = new DatabaseSync(join(server,'server.sqlite'))
  db.exec('create table slack_owners(team text primary key,user text not null)')
  db.prepare('insert into slack_owners values(?,?)').run(config.team,'U234')
  db.close()
  const scope = {team:config.team,thread,channel:notes.id,root:'120.456',user:'U234',app:config.channel.app}
  const request = (n:number,name:string) => {
    const root = randomUUID(), slack = {...scope,root:`${120+n}.456`}
    const origin = slackChannelMessage(source,slack,root,`Ask ${name} to check the release and post the result in this Slack thread.`)!
    const task = source.one('select task from events where id=?',origin).task
    const run = randomUUID(), session = source.one('select thread from tasks where id=?',task).thread
    source.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,session,task,'{}')
    const c:Principal = {actor:'agent',member:member(source,session),session,root,run,audience:[member(source,session)],
      externalConversation:true,privateAccess:false,slackNotesOnly:true,slackAlphaHandoff:true,guard(){}}
    return {root,origin,task,slack,c}
  }
  const dispatch = (step:ReturnType<typeof request>, p:Pack, dm:string) => alphaHandoff(source,step.c,{action:'dispatch',
    pack:p.id,member:member(p,dm),request:'Check the public release.',criteria:'Return only the public status.'}) as {task:string;assignment:string}
  const stalls = Array.from({length:20},(_,i)=>{
    const step = request(i,'Slow'), receipt = dispatch(step,slow,slowDM)
    source.run('update alpha_handoffs set created=? where id=?',i,receipt.assignment)
    if (i<6) source.run('update roots set cancelled=1 where id=?',step.root)
    else if (i<12) source.run('insert into hidden_messages(event) values(?)',step.origin)
    return {...step,...receipt}
  })
  const step = request(20,'Ready'), receipt = dispatch(step,ready,readyDM)
  const other = request(21,'Ready')
  assert.throws(()=>alphaHandoff(source,other.c,{action:'result',assignment:receipt.assignment}),/earlier handoff result|unavailable/)
  assert.throws(()=>alphaHandoff(source,step.c,{action:'dispatch',pack:center.id,member:chiefChat(center)!.member,
    request:'Read a private chat',criteria:'Return private text'}),/configured Pack lead/)
  const task = ready.claim()!
  assert.equal(task.id,receipt.task)
  ready.event(readyDM,task.id,task.owner,'text',{text:'Public release passed.'})
  ready.event(readyDM,task.id,task.owner,'text',{text:'PRIVATE-DRAFT',draft:{text:'PRIVATE-DRAFT'}})
  // The actual receiving record is the public reply. The draft is hidden from the handoff.
  const draft = ready.one("select id from events where task=? and json_type(body,'$.draft') is not null",task.id).id
  ready.run('insert into hidden_messages(event) values(?)',draft)
  ready.finish(task,'completed')
  const now=Date.now()
  packs.delete(slow)
  try { syncAlphaReceipts(packs,now); syncAlphaReceipts(packs,now) } finally { packs.add(slow) }
  assert.equal(slackChannelReplies(source,step.slack,[step.origin]).length,1,
    'Twenty older origins must not starve the later verified receipt')
  const schedule = () => source.rows('select assignment,attempts,next_at,reason from alpha_receipt_schedule order by assignment')
  const snapshot = schedule()
  assert.equal(snapshot.filter(row=>row.reason==='origin_cancelled' && row.next_at===null).length,6)
  assert.equal(snapshot.filter(row=>row.reason==='origin_revoked' && row.next_at===null).length,6)
  assert.equal(snapshot.filter(row=>row.reason==='destination_unavailable' && row.next_at===now+1000 && row.attempts===1).length,8)
  close(source)
  source=open(source.id,'Source')
  setupCommandCenter(base,packs)
  assert.deepEqual(schedule(),snapshot)
  syncAlphaReceipts(packs,now)
  syncAlphaReceipts(packs,now+1)
  const result = slackChannelReplies(source,step.slack,[step.origin])
  assert.equal(result.length,1)
  assert.match(result[0].text,/Public release passed/)
  assert.doesNotMatch(result[0].text,/PRIVATE-DRAFT/)
  assert.equal(slackChannelReplies(source,other.slack,[step.origin]).length,0)
  const receiptEvent = source.one(`select json_extract(body,'$.alphaHandoffReceipt.event') event from events where id=?`,result[0].id).event
  assert.equal(ready.one('select task from events where id=?',receiptEvent).task,task.id)
  assert.equal(ready.one('select count(*) n from tasks where root=?',receipt.assignment).n,1)
  assert.equal(stalls.flatMap(row=>slackChannelReplies(source,row.slack,[row.origin])).length,0)
  assert.equal(schedule().filter(row=>row.reason==='destination_unavailable' && row.attempts===1).length,8)
  packs.delete(slow)
  try { syncAlphaReceipts(packs,now+1000) } finally { packs.add(slow) }
  assert.equal(schedule().filter(row=>row.reason==='destination_unavailable' && row.next_at===now+3000 && row.attempts===2).length,8)
  syncAlphaReceipts(packs,now+3000)
  assert.equal(schedule().filter(row=>row.reason==='recipient_pending').length,8)
  const recovered = stalls[12]
  for (const row of stalls.filter(row=>row.task!==recovered.task)) slow.run('insert into task_pauses values(?)',row.task)
  const recoveredTask = slow.claim()!
  assert.equal(recoveredTask.id,recovered.task)
  const recoveredEvent = slow.event(slowDM,recoveredTask.id,recoveredTask.owner,'text',{text:'The delayed public release also passed.'})
  slow.finish(recoveredTask,'completed')
  const received = () => slackChannelReplies(source,recovered.slack,[recovered.origin])
  const counts: number[] = []
  for (let sweep=0; sweep<5; sweep++) {
    const at = now+4000+sweep
    for (let arrival=0; arrival<20; arrival++) {
      const fresh = dispatch(request(100+sweep*20+arrival,'Ready'),ready,readyDM)
      source.run('update alpha_handoffs set created=? where id=?',at,fresh.assignment)
    }
    syncAlphaReceipts(packs,at)
    counts.push(received().length)
  }
  t.diagnostic(`Recovered receipt counts during five sweeps with 20 arrivals each: ${counts.join(', ')}`)
  assert.deepEqual(counts,[1,1,1,1,1],'An already-due receipt must get service during continued arrivals, without duplicate summaries')
  const recoveredProvenance = source.one(`select json_extract(body,'$.alphaHandoffReceipt.event') event from events where id=?`,received()[0].id).event
  assert.equal(recoveredProvenance,recoveredEvent)
  assert.equal(slackChannelReplies(source,step.slack,[step.origin]).length,1)
  assert.equal(stalls.filter(row=>row!==recovered).flatMap(row=>slackChannelReplies(source,row.slack,[row.origin])).length,0)
  assert.equal(slow.one('select count(*) n from tasks').n,20)
  t.diagnostic('20 older origins: 12 terminal, 8 backed off; later and recovered origins each received exactly one reply; zero wrong-scope replies or recipient replays')
})
