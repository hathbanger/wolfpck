import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { Pack, limits } from '../runtime/store.ts'
import { Engine } from '../runtime/engine.ts'
import { acceptConversationMessage, FastConversation, setConversationModel } from '../runtime/fast-conversation.ts'
import { accountTurnBusy } from '../runtime/account-errors.ts'
import { askLeadToRecoverIssue, cancelIssueWorkers, enableParallelIssueBuilds, heldRetryCooldownMs, heldRetryLimit, issueBatchRequest, issueQueueReplyContext, recoverIssueBuildWorkflow, refreshIssueBatch, retireLegacyIssueBuilders, retryIssueBuild, startIssueBatch } from '../runtime/issue-batches.ts'
import { buildOutput, consultedIssueBuild, issueBuilderChatContext, issueBuilderMessage, issueBuildersView, listBuilders, recoverBuilderQuestions, watchBuildOutput } from '../runtime/issue-builder-view.ts'
import { agentPrincipal, invoke, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { reconcileIssueBranch } from '../runtime/issue-autonomy.ts'
import { dispatchWatch, manageWatches } from '../runtime/github-watches.ts'
import { enableWatchMerge } from '../runtime/apps/watch-merge.ts'

const repository='org/wolfpack'
type IssueFixture = {
  url:string; title:string; state:string; labels?:string[]; excerpt?:string
  dependencies?:{total:number; items:{url:string;state:string}[]}
  subIssues?:{total:number; open?:number; totalReported?:number; items:{url:string;state:string}[]}
  triage?:{assignees?:number;closingPRs?:number;closingPulls?:{url:string;base:string;state:string}[]}
}
const issue = (number:number,state='OPEN',base?:string):IssueFixture => ({
  url:'https://github.com/'+repository+'/issues/'+number,
  title:'Issue '+number,
  state,
  ...(base && {triage:{closingPulls:[{url:'https://github.com/'+repository+'/pull/'+(50+number),base,state:'OPEN'}]}}),
})
const page = (issues:ReturnType<typeof issue>[],total=issues.length,next:string|null=null) => ({
  repository, configuredRepository:repository, issues, total, next,
})
const signal = new AbortController().signal

test('a queue check-in receives scoped decisions and observed history for the lead only', async t => {
  const dir=mkdtempSync(join(tmpdir(),'issue-queue-dialog-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const lead=p.one('select owner from threads where id=?',tally).owner
  const builder=p.one('select owner from threads where id=?',bolt).owner
  const task=p.tx(()=>p.message(tally,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const open=issue(1), decision={...issue(2), title:'Choose the migration order', labels:['needs-decision']}
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([open,decision]))
  const batch=p.one('select * from issue_batches where task=?',task)
  await refreshIssueBatch(p,batch,signal,async()=>page([open,decision]))
  const hidden=p.event(tally,task,lead,'github_activity',{category:'issue_queue',group:task,
    changes:[{url:open.url,state:'Waiting',detail:'Hidden evidence'}]})
  p.run('insert into hidden_messages values(?)',hidden)
  const context=issueQueueReplyContext(p,lead,tally)
  assert.ok(context)
  assert.equal(context.counts['Needs decision'],1)
  assert.deepEqual(context.needsAttention.map(({url,title})=>({url,title})),[{url:decision.url,title:decision.title}])
  assert.ok(context.recentChanges.some(change=>change.issue===decision.url && change.state==='Needs decision'))
  assert.doesNotMatch(JSON.stringify(context),/Hidden evidence/)
  assert.equal(issueQueueReplyContext(p,builder,bolt),undefined)
  setConversationModel(p,lead,model.model)
  const {id} = p.tx(()=>acceptConversationMessage(p,tally,randomUUID(),'What in your issue queue needs a decision from me?',{}))
  const chat = new FastConversation(new Set([p]),async()=>{ throw Error('Unexpected broker call') },()=>{},async (_pack,_turn,_binding,system,prompt)=>{
    assert.match(system,/give your assessment first/)
    assert.deepEqual(JSON.parse(prompt).issueQueue,JSON.parse(JSON.stringify(context)))
    return {text:JSON.stringify({action:'reply',text:'Choose the migration order. I’d land the compatible schema first so the rollout can proceed in stages.'})}
  })
  chat.tick()
  for (let i=0;i<60 && p.one('select state from conversation_turns where id=?',id).state==='running';i++) await delay(25)
  assert.equal(p.one('select state from conversation_turns where id=?',id).state,'completed')
  assert.ok(p.rows("select 1 from events where thread=? and json_extract(body,'$.text') like '%compatible schema%'",tally).length)
})

test('a saved fast-builder instruction assigns small independent work while reserving complex work for the lead', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'issue-build-workflow-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const builder=p.one('select owner from threads where id=?',bolt).owner
  const lead=p.tx(()=>p.message(tally,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const complex={...issue(1),title:'Redesign the database migration',labels:['size:small']}
  const assigned={...complex,triage:{assignees:1,closingPRs:0,closingPulls:[]}}
  const inventory=async()=>page([assigned])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,inventory)
  const preference=p.tx(()=>p.message(bolt,'Let make that happen. Send small fixes to quicker sub agents for you to review, then have Tally review.'))
  p.tx(()=>p.finish(p.claim()!,'completed'))
  assert.equal(p.one('select state from tasks where id=?',preference).state,'completed')
  recoverIssueBuildWorkflow(p)
  recoverIssueBuildWorkflow(p)
  assert.equal(p.one('select count(*) n from issue_build_workflows').n,1)
  const small = (number:number,path:string)=>({...issue(number),title:'Fix a typo in the sidebar',excerpt:'Edit `'+path+'`.'})
  const batch=p.one('select * from issue_batches where task=?',lead)
  await refreshIssueBatch(p,batch,signal,async()=>page([complex,small(2,'ui/sidebar.tsx'),small(3,'ui/sidebar.tsx'),small(4,'ui/header.tsx')]))
  const rows=p.rows(`select i.url,t.owner,lane.lane from issue_batch_items i
    left join tasks t on t.id=i.worker left join issue_build_lanes lane on lane.task=t.id order by i.rowid`)
  assert.equal(rows[0].owner,builder)
  assert.equal(rows[0].lane,'lead')
  assert.equal(rows[1].lane,'fast')
  assert.equal(rows[2].owner,null)
  assert.equal(rows[3].lane,'fast')
  assert.equal(rows[1].owner,builder)
  assert.equal(rows[3].owner,builder)
  assert.deepEqual(issueBuildersView(p,bolt).builds.filter(build=>build.lane==='fast').map(build=>build.assignee.name).sort(),
    ['Bolt','Bolt'])
})

test('scoped lead jobs share Bolt and keep overlapping or unspecified lead work waiting', async t => {
  const dir=mkdtempSync(join(tmpdir(),'scoped-lead-builds-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const builder=p.one('select owner from threads where id=?',bolt).owner
  const batch=p.tx(()=>p.message(tally,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const scoped=(number:number,files:string[])=>({...issue(number),title:'Refactor runtime module '+number,
    excerpt:'## Files\n'+files.map(file=>'- `'+file+'`').join('\n')+'\n\n## Acceptance\n- [ ] Existing behavior works.'})
  const first=scoped(1,['runtime/one.ts','runtime/shared.ts:21-35'])
  const second=scoped(2,['server/two.ts','package.json'])
  const overlap=scoped(3,['runtime/three.ts','runtime/shared.ts'])
  const unspecified={...issue(4),title:'Refactor the database migration'}
  const assigned={...first,triage:{assignees:1,closingPRs:0,closingPulls:[]}}
  const start=async()=>page([assigned])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,start)
  p.run('insert into issue_build_workflows values(?,?,1)',repository,builder)
  enableParallelIssueBuilds(p,batch,4)
  const read=async()=>page([first,second,overlap,unspecified])
  const saved=p.one('select * from issue_batches where task=?',batch)
  await refreshIssueBatch(p,saved,signal,read)
  const worker=(item:ReturnType<typeof issue>)=>p.one('select worker from issue_batch_items where batch=? and url=?',batch,item.url).worker
  assert.ok(worker(first))
  assert.ok(worker(second))
  assert.equal(worker(overlap),null)
  assert.equal(worker(unspecified),null)
  const firstTask=p.tx(()=>p.claim())!
  assert.equal(firstTask.id,worker(first))
  const secondScope=p.one('select scope from issue_build_lanes where task=?',worker(second)).scope
  // An already queued attempt might have been created or resumed before the new scheduler.
  p.run('update issue_build_lanes set scope=? where task=?',JSON.stringify({files:['server/two.ts','runtime/shared.ts']}),worker(second))
  assert.equal(p.tx(()=>p.claim()),undefined)
  p.run('update issue_build_lanes set scope=? where task=?',secondScope,worker(second))
  const secondTask=p.tx(()=>p.claim())!
  assert.equal(secondTask.id,worker(second))
  assert.equal(firstTask.owner,builder)
  assert.equal(secondTask.owner,builder)
  await refreshIssueBatch(p,saved,signal,read)
  assert.equal(worker(first),firstTask.id)
  assert.equal(worker(second),secondTask.id)
  assert.equal(worker(overlap),null)
  assert.equal(worker(unspecified),null)
})

test('plain owner work and /goal recognize the same explicit backlog scope', () => {
  const input='Go through every single issue in Wolfpack and then open PRs against main to close each of them.'
  assert.deepEqual(issueBatchRequest(input),{finish:'pull_request',base:'main'})
  assert.deepEqual(issueBatchRequest('/goal '+input),issueBatchRequest(input))
  assert.deepEqual(issueBatchRequest('Close all open GitHub issues.'),{finish:'closed',base:undefined})
  assert.equal(issueBatchRequest('Earlier wording was “against release”. Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.')?.base,'main')
  assert.equal(issueBatchRequest('Close all open issues in GitHub. Open PRs against `release/1.2` and merge into `release/1.2`.')?.base,'release/1.2')
  assert.equal(issueBatchRequest("Earlier wording was 'merge against dev'. Close all open issues with Bolt and merge into main.")?.base,'main')
  assert.equal(issueBatchRequest('Close all open issues. "Merge into release".')?.base,undefined)
  assert.equal(issueBatchRequest('Close all open issues. Open PRs against main and merge into dev.'),undefined)
  assert.equal(issueBatchRequest('> Example: merge into release\n\nClose all open GitHub issues one at a time with Bolt.')?.base,undefined)
  assert.equal(issueBatchRequest('> Example: merge into release\ncontinuing the example against dev\n\nClose all open issues one at a time. Open PRs against **main** and merge them.')?.base,'main')
  assert.equal(issueBatchRequest('- > Example: merge into release\n\nClose all open issues one at a time. Open PRs against `main` and merge them.')?.base,'main')
  assert.equal(issueBatchRequest('> Close all open issues and merge into release.\n\nExplain the example.'),undefined)
  assert.equal(issueBatchRequest('```text\nClose all open issues and merge into release.\n```\n\nExplain the example.'),undefined)
  for (const input of [
    'Can you list all open issues?',
    'Do not close all the issues.',
    'If tests pass, close all the issues.',
    'Go through all the issues with Dispatch and let’s close some!',
    'How would you close all issues?',
  ]) assert.equal(issueBatchRequest(input),undefined,input)
})

test('the backlog keeps building while a different base and a native GitHub dependency wait', async t => {
  const dir=mkdtempSync(join(tmpdir(),'issue-build-preflight-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const scout=p.agent('Scout','Engineer','S',model)
  const member=(thread:string)=>p.one('select owner from threads where id=?',thread).owner
  const repo='acme/wolfpack'
  const link=(n:number)=>'https://github.com/'+repo+'/issues/'+n
  const items=[
    {url:link(140),title:'Follow-up',labels:['base:dev']},
    {url:link(200),title:'Fix keyboard focus',dependencies:{total:1,items:[{url:link(199),state:'OPEN'}]}},
    {url:link(201),title:'Fix sidebar labels',labels:['headless']},
  ]
  const read=async()=>({repository:repo,configuredRepository:repo,defaultBranch:'main',issues:items,total:items.length,next:null})
  const lead=p.tx(()=>p.message(tally,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,read)
  enableParallelIssueBuilds(p,lead)
  const worker=p.tx(()=>p.claim())!
  assert.equal(p.one('select url from issue_batch_items where worker=?',worker.id).url,link(201))
  assert.deepEqual(issueBuildersView(p,bolt).queue.rows.map(row=>[row.url,row.lane]),[[link(140),'branch'],[link(200),'dependency']])
  assert.match(issueBuildersView(p,bolt).queue.rows[1].reason,/#199/)
  const run=randomUUID()
  p.run('insert into segments values(?,?,?,?,?,?,NULL,?)',run,worker.thread,worker.id,'{}',run,null,'{}')
  const c=agentPrincipal(p,worker,run,[{id:member(tally),name:'Tally'},{id:member(scout),name:'Scout'}])
  const request={member:'Tally',topic:link(201),focus:'fact'}
  assert.equal((await invoke(p,c,'team.consult',{...request,member:'Scout'})).outcome,'denied')
  assert.equal((await invoke(p,c,'team.consult',{...request,topic:link(200)})).outcome,'denied')
  const sent=await invoke(p,c,'team.consult',request)
  assert.equal(sent.outcome,'ok',sent.summary)
  const child=(sent.data as {child:string}).child
  const envelope=JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",child).body)
  const peer=p.one('select peer from agents where id=?',worker.owner).peer
  p.receive(member(tally),peer,envelope)
  assert.equal(p.one('select state from tasks where id=?',child).state,'queued')
  assert.ok(p.rows("select 1 from events where task=? and json_extract(body,'$.message')=?",child,envelope.id).length)
  assert.equal(p.one('select owner from tasks where id=?',child).owner,member(tally))
  assert.equal(p.one('select read_only from consultation_steps where child=?',child).read_only,1)
  items[1].dependencies!.items[0].state='CLOSED'
  const batch=p.one('select * from issue_batches where task=?',lead)
  await refreshIssueBatch(p,batch,signal,read)
  assert.ok(p.one('select worker from issue_batch_items where url=?',link(200)).worker)
  assert.equal(p.one('select worker from issue_batch_items where url=?',link(140)).worker,null)
  assert.equal(issueBatchRequest('Close all open GitHub issues labeled headless with Bolt. Open PRs against dev and build 10 at a time.')?.label,'headless')
})

test('a label-scoped backlog defers saved out-of-scope rows and admits them if the label returns', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'issue-backlog-scope-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const lead=p.tx(()=>p.message(tally,"/goal Open PRs against main to close all open GitHub issues labeled headless with Bolt. Build up to 10 issues at a time. Use GitHub's prerequisite links and the assigned base."))
  const removed={...issue(1),labels:['HEADLESS'],triage:{assignees:1,closingPRs:0}}
  const waiting={...issue(2),labels:['headless'],triage:{assignees:1,closingPRs:0}}
  const unrelated=issue(3)
  const read=async()=>page([removed,waiting,unrelated])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,read)
  assert.equal(p.one('select count(*) n from issue_batch_items').n,2)
  const batch=()=>p.one('select * from issue_batches where task=?',lead)
  removed.labels=[]
  removed.triage.assignees=0
  await refreshIssueBatch(p,batch(),signal,read)
  assert.equal(p.one('select worker from issue_batch_items where url=?',removed.url).worker,null)
  assert.match(batch().progress,/0 of 1 issues verified.*1 is outside/)
  assert.equal(issueBuildersView(p,bolt).queue.rows.find(row=>row.url===removed.url)?.lane,'scope')
  const active=listBuilders(p,{state:'unfinished',offset:0,limit:10})
  assert.equal(active.uniqueIssues,1)
  assert.deepEqual(active.rows.map(row=>[row.issue.url,row.base,row.finish]),[[waiting.url,'main','pull_request']])
  assert.equal(listBuilders(p,{state:'all',offset:0,limit:10}).rows.find(row=>row.issue.url===removed.url)?.status,'Outside label scope')
  removed.labels=['headless']
  await refreshIssueBatch(p,batch(),signal,read)
  assert.ok(p.one('select worker from issue_batch_items where url=?',removed.url).worker)
  assert.equal(p.one('select count(*) n from issue_batch_items').n,2)
})

test('an eligible prerequisite takes the next slot ahead of an older independent issue', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'issue-backlog-prerequisite-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const lead=p.tx(()=>p.message(tally,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const independent=issue(1)
  const prerequisite=issue(5)
  const dep={url:prerequisite.url,state:'OPEN'}
  const read=async()=>page([independent,prerequisite,
    {...issue(6),dependencies:{total:1,items:[dep]}},
    {...issue(7),dependencies:{total:1,items:[{url:issue(6).url,state:'OPEN'}]}},
  ])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,read)
  enableParallelIssueBuilds(p,lead)
  const worker=p.tx(()=>p.claim())!
  assert.equal(p.one('select url from issue_batch_items where worker=?',worker.id).url,prerequisite.url)
  assert.match(p.one('select reason from issue_queue_readiness where url=?',prerequisite.url).reason,/Prerequisite for 2 waiting issues/)
  assert.equal(issueBuildersView(p,bolt).queue.rows.filter(row=>row.lane==='dependency').length,2)
})

test('all pages become durable issue tasks and one worker reply cannot complete the batch', async t=>{
  const root=mkdtempSync(join(tmpdir(),'issue-batch-')), id=randomUUID()
  let p=new Pack(root,id,'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const thread=p.agent('Rivet','Desktop engineer','R',model)
  const second=p.agent('Scout','Desktop engineer','S',model)
  const lead=p.one('select owner from threads where id=?',thread).owner
  const scout=p.one('select owner from threads where id=?',second).owner
  const parent=p.tx(()=>p.message(thread,'Open PRs against main to close all open issues with Rivet and Scout.'))
  const task=p.tx(()=>p.claim([]))!
  assert.equal(task.id,parent)
  const cursors:(string|undefined)[]=[]
  const read=async(cursor:string|undefined)=>{
    cursors.push(cursor)
    return cursor?page([issue(3)],3):page([issue(1),issue(2)],3,'next')
  }
  assert.equal(await startIssueBatch(p,task,signal,read),true)
  assert.deepEqual(cursors,[undefined,'next'])
  const tasks=()=>p.rows('select i.url,i.worker,t.owner,t.root,t.state from issue_batch_items i join tasks t on t.id=i.worker order by i.rowid')
  assert.deepEqual(tasks().map(child=>child.owner),[lead,scout,lead])
  assert.equal(new Set(tasks().map(child=>child.root)).size,3)
  assert.equal(p.one('select state from tasks where id=?',parent).state,'waiting_for_teammate')
  p.run("update tasks set state='completed' where id=?",tasks()[0].worker)
  p.db.close()
  p=new Pack(root,id,'Wolfpack')
  const batch=()=>p.one('select * from issue_batches where task=?',parent)
  await refreshIssueBatch(p,batch(),signal,async()=>page([issue(1,'OPEN','main'),issue(2,'OPEN','staging'),issue(3)]))
  assert.equal(p.one('select state from tasks where id=?',parent).state,'waiting_for_teammate')
  assert.match(batch().progress,/1 of 3 issues verified/)
  assert.match(batch().progress,/issues\/2/)
  const missing = [issue(1,'OPEN','main'),issue(2,'OPEN','main')]
  await refreshIssueBatch(p,batch(),signal,async(_cursor,_repo,_signal,number)=>number?page([issue(3)]):page(missing))
  assert.equal(p.one('select state from tasks where id=?',parent).state,'waiting_for_teammate')
  await refreshIssueBatch(p,batch(),signal,async(_cursor,_repo,_signal,number)=>number?page([issue(3,'CLOSED')]):page(missing))
  assert.equal(p.one('select state from tasks where id=?',parent).state,'completed')
  assert.match(batch().progress,/3 of 3 issues verified/)
})

test('closure waits for GitHub and a cancelled batch cancels its own workers', async t=>{
  const root=mkdtempSync(join(tmpdir(),'issue-close-'))
  const p=new Pack(root,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const thread=p.agent('Rivet','Engineer','R',{provider:'ollama',model:'fixture'})
  const first=p.tx(()=>p.message(thread,'Close all open issues.'))
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([issue(1)]))
  const batch=()=>p.one('select * from issue_batches where task=?',first)
  const worker=p.one('select worker from issue_batch_items where batch=?',first).worker
  let offered:string|undefined
  await refreshIssueBatch(p,batch(),signal,async()=>page([issue(1,'OPEN','main')]),async(_p,_lead,_worker,pr)=>{
    assert.equal(_worker,worker)
    offered=pr.url
    return 'Merge queued for '+pr.url
  })
  assert.equal(offered,'https://github.com/org/wolfpack/pull/51')
  assert.match(batch().progress,/Merge queued/)
  assert.equal(p.one('select state from tasks where id=?',first).state,'waiting_for_teammate')
  await refreshIssueBatch(p,batch(),signal,async(_cursor,_repo,_signal,number)=>number?page([issue(1,'CLOSED')]):page([]))
  assert.equal(p.one('select state from tasks where id=?',first).state,'completed')
  p.run("update tasks set state='completed' where id=?",worker)
  const second=p.tx(()=>p.message(thread,'Close all open issues.'))
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([issue(2)]))
  const newBatch=p.one('select * from issue_batches where task=?',second)
  const newTask=p.one('select worker from issue_batch_items where batch=?',second).worker
  p.tx(()=>{
    p.cancel(p.one('select root from tasks where id=?',second).root)
    cancelIssueWorkers(p,newBatch)
  })
  assert.equal(p.one('select state from tasks where id=?',worker).state,'completed')
  assert.equal(p.one('select state from tasks where id=?',newTask).state,'cancelled')
})

for (const slots of [1,2]) test(`branch queues share the builder's ${slots === 1 ? 'serial lane' : 'parallel capacity'}`, async t => {
  const dir=mkdtempSync(join(tmpdir(),'shared-issue-capacity-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const binding={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',binding)
  const other=p.agent('Other Lead','Triage','O',binding)
  p.agent('Bolt','Builder','B',binding)
  const request=(base:string)=>`Close all open GitHub issues ${slots===1 ? 'one at a time' : '2 issues at a time'} with Bolt. Open PRs against ${base} and merge them.`
  const repo2='org/other'
  const firstIssues=Array.from({length:slots},(_,i)=>issue(i+1))
  const secondIssue={...issue(1),url:`https://github.com/${repo2}/issues/1`}
  const secondPage=()=>({...page([secondIssue]),repository:repo2,configuredRepository:repo2})
  const start=async (thread:string,base:string,inventory:()=>ReturnType<typeof page>)=>{
    const id=p.tx(()=>p.message(thread,request(base)))
    const task=p.tx(()=>p.claim([],true,false))!
    assert.equal(task.id,id)
    await startIssueBatch(p,task,signal,async()=>inventory())
    return p.one('select * from issue_batches where task=?',id)
  }
  const first=await start(tally,'main',()=>page(firstIssues))
  const workers=()=>p.rows('select worker from issue_batch_items where batch=? order by rowid',first.task).map(r=>r.worker)
  const original=workers()
  assert.equal(original.filter(Boolean).length,slots)
  if (slots===1) assert.equal(p.tx(()=>p.claim())?.id,original[0])
  const second=await start(other,'stable',secondPage)
  const secondWorker=()=>p.one('select worker from issue_batch_items where batch=? and url=?',second.task,secondIssue.url).worker
  assert.equal(secondWorker(),null,'a second active queue must not assign into a full builder lane')
  assert.deepEqual(workers(),original,'existing assignments are not replaced')
  await refreshIssueBatch(p,second,signal,async()=>secondPage())
  assert.equal(secondWorker(),null,'polling uses the same shared limit')
  if (slots===1) {
    p.run("update tasks set state='completed' where id=?",original[0])
    await refreshIssueBatch(p,second,signal,async()=>secondPage())
    assert.equal(secondWorker(),null,'serial reservation lasts until GitHub verifies closure')
    await refreshIssueBatch(p,first,signal,async (_a,_b,_c,n)=>n ? page([issue(1,'CLOSED')]) : page([]))
  } else p.run("update tasks set state='completed' where id=?",original[0])
  await refreshIssueBatch(p,second,signal,async()=>secondPage())
  const dispatched=secondWorker()
  assert.ok(dispatched,'release makes space for the other branch')
  await refreshIssueBatch(p,second,signal,async()=>secondPage())
  assert.equal(secondWorker(),dispatched,'next poll does not replace the build')
})

test('one-at-a-time closure triages the queue and waits for verified closure before sending another issue', async t => {
  const dir = mkdtempSync(join(tmpdir(),'serial-issue-batch-'))
  const p = new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const binding = {provider:'ollama',model:'fixture'} as const
  const thread = p.agent('Tally','Issue triage','T',binding)
  const builder = p.agent('Bolt','Code fixes','B',binding)
  const input = '/goal Close all open GitHub issues one at a time with Bolt. Triage each issue, open PRs against main and merge them.'
  const lead = p.tx(()=>p.message(thread,input))
  assert.equal(issueBatchRequest(input)?.serial,true)
  const flagged = {...issue(3),labels:['needs-decision']}
  const first = {...issue(1),labels:['p1']}
  const second = issue(2)
  const lookup = async () => page([flagged,second,first])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,lookup)
  const batch = ()=>p.one('select * from issue_batches where task=?',lead)
  const assigned = ()=>p.rows('select i.url,t.thread from issue_batch_items i join tasks t on t.id=i.worker order by i.rowid')
  assert.deepEqual(assigned().map(i=>i.url),[first.url])
  assert.equal(assigned()[0].thread,builder)
  let merge = ''
  await refreshIssueBatch(p,batch(),signal,async()=>page([flagged,second,issue(1,'OPEN','main')]),async (_p,_t,_w,pr)=>{
    merge=pr.url
    return 'Waiting for required reviews'
  })
  assert.match(merge,/pull\/51$/)
  assert.deepEqual(assigned().map(i=>i.url),[first.url])
  await refreshIssueBatch(p,batch(),signal,async (_a,_b,_c,number)=>number?page([issue(1,'CLOSED')]):page([flagged,second]))
  assert.deepEqual(assigned().map(i=>i.url),[second.url,first.url])
  assert.match(batch().progress,/Needs triage or a decision/)
})

test('an existing backlog builds ten issues while a PR waits for review and one issue is held', async t => {
  const root=mkdtempSync(join(tmpdir(),'parallel-issue-batch-'))
  const p=new Pack(root,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const binding={provider:'ollama',model:'fixture'} as const
  const leadThread=p.agent('Tally','Triage','T',binding)
  const builderThread=p.agent('Bolt','Builder','B',binding)
  const builder=p.one('select owner from threads where id=?',builderThread).owner
  const legacy=p.agent('Bolt Build 2','Legacy builder','B',binding)
  const legacyAgent=p.one('select owner from threads where id=?',legacy).owner
  const historical=p.tx(()=>p.message(legacy,'Old assignment'))
  p.run("update tasks set state='completed' where id=?",historical)
  p.run('insert into issue_build_members values(?,?,?)',builder,2,legacyAgent)
  retireLegacyIssueBuilders(p)
  assert.equal(p.one('select state from tasks where id=?',historical).state,'completed')
  assert.ok(p.rows('select 1 from removed_members where member=?',legacyAgent).length)
  p.run("insert into kit_denials values(?,'github.create_issue')",builder)
  const lead=p.tx(()=>p.message(leadThread,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const first={...issue(1),labels:['p1']}
  const held={...issue(2),labels:['needs-decision']}
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([first,held]))
  const initial=p.tx(()=>p.claim())!
  assert.equal(initial.owner,builder)
  p.tx(()=>p.finish(initial,'completed'))
  assert.deepEqual(enableParallelIssueBuilds(p,lead),{slots:10})
  assert.equal(issueBatchRequest('Close all open GitHub issues with Bolt. Merge them against main and work on 10 issues at a time.')?.parallel,10)
  const batch=()=>p.one('select * from issue_batches where task=?',lead)
  const inventory=[issue(1,'OPEN','main'),held,...Array.from({length:11},(_,i)=>issue(3+i))]
  let checked=0
  const poll=()=>refreshIssueBatch(p,batch(),signal,async()=>page(inventory),async()=>{
    checked++
    return 'Waiting for required reviews'
  })
  await poll()
  await poll()
  assert.equal(checked,2)
  assert.match(batch().progress,/Waiting for required reviews/)
  const claimed=Array.from({length:10},()=>p.tx(()=>p.claim())!)
  assert.equal(new Set(claimed.map(task=>task.root)).size,10)
  assert.ok(claimed.every(task=>task.issueBuild))
  assert.ok(claimed.every(task=>task.owner===builder && task.thread===builderThread))
  assert.deepEqual(p.rows('select name from roster_agents order by name').map(a=>a.name),['Bolt','Tally'])
  assert.equal(p.claim(),undefined)
  assert.equal(p.one('select count(*) count from issue_build_members').count,0)
  assert.equal(p.one('select count(*) count from issue_build_tasks').count,10)
  assert.equal(p.one('select count(*) count from issue_batch_items where batch=? and worker is null',lead).count,2)
  const review=p.tx(()=>p.message(builderThread,'How are builds looking?'))
  assert.equal(p.tx(()=>p.claim())!.id,review)
  const completed=claimed[0]
  const built=p.one('select url from issue_batch_items where worker=?',completed.id).url
  inventory.splice(inventory.findIndex(item=>item.url===built),1,issue(Number(built.split('/').at(-1)),'OPEN','main'))
  p.tx(()=>p.finish(completed,'completed'))
  await poll()
  assert.equal(p.tx(()=>p.claim())?.owner,completed.owner)
  assert.equal(p.one("select count(*) as count from live_messages where source=?", 'build-pool/'+builder).count,1)
  const heldTask=claimed[1]
  const heldIssue=p.one('select url from issue_batch_items where worker=?',heldTask.id).url
  p.tx(()=>p.finish(heldTask,'blocked'))
  await poll()
  assert.equal(retryIssueBuild(p,lead,heldIssue),true)
  assert.equal(retryIssueBuild(p,lead,heldIssue),false)
  assert.equal(p.one('select task from issue_build_attempts where url=?',heldIssue).task,heldTask.id)
  await poll()
  assert.notEqual(p.one('select worker from issue_batch_items where url=?',heldIssue).worker,heldTask.id)
})

test('an upgraded Pack keeps generated build sessions as task-local jobs under their lead', async t=>{
  const root=mkdtempSync(join(tmpdir(),'build-session-upgrade-')), id=randomUUID()
  let p=new Pack(root,id,'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  const boltThread=p.agent('Bolt','Builder','B',model)
  p.agent('Iris','Reviewer','I',model)
  const bolt=p.one('select owner from threads where id=?',boltThread).owner
  const sessionThread=p.agent('Bolt · build session 3','Builder','B',model)
  const session=p.one('select owner from threads where id=?',sessionThread).owner
  p.run('insert into issue_build_members values(?,?,?)',bolt,3,session)
  p.run("insert into kit_denials values(?,'workspace.edit')",session)
  const lead=p.message(tally,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them. Build 3 at a time.')
  const issues=[issue(1),issue(2),issue(3)]
  await startIssueBatch(p,p.claim()!,signal,async()=>page(issues))
  const legacy=p.one('select worker from issue_batch_items where url=?',issues[0].url).worker
  p.run("update tasks set owner=?,thread=?,state='interrupted' where id=?",session,sessionThread,legacy)
  p.run('update events set thread=? where task=?',sessionThread,legacy)
  p.run('delete from issue_build_tasks where task=?',legacy)
  p.event(sessionThread,legacy,session,'text',{text:'Saved progress on issue 1'})
  const tasks=p.one('select count(*) count from tasks').count
  p.db.close()
  p=new Pack(root,id,'Wolfpack')
  retireLegacyIssueBuilders(p)
  retireLegacyIssueBuilders(p)
  assert.equal(p.one('select count(*) count from tasks').count,tasks)
  assert.equal(p.rows('select 1 from removed_members where member=?',session).length,0)
  assert.ok(p.rows("select 1 from kit_denials where member=? and resource='workspace.edit'",session).length)
  assert.deepEqual(p.rows('select name from roster_agents order by name').map(a=>a.name),['Bolt','Iris','Tally'])
  assert.ok(p.rows('select 1 from issue_build_tasks where task=?',legacy).length)
  const view=issueBuildersView(p,boltThread,legacy)
  assert.deepEqual([view.detail?.assignee.id,view.detail?.assignee.name],[bolt,'Bolt'])
  assert.ok(view.detail?.transcript.some(entry=>entry.text==='Saved progress on issue 1'))
  assert.equal(listBuilders(p,{state:'unfinished',offset:0,limit:10}).rows.find(row=>row.id===legacy)?.assignee,'Bolt')
  const principal=agentPrincipal(p,p.one('select * from tasks where id=?',legacy),'')
  assert.equal(principal.buildLead,bolt)
  assert.equal(principal.issueBuild?.task,legacy)
  p.tx(()=>p.retry(legacy))
  const claimed=Array.from({length:3},()=>p.tx(()=>p.claim())!)
  assert.deepEqual(claimed.map(task=>task.owner),[session,bolt,bolt])
  assert.equal(claimed[0].id,legacy)
  assert.ok(claimed.every(task=>task.issueBuild))
  assert.equal(p.claim(),undefined)
  assert.equal(p.one('select count(*) count from tasks').count,tasks)
  assert.equal(p.one('select count(*) count from tasks where thread=?',sessionThread).count,1)
  assert.equal(p.one('select state from tasks where id=?',lead).state,'waiting_for_teammate')
})

test('confirmed issue closure retires idle isolated builds and preserves unresolved work', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'closed-issue-builds-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  p.agent('Bolt','Builder','B',model)
  const lead=p.message(tally,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them. Build 4 at a time.')
  const issues=[issue(1),issue(2),issue(3),issue(4)]
  await startIssueBatch(p,p.claim()!,signal,async()=>page(issues))
  const workers=issues.map(({url})=>p.one('select t.* from tasks t join issue_batch_items i on i.worker=t.id where i.url=?',url))
  const [closed,unverified,uncertain,running]=workers
  assert.ok(workers.every(task=>task.state==='queued'))
  p.run("update tasks set state='blocked' where id=?",uncertain.id)
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    values(?,'agent',?,'fixture',?,?,?,'github.pull_request','local','{}',?,'unknown')`,
    randomUUID(),uncertain.owner,uncertain.thread,randomUUID(),uncertain.root,Date.now())
  p.run("update tasks set state='running',epoch=1 where id=?",running.id)
  const read=async(_cursor?:string,_repo?:string,_signal?:AbortSignal,number?:number)=>
    page(number && number!==2 ? [issue(number,'CLOSED')] : [])
  const batch=p.one('select * from issue_batches where task=?',lead)
  await refreshIssueBatch(p,batch,signal,read)
  const state=(id:string)=>p.one('select state from tasks where id=?',id).state
  assert.equal(state(closed.id),'cancelled')
  assert.equal(state(unverified.id),'queued')
  assert.equal(state(uncertain.id),'blocked')
  assert.equal(state(running.id),'running')
  assert.throws(()=>p.retry(uncertain.id),/GitHub confirmed this issue is closed/)
  await refreshIssueBatch(p,batch,signal,async(cursor,repo,signal,number)=>
    number ? read(cursor,repo,signal,number) : page([issue(1)]))
  const reopened=p.one('select worker,closed_at from issue_batch_items where url=?',issues[0].url)
  assert.equal(reopened.closed_at,null)
  assert.ok(reopened.worker)
  assert.notEqual(reopened.worker,closed.id)
  assert.equal(state(closed.id),'cancelled')
})

test('GitHub reopening an issue returns it to the active batch once and retains its completed build', async t => {
  const dir = mkdtempSync(join(tmpdir(),'reopened-issue-'))
  const p = new Pack(dir,randomUUID(),'Wolfpack')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const model = {provider:'ollama',model:'fixture'} as const
  const tally = p.agent('Tally','Backlog lead','T',model)
  p.agent('Bolt','Builder','B',model)
  const batch = p.message(tally,'Close all open GitHub issues with Bolt. Open PRs against main and merge them. Work on 2 issues at a time.')
  const reopened = issue(143)
  const continuing = issue(144)
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([reopened,continuing]))
  const worker = p.one('select worker from issue_batch_items where url=?',reopened.url).worker
  const otherWorker = p.one('select worker from issue_batch_items where url=?',continuing.url).worker
  const original = p.tx(()=>p.claim())!
  assert.equal(original.id,worker)
  p.tx(()=>p.finish(original,'completed'))
  const poll = (open: boolean) => refreshIssueBatch(p,p.one('select * from issue_batches where task=?',batch),signal,
    async (_cursor,_repo,_signal,number) => number === 143 ? page([issue(143,open?'OPEN':'CLOSED')]) :
      page(open?[reopened,continuing]:[continuing]))
  await poll(false)
  assert.ok(p.one('select closed_at from issue_batch_items where url=?',reopened.url).closed_at)
  await poll(true)
  const current = p.one('select worker,closed_at from issue_batch_items where url=?',reopened.url)
  assert.equal(current.closed_at,null)
  assert.ok(current.worker && current.worker!==worker)
  assert.equal(p.one('select task from issue_build_attempts where url=?',reopened.url).task,worker)
  assert.equal(p.one('select state from tasks where id=?',worker).state,'completed')
  await poll(true)
  assert.equal(p.one('select worker from issue_batch_items where url=?',reopened.url).worker,current.worker)
  assert.equal(p.one('select worker from issue_batch_items where url=?',continuing.url).worker,otherWorker)
})

test('GitHub prerequisites hold builds and closing PRs until a complete refresh confirms closure', async t => {
  const dir = mkdtempSync(join(tmpdir(),'issue-dependency-preflight-'))
  const p = new Pack(dir,randomUUID(),'Wolfpack')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const model = {provider:'ollama',model:'fixture'} as const
  const tally = p.agent('Tally','Backlog lead','T',model)
  const bolt = p.agent('Bolt','Builder','B',model)
  const task = p.message(tally,'Close all open GitHub issues with Bolt. Open PRs against main and merge them. Work on 2 issues at a time.')
  const dependency = issue(201)
  const dependencies = (state:string) => ({total:1,items:[{url:dependency.url,state}]})
  const waiting = {...issue(1),dependencies:dependencies('OPEN')}
  const incomplete = {...issue(2),dependencies:{total:1,items:[]}}
  const linked = issue(3,'OPEN','main')
  const closing = {...linked,triage:{...linked.triage!,closingPRs:1},dependencies:dependencies('OPEN')}
  const available = issue(4)
  const unrelated = issue(5)
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([waiting,incomplete,closing,available]))
  const batch = p.one('select * from issue_batches where task=?',task)
  const worker = (item: typeof available) => p.one('select worker from issue_batch_items where batch=? and url=?',task,item.url).worker
  assert.equal(worker(waiting),null)
  const activeWorker = worker(available)
  assert.ok(activeWorker)
  assert.equal(listBuilders(p,{state:'unfinished',offset:0,limit:10,issue:waiting.url}).rows[0]?.blocker,'Waiting for #201.')
  assert.equal(issueBuildersView(p,bolt).builds.find(row=>row.url===waiting.url)?.blocker,'Waiting for #201.')
  assert.throws(()=>retryIssueBuild(p,task,waiting.url),/Waiting for #201/)

  const authorized:string[] = []
  const poll = (issues:Array<typeof available & { dependencies?:ReturnType<typeof dependencies> }>) => refreshIssueBatch(p,batch,signal,async()=>page(issues),async(_p,_lead,_worker,pr)=>{
    authorized.push(pr.url)
    return undefined
  })
  await poll([waiting,incomplete,closing,{...available,dependencies:dependencies('OPEN')},unrelated])
  assert.deepEqual(authorized,[])
  const next = p.tx(()=>p.claim())!
  assert.equal(next.id,worker(unrelated))
  assert.equal(p.tx(()=>p.claim()),undefined)
  assert.equal(p.one('select state from tasks where id=?',activeWorker).state,'queued')
  p.tx(()=>p.finish(next,'completed'))

  await poll([{...waiting,dependencies:dependencies('CLOSED')},incomplete,{...closing,dependencies:dependencies('CLOSED')},available,unrelated])
  const closingPR = closing.triage?.closingPulls?.[0]
  assert.ok(closingPR)
  assert.deepEqual(authorized,[closingPR.url])
  assert.equal(worker(available),activeWorker)
  assert.ok(worker(waiting))
  assert.equal(worker(incomplete),null)
  assert.equal(p.one('select detail from issue_batch_preflight where url=?',incomplete.url).detail,'GitHub could not verify every prerequisite.')
  assert.equal(p.rows('select 1 from issue_batch_preflight where url=?',available.url).length,0)
})

test('an explicit requirement to close sub-issues blocks the parent build and its closing PR', async t => {
  const dir=mkdtempSync(join(tmpdir(),'issue-sub-issue-preflight-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Backlog lead','T',model)
  p.agent('Bolt','Builder','B',model)
  const task=p.message(tally,'Close all open GitHub issues with Bolt. Open PRs against main and merge them. Work on 3 issues at a time.')
  const child=issue(145)
  const existing=issue(96,'OPEN','main')
  const parent={
    ...existing,excerpt:'## Acceptance\n- [ ] All sub-issues closed',
    subIssues:{total:1,items:[{url:child.url,state:'OPEN'}]},
    triage:{...existing.triage,closingPRs:1},
  }
  const ordinary={...issue(99),excerpt:'Document what happens when all sub-issues are closed.',subIssues:parent.subIssues}
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([parent,ordinary,child]))
  const batch=p.one('select * from issue_batches where task=?',task)
  const gate=()=>p.rows('select detail from issue_batch_preflight where batch=? and url=?',task,parent.url)[0]?.detail
  const worker=(url:string)=>p.one('select worker from issue_batch_items where batch=? and url=?',task,url).worker
  assert.equal(gate(),'Waiting for sub-issues #145.')
  assert.equal(worker(parent.url),null)
  assert.ok(worker(ordinary.url))
  assert.ok(worker(child.url))

  const authorized:string[]=[]
  const poll=(next:IssueFixture)=>refreshIssueBatch(p,batch,signal,async()=>page([next,ordinary,child]),async(_p,_lead,_worker,pr)=>{
    authorized.push(pr.url)
    return undefined
  })
  await poll({...parent,subIssues:{total:1,items:[]}})
  assert.equal(gate(),'GitHub could not verify every required sub-issue.')
  assert.deepEqual(authorized,[])
  await poll({...parent,subIssues:{total:1,items:[{url:child.url,state:'CLOSED'}]}})
  assert.equal(gate(),undefined)
  assert.deepEqual(authorized,[existing.triage!.closingPulls![0].url])
})

test('resumed builds keep their slots and show current work despite an older hold', async t => {
  const dir = mkdtempSync(join(tmpdir(),'resumed-builder-slots-'))
  const p = new Pack(dir,randomUUID(),'Wolfpack')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const model = {provider:'ollama',model:'fixture'} as const
  const tally = p.agent('Tally','Backlog lead','T',model)
  p.agent('Bolt','Builder','B',model)
  const batch = p.tx(() => p.message(tally,'Close all open GitHub issues with Bolt. Open PRs against main and merge them. Work on 2 issues at a time.'))
  const selected = [issue(1),issue(2),issue(3)]
  const read = async () => page(selected)
  await startIssueBatch(p,p.tx(() => p.claim())!,signal,read)
  const first = p.tx(() => p.claim())!
  const second = p.tx(() => p.claim())!
  p.tx(() => {
    p.finish(first,'blocked')
    p.run('insert into issue_batch_holds values(?,?,?)',batch,selected[0].url,'Previous run timed out')
    p.retry(first.id)
  })
  const poll = () => refreshIssueBatch(p,p.one('select * from issue_batches where task=?',batch),signal,read)
  await poll()
  assert.equal(p.one('select worker from issue_batch_items where batch=? and url=?',batch,selected[2].url).worker,null)
  const resumed = p.tx(() => p.claim())!
  assert.equal(resumed.id,first.id)
  assert.ok(resumed.epoch>first.epoch)
  await poll()
  assert.equal(p.one('select worker from issue_batch_items where batch=? and url=?',batch,selected[2].url).worker,null)
  assert.equal(p.one('select state from issue_queue_rows where batch=? and url=?',batch,selected[0].url).state,'Running')
  assert.equal(p.one('select detail from issue_batch_holds where batch=? and url=?',batch,selected[0].url).detail,'Previous run timed out')
  p.tx(() => p.finish(second,'waiting_for_teammate'))
  await poll()
  assert.ok(p.one('select worker from issue_batch_items where batch=? and url=?',batch,selected[2].url).worker)
})

test('an owner resumes the exact held Builder task once after restoring its grant', async t => {
  const dir=mkdtempSync(join(tmpdir(),'owner-builder-resume-')), id=randomUUID()
  let p=new Pack(dir,id,'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Backlog lead','T',model)
  p.agent('Bolt','Builder','B',model)
  const target=issue(270)
  const batch=p.message(tally,'Close all open GitHub issues with Bolt concurrently. Open PRs against main and merge them.')
  await startIssueBatch(p,p.claim()!,signal,async()=>page([target]))
  const build=p.claim()!
  p.tx(()=>p.finish(build,'blocked'))
  p.run('insert into issue_batch_holds values(?,?,?)',batch,target.url,'The Builder grant is unavailable.')
  const draft=JSON.stringify([{path:'example.ts',before:'old',after:'new'}])
  p.run('insert into pr_job_drafts values(?,?,?,?,?,?,?)',build.id,repository,'','main','a'.repeat(40),'',draft)
  const count=p.one('select count(*) n from tasks').n
  const resume=()=>retryIssueBuild(p,batch,target.url,{previousBuild:build.id,ownerResume:true})
  p.run('insert into kit_denials values(?,?)',build.owner,'github.pull_request')
  assert.throws(resume,/Restore the original builder’s repository access/)
  p.run('delete from kit_denials where member=? and resource=?',build.owner,'github.pull_request')
  p.db.close()
  p=new Pack(dir,id,'Wolfpack')
  assert.equal(resume(),true)
  assert.equal(resume(),false)
  const again=p.claim()!
  assert.equal(again.id,build.id)
  assert.equal(again.root,build.root)
  assert.equal(again.epoch,build.epoch+1)
  assert.equal(p.one('select count(*) n from tasks').n,count)
  assert.equal(p.one('select edits from pr_job_drafts where task=?',again.id).edits,draft)
})

test('a Builder hold wakes the original task once when its rejected GitHub grant is restored', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'builder-restored-github-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Lead','T',model)
  p.agent('Bolt','Builder','B',model)
  const issueFixture=issue(269)
  const inventory=async()=>page([issueFixture])
  const batch=p.message(tally,'Close all open GitHub issues with Bolt concurrently. Open PRs against main and merge them.')
  await startIssueBatch(p,p.claim()!,signal,inventory)
  const build=p.claim()!, run=randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,build.thread,build.id,'{}')
  p.run("insert into kit_denials values(?,'github.issues')",build.owner)
  const result=await invoke(p,agentPrincipal(p,build,run),'github.issues',{number:269,expectedRepository:repository})
  assert.equal(result.outcome,'denied',result.summary)
  p.tx(()=>p.finish(build,'blocked'))
  const poll=()=>refreshIssueBatch(p,p.one('select * from issue_batches where task=?',batch),signal,inventory)
  await poll()
  assert.equal(p.one('select state from tasks where id=?',build.id).state,'blocked')
  p.run("delete from kit_denials where member=? and resource='github.issues'",build.owner)
  p.run('update kit_settings set revision=revision+1')
  await poll()
  await poll()
  assert.equal(p.one('select worker from issue_batch_items where batch=? and url=?',batch,issueFixture.url).worker,build.id)
  assert.equal(p.one('select retries from issue_batch_items where worker=?',build.id).retries,1)
  const resumed=p.claim()!
  assert.equal(resumed.id,build.id)
  assert.equal(resumed.root,build.root)
  assert.equal(resumed.epoch,build.epoch+1)
})

test('the backlog lead can retry the exact held build with recovery guidance', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-builder-retry-'))
  const id = randomUUID()
  let p = new Pack(dir, id, 'Wolfpack')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const model = { provider: 'ollama', model: 'fixture' } as const
  const tally = p.agent('Tally', 'Backlog lead', 'T', model)
  p.agent('Bolt', 'Builder', 'B', model)
  const dibs = p.agent('Dibs', 'Issue intake', 'D', model)
  const batch = p.tx(() => p.message(tally,'Close all open GitHub issues with Bolt concurrently. Open PRs against main and merge them.'))
  const target = issue(1)
  const read = async () => page([target])
  await startIssueBatch(p,p.tx(() => p.claim())!,signal,read)
  const old = p.tx(() => p.claim())!
  p.tx(() => p.finish(old,'completed'))
  const poll = () => refreshIssueBatch(p,p.one('select * from issue_batches where task=?',batch),signal,read)
  await poll()
  const session = (thread:string) => {
    const task = p.tx(() => p.message(thread,'Recover the held build'))
    const claimed = p.tx(() => p.claim())!
    assert.equal(claimed.id,task)
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,thread,task,'{}','{}')
    return { claimed, principal:agentPrincipal(p,claimed,run) }
  }
  const other = session(dibs)
  const input = { issue:target.url, batch, build:old.id, guidance:'The native baseline passed on main. Publish a draft for exact-head verification.' }
  assert.equal((await invoke(p,other.principal,'builders.retry',input)).outcome,'denied')
  p.tx(() => p.finish(other.claimed,'completed'))
  const lead = session(tally)
  const call = (args: typeof input & {resumeDraft?:boolean}= input) => invoke(p,lead.principal,'builders.retry',args)
  assert.equal((await call({...input,build:randomUUID()})).outcome,'stale')
  p.run('insert into pr_job_drafts values(?,?,?,?,?,?,?)',old.id,repository,'','main','a'.repeat(40),'',
    JSON.stringify([{path:'example.ts',before:'old',after:'new'}]))
  assert.equal((await call()).outcome,'conflict')
  assert.equal(p.one('select worker from issue_batch_items where batch=? and url=?',batch,target.url).worker,old.id)
  assert.equal(listBuilders(p,{state:'unfinished',issue:target.url,offset:0,limit:1}).rows[0].hasSavedDraft,true)
  const unknown = randomUUID()
  p.run("insert into operations(id,task,kind,args,state) values(?,?,?,'{}','unknown')",unknown,old.id,'fixture')
  assert.match((await call({...input,resumeDraft:true})).summary,/reconcile/)
  p.run('delete from operations where id=?',unknown)
  p.run('update roots set ms=? where id=?',16*limits.computeMs,old.root)
  p.event(old.thread,old.id,'system','error',{text:'Root job budget exhausted',budgetLimit:true})
  const resumed = await call({...input,resumeDraft:true})
  assert.equal(resumed.outcome,'ok',resumed.summary)
  assert.deepEqual(resumed.data,{issue:target.url,batch,previousBuild:old.id,resumedBuild:old.id})
  const allowance = p.one('select ms,budget_windows from roots where id=?',old.root)
  assert.equal(allowance.budget_windows,2)
  assert.equal(allowance.ms,limits.computeMs)
  assert.equal((await call({...input,resumeDraft:true})).outcome,'stale')
  const existing = p.tx(() => p.claim())!
  assert.equal(existing.id,old.id)
  assert.ok(existing.epoch>old.epoch)
  const resumedRun = randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',resumedRun,existing.thread,existing.id,'{}','{}')
  const resumedBrief = await invoke(p,agentPrincipal(p,existing,resumedRun),'assignment.brief',{})
  assert.match((resumedBrief.data as {text:string}).text,/Saved base: main at a{40}/)
  assert.ok((resumedBrief.data as {text:string}).text.includes(input.guidance))
  assert.equal(p.one('select task from pr_job_drafts where task=?',old.id).task,old.id)
  p.tx(() => p.finish(existing,'completed'))
  p.run('insert or replace into issue_batch_holds values(?,?,?)',batch,target.url,'Build finished without a closing PR')
  p.run('delete from pr_job_drafts where task=?',old.id)
  const pending = await call()
  assert.equal(pending.outcome,'ok',pending.summary)
  assert.deepEqual(pending.data,{issue:target.url,batch,previousBuild:old.id})
  assert.equal((await call()).outcome,'stale')
  p.tx(() => p.finish(lead.claimed,'completed'))
  p.db.close()
  p = new Pack(dir,id,'Wolfpack')
  await poll()
  const worker = p.tx(() => p.claim())!
  assert.notEqual(worker.id,old.id)
  assert.equal(worker.issueBuild,true)
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,worker.thread,worker.id,'{}','{}')
  const brief = await invoke(p,agentPrincipal(p,worker,run),'assignment.brief',{})
  assert.equal(brief.outcome,'ok',brief.summary)
  assert.equal((brief.data as {text:string;build:{url:string}}).build.url,target.url)
  assert.ok((brief.data as {text:string}).text.includes(input.guidance))
  assert.equal(p.rows('select 1 from issue_build_retry_notes where batch=?',batch).length,0)
  assert.equal(p.rows('select 1 from issue_build_attempts where batch=? and task=?',batch,old.id).length,1)
})

test('a parallel build held by the old Codex member lock resumes once in its own lane', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-build-recovery-'))
  const p = new Pack(dir, randomUUID(), 'Wolfpack')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const binding = { provider: 'codex-account', model: 'fixture' } as const
  const tally = p.agent('Tally', 'Triage', 'T', binding)
  p.agent('Bolt', 'Builder', 'B', binding)
  const lead = p.tx(() => p.message(tally, 'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const read = async () => page([issue(1)])
  await startIssueBatch(p, p.tx(() => p.claim())!, signal, read)
  const worker = p.tx(() => p.claim())!
  const blocked = (task: typeof worker) => p.tx(() => {
    p.event(task.thread, task.id, 'system', 'error', { text: accountTurnBusy })
    p.finish(task, 'blocked')
  })
  blocked(worker)
  p.run('update issue_batch_items set retries=1 where worker=?', worker.id)
  enableParallelIssueBuilds(p, lead, 2)
  const poll = () => refreshIssueBatch(p, p.one('select * from issue_batches where task=?', lead), signal, read)
  await poll()
  await poll()
  const resumed = p.tx(() => p.claim())!
  assert.equal(resumed.id, worker.id)
  assert.equal(resumed.issueBuild, true)
  assert(resumed.epoch > worker.epoch)
  blocked(resumed)
  await poll()
  await poll()
  assert.equal(p.claim(), undefined)
  assert.equal(p.one("select count(*) n from events where task=? and json_extract(body,'$.isolatedCodexResume')=1", worker.id).n, 1)
  assert.equal(p.one('select state from tasks where id=?', worker.id).state, 'blocked')
})

test('an upgraded backlog can run thirty jobs under Bolt and replace a waiting job', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'build-limit-upgrade-')), id=randomUUID()
  let p=new Pack(dir,id,'Thirty builds')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const owner=p.one('select owner from threads where id=?',bolt).owner
  const batch=p.tx(()=>p.message(tally,'Close all open issues with Bolt. Merge into main and work on 10 issues at a time.'))
  const inventory=async()=>page(Array.from({length:34},(_,index)=>issue(index+1)))
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,inventory)
  const jobs=()=>p.rows('select worker from issue_batch_items where batch=? and worker is not null order by rowid',batch).map(i=>i.worker)
  const before=jobs()
  assert.equal(before.length,10)
  p.tx(()=>p.db.exec(`
    alter table issue_batch_parallel rename to fixture_parallel;
    create table issue_batch_parallel (
      batch text primary key references serial_issue_batches(batch),
      slots integer not null check(slots between 2 and 10)
    );
    insert into issue_batch_parallel select batch,slots from fixture_parallel;
    drop table fixture_parallel;`))
  p.db.close()
  p=new Pack(dir,id,'Thirty builds')
  assert.equal(p.one('select slots from issue_batch_parallel where batch=?',batch).slots,10)
  assert.deepEqual(jobs(),before)
  assert.deepEqual(enableParallelIssueBuilds(p,batch,30),{slots:30})
  const poll=()=>refreshIssueBatch(p,p.one('select * from issue_batches where task=?',batch),signal,inventory)
  await poll()
  const active=Array.from({length:30},()=>p.tx(()=>p.claim())!)
  assert.ok(active.every(task=>task.owner===owner && task.issueBuild))
  assert.equal(new Set(active.map(task=>task.root)).size,30)
  assert.deepEqual(jobs().slice(0,before.length),before)
  assert.equal(p.claim(),undefined)
  assert.deepEqual(p.rows('select name from active_agents order by name').map(row=>row.name),['Bolt','Tally'])
  p.tx(()=>p.finish(active[0],'waiting_for_teammate'))
  await poll()
  const replacement=p.tx(()=>p.claim())!
  assert.ok(!active.some(task=>task.id===replacement.id))
  assert.equal(p.one("select count(*) count from tasks where state='running'").count,30)
})

test('Builders scopes questions and live stdout to the selected build', async t=>{
  const root=mkdtempSync(join(tmpdir(),'builder-output-'))
  const p=new Pack(root,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const lead=p.agent('Tally','Backlog','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const other=p.agent('Dibs','Intake','D',model)
  p.tx(()=>p.message(lead,'Close all open GitHub issues concurrently with Bolt. Open PRs against main and merge them.'))
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([issue(1),issue(2)]))
  const first=p.tx(()=>p.claim())!
  const second=p.tx(()=>p.claim())!
  const run=randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,first.thread,first.id,'{}','{}')
  const principal=agentPrincipal(p,first,run)
  assert.equal(principal.issueBuild?.task,first.id)
  assert.equal(principal.issueBuild?.url,issue(1).url)
  const workspaceEdit=await invoke(p,principal,'workspace.edit',{patch:'Forbidden fixture'})
  assert.equal(workspaceEdit.outcome,'denied')
  const closeIssue=await invoke(p,principal,'github.issue_update',{action:'close',target:issue(1).url})
  assert.equal(closeIssue.outcome,'denied')
  const firstBrief=await invoke(p,principal,'assignment.brief',{})
  assert.equal(firstBrief.outcome,'ok')
  assert.deepEqual(firstBrief.data,{text:first.input,next:null,build:{
    task:first.id,url:issue(1).url,repository,base:'main',assignee:'Bolt',epoch:first.epoch,
  }})
  const secondRun=randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',secondRun,second.thread,second.id,'{}','{}')
  const secondBrief=await invoke(p,agentPrincipal(p,second,secondRun),'assignment.brief',{})
  assert.equal(secondBrief.outcome,'ok')
  assert.equal((secondBrief.data as {text:string}).text,second.input)
  assert.notEqual(first.input,second.input)
  const stdout=new PassThrough(),stderr=new PassThrough()
  watchBuildOutput({stdout,stderr},buildOutput(p,run))
  stdout.write(Buffer.from('test started\naccess_token=sam'))
  assert.deepEqual(issueBuildersView(p,bolt,first.id).detail?.output.map(row=>row.line),['test started'])
  stdout.end(Buffer.from('ple_fixture\n-----BEGIN PRIVATE KEY-----\nkeypayload\n-----END PRIVATE KEY-----\nfinished'))
  stderr.end(Buffer.from('warning\n'))
  await Promise.all([new Promise<void>(resolve=>stdout.once('end',resolve)),new Promise<void>(resolve=>stderr.once('end',resolve))])
  const lines=issueBuildersView(p,bolt,first.id).detail!.output.map(row=>row.line)
  assert.ok(lines.includes('access_token=[redacted]'))
  assert.ok(lines.includes('finished'))
  assert.ok(lines.includes('warning'))
  assert.ok(!lines.join(' ').includes('keypayload'))
  assert.deepEqual(issueBuildersView(p,bolt,second.id).detail?.output,[])
  assert.throws(()=>issueBuildersView(p,other,first.id),/build lead/)
  const request=randomUUID()
  const question=issueBuilderMessage(p,bolt,first.id,'What ran?',request)
  assert.equal(issueBuilderMessage(p,bolt,first.id,'What ran?',request),question)
  assert.equal(issueBuilderChatContext(p,question)?.build,first.id)
  assert.equal(issueBuildersView(p,bolt,first.id).detail?.transcript.at(-1)?.text,'What ran?')
  assert.equal(p.one('select owner from tasks where id=?',question).owner,first.owner)
  assert.equal(p.claim(),undefined)
  p.tx(()=>p.finish(first,'completed'))
  const replyTask=p.tx(()=>p.claim())!
  assert.equal(replyTask.id,question)
  const engine=new Engine(new Set([p]),async (operation,args)=>{
    assert.equal(operation,'provider')
    const body=JSON.parse(args.body)
    assert.match(JSON.stringify(body.messages),/test started/)
    assert.equal(body.tools?.length ?? 0,0)
    const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({
      id:'fixture',object:'chat.completion.chunk',created:1,model:model.model,choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk({role:'assistant',content:'I ran the selected test.'},null)+chunk({},'stop')+'data: [DONE]\n\n'}
  })
  await engine.run(p,replyTask,new AbortController())
  assert.equal(issueBuildersView(p,bolt,first.id).detail?.transcript.at(-1)?.text,'I ran the selected test.')
})

test('a build asks its backlog lead once with its assigned issue and read-only scope', async t=>{
  const root = mkdtempSync(join(tmpdir(), 'backlog-question-'))
  const p = new Pack(root, randomUUID(), 'Wolfpack')
  const w = createWorkshop(root, new Set([p]), developmentCheckout)
  installSkillTables(w)
  installReviews(w)
  t.after(() => { p.db.close(); w.db.close(); rmSync(root, { recursive: true, force: true }) })
  const model = { provider: 'ollama', model: 'fixture' } as const
  const tally = p.agent('Tally', 'Backlog lead', 'T', model)
  p.agent('Bolt', 'Builder', 'B', model)
  const other = p.agent('Scout', 'Research', 'S', model)
  const lead = p.one('select owner from threads where id=?', tally).owner
  const outside = p.one('select owner from threads where id=?', other).owner
  p.tx(() => p.message(tally, 'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const assigned = issue(139)
  await startIssueBatch(p, p.tx(() => p.claim())!, signal, async () => page([assigned]))
  const worker = p.tx(() => p.claim())!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)', run, worker.thread, worker.id, '{}', '{}')
  const principal = agentPrincipal(p, worker, run, [{ id: lead, name: 'Tally' }, { id: outside, name: 'Scout' }])
  setAutonomy(w, p, true)
  const question = { member: 'Tally', focus: 'constraint', issueTarget: assigned.url }
  const badFields = await invoke(p, principal, 'team.consult', { ...question, focus: 'approval' })
  assert.match(badFields.summary, /input \(focus accepts .*constraint.*retry with the backlog lead/)
  const foreignIssue = await invoke(p, principal, 'team.consult', { ...question, issueTarget: issue(140).url })
  assert.equal(foreignIssue.outcome, 'denied')
  assert.match(foreignIssue.summary, /issueTarget must match the assigned issue/)
  const wrongLead = await invoke(p, principal, 'team.consult', { ...question, member: 'Scout' })
  assert.equal(wrongLead.outcome, 'denied')
  assert.match(wrongLead.summary, /Use member=Tally/)
  const background = await invoke(p, principal, 'team.consult', { ...question, mode: 'assign' })
  assert.equal(background.outcome, 'denied')
  assert.match(background.summary, /ask its lead one question and wait/)
  const extra = await invoke(p, principal, 'team.consult', { ...question, replyId: randomUUID() })
  assert.match(extra.summary, /backlog already supplies the context/)
  assert.deepEqual(p.rows(`select a.outcome,r.reason from kit_activity a left join dexter_handoff_reasons r on r.invocation=a.id
    where a.tool='team.consult' and a.outcome='denied' order by a.at`).map(r => r.reason ?? 'unclassified'),
    ['request-context', 'request-context', 'request-context', 'request-context'])
  assert.equal(p.rows('select 1 from consultations where continuation=?', worker.id).length, 0)

  const result = await invoke(p, principal, 'team.consult', { ...question, success: 'Include acceptance evidence.' })
  assert.equal(result.outcome, 'ok', result.summary)
  const child = p.one(`select t.owner,t.input,s.read_only from tasks t
    join consultation_steps s on s.child=t.id where t.parent=?`, worker.id)
  assert.equal(child.owner, lead)
  assert.equal(child.read_only, 1)
  assert.match(child.input, /issues\/139 for the main base/)
  assert.equal(p.one('select state from tasks where id=?', worker.id).state, 'waiting_for_teammate')
  assert.equal(p.rows('select 1 from cards where task=?', worker.id).length, 0)
  assert.notEqual((await invoke(p, principal, 'team.consult', question)).outcome, 'ok')
  assert.equal(p.rows('select 1 from consultations where continuation=?', worker.id).length, 1)
})

test('one backlog lead can answer separate builds without blocking their personal queue', async t=>{
  const root=mkdtempSync(join(tmpdir(),'parallel-build-consultations-'))
  const p=new Pack(root,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Backlog','T',model)
  p.agent('Bolt','Builder','B',model)
  const lead=p.one('select owner from threads where id=?',tally).owner
  p.tx(()=>p.message(tally,'Close all open GitHub issues concurrently with Bolt. Open PRs against main and merge them.'))
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([issue(1),issue(2)]))
  const builds=[p.tx(()=>p.claim())!,p.tx(()=>p.claim())!]
  const questions=['Does this build need the blue native fixture?', 'Does this build need the green package fixture?']
  const children=[]
  for (const [index,worker] of builds.entries()) {
    const run=randomUUID()
    p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,worker.thread,worker.id,'{}','{}')
    const principal=agentPrincipal(p,worker,run,[{id:lead,name:'Tally'}])
    const result=await invoke(p,principal,'team.ask_owner',{question:questions[index]})
    assert.equal(result.outcome,'ok',result.summary)
    const child=(result.data as {child:string}).child
    children.push(child)
    const delivery=JSON.parse(p.one(`select body from outbox where json_extract(body,'$.task')=?
      and json_extract(body,'$.kind')='question'`,child).body)
    p.receive(delivery.to,p.one('select peer from agents where id=?',delivery.from).peer,delivery)
  }
  const upload=p.message(tally,'Independent owner request')
  const first=p.tx(()=>p.claim())!, second=p.tx(()=>p.claim())!, personal=p.tx(()=>p.claim())!
  assert.deepEqual([first.id,second.id],children)
  assert.equal(first.thread,second.thread)
  assert.equal(first.buildConsultation,true)
  assert.equal(second.buildConsultation,true)
  assert.equal(personal.id,upload)
  assert.equal(personal.buildConsultation,undefined)
  assert.equal(p.claim(),undefined)
  p.tx(()=>p.finish(personal,'completed'))

  const url='https://github.com/'+repository+'/pull/17'
  const owner=ownerPrincipal(p,lead)
  await manageWatches(p,owner,{action:'start',target:url,care:true},async()=>({configuredRepository:repository,
    issues:[{number:17,url,title:'Earlier work',kind:'pull_request',state:'OPEN',labels:[],
      tracking:{head:'a'.repeat(40),providerId:'fixture-pr-17',baseBranch:'main',draft:true,
        assignees:[],linked:[],failed:[],reviews:0,comments:0}}],
  }),owner.guard)
  const watch=p.one('select id from github_watches where url=?',url).id
  p.tx(()=>enableWatchMerge(p,watch,'main',true))
  const poll=dispatchWatch(p,Date.now(),watch)
  const check=p.tx(()=>p.claim())!
  assert.ok(poll)
  assert.equal(check.id,poll)
  assert.equal(check.observationOnly,undefined,'isolated read-only consultations must not hold GitHub writes')
  assert.equal(p.rows("select id from tasks where id in (?,?) and state='running'",...children).length,2)
  p.tx(()=>p.finish(check,'completed'))

  const answered=new Set<string>()
  const engine=new Engine(new Set([p]),async (operation,args)=>{
    assert.equal(operation,'provider')
    const prompt=String(args.body)
    const matching=questions.filter(question=>prompt.includes(question))
    assert.equal(matching.length,1)
    answered.add(matching[0])
    const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({
      id:'fixture',object:'chat.completion.chunk',created:1,model:model.model,choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk({role:'assistant',content:'Use the fixture named in the assignment.'},null)+chunk({},'stop')+'data: [DONE]\n\n'}
  })
  await Promise.all([first,second].map(task=>engine.run(p,task,new AbortController())))
  assert.deepEqual(answered,new Set(questions))
  const saved=p.rows(`select task,file,json_extract(manifest,'$.buildConsultation') isolated from segments where task in (?,?)`,...children)
  assert.equal(saved.length,2)
  for (const segment of saved) {
    assert.equal(segment.isolated,1)
    assert.ok(segment.file.includes(segment.task))
  }
  assert.equal(p.one('select file from threads where id=?',first.thread).file,null)
})

test('a builder question reaches its backlog lead and resumes the same build after the answer', async t=>{
  const root=mkdtempSync(join(tmpdir(),'builder-triage-'))
  const p=new Pack(root,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Backlog','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const ownerText='Close all open GitHub issues concurrently with Bolt. Open PRs against main and merge them.'
  p.tx(()=>p.message(tally,ownerText))
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([issue(269)]))

  const lead=p.one('select owner from threads where id=?',tally).owner
  const principal = (worker: NonNullable<ReturnType<Pack['claim']>>) => {
    const run=randomUUID()
    p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,worker.thread,worker.id,'{}','{}')
    return agentPrincipal(p,worker,run,[{id:lead,name:'Tally'}])
  }
  const worker=p.tx(()=>p.claim())!
  const args={question:'Which local runner has the required desktop fixture?'}
  const result=await invoke(p,principal(worker),'team.ask_owner',args)
  assert.equal(result.outcome,'ok',result.summary)
  const { child }=result.data as {child:string}
  const review=p.one(`select t.owner,t.input,s.read_only from tasks t
    join consultation_steps s on s.child=t.id where t.id=?`,child)
  assert.equal(review.owner,lead)
  assert.equal(review.read_only,1)
  const binding=consultedIssueBuild(p,child,lead)
  assert.equal(binding?.task,worker.id)
  assert.equal(binding?.state,'waiting_for_teammate')
  assert.equal(binding?.assignee,'Bolt')
  assert.equal(consultedIssueBuild(p,child,worker.owner),undefined)
  assert.match(review.input,/issues\/269 on main/)
  assert(review.input.includes(args.question))
  assert.equal(p.one('select state from tasks where id=?',worker.id).state,'waiting_for_teammate')
  assert.equal(p.rows('select 1 from issue_batch_holds').length,0)
  assert.equal(p.rows('select 1 from cards').length,0)
  assert.equal(p.rows("select 1 from events where author='owner'").length,1)
  assert.equal(listBuilders(p,{state:'unfinished',issue:issue(269).url,offset:0,limit:1}).rows[0].status,'Sending to Tally')
  const waitingBuild = () => issueBuildersView(p,bolt,worker.id).detail!
  assert.equal(waitingBuild().waitingStatus,'Sending to Tally')
  p.run("insert into issue_batch_holds select batch,url,'Previous hold' from issue_batch_items where worker=?",worker.id)
  assert.equal(issueBuildersView(p,bolt).builds.find(build=>build.id===worker.id)?.blocker,null)

  const question=JSON.parse(p.one(`select body from outbox where json_extract(body,'$.task')=?
    and json_extract(body,'$.kind')='question'`,child).body)
  const deliver=(body:typeof question)=>p.receive(body.to,p.one('select peer from agents where id=?',body.from).peer,body)
  deliver(question)
  assert.equal(waitingBuild().waitingStatus,'Queued for Tally')
  const reviewer=p.tx(()=>p.claim())!
  assert.equal(reviewer.id,child)
  assert.equal(waitingBuild().waitingStatus,'Waiting for Tally')
  const answer={...question,id:randomUUID(),parent:question.id,kind:'answer',from:question.to,to:question.from,text:'Use the disposable Pack runner.'}
  p.tx(()=>{p.queue(answer);p.finish(reviewer,'completed')})
  deliver(answer)
  deliver(answer)
  const resumed=p.tx(()=>p.claim())!
  assert.equal(resumed.id,worker.id)
  assert.equal(waitingBuild().waitingStatus,null)
  assert.equal(consultedIssueBuild(p,child,lead),undefined)
  const resumedBrief=await invoke(p,principal(resumed),'assignment.brief',{})
  assert.deepEqual(resumedBrief.data,{text:worker.input,next:null,build:{
    task:worker.id,url:issue(269).url,repository,base:'main',assignee:'Bolt',epoch:worker.epoch+1,
  }})
  const duplicate=await invoke(p,principal(resumed),'team.ask_owner',args)
  assert.deepEqual(duplicate.data,{build:worker.id})
  assert.equal(p.rows('select 1 from consultations where continuation=?',worker.id).length,1)
  assert.equal(p.rows('select 1 from cards').length,0)
})

test('isolated builders leave blockers for triage and recover existing owner cards', async t=>{
  const root=mkdtempSync(join(tmpdir(),'builder-question-'))
  const packId=randomUUID()
  let p=new Pack(root,packId,'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Backlog','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const batch=p.tx(()=>p.message(tally,'Close all open GitHub issues concurrently with Bolt. Open PRs against main and merge them.'))
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,async()=>page([issue(62),issue(77)]))
  const live=p.tx(()=>p.claim())!
  const old=p.tx(()=>p.claim())!
  const run=randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,live.thread,live.id,'{}','{}')
  const result=await invoke(p,agentPrincipal(p,live,run),'team.ask_owner',{
    question:'Can the reviewer verify an isolated runner check?',
  })
  assert.equal(result.outcome,'ok',result.summary)
  assert.deepEqual(result.data,{build:live.id})
  assert.equal(p.one('select state from tasks where id=?',live.id).state,'blocked')
  const sessionThread=p.agent('Bolt · build session 2','Legacy build session','B',model)
  const session=p.one('select owner from threads where id=?',sessionThread).owner
  const builder=p.one('select owner from threads where id=?',bolt).owner
  p.run('insert into issue_build_members(builder,slot,member) values(?,?,?)',builder,2,session)
  p.run('update tasks set owner=?,thread=? where id=?',session,sessionThread,old.id)
  const prior=p.tx(()=>{
    const legacy=p.one('select * from tasks where id=?',old.id)
    const card=p.askOwner(legacy,'Can Tally resolve the blocked builder handoff?')
    p.finish(legacy,'waiting_for_input')
    return card
  })
  assert.equal(p.rows("select 1 from events where task=? and thread=? and kind='card'",old.id,bolt).length,0)
  p.db.close()
  p=new Pack(root,packId)
  assert.equal(p.rows("select 1 from events where task=? and thread=? and kind='card'",old.id,bolt).length,0, 'Legacy lead-owned work must not be mirrored on Pack startup')
  retireLegacyIssueBuilders(p)
  recoverIssueBuildWorkflow(p)
  recoverBuilderQuestions(p)
  recoverBuilderQuestions(p)
  assert.equal(p.one('select state from cards where id=?',prior).state,'cancelled')
  assert.equal(p.rows("select 1 from cards where task in (?,?) and state='pending'",live.id,old.id).length,0)
  assert.equal(p.rows("select 1 from events where task in (?,?) and kind='outcome'",live.id,old.id).length,2)
  const builds=issueBuildersView(p,bolt).builds
  assert.equal(builds.length,2)
  assert(builds.every(build=>build.state==='blocked' && build.blocker?.includes('Tally')))
  const selected=issueBuildersView(p,bolt,live.id).detail!
  assert.equal(selected.batch,batch)
  assert.equal(selected.backlogLead,'Tally')
  const recovery=p.tx(()=>askLeadToRecoverIssue(p,batch,selected.url))
  assert.equal(recovery.thread,tally)
  assert.deepEqual(p.tx(()=>askLeadToRecoverIssue(p,batch,selected.url)),recovery)
  assert.equal(issueBuildersView(p,bolt,live.id).detail?.recoveryState,'queued')
  const leadTask=p.one('select * from tasks where id=?',recovery.task)
  const real=p.askOwner(leadTask,'Approve moving this issue to the next release?',['Approve','Hold'])
  p.run("update tasks set state='waiting_for_input' where id=?",leadTask.id)
  recoverBuilderQuestions(p)
  assert.equal(p.one('select state from cards where id=?',real).state,'pending', 'An actual backlog-lead decision remains answerable')
  assert.equal(JSON.parse(p.one('select scope from cards where id=?',real).scope).originThread,tally)
  const card=p.one('select * from cards where id=?',real)
  p.answerAssignmentQuestion({...card,thread:tally},'Hold')
  assert.equal(p.one('select state from tasks where id=?',leadTask.id).state,'queued')
  assert.throws(()=>p.answerAssignmentQuestion({...card,thread:tally},'Approve'),/already closed/)
})

test('a rejected builder handoff is recovered once with the assigned lead and verified context', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'issue-handoff-recovery-'))
  const p=new Pack(dir,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  p.agent('Bolt','Builder','B',model)
  const url=issue(1).url
  const lead=p.tx(()=>p.message(tally,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const read=async()=>page([issue(1)])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,read)
  const failHandoff=()=>{
    const worker=p.tx(()=>p.claim())!
    p.tx(()=>p.finish(worker,'completed'))
    const id=randomUUID()
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
      values(?,'agent',?,'fixture',?,?,?,'team.consult','local','{}',?,'denied')`,
      id,worker.owner,worker.thread,randomUUID(),worker.root,Date.now())
    p.run('insert into toolkit_failures values(?,?,?)',id,'denied','Choose one teammate and request a dependency from the shared assignment.')
    return worker.id
  }
  const initial=failHandoff()
  const refresh=()=>refreshIssueBatch(p,p.one('select * from issue_batches where task=?',lead),signal,read)
  await refresh()
  const next=p.one('select worker from issue_batch_items where batch=? and url=?',lead,url).worker
  assert.notEqual(next,initial)
  assert.match(p.one('select input from tasks where id=?',next).input,/assigned issue URL as topic.*Leave success out.*correct the named field and retry/)
  assert.equal(failHandoff(),next)
  await refresh()
  assert.equal(p.one('select worker from issue_batch_items where batch=? and url=?',lead,url).worker,next)
  assert.equal(p.one('select count(*) n from issue_batch_recovered_defects').n,1)
})

test('an interrupted build resumes once and a missing builder grant routes to an eligible teammate', async t=>{
  const root=mkdtempSync(join(tmpdir(),'issue-autonomy-'))
  const p=new Pack(root,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const lead=p.agent('Tally','Triage','T',model)
  const bolt=p.agent('Bolt','Builder','B',model)
  const backup=p.agent('Rivet','Desktop engineer','R',model)
  const owner=p.one('select owner from threads where id=?',bolt).owner
  const job=p.tx(()=>p.message(lead,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const inventory=async()=>page([issue(1),issue(2)])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,inventory)
  const task=p.tx(()=>p.claim())!
  p.tx(()=>p.finish(task,'interrupted'))
  const batch=()=>p.one('select * from issue_batches where task=?',job)
  await refreshIssueBatch(p,batch(),signal,inventory)
  assert.equal(p.tx(()=>p.claim())?.id,task.id)
  assert.equal(p.one('select retries from issue_batch_items where worker=?',task.id).retries,1)
  p.run("update tasks set state='completed' where id=?",task.id)
  p.run('update issue_batch_items set closed_at=? where worker=?',Date.now(),task.id)
  p.run("insert into kit_denials values(?,'github.pull_request')",owner)
  await refreshIssueBatch(p,batch(),signal,inventory)
  assert.equal(p.tx(()=>p.claim())?.thread,backup)
})

test('a verified path on the current base resumes the original blocked build once',async t=>{
  const root=mkdtempSync(join(tmpdir(),'issue-prerequisite-'))
  const p=new Pack(root,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const lead=p.agent('Tally','Triage','T',model)
  p.agent('Bolt','Builder','B',model)
  const job=p.tx(()=>p.message(lead,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const selected=issue(1)
  const inventory=async()=>page([selected])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,inventory)
  const worker=p.tx(()=>p.claim())!
  const batch=p.one('select * from issue_batches where task=?',job)
  const oldHead='a'.repeat(40), nextHead='b'.repeat(40), tree='c'.repeat(40), blob='d'.repeat(40)
  const hold='File server/main.ts is absent on main at '+oldHead.slice(0,12)+'. Verify its prerequisite or correct the path.'
  const block=()=>{
    p.tx(()=>p.finish(p.claim() ?? worker,'blocked'))
    p.run('insert or replace into issue_batch_holds values(?,?,?)',job,selected.url,hold)
  }
  p.run('update issue_batch_items set retries=1 where worker=?',worker.id)
  block()
  p.event(worker.thread,worker.id,'system','error',{text:hold})
  let head=oldHead
  let pathPresent=false
  const calls:string[]=[]
  const api=async()=>async(endpoint:string)=>{
    calls.push(endpoint)
    if (endpoint==='branches/main') return {commit:{sha:head}}
    if (endpoint==='git/trees/'+nextHead) return {tree:pathPresent?[{path:'server',type:'tree',mode:'040000',sha:tree}]:[]}
    if (endpoint==='git/trees/'+tree) return {tree:[{path:'main.ts',type:'blob',mode:'100644',sha:blob}]}
    if (endpoint==='git/blobs/'+blob) return {encoding:'base64',content:Buffer.from('export {}').toString('base64')}
    throw new Error('Unexpected GitHub request '+endpoint)
  }
  const poll=()=>refreshIssueBatch(p,batch,signal,inventory,undefined,api)
  const workerState=()=>p.one('select state from tasks where id=?',worker.id).state
  await poll()
  assert.deepEqual(calls,['branches/main'])
  assert.equal(workerState(),'blocked')
  head=nextHead
  await poll()
  assert.equal(workerState(),'blocked')
  assert.equal(p.one('select present from issue_build_prerequisite_checks where task=?',worker.id).present,0)
  head='e'.repeat(40)
  pathPresent=true
  const restoredApi=async()=>async(endpoint:string)=>endpoint==='git/trees/'+head
    ? {tree:[{path:'server',type:'tree',mode:'040000',sha:tree}]}
    : (await api())(endpoint)
  await refreshIssueBatch(p,batch,signal,inventory,undefined,restoredApi)
  assert.equal(workerState(),'queued')
  assert.equal(p.one('select worker from issue_batch_items where batch=?',job).worker,worker.id)
  assert.equal(p.rows('select * from issue_batch_holds where batch=?',job).length,0)
  assert.equal(p.one('select resumed from issue_build_prerequisite_checks where task=?',worker.id).resumed,1)
  const resumed=p.tx(()=>p.claim())!
  assert.equal(resumed.id,worker.id)
  p.tx(()=>p.finish(resumed,'completed'))
  p.run('insert into issue_batch_holds values(?,?,?)',job,selected.url,hold)
  await poll()
  assert.equal(workerState(),'completed')
  assert.equal(p.one('select detail from issue_batch_holds where batch=? and url=?',job,selected.url).detail,
    'Bolt finished without a verified closing PR.')
})

test('restart reconciliation adopts only the exact saved PR branch and commit',async t=>{
  const root=mkdtempSync(join(tmpdir(),'issue-checkpoint-'))
  const p=new Pack(root,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const thread=p.agent('Bolt','Builder','B',{provider:'ollama',model:'fixture'})
  const task=p.tx(()=>p.message(thread,'Build the fix.'))
  const branch='wolfpack/'+'a'.repeat(20), head='b'.repeat(40)
  const url='https://github.com/'+repository+'/pull/51'
  p.run('insert into issue_build_checkpoints values(?,?,?,?,?,?,?,?)',task,repository,'main','c'.repeat(40),branch,'pushed',head,Date.now())
  const api=async()=>async()=>[{html_url:url,state:'open',head:{sha:head,ref:branch,repo:{full_name:repository}},
    base:{ref:'main',repo:{full_name:repository}}}]
  assert.equal(await reconcileIssueBranch(p,task,repository,'main',undefined,signal,api),'hold')
  assert.equal(await reconcileIssueBranch(p,task,repository,'main',url,signal,api),'published')
  assert.equal(p.one('select head from consultation_pr_targets where task=? and url=? and opened=1',task,url).head,head)
})

test('a duplicate handoff resumes the original build once from a delivered reply',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'issue-handoff-recovery-'))
  const p=new Pack(dir,randomUUID(),'Handoff recovery')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const tally=p.agent('Tally','Triage','T',model)
  p.agent('Bolt','Builder','B',model)
  const lead=p.tx(()=>p.message(tally,'Close all open issues one at a time with Bolt. Open PRs against main and merge them.'))
  const selected=issue(1)
  const inventory=async()=>page([selected])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,inventory)
  const worker=p.tx(()=>p.claim())!
  const member=p.one('select owner from threads where id=?',tally).owner
  const child=p.task(worker.root,member,tally,'Check the requirement','completed',worker.id)
  const request=p.event(tally,child,worker.owner,'text',{text:'Which requirement applies?'})
  p.run('insert into consultations(child,request,continuation) values(?,?,?)',child,request,worker.id)
  const hold='That handoff was already sent. Use its result, or quote the next step and attach the relevant reply.'
  p.tx(()=>p.finish(worker,'completed'))
  p.run('insert into issue_batch_holds values(?,?,?)',lead,selected.url,hold)
  const poll=()=>refreshIssueBatch(p,p.one('select * from issue_batches where task=?',lead),signal,inventory)
  const state=()=>p.one('select state from tasks where id=?',worker.id).state
  await poll()
  assert.equal(state(),'completed')
  const answer=p.event(tally,child,member,'text',{text:'Use the current documented requirement.'})
  p.run('update consultations set answer=? where child=?',answer,child)
  await poll()
  assert.equal(state(),'queued')
  assert.equal(p.one('select answer from issue_build_handoff_resumes where task=?',worker.id).answer,answer)
  const resumed=p.tx(()=>p.claim())!
  assert.equal(resumed.id,worker.id)
  p.tx(()=>p.finish(resumed,'completed'))
  p.run('insert into issue_batch_holds values(?,?,?)',lead,selected.url,hold)
  await poll()
  assert.equal(state(),'completed')
  assert.equal(p.one('select count(*) count from consultations where continuation=?',worker.id).count,1)
})

test('a retryable hold returns to the queue after a cooldown with the previous outcome, up to the retry limit',async t=>{
  const root=mkdtempSync(join(tmpdir(),'issue-held-retry-'))
  const p=new Pack(root,randomUUID(),'Wolfpack')
  t.after(()=>{p.db.close();rmSync(root,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const lead=p.agent('Tally','Triage','T',model)
  p.agent('Bolt','Builder','B',model)
  const job=p.tx(()=>p.message(lead,'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'))
  const retryable=issue(1), escalated=issue(2)
  const inventory=async()=>page([retryable,escalated])
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,inventory)
  const batch=()=>p.one('select * from issue_batches where task=?',job)
  const poll=()=>refreshIssueBatch(p,batch(),signal,inventory)
  const workerOf=(url:string)=>p.one('select worker from issue_batch_items where batch=? and url=?',job,url).worker
  const finishHeld=(url:string,detail:string)=>{
    const worker=workerOf(url)
    p.run("update tasks set state='completed' where id=?",worker)
    p.run('insert or replace into issue_batch_holds values(?,?,?)',job,url,detail)
    p.run('update events set at=at-? where task=?',heldRetryCooldownMs+60_000,worker)
    return worker
  }
  const consultError='Correct team.consult input (success: Too big: expected string to have <=1200 characters). For a build dependency, retry with the backlog lead as member.'
  const seen=new Set<string>()
  for (let attempt=0; attempt<heldRetryLimit; attempt++) {
    const first=finishHeld(retryable.url,consultError)
    seen.add(first)
    await poll()
    const next=workerOf(retryable.url)
    assert.ok(next && !seen.has(next),'a new build starts for the held issue')
    assert.equal(p.rows('select 1 from issue_batch_holds where batch=? and url=?',job,retryable.url).length,0)
    assert.ok(p.rows('select 1 from issue_build_attempts where batch=? and url=? and task=?',job,retryable.url,first).length)
    const note=p.rows("select e.body from events e join tasks t on t.id=e.task where e.task=? and e.kind='text' and e.body like '%previous attempt%'",next)
    assert.equal(note.length,1)
    assert.match(JSON.parse(note[0].body).text,/Too big: expected string to have <=1200 characters/)
  }
  const last=finishHeld(retryable.url,consultError)
  await poll()
  assert.equal(workerOf(retryable.url),last,'the retry limit leaves the issue held')
  assert.equal(p.one('select detail from issue_batch_holds where batch=? and url=?',job,retryable.url).detail,consultError)

  p.run('update issue_batch_items set closed_at=? where batch=? and url=?',Date.now(),job,retryable.url)
  await poll()
  const escalation='Escalate the permissions change to the lead.'
  const kept=finishHeld(escalated.url,escalation)
  await poll()
  assert.equal(workerOf(escalated.url),kept)
  assert.equal(p.one('select detail from issue_batch_holds where batch=? and url=?',job,escalated.url).detail,escalation)
})
