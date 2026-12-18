import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkReleaseGoal, dispatchReleaseGoal, releaseGoalCommand } from '../runtime/release-goals.ts'
import { Pack } from '../runtime/store.ts'
import { installExtension, setServerEnabled } from '../runtime/extensions/install.ts'
import { access, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { routeGithubSignal } from '../runtime/watch-signals.ts'
import type { PackEnvelope as Envelope } from '../runtime/pack-envelope.ts'
import { exited, launch, serverEnv } from './fixtures/wolfpackd.ts'
import { releaseHealth, releaseRepository, releaseSmoke, useReleaseExtension } from './fixtures/release-extension.ts'

const { evidence } = await useReleaseExtension()

const binding = {provider:'ollama',model:'fixture'} as const
const repo = releaseRepository
const commit = 'a'.repeat(40), other = 'b'.repeat(40)
const base = `https://github.com/${repo}`
const health = releaseHealth, smoke = releaseSmoke
const command = `/goal release: ${base}/pull/1 2 ${base}/actions/runs/3 ${commit} ${health} ${smoke}`

test('release checks survive reopening a Pack and require fresh, exact evidence', async t => {
  const dir = mkdtempSync(join(tmpdir(),'release-goal-'))
  const id = randomUUID()
  let p = new Pack(dir,id,'Release fixture')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = p.agent('Release reviewer','Check the release','R',binding)
  const otherThread = p.agent('Other chat','Isolate status','O',binding)
  const owner = p.one('select owner from app_threads where id=?',thread).owner
  const submit = (text: string, key = randomUUID()) => p.tx(() => releaseGoalCommand(p,thread,key,text))
  const root = () => p.one('select * from release_goals')
  const reopen = () => { p.db.close(); p = new Pack(dir,id) }
  assert.throws(() => access(p,ownerPrincipal(p,owner),evidence),/unavailable/)
  assert.throws(() => submit(command.replace(health,'https://example.com/healthz')),/exact endpoints/)
  const key = randomUUID()
  const event = submit(command,key)
  assert.equal(submit(command,key),event)
  const goal = root().root
  assert.throws(() => submit(command),/already has an open release goal/)
  p.tx(() => releaseGoalCommand(p,otherThread,randomUUID(),'/goal release: status'))
  assert.match(p.one('select body from events where thread=? order by rowid desc limit 1',otherThread).body,/No release goal/)
  let workflow = 'queued', deployed = other, smokeStatus = 503, workflowId = 2
  const calls: string[] = []
  const deps = {
    repository: async () => repo,
    githubRepositoryApi: async () => async (path:string) => {
      calls.push(path)
      return path === 'pulls/1' ? {number:1,merged:true,merge_commit_sha:commit} : {
        id:3, workflow_id:workflowId, head_sha:commit, repository:{full_name:repo},
        status:workflow, conclusion:workflow === 'completed' ? 'success' : null, run_attempt:1,
      }
    },
    request: async (url: string | URL | Request, options?: RequestInit) => {
      assert.equal(options?.redirect,'error')
      assert.equal(options?.cache,'no-store')
      calls.push(String(url))
      assert.ok(url === health || url === smoke)
      return url === health ? Response.json({ok:true,commit:deployed}) : new Response('',{status:smokeStatus})
    },
  }
  const tick = () => dispatchReleaseGoal(p,Math.max(Date.now(),root().next_at))
  const run = async (id = tick()) => {
    assert.ok(id)
    assert.equal(tick(),undefined)
    const task = p.claim()!
    assert.equal(task.id,id)
    await checkReleaseGoal(p,task,new AbortController().signal,deps)
    return JSON.parse(p.one('select receipt from release_goal_checks where task=?',id).receipt)
  }
  const pending = tick()
  reopen()
  assert.equal(root().root,goal)
  assert.equal((await run(pending)).workflow.passed,false)
  assert.deepEqual(calls.splice(0),['pulls/1','actions/runs/3'])
  submit('/goal release: pause')
  assert.equal(tick(),undefined)
  reopen()
  assert.equal(root().state,'paused')
  submit('/goal release: resume')
  workflow = 'completed'
  assert.equal((await run()).health.commit,other)
  assert.equal(root().state,'watching')
  assert.deepEqual(calls.splice(0),['pulls/1','actions/runs/3',health])
  deployed = commit
  assert.equal((await run()).smoke.status,503)
  assert.equal(root().state,'watching')
  calls.length = 0
  p.run('insert into kit_disabled(tool) values(?)',evidence)
  await run()
  assert.equal(root().state,'blocked')
  assert.deepEqual(calls,[])
  assert.equal(tick(),undefined)
  assert.throws(() => submit('/goal release: resume'),/disabled/)
  p.run('delete from kit_disabled where tool=?',evidence)
  submit('/goal release: resume')
  workflowId = 22
  assert.equal((await run()).workflow.matched,false)
  assert.equal(root().state,'blocked')
  submit('/goal release: resume')
  workflowId = 2
  // A prior successful health check cannot complete a later check with a different commit.
  deployed = other
  smokeStatus = 200
  assert.equal((await run()).smoke,null)
  assert.equal(root().state,'watching')
  deployed = commit
  const receipt = await run()
  assert.equal(receipt.health.commit,commit)
  assert.equal(receipt.smoke.passed,true)
  reopen()
  assert.equal(root().state,'done')
  assert.equal(tick(),undefined)
  assert.equal(root().root,goal)
  assert.equal(p.one('select count(*) n from release_goal_checks where receipt is not null').n,7)
  submit(command)
  const next = p.one("select root from release_goals where state='watching'").root
  const queued = dispatchReleaseGoal(p)!
  submit('/goal release: cancel')
  const cancelledTask = p.claim()!
  assert.equal(cancelledTask.id,queued)
  calls.length = 0
  await checkReleaseGoal(p,cancelledTask,new AbortController().signal,deps)
  assert.deepEqual(calls,[])
  reopen()
  assert.equal(p.one('select state from release_goals where root=?',next).state,'cancelled')
  assert.equal(dispatchReleaseGoal(p,Date.now()+60_000),undefined)
})

test('one release root handles a concurrent CI and teammate wake and their replays across restart', async t => {
  const started = performance.now()
  const dir = mkdtempSync(join(tmpdir(),'release-wake-')), id = randomUUID()
  let p = new Pack(dir,id,'Release wake fixture')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = p.agent('Release reviewer','Check the release','R',binding)
  const peerThread = p.agent('Release teammate','Report the Electron test','T',binding)
  const owner = p.one('select owner from app_threads where id=?',thread).owner
  const teammate = p.one('select owner from app_threads where id=?',peerThread).owner
  p.run('update agents set peer=? where id=?','reviewer-fixture',owner)
  p.run('update agents set peer=? where id=?','teammate-fixture',teammate)
  const origin = p.tx(()=>releaseGoalCommand(p,thread,randomUUID(),command))
  const goal = () => p.one('select * from release_goals')
  const root = goal().root
  const reopen = () => { p.db.close(); p = new Pack(dir,id) }
  const budget = () => ({...p.one('select requests,request_limit,budget_windows from roots where id=?',root)})
  let workflow = 'queued', revision = other, smokeStatus = 503
  const deps = {
    repository: async () => repo,
    githubRepositoryApi: async () => async (path:string) => path === 'pulls/1' ? {number:1,merged:true,merge_commit_sha:commit} : {
      id:3, workflow_id:2, head_sha:commit, repository:{full_name:repo}, status:workflow, conclusion:'success', run_attempt:1,
    },
    request: async (url: string | URL | Request) => url === health ? Response.json({ok:true,commit:revision}) : new Response('',{status:smokeStatus}),
  }
  async function check(id: string | undefined) {
    assert.ok(id)
    const task = p.claim()!
    assert.equal(task.id,id)
    assert.equal(task.root,root)
    await checkReleaseGoal(p,task,new AbortController().signal,deps)
    return JSON.parse(p.one('select receipt from release_goal_checks where task=?',id).receipt)
  }
  const initial = dispatchReleaseGoal(p)!
  assert.equal((await check(initial)).workflow.passed,false)
  const parent = p.one('select * from tasks where id=?',initial)
  const child = p.tx(()=>p.consult(parent,teammate,origin,'Report whether the People Electron test passed.'))
  const question: Envelope = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",child).body)
  p.receive(teammate,'reviewer-fixture',question)
  const specialist = p.claim()!
  assert.equal(specialist.id,child)
  p.reserve(specialist)
  p.finish(specialist,'review_pending')
  const answer = {...question,id:randomUUID(),parent:question.id,from:teammate,to:owner,kind:'answer' as const,text:'People Electron passed. The live check is pending.'}
  p.tx(()=>p.queue(answer))
  const before = budget()
  reopen()
  assert.equal(goal().root,root)
  assert.deepEqual(budget(),before)
  const ci = {repository:repo,number:1,reason:'check',subject:'actions/runs/3',head:commit,state:'SUCCESS',attempt:'1'}
  for (const mismatch of [{repository:'other/widgets'},{number:9},{head:other},{subject:'actions/runs/4'}])
    routeGithubSignal(p,{...ci,...mismatch})
  assert.throws(()=>p.receive(owner,'teammate-fixture',{...answer,text:'forged'}),/Unexpected message body/)
  assert.equal(dispatchReleaseGoal(p),undefined)
  const wakeStarted = performance.now()
  await Promise.all([
    Promise.resolve().then(()=>routeGithubSignal(p,ci)),
    Promise.resolve().then(()=>p.receive(owner,'teammate-fixture',answer)),
  ])
  reopen()
  const resumed = dispatchReleaseGoal(p,Date.now()+1_000)
  assert.equal(dispatchReleaseGoal(p),undefined)
  const pending = await check(resumed)
  assert.equal(pending.workflow.passed,false,'a hint cannot stand in for the workflow receipt')
  assert.equal(pending.health,null)
  const wakeMs = Math.round(performance.now()-wakeStarted)
  assert.equal(goal().state,'watching')
  const charged = budget()
  assert.deepEqual(charged,{...before,requests:before.requests+1})
  reopen()
  routeGithubSignal(p,ci)
  p.receive(owner,'teammate-fixture',answer)
  assert.equal(p.one('select count(*) n from inbox where id=?',answer.id).n,1)
  assert.equal(dispatchReleaseGoal(p),undefined)
  assert.deepEqual(budget(),charged)
  assert.deepEqual(p.rows('select source,check_task from release_goal_wakes where goal=? order by source',root).map(wake=>[wake.source,wake.check_task]),
    [['github',resumed],['teammate',resumed]])
  const poll = () => check(dispatchReleaseGoal(p,goal().next_at))
  workflow = 'completed'
  assert.equal((await poll()).health.commit,other)
  assert.equal(goal().state,'watching')
  revision = commit
  assert.equal((await poll()).smoke.status,503)
  assert.equal(goal().state,'watching')
  smokeStatus = 200
  const verified = await poll()
  assert.equal(verified.workflow.passed,true)
  assert.equal(verified.health.commit,commit)
  assert.equal(verified.smoke.passed,true)
  assert.equal(goal().state,'done')
  assert.equal(p.one('select count(distinct root) n from tasks').n,1)
  const interruptions = p.one("select count(*) n from events where kind in ('card','approval')").n
  assert.equal(interruptions,0)
  t.diagnostic(JSON.stringify({profile:'disposable Pack',roots:1,actionableBurstContinuations:1,
    duplicateResumes:0,ownerInterruptions:interruptions,budgetRequests:budget().requests,wakeMs,elapsedMs:Math.round(performance.now()-started)}))
})

test('authenticated wolfpackd message accepts the control device but not an operator-supplied owner marker', {timeout:20_000}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'release-goal-api-'))
  const pack = randomUUID()
  const p = new Pack(join(dir,'packs'),pack,'Release transport fixture')
  const thread = p.agent('Release reviewer','Check the release','R',binding)
  // Keep the daemon from attempting any outbound checks in this transport test.
  p.run('update pack set paused=1')
  p.db.close()
  await installExtension(dir,join(import.meta.dirname,'fixtures/release-extension'),{confirm:async()=>true})
  setServerEnabled(dir,'release',true,true)
  const server = launch(dir,{...serverEnv,WOLFPACK_ANTHROPIC_ENV:join(dir,'no-credential-file')})
  t.after(async () => { server.child.kill('SIGTERM'); await exited(server.child); rmSync(dir,{recursive:true,force:true}) })
  const {port} = await server.listening
  const control = readFileSync(join(dir,'server/control.token'),'utf8').trim()
  const post = (path: string, body: unknown, token = control) => fetch(`http://127.0.0.1:${port}${path}`,{
    method:'POST', headers:{authorization:`Bearer ${token}`,'content-type':'application/json'}, body:JSON.stringify(body),
  })
  const send = (text: string, connectedOwner: boolean, token = control) => post('/v1/command',{
    action:'message',args:{pack,thread,key:randomUUID(),text,connectedOwner},
  },token)
  const {code} = await (await post('/v1/pairing-codes',{role:'operator'})).json()
  const operator = await (await post('/v1/pair',{code,name:'Fixture operator'},'')).json()
  assert.equal(operator.role,'operator')
  const denied = await send(command,true,operator.access)
  assert.notEqual(denied.status,200)
  assert.match((await denied.json()).error,/authenticated owner/)
  const accepted = await send(command,false)
  assert.equal(accepted.status,200,await accepted.clone().text())
  const status = await send('/goal release: status',false)
  assert.equal(status.status,200,await status.clone().text())
  const paused = await send('/goal release: pause',false)
  assert.equal(paused.status,200,await paused.clone().text())
  const text = '/goal Confirm that exactly one fixture marker arrived.'
  const ordinary = await send(text,false)
  assert.equal(ordinary.status,200,await ordinary.clone().text())
  const ownerTask = (await ordinary.json()).result
  const operatorTask = await send('/goal Operator fixture must not become an owner goal.',true,operator.access)
  assert.equal(operatorTask.status,200,await operatorTask.clone().text())
  server.child.kill('SIGTERM')
  await exited(server.child)
  const reopened = new Pack(join(dir,'packs'),pack)
  try {
    const goal = reopened.one('select * from release_goals')
    assert.equal(goal.revision,commit)
    assert.equal(goal.state,'paused')
    assert.equal(reopened.one('select count(*) n from release_goals').n,1)
    assert.deepEqual({...reopened.one(`select l.task,g.original_criteria,g.state from durable_goals g
      join durable_goal_tasks l on l.root=g.root`)}, {task:ownerTask,original_criteria:text.slice(6),state:'waiting'})
    assert.equal(reopened.one('select count(*) n from durable_goal_tasks').n,1)
    assert.ok(reopened.rows('select body from events where thread=?',thread).some(e => /Release goal · paused/.test(e.body)))
  } finally { reopened.db.close() }
})
