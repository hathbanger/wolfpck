import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { dispatchWatch, manageWatches, runWatchCheck } from '../runtime/github-watches.ts'
import { Pack } from '../runtime/store.ts'
import { recordTaskInbox, supersededReview, taskInboxForTurn, taskInboxView } from '../runtime/task-inbox.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'

const url = 'https://github.com/example/demo/pull/42'
const oldHead = 'a'.repeat(40)
const secondHead = 'b'.repeat(40)
const currentHead = 'c'.repeat(40)

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-task-inbox-'))
  const id = randomUUID()
  let pack = new Pack(dir,id,'Task inbox')
  t.after(() => {
    pack.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const add = (name: string) => {
    const thread = pack.agent(name,'Engineer',name[0],{provider:'ollama',model:'fixture'})
    return {thread,member:pack.one('select owner from threads where id=?',thread).owner}
  }
  const scout = add('Scout')
  const reviewer = add('Rivet')
  const other = add('Vox')
  const item = {
    url, number:42, kind:'pull_request', state:'OPEN', title:'Retry the background job', labels:[],
    tracking:{head:oldHead,ci:'PENDING',draft:false,failed:[],assignees:[],linked:[],review:'',reviews:0,comments:0},
  }
  const lookup = async () => ({issues:[item],configuredRepository:'example/demo'})
  const owner = ownerPrincipal(pack,scout.member)
  await manageWatches(pack,owner,{action:'start',target:url,care:true},lookup,owner.guard)
  const watch = pack.one('select id from github_watches').id
  const start = (id: string) => {
    pack.run("update tasks set state='running',epoch=epoch+1,started=? where id=?",Date.now(),id)
    return pack.one('select * from tasks where id=?',id)
  }
  const poll = async (head: string, ci = 'PENDING') => {
    item.tracking.head = head
    item.tracking.ci = ci
    const id = dispatchWatch(pack,Date.now(),watch)
    assert.ok(id)
    await runWatchCheck(pack,start(id),new AbortController().signal,async () => ({
      id:'fixture',outcome:'ok',summary:'GitHub fixture',data:await lookup(),next:null,artifacts:[],provenance:[],
    }))
  }
  return {
    get pack() { return pack }, scout,reviewer,other,start,poll,
    reopen() { pack.db.close(); pack = new Pack(dir,id) },
  }
}

test('managed watch changes coalesce and reach the matching task’s next provider turn', async t => {
  const f = await fixture(t)
  const {pack:p, reviewer,other} = f
  const review = p.tx(() => p.message(reviewer.thread,'Review '+url))
  const unrelated = p.tx(() => p.message(other.thread,'Review https://github.com/other/repo/pull/42'))
  await f.poll(oldHead)
  assert.deepEqual(taskInboxView(p),[])
  await f.poll(secondHead)
  await f.poll(secondHead,'SUCCESS')
  const [before,...remaining] = taskInboxView(p)
  assert.ok(before?.priority)
  assert.equal(before.task,review)
  assert.equal(before.previousHead,oldHead)
  assert.equal(before.head,secondHead)
  assert.match(before.detail,/CI success/)
  assert.deepEqual(remaining,[])

  p.run('insert into kit_denials(member,resource) values(?,?)',reviewer.member,'github.issues')
  assert.deepEqual(taskInboxView(p),[])
  p.run('delete from kit_denials where member=?',reviewer.member)

  const requests: string[] = []
  const engine = new Engine(new Set([p]),async (op,args) => {
    assert.equal(op,'provider')
    requests.push(args.body)
    const answer = {id:'fixture',object:'chat.completion.chunk',model:'fixture',
      choices:[{index:0,delta:{role:'assistant',content:'Fixture answer.'},finish_reason:'stop'}]}
    return {type:'text/event-stream',content:'data: '+JSON.stringify(answer)+'\n\ndata: [DONE]\n\n'}
  })
  await engine.run(p,f.start(unrelated),new AbortController())
  await engine.run(p,f.start(review),new AbortController())
  assert.equal(requests.length,2)
  assert.doesNotMatch(requests[0],/GitHub watch observations/)
  assert.match(requests[1],/GitHub watch observations/)
  assert.ok(requests[1].includes(secondHead))
  assert.equal(taskInboxView(p)[0].outcome,'context')
  assert.deepEqual(taskInboxForTurn(p,p.one('select * from tasks where id=?',review),[reviewer.member]),[])

  f.reopen()
  assert.equal(taskInboxView(f.pack)[0].event,before.event)
  assert.equal(taskInboxView(f.pack)[0].outcome,'context')
})

test('inbox permission reuse separates recipients and observes newly revoked access', async t => {
  const f = await fixture(t)
  const {pack:p,scout,reviewer,other} = f
  const review = p.tx(() => p.message(reviewer.thread,'Review '+url))
  const recheck = p.tx(() => p.message(reviewer.thread,'Check '+url))
  const separate = p.tx(() => p.message(other.thread,'Review '+url))
  await f.poll(secondHead)
  const ids = () => new Set(taskInboxView(p).map(update => update.task))
  assert.deepEqual(ids(),new Set([review,recheck,separate]))
  p.run('insert into kit_denials(member,resource) values(?,?)',reviewer.member,'github.issues')
  assert.deepEqual(ids(),new Set([separate]))
  p.run('insert into kit_denials(member,resource) values(?,?)',scout.member,'github.issues')
  assert.deepEqual(ids(),new Set())
})

test('task inbox retains active tasks and deliveries for the current observation or head change', async t => {
  const f = await fixture(t)
  const {pack:p,reviewer} = f
  const request = () => p.tx(() => p.message(reviewer.thread,'Review '+url))
  const active = request()
  const watchTask = request()
  const headDelivered = request()
  const currentDelivered = request()
  const staleDelivered = request()
  const cancelled = request()
  const watch = p.one('select id from github_watches').id
  p.run("update tasks set state='completed' where id in (?,?,?)",headDelivered,currentDelivered,staleDelivered)
  p.run('update roots set cancelled=1 where id in (select root from tasks where id in (?,?))',cancelled,headDelivered)

  await f.poll(secondHead)
  await f.poll(secondHead,'SUCCESS')
  const previous = p.one('select event from task_inbox_observations where watch=?',watch).event
  await f.poll(secondHead,'FAILURE')
  const {event,head_event: headEvent} = p.one('select event,head_event from task_inbox_observations where watch=?',watch)
  assert.equal(new Set([previous,event,headEvent]).size,3)
  p.run('insert into github_watch_checks values(?,?,1)',watchTask,watch)
  recordTaskInbox(p,headDelivered,[headEvent],'superseded')
  recordTaskInbox(p,currentDelivered,[headEvent,event],'context')
  recordTaskInbox(p,staleDelivered,[previous],'context')

  const requests = new Set([active,watchTask,headDelivered,currentDelivered,staleDelivered,cancelled])
  const outcomes = taskInboxView(p).filter(update => requests.has(update.task))
    .map(update => [update.task,update.outcome] as const)
  assert.equal(outcomes.length,3)
  assert.deepEqual(new Map(outcomes),new Map([
    [active,null],[headDelivered,'superseded'],[currentDelivered,'context'],
  ]))
})

test('a pinned review stops after verified head changes and sends the lead the outcome', async t => {
  const f = await fixture(t)
  const {pack:p,scout,reviewer} = f
  const lead = p.tx(() => p.message(scout.thread,'Review '+url))
  const origin = p.one("select id from events where task=? and author='owner'",lead).id
  const child = p.tx(() => p.consult(p.one('select * from tasks where id=?',lead),reviewer.member,origin,'Review the assigned diff','Review the authorized head'))
  p.run("update tasks set state='waiting_for_teammate' where id=?",lead)
  p.run('update agents set peer=? where id=?','fixture-reviewer',reviewer.member)
  p.run('insert into consultation_pr_reviews(child,url,head) values(?,?,?)',child,url,oldHead)
  await f.poll(secondHead)
  await f.poll(currentHead)
  const task = f.start(child)
  assert.equal(supersededReview(p,task)?.head,currentHead)
  let modelCalls = 0
  const engine = new Engine(new Set([p]),async () => { modelCalls++; throw Error('The review should stop before any model call') })
  await engine.run(p,task,new AbortController())
  assert.equal(modelCalls,0)
  const answer = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='answer'",child).body)
  assert.equal(answer.to,scout.member)
  assert.match(answer.text,/changed from `aaaaaaa` to `ccccccc`/)
  p.receive(scout.member,'fixture-reviewer',answer)
  p.receive(scout.member,'fixture-reviewer',answer)
  const receipt = p.one('select answer from consultations where child=?',child).answer
  assert.equal(JSON.parse(p.one('select body from events where id=?',receipt).body).text,answer.text)
  assert.equal(p.one('select count(*) n from events where json_extract(body,\'$.message\')=?',answer.id).n,1)
  assert.equal(p.one('select state from tasks where id=?',lead).state,'queued')
  assert.equal(p.one('select receipt from consultation_pr_reviews where child=?',child).receipt,null)
  assert.equal(taskInboxView(p).find(update => update.task === child)?.outcome,'superseded')
})

test('replacing a stale Codex tool menu restores the last watch observation once', async t => {
  const f = await fixture(t)
  const {pack:p,reviewer} = f
  p.applySwitch(p.one('select * from threads where id=?',reviewer.thread),JSON.stringify({provider:'codex-account',model:'fixture'}))
  const review = p.message(reviewer.thread,'Review '+url+' and keep this task read-only.')
  await f.poll(oldHead)
  await f.poll(secondHead)
  const registered: {id:string,prior?:string,prompt:string}[] = []
  const engine = new Engine(new Set([p]),async () => { throw Error('Unexpected broker call') },undefined,{
    available:()=>true,
    turn:async input=>{
      const id=input.prior ?? randomUUID()
      registered.push({id,prior:input.prior,prompt:input.prompt})
      input.opened(id)
      input.reserve()
      return {id,text:'Checked the review.',draft:undefined,usage:undefined,context:undefined,rateLimits:undefined}
    }
  })
  const run = async () => {
    await engine.run(p,f.start(review),new AbortController())
    assert.equal(p.one('select state from tasks where id=?',review).state,'completed')
  }
  await run()
  assert.ok(registered[0].prompt.includes(secondHead))
  assert.equal(taskInboxView(p)[0].outcome,'context')
  p.run("update native_surfaces set surface='discovery-6' where native=?",registered[0].id)
  await run()
  assert.equal(registered[1].prior,undefined)
  assert.ok(registered[1].prompt.includes(secondHead))
  await run()
  assert.equal(registered[2].prior,registered[1].id)
  assert.ok(!registered[2].prompt.includes('GitHub watch observations'))
  assert.equal(taskInboxView(p).length,1)
})
