import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { dispatchChatRoutine, chatRoutineList } from '../runtime/chat-routines.ts'
import { Pack } from '../runtime/store.ts'
import { dispatchWatch, runWatchCheck } from '../runtime/github-watches.ts'
import { controlOwnerRoutine } from '../runtime/owner-routines.ts'
import { announceWatchCheck, checkWorkWatchNow, endIdleWorkWatches, quietWatchCheck, wakeWorkWatchesFromGitHub, workWatchContext, workWatchDefaultMinutes, workWatchMinimumMinutes } from '../runtime/work-watches.ts'
import { lightBinding, requestedTier, setLightModel, taskTier } from '../runtime/model-usage.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { accountToolkit, piToolkit } from '../runtime/toolkit/adapters.ts'
import { sessionDynamicTools } from '../runtime/toolkit/native-wire.ts'
import { mount, tick } from '../runtime/toolkit/sources.ts'

test('a watch retains its owner, evidence and decision across restart and stops at completion', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-watch-'))
  const id = randomUUID()
  let pack = new Pack(dir,id,'Watch proof')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const binding = {provider:'ollama',model:'fixture'} as const
  const thread = pack.agent('Tally','Watch operations','T',binding)
  const other = pack.agent('Dibs','Review','D',binding)
  const segment = (task:Row) => {
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    return agentPrincipal(pack,task,run)
  }
  pack.message(thread,'Watch the deploy until the two independent checks finish.')
  const request = pack.claim()!
  const owner = segment(request)
  const input = {action:'start', title:'Release watch', condition:'Accepted release check and CI check are complete',everyMinutes:60}
  const started = await invoke(pack,owner,'work.watch',input)
  assert.equal(started.outcome,'ok',started.summary)
  const watch = (started.data as Row).watches[0]
  const offCheck = await invoke(pack,owner,'work.watch',{action:'report',status:'waiting',observation:'Still waiting on CI'})
  assert.equal(offCheck.outcome,'failed','a report outside a watch check is an input mistake, not a missing permission')
  assert.match(offCheck.summary,/not a watch check.*action=list/)
  assert.equal((await invoke(pack,owner,'work.watch',input)).outcome,'ok')
  assert.equal(chatRoutineList(pack,thread).length,1)
  const early = watch.nextAt - 59 * 60_000
  const paused = controlOwnerRoutine(pack,watch.id,{action:'pause',revision:0})
  assert.equal(paused.status,'paused')
  const edited = controlOwnerRoutine(pack,watch.id,{action:'edit',revision:1,nextAt:early})
  assert.equal(edited.pausedNextAt,early)
  pack.run("insert into kit_denials values(?,'work.watch')",watch.member)
  assert.throws(() => controlOwnerRoutine(pack,watch.id,{action:'resume',revision:2}),/Allow work.watch/)
  pack.run("delete from kit_denials where member=? and resource='work.watch'",watch.member)
  const schedule = controlOwnerRoutine(pack,watch.id,{action:'resume',revision:2})
  assert.equal(schedule.nextAt,early)
  assert.equal(schedule.everyMinutes,60)
  assert.equal(schedule.watchCondition,input.condition)
  pack.finish(request,'completed')
  pack.db.close()
  pack = new Pack(dir,id)

  const checkId = dispatchChatRoutine(pack,schedule.nextAt)
  assert.ok(checkId)
  assert.equal(dispatchChatRoutine(pack,schedule.nextAt),undefined)
  const check = pack.claim()!
  assert.equal(check.id,checkId)
  assert.equal(check.owner,watch.member)
  const agent = segment(check)
  const signal = new AbortController().signal
  const managed = piToolkit(pack,agent,signal).find(tool=>tool.name==='pack_work_watch')!
  const bridge = accountToolkit(pack,agent,signal)
  const native = sessionDynamicTools(bridge).find(tool=>tool.name==='pack_work_watch')!
  const listed = await bridge.call('tools.find',{tools:['work.watch']})
  const registry = await invoke(pack,agent,'toolkit.list',{operation:'work.watch'})
  for (const schema of [
    managed.parameters, native.inputSchema,(listed.data as Row).tools[0].input,
    (registry.data as Row).tools.find((tool:Row)=>tool.id==='work.watch').input,
  ]) {
    assert.equal(schema.properties.action.const,'report')
    assert.equal(schema.properties.id,undefined)
    assert.deepEqual(schema.required,['action','status','observation'])
    assert.equal(schema.properties.observation.maxLength,700)
    assert.match(schema.properties.evidence.description,/Top-level result IDs/)
  }
  const cli = bridge.tools.find(tool=>tool.id==='work.watch')!
  assert.deepEqual(cli.required,['action','status','observation'])
  assert.match(cli.description,/700 characters/)
  const preflight = await invoke(pack,agent,'toolkit.check',{tool:'work.watch',input:{action:'list'}})
  assert.equal((preflight.data as Row).status,'needs_input')
  const stop = await invoke(pack,agent,'work.watch',{action:'stop',id:watch.id})
  assert.equal(stop.outcome,'denied')
  assert.match(stop.summary,/current watch/)
  const long = await invoke(pack,agent,'work.watch',{action:'report',status:'waiting',observation:'x'.repeat(701)})
  assert.equal(long.outcome,'failed')
  assert.match(long.summary,/700/)
  assert.equal(chatRoutineList(pack,thread,watch.id)[0].watchStatus,'waiting')
  assert.equal((await invoke(pack,agent,'work.watch',{action:'report',status:'done',observation:'Missing receipts'})).outcome,'failed')
  const failedQuery = await invoke(pack,agent,'pack.query',{sql:'select status from tasks'})
  assert.equal(failedQuery.outcome,'failed')
  assert.ok((failedQuery.data as Row)?.repair?.columns?.includes('state'))
  assert.equal((await invoke(pack,agent,'work.watch',{
    action:'report',status:'done',observation:'A repair hint is not evidence',evidence:[failedQuery.id],
  })).outcome,'failed')
  const blocked = await invoke(pack,agent,'work.watch',{action:'report',status:'blocked',observation:'Need to know which release to check'})
  assert.equal(blocked.outcome,'ok')
  assert.equal(chatRoutineList(pack,thread)[0].watchStatus,'blocked')
  const question = await invoke(pack,agent,'team.ask_owner',{question:'Which release should I check?',answers:['Check release 12','Keep waiting']})
  assert.equal(question.outcome,'ok',question.summary)
  pack.finish(pack.one('select * from tasks where id=?',checkId),'completed')
  assert.equal(pack.one('select state from tasks where id=?',checkId).state,'waiting_for_input')
  assert.equal(dispatchChatRoutine(pack,schedule.nextAt+60*60_000),undefined)
  pack.db.close()
  pack = new Pack(dir,id)
  const card = (question.data as Row).card
  const decision = pack.one('select c.*,t.thread from cards c join tasks t on c.task=t.id where c.id=?',card)
  pack.tx(()=>pack.answerAssignmentQuestion(decision,'Check release 12'))
  pack.message(other,'List my watches')
  const resumed = pack.claim()!
  assert.equal(resumed.id,checkId)
  const continuing = segment(resumed)
  const receipts = []
  for (const n of [1,2]) {
    const check = await invoke(pack,continuing,'pack.query',{sql:'select '+n+' as confirmed_check'})
    assert.equal(check.outcome,'ok',check.summary)
    receipts.push(check.id)
  }
  assert.throws(() => controlOwnerRoutine(pack,watch.id,{action:'pause',revision:3}),/no editable schedule/)
  const completed = await invoke(pack,continuing,'work.watch',{
    action:'report', status:'done', observation:'Release 12 and CI both confirmed', evidence:receipts,
  })
  assert.equal(completed.outcome,'ok',completed.summary)
  pack.finish(resumed,'completed')
  const record=chatRoutineList(pack,thread,watch.id)[0]
  assert.equal(record.nextAt,null)
  assert.equal(record.pausedNextAt,null)
  assert.equal(record.watchStatus,'done')
  assert.deepEqual(JSON.parse(record.watchEvidence).map((proof:Row)=>proof.id).sort(),receipts.sort())
  assert.equal(dispatchChatRoutine(pack,schedule.nextAt+120*60_000),undefined)
  assert.throws(() => controlOwnerRoutine(pack,watch.id,{action:'resume',revision:4}),/no editable schedule/)
  const reader = pack.claim()!
  assert.equal(reader.thread,other)
  const isolated = await invoke(pack,segment(reader),'work.watch',{action:'list'})
  assert.deepEqual((isolated.data as Row).watches,[])
})


test('watch facts only quiet a current verified check against an announced baseline', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-watch-facts-'))
  const id = randomUUID()
  let pack = new Pack(dir,id,'Watch facts')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('Tally','Watch operations','T',{provider:'ollama',model:'fixture'})
  function worker() {
    const task = pack.claim()!
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
    return {task,run,agent:agentPrincipal(pack,task,run)}
  }
  pack.message(thread,'Watch release 12.')
  const start = worker()
  const started = await invoke(pack,start.agent,'work.watch',{action:'start',title:'Release',condition:'Release verified',everyMinutes:1})
  assert.equal(started.outcome,'ok',started.summary)
  const watch = (started.data as Row).watches[0]
  pack.finish(start.task,'completed')
  // Simulate reopening an existing v88 watch. There is no announced baseline yet.
  pack.run('alter table work_watches drop column announced_facts')
  pack.run('pragma user_version=88')
  pack.db.close()
  pack = new Pack(dir,id)
  assert.equal(chatRoutineList(pack,thread)[0].id,watch.id)

  function check(slot:number) {
    const now = watch.nextAt+(slot-1)*60_000
    if (slot > 1) checkWorkWatchNow(pack,watch.id,thread,now)
    assert.ok(dispatchChatRoutine(pack,now))
    return worker()
  }
  async function evidence(c:ReturnType<typeof worker>) {
    const receipt = await invoke(pack,c.agent,'pack.query',{sql:'select 1 as checked'})
    assert.equal(receipt.outcome,'ok',receipt.summary)
    return receipt.id
  }
  const facts = {blocker:'merge-conflict',revision:'head-a'}
  function report(c:ReturnType<typeof worker>,obs:string,receipts:string[]) {
    return invoke(pack,c.agent,'work.watch',{action:'report',status:'blocked',observation:obs,facts,evidence:receipts})
  }
  const first = check(1)
  const firstReceipt = await evidence(first)
  assert.equal(((await report(first,'Conflict', [firstReceipt])).data as Row)?.changed,true)
  assert.equal(quietWatchCheck(pack,first.run),false)
  pack.finish(first.task,'interrupted')

  const second = check(2)
  assert.doesNotMatch(workWatchContext(pack,second.task.id),/Last announced/)
  assert.equal(((await report(second,'Merge conflict', [await evidence(second)])).data as Row)?.changed,true,
    'an interrupted check is not sufficient to suppress another update')
  announceWatchCheck(pack,second.task.id,second.run)
  pack.finish(second.task,'completed')

  const third = check(3)
  assert.match(workWatchContext(pack,third.task.id),/merge-conflict/)
  assert.equal(((await report(third,'Cannot merge due to a conflict', [await evidence(third)])).data as Row)?.changed,false)
  assert.equal(quietWatchCheck(pack,third.run),true)
  assert.equal((await report(third,'Stale evidence', [firstReceipt])).outcome,'failed')
  assert.equal(quietWatchCheck(pack,third.run),false,'a later failure must not be hidden by a previous quiet report')
  announceWatchCheck(pack,third.task.id,third.run)
  pack.finish(third.task,'completed')

  const fourth = check(4)
  assert.equal(quietWatchCheck(pack,fourth.run),false,'no report cannot be quiet')
  assert.equal(((await report(fourth,'No current evidence', [])).data as Row)?.changed,true)
  assert.equal(((await report(fourth,'CI source is readable again', [await evidence(fourth)])).data as Row)?.changed,true,
    'the next verified observation announces recovery even when the blocker is unchanged')
  assert.equal(quietWatchCheck(pack,fourth.run),false)
  pack.finish(fourth.task,'completed')

  const firstEmpty = check(5)
  const emptyFacts = (c:ReturnType<typeof worker>, receipt:string) => invoke(pack,c.agent,'work.watch',{
    action:'report',status:'waiting',observation:'No comparable facts are available',facts:{},evidence:[receipt],
  })
  assert.equal((await emptyFacts(firstEmpty,await evidence(firstEmpty))).outcome,'ok')
  announceWatchCheck(pack,firstEmpty.task.id,firstEmpty.run)
  pack.finish(firstEmpty.task,'completed')

  const secondEmpty = check(6)
  const result = await emptyFacts(secondEmpty,await evidence(secondEmpty))
  assert.equal(result.outcome,'ok',result.summary)
  assert.equal((result.data as Row)?.changed,true)
  assert.equal(quietWatchCheck(pack,secondEmpty.run),false,'an empty facts object does not establish an unchanged state')
  pack.finish(secondEmpty.task,'completed')

  const verified = check(7)
  const verifiedId = await evidence(verified)
  const since = new Date(pack.one('select at from kit_activity where id=?', verifiedId).at).toISOString()
  const stable = {milestone:'production-sentry delta verified'}
  const waiting = (c: ReturnType<typeof worker>, proof: string) => invoke(pack,c.agent,'work.watch',{
    action:'report',status:'waiting',observation:'No changes',facts:stable,evidence:[proof],
  })
  assert.equal((await waiting(verified, verifiedId)).outcome,'ok')
  announceWatchCheck(pack,verified.task.id,verified.run)
  pack.finish(verified.task,'completed')

  const blocked = check(8)
  assert.match(workWatchContext(pack,blocked.task.id), /Last verified check started reading at/)
  assert.ok(workWatchContext(pack,blocked.task.id).includes(since))
  assert.equal((await report(blocked,'Search unavailable',[])).outcome,'ok')
  announceWatchCheck(pack,blocked.task.id,blocked.run)
  pack.finish(blocked.task,'completed')
  pack.db.close()
  pack = new Pack(dir,id)

  const resumed = check(9)
  const previous = workWatchContext(pack,resumed.task.id)
  assert.ok(previous.includes(since))
  assert.ok(previous.includes(stable.milestone))
  assert.equal(((await waiting(resumed, await evidence(resumed))).data as Row)?.changed,true,
    'a recovered check reports even when it agrees with the last verified state')
  pack.finish(resumed.task,'completed')

  const baseline = JSON.stringify({status:'blocked',...facts})
  pack.run('update work_watches set announced_facts=?',baseline)
  const card = pack.one('select id from live_messages where source=?','work-watch/'+watch.id).id
  pack.run('update chat_routines set next_at=? where id=?',watch.nextAt+360_000,watch.id)
  pack.run('pragma user_version=88')
  pack.db.close()
  pack = new Pack(dir,id)
  assert.equal(pack.one('pragma user_version').user_version,98)
  assert.equal(pack.one('select announced_facts from work_watches').announced_facts,baseline)
  assert.equal(chatRoutineList(pack,thread,watch.id)[0].nextAt,null)
  assert.equal(dispatchChatRoutine(pack,watch.nextAt+360_000),undefined)
  assert.equal(pack.one('select id from live_messages where source=?','work-watch/'+watch.id).id,card)
})

test('a watch raises a missing source once and uses the exact file when the owner shares it', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'wolfpack-watch-source-')))
  const base = join(dir,'profile','packs')
  mkdirSync(base,{recursive:true})
  const path = join(dir,'proof.md')
  writeFileSync(path,'The fixture received the exact owner answer.\n')
  const id = randomUUID()
  let pack = new Pack(base,id,'Watch source')
  t.after(() => {pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = pack.agent('Anvil','Read the authorized proof','A',{provider:'ollama',model:'fixture'})
  function worker() {
    const task = pack.claim()!
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    return {task,run,agent:agentPrincipal(pack,task,run)}
  }
  pack.message(thread,'Watch for the receipt.')
  const original = worker()
  const started = await invoke(pack,original.agent,'work.watch',{action:'start',title:'Receiving proof',condition:'Check the exact authorized file',everyMinutes:1})
  assert.equal(started.outcome,'ok',started.summary)
  const watch = (started.data as Row).watches[0]
  pack.finish(original.task,'completed')
  function scheduled(slot:number) {
    const now = watch.nextAt+(slot-1)*60_000
    if (slot > 1) checkWorkWatchNow(pack,watch.id,thread,now)
    assert.ok(dispatchChatRoutine(pack,now))
    return worker()
  }
  const preflight = (c:ReturnType<typeof worker>, file = path) =>
    invoke(pack,c.agent,'toolkit.check',{tool:'source.read',input:{path:file}})
  for (const slot of [1,2]) {
    const active = scheduled(slot)
    const blocked = await preflight(active)
    assert.equal((blocked.data as Row)?.status,'needs_action')
    assert.equal((await preflight(active,join(dir,'absent.md'))).summary,blocked.summary)
    const result = await invoke(pack,active.agent,'work.watch',{
      action:'report',status:'blocked',observation:'Share the exact receipt in Toolkit.',evidence:[blocked.id],
    })
    assert.equal(result.outcome,'ok',result.summary)
    assert.equal((result.data as Row)?.changed,slot===1)
    assert.equal(quietWatchCheck(pack,active.run),slot===2)
    if (slot===1) announceWatchCheck(pack,active.task.id,active.run)
    pack.finish(active.task,'completed')
    pack.db.close()
    pack = new Pack(base,id)
  }
  const resolved = scheduled(3)
  const missing = await preflight(resolved)
  assert.equal((await invoke(pack,resolved.agent,'work.watch',{
    action:'report',status:'done',observation:'Claimed proof',evidence:[missing.id],
  })).outcome,'failed')
  const source = await mount(pack,path)
  await tick(pack)
  const folder = join(dir,'evidence.md')
  mkdirSync(folder)
  const nested = join(folder,'evidence.md')
  writeFileSync(nested,'An indexed child with the same name as its folder.\n')
  const folderSource = await mount(pack,folder)
  await tick(pack)
  const directory = await preflight(resolved,folder)
  assert.equal((directory.data as Row)?.status,'needs_input',directory.summary)
  assert.equal((directory.data as Row)?.next,undefined)
  const child = await preflight(resolved,nested)
  assert.equal((child.data as Row)?.status,'ready',child.summary)
  assert.equal((child.data as Row).next.input.source,folderSource)
  const permitted = await preflight(resolved)
  assert.equal((permitted.data as Row)?.status,'ready',permitted.summary)
  const input = (permitted.data as Row).next.input
  assert.deepEqual({source:input.source,path:input.path},{source,path:'proof.md'})
  pack.run('insert into kit_denials(member,resource) values(?,?)',resolved.agent.member,source)
  const revoked = await preflight(resolved)
  assert.equal((revoked.data as Row)?.status,'needs_action',revoked.summary)
  assert.equal((revoked.data as Row).next,undefined)
  assert.equal((await invoke(pack,resolved.agent,'source.read',input)).outcome,'denied')
  pack.run('delete from kit_denials where member=? and resource=?',resolved.agent.member,source)
  const read = await invoke(pack,resolved.agent,'source.read',input)
  assert.ok((read.data as Row)?.text.includes('received the exact owner answer'),read.summary)
  const notEvidence = await invoke(pack,resolved.agent,'work.watch',{
    action:'report',status:'done',observation:'Verified the receiving evidence.',evidence:[read.id, permitted.id],
  })
  assert.equal(notEvidence.outcome,'failed')
  assert.match(notEvidence.summary,/top-level result ID/)
  const result = await invoke(pack,resolved.agent,'work.watch',{
    action:'report',status:'done',observation:'Verified the receiving evidence.',evidence:[read.id],
  })
  assert.equal(result.outcome,'ok',result.summary)
  assert.equal(chatRoutineList(pack,thread,watch.id)[0].watchStatus,'done')
})


test('identical GitHub reads and restart leave a work watch idle until a verified source change', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-watch-on-change-'))
  const id = randomUUID()
  let pack = new Pack(dir,id,'Watch on change')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('Tally','Watch operations','T',{provider:'ollama',model:'fixture'})
  const member = pack.one('select owner from threads where id=?',thread).owner
  const github = randomUUID()
  const url = 'https://github.com/example/repo/issues/42'
  const tracking = {ci:'',draft:false,head:'',linked:[],review:'',reviews:0,comments:0,mergeable:'',failed:[],assignees:[]}
  const item = {number:42,kind:'issue',url,title:'Release candidate',labels:[],state:'OPEN',tracking}
  pack.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,'example/repo',42,?,'[]',?,'watching',1,1)`,
    github,member,thread,url,JSON.stringify({kind:item.kind,state:item.state,title:item.title,labels:item.labels,...tracking}))
  const segment = (task:Row) => {
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    return agentPrincipal(pack,task,run)
  }
  pack.message(thread,'Watch release status and check the result when the issue changes.')
  const start = pack.claim()!
  const result = await invoke(pack,segment(start),'work.watch',{
    action:'start',githubWatch:github,title:'Release status',condition:'Check release state',everyMinutes:1,
  })
  assert.equal(result.outcome,'ok',result.summary)
  const watch = (result.data as Row).watches[0]
  pack.finish(start,'completed')
  function status() {
    return pack.one('select id,revision,body from live_messages where source=?','work-watch/'+watch.id)
  }
  function ticks() {
    return pack.one('select count(*) n from chat_routine_ticks where routine=?',watch.id).n
  }
  const card = status().id
  const paused = controlOwnerRoutine(pack,watch.id,{action:'pause',revision:0})
  assert.equal(paused.status,'paused')
  wakeWorkWatchesFromGitHub(pack,github,watch.nextAt)
  assert.equal(chatRoutineList(pack,thread,watch.id)[0].nextAt,null)
  controlOwnerRoutine(pack,watch.id,{action:'resume',revision:1},watch.nextAt-60_000)
  const first = dispatchChatRoutine(pack,watch.nextAt)
  const lead = pack.claim()!
  assert.equal(lead.id,first)
  const initial = await invoke(pack,segment(lead),'work.watch',{
    action:'report',status:'waiting',observation:'Waiting for the release issue to change.',
  })
  assert.equal(initial.outcome,'ok',initial.summary)
  pack.finish(lead,'completed')
  const baseline = status()
  assert.equal(baseline.id,card)
  const read: typeof invoke = async () => ({id:randomUUID(),outcome:'ok',summary:'OK',
    data:{configuredRepository:'example/repo',issues:[item]},provenance:[],artifacts:[],next:null})
  async function poll() {
    pack.run('update github_watches set next_at=1 where id=?',github)
    const pollTask = dispatchWatch(pack,Date.now(),github)
    assert.ok(pollTask)
    const descriptor = pack.claim()!
    assert.equal(descriptor.id,pollTask)
    await runWatchCheck(pack,descriptor,new AbortController().signal,read)
  }
  await poll()
  await poll()
  pack.db.close()
  pack = new Pack(dir,id)
  await poll()
  assert.equal(dispatchChatRoutine(pack,watch.nextAt + 600_000),undefined)
  assert.equal(ticks(),1)
  assert.deepEqual(status(),baseline)

  item.state = 'CLOSED'
  await poll()
  const due = dispatchChatRoutine(pack,watch.nextAt + 600_000)
  assert.ok(due)
  assert.equal(dispatchChatRoutine(pack,watch.nextAt + 600_000),undefined)
  assert.equal(ticks(),2)
  const changed = pack.claim()!
  assert.equal(changed.id,due)
  const check = segment(changed)
  const evidence = await invoke(pack,check,'pack.query',{sql:'select 42 as release'})
  assert.equal(evidence.outcome,'ok',evidence.summary)
  const verified = await invoke(pack,check,'work.watch',{
    action:'report',status:'done',observation:'Verified the release issue closed.',evidence:[evidence.id],
  })
  assert.equal(verified.outcome,'ok',verified.summary)
  pack.finish(changed,'completed')
  assert.equal(status().id,card)
  assert.equal(JSON.parse(status().body).status,'succeeded')
  assert.equal(pack.one("select count(*) n from events where kind='live_message' and thread=?",thread).n,1)
  assert.equal(dispatchChatRoutine(pack,watch.nextAt + 1_200_000),undefined)
  assert.throws(() => checkWorkWatchNow(pack,watch.id,thread),/no longer active/)
})

test('a watch receipt wakes the original owner goal once across restart; a verdict still needs current evidence', async t => {
  const {registerOwnerGoal,finishOwnerGoalTurn,goalForTask,signalOwnerGoal,selfCheckLimit} = await import('../runtime/durable-goals.ts')
  const dir = mkdtempSync(join(tmpdir(),'owner-goal-wakeup-')), packId = randomUUID()
  let pack = new Pack(dir, packId, 'Owner Goal')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('Verifier','Verify the fixture','V',{provider:'ollama',model:'fixture'})
  const text = '/goal Verify exactly one marker in the fixture.'
  const id = pack.tx(() => {
    const task = pack.message(thread,text)
    registerOwnerGoal(pack,task,text)
    return task
  })
  const principal = (task:Row) => {
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    return agentPrincipal(pack,task,run)
  }
  const first = pack.claim()!
  const started = await invoke(pack,principal(first),'work.watch',{action:'start', title:'Marker watch', condition:'Exactly one fixture marker'})
  assert.equal(started.outcome,'ok',started.summary)
  const watch = (started.data as Row).watches[0]
  pack.tx(() => pack.finish(first,finishOwnerGoalTurn(pack,id)))
  assert.equal(pack.one('select state from tasks where id=?',id).state,'waiting_for_event')
  assert.equal(goalForTask(pack,id)?.state,'waiting')
  const checkId = dispatchChatRoutine(pack,watch.nextAt)
  const check = pack.claim()!
  assert.equal(check.id,checkId)
  const checker = principal(check)
  const read = await invoke(pack,checker,'pack.query',{sql:'select 1 as fixture_marker_count'})
  const report = {action:'report', status:'done', observation:'One fixture marker is present.', evidence:[read.id]}
  assert.equal((await invoke(pack,checker,'work.watch',report)).outcome,'ok')
  assert.equal((await invoke(pack,checker,'work.watch',report)).outcome,'ok')
  pack.tx(() => pack.finish(check,'completed'))
  pack.db.close(); pack = new Pack(dir,packId)
  const resumed = pack.claim()!
  assert.equal(resumed.id,id)
  assert.equal(resumed.root,first.root)
  assert.equal(pack.one('select count(*) n from durable_goal_wakes where task=?',id).n,1)
  assert.equal(pack.claim(),undefined)
  const agent = principal(resumed)
  const verdict = {goalCompletion:true, target:'Fixture marker count', status:'confirmed', observation:'Exactly one fixture marker was found.'}
  assert.notEqual((await invoke(pack,agent,'work.proof',{...verdict,evidence:[read.id]})).outcome,'ok')
  const fresh = await invoke(pack,agent,'pack.query',{sql:'select 1 as fixture_marker_count'})
  const op = randomUUID()
  pack.run('insert into operations(id,task,kind,args,state) values(?,?,?,?,?)',op,id,'fixture','{}','unknown')
  assert.notEqual((await invoke(pack,agent,'work.proof',{...verdict,evidence:[fresh.id]})).outcome,'ok')
  assert.equal(goalForTask(pack,id)?.state,'waiting')
  pack.run('update operations set state=? where id=?','completed',op)
  pack.run('insert into kit_exposure values(?,?,?,0)',agent.run,agent.member,'fixture-source')
  pack.run('insert into kit_epoch values(?,?,1)',agent.member,'fixture-source')
  assert.equal((await invoke(pack,agent,'work.proof',{...verdict,evidence:[fresh.id]})).outcome,'stale')
  assert.equal(goalForTask(pack,id)?.state,'waiting')
  const rechecked = principal(resumed)
  const recheckedRead = await invoke(pack,rechecked,'pack.query',{sql:'select 1 as fixture_marker_count'})
  for (let i=0;i<2;i++) {
    const proof = await invoke(pack,rechecked,'work.proof',{...verdict,evidence:[recheckedRead.id]})
    assert.equal(proof.outcome,'ok',proof.summary)
  }
  assert.equal(pack.one("select count(*) n from events where task=? and kind='goal_evidence'",id).n,1)
  assert.equal(goalForTask(pack,id)?.state,'waiting')
  pack.tx(() => pack.finish(resumed,finishOwnerGoalTurn(pack,id)))
  for (let i=0;i<selfCheckLimit;i++) {
    const check = pack.claim()!
    assert.equal(check.id,id)
    pack.tx(() => pack.finish(check,finishOwnerGoalTurn(pack,id)))
  }
  assert.equal(pack.one('select state from tasks where id=?',id).state,'blocked')
  assert.equal(pack.claim(),undefined)
})

test('a watch delays its first check, starts early on a GitHub change and checks on the light tier', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-watch-cadence-'))
  const pack = new Pack(dir,randomUUID(),'Watch cadence')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('Tally','Watch operations','T',{provider:'ollama',model:'fixture'})
  const member = pack.one('select owner from threads where id=?',thread).owner
  const github = randomUUID()
  pack.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,'example/repo',7,'https://github.com/example/repo/pull/7','[]','{}','watching',1,1)`,github,member,thread)
  const before = Date.now()
  async function start(text:string, input:Row) {
    pack.message(thread,text)
    const task = pack.claim()!
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
    const started = await invoke(pack,agentPrincipal(pack,task,run),'work.watch',{action:'start',condition:'Release verified',...input})
    assert.equal(started.outcome,'ok',started.summary)
    pack.finish(task,'completed')
    return (started.data as Row).watches[0]
  }
  const defaulted = await start('Watch the default release.',{title:'Default'})
  const clamped = await start('Watch the eager release.',{title:'Eager',everyMinutes:1})
  const linked = await start('Watch the PR and check when it changes.',{title:'Linked',githubWatch:github})
  const after = Date.now()
  const delay = (watch:Row, minutes:number) => {
    assert.ok(watch.nextAt >= before+minutes*60_000 && watch.nextAt <= after+minutes*60_000, String(watch.nextAt))
  }
  assert.equal(defaulted.everyMinutes,workWatchDefaultMinutes)
  delay(defaulted,10)
  assert.equal(clamped.everyMinutes,workWatchMinimumMinutes)
  delay(clamped,5)
  assert.equal(linked.everyMinutes,10)
  delay(linked,10)
  const now = after
  assert.equal(dispatchChatRoutine(pack,now+60_000),undefined)
  wakeWorkWatchesFromGitHub(pack,github,now+60_000)
  assert.equal(chatRoutineList(pack,thread,linked.id)[0].nextAt,now+60_000)
  assert.equal(chatRoutineList(pack,thread,defaulted.id)[0].nextAt,defaulted.nextAt)

  const tick = dispatchChatRoutine(pack,now+60_000)!
  assert.equal(pack.one('select routine from chat_routine_ticks where task=?',tick).routine,linked.id)
  assert.equal(requestedTier(pack,tick),'auto')
  assert.equal(taskTier(pack,tick,'ollama'),'light')
  assert.equal(taskTier(pack,tick,'codex-account'),'light')
  setLightModel(pack,'codex-account','gpt-light')
  assert.equal(taskTier(pack,tick,'codex-account'),'light')
  assert.equal(lightBinding(pack,{provider:'codex-account',model:'gpt-6.2-sol'}).model,'gpt-light')
  assert.equal(chatRoutineList(pack,thread,linked.id)[0].nextAt,null)
  pack.finish(pack.claim()!,'completed')

  pack.message(thread,'Send me a joke every hour.')
  const request = pack.claim()!
  const run = randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,request.id,'{}')
  const routine = await invoke(pack,agentPrincipal(pack,request,run),'routine.chat',{action:'start',everyMinutes:60,instruction:'Tell a joke.'})
  assert.equal(routine.outcome,'ok',routine.summary)
  pack.finish(request,'completed')
  pack.run('update chat_routines set next_at=? where id in (?,?)',now+3*3600_000,defaulted.id,clamped.id)
  const plain = dispatchChatRoutine(pack,Date.now()+3600_000)!
  assert.equal(pack.one('select routine from chat_routine_ticks where task=?',plain).routine,(routine.data as Row).routines[0].id)
  assert.equal(requestedTier(pack,plain),undefined)
})

test('a watch that nothing can wake stops after three days, and one a pull request can still wake stays', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-watch-idle-'))
  const pack = new Pack(dir,randomUUID(),'Watch idle')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('Tally','Watch operations','T',{provider:'ollama',model:'fixture'})
  const member = pack.one('select owner from threads where id=?',thread).owner
  const pull = (number:number) => {
    const id = randomUUID()
    pack.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,'example/repo',?,?,'[]','{}','watching',1,1)`,id,member,thread,number,'https://github.com/example/repo/pull/'+number)
    return id
  }
  const open = pull(7), merged = pull(8)
  async function start(title:string, input:Row = {}) {
    pack.message(thread,'Watch '+title)
    const task = pack.claim()!
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
    const started = await invoke(pack,agentPrincipal(pack,task,run),'work.watch',{action:'start',title,condition:'Release verified',...input})
    assert.equal(started.outcome,'ok',started.summary)
    pack.finish(task,'completed')
    const id = (started.data as Row).watches[0].id as string
    // Every watch has had its first check and is now waiting to be woken.
    pack.run('update chat_routines set next_at=null where id=?',id)
    return id
  }
  const alone = await start('nothing behind it')
  const closed = await start('a merged pull request',{githubWatch:merged})
  const live = await start('an open pull request',{githubWatch:open})
  const asked = await start('the owner just asked for a check')
  const scheduled = await start('a check still to come')
  pack.run("update github_watches set status='finished' where id=?",merged)
  const now = Date.now(), day = 86_400_000
  pack.run('update chat_routines set next_at=? where id=?',now+day,scheduled)
  const status = (id:string) => chatRoutineList(pack,thread,id)[0].status

  assert.equal(endIdleWorkWatches(pack,now+2*day),0,'two days is not long enough')
  checkWorkWatchNow(pack,asked,thread,now+4*day)
  assert.equal(endIdleWorkWatches(pack,now+4*day),2)
  assert.deepEqual([alone,closed,live,asked,scheduled].map(status),['stopped','stopped','watching','scheduled','scheduled'])
  assert.equal(endIdleWorkWatches(pack,now+4*day),0,'it stops each one once')
  assert.throws(() => checkWorkWatchNow(pack,alone,thread,now+4*day),/no longer active/)
})
