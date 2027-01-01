import { checkForWake } from '../server/wake.ts'
import { settleBabysittingQuestions } from '../runtime/unanswered-questions.ts'
import { setPackPolling, packPolling, pollDelay } from '../runtime/apps/watch-policy.ts'
import { githubRead, GithubReadError } from '../runtime/apps/github-read.ts'
import { feedbackNote } from '../runtime/apps/pr-observation.ts'
import { verifyRepairContract } from '../runtime/toolkit/review-suite.ts'
import { observeCare, recordUnreportedCare, finishBehaviorDecision, resumeBehaviorDecision } from "../runtime/apps/watch-care.ts"
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Pack, limits } from '../runtime/store.ts'
import { setSideSessions, startSide } from '../runtime/side-sessions.ts'
import { ownerPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { startPullRequestWatch } from '../runtime/apps/runtime.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import {
  manageWatches,
  chatMergeStatuses,
  dispatchWatch,
  runWatchCheck,
  recoverWatches,
  resumeWatchReads,
  packWatchList,
  packPullRequestWatches,
  setPullRequestWatchMerge,
  setPullRequestWatchPaused,
  stopWatch,
} from '../runtime/github-watches.ts'
import { mergeFor, readPlainly } from './fixtures/owner-reader.ts'
import type { requestOwnerMerge } from '../runtime/github-watches.ts'

test('a paused Pack does not attempt watch writes while another connection has the write lock', t => {
  const dir = mkdtempSync(join(tmpdir(), 'paused-watch-'))
  const p = new Pack(dir, randomUUID(), 'Paused PR desk')
  const writer = new DatabaseSync(join(p.dir, 'state.sqlite'))
  t.after(() => {
    writer.close()
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  p.run('update pack set paused=1')
  writer.exec('begin immediate')
  try {
    assert.equal(dispatchWatch(p), undefined)
  } finally {
    writer.exec('rollback')
  }
})

test('a PR watch pause and resume use the observed revision and never restore merge approval', t => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-watch-pause-'))
  const p = new Pack(dir, randomUUID(), 'PR desk')
  t.after(() => { p.db.close(); rmSync(dir, {recursive:true,force:true}) })
  const thread = p.agent('Tally','Watches pull requests','T',{provider:'ollama',model:'fixture'})
  const member = p.one('select owner from threads where id=?',thread).owner
  const id = randomUUID()
  const snapshot = {kind:'pull_request',state:'OPEN',head:'revision',baseBranch:'main',title:'Review me'}
  p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,'example/repo',21,'https://github.com/example/repo/pull/21','[]',?,'watching',1,999)`,
    id,member,thread,JSON.stringify(snapshot))
  p.run('insert into watch_care(watch) values(?)',id)
  const watch = () => packPullRequestWatches(p).watches[0]
  const beforeApproval = watch().controlRevision!
  p.run('insert into watch_merge(watch,consent,base,detail) values(?,?,?,?)',id,randomUUID(),'main','Checking')
  assert.equal(setPullRequestWatchPaused(p,id,beforeApproval,true,1000),false)
  assert.equal(watch().merge?.enabled,true)
  const approved = watch().controlRevision!
  assert.equal(setPullRequestWatchPaused(p,id,approved,true,1000),true)
  assert.equal(watch().status,'paused')
  assert.equal(watch().next,null)
  assert.equal(p.rows('select 1 from watch_merge where watch=?',id).length,0)
  const paused = watch().controlRevision!
  assert.equal(setPullRequestWatchPaused(p,id,approved,true,2000),false)
  assert.equal(watch().controlRevision,paused)
  assert.equal(setPullRequestWatchPaused(p,id,paused,false,3000),true)
  assert.equal(watch().id,id)
  assert.equal(watch().status,'watching')
  assert.equal(watch().next,3000)
  assert.deepEqual(watch().merge,{enabled:false})
  const watching=watch().controlRevision!
  const generation=p.one('select generation from github_watches where id=?',id).generation
  p.run('insert into watch_live values(?,?,?,?)',id,generation,4000,JSON.stringify({...snapshot,state:'MERGED'}))
  assert.equal(setPullRequestWatchPaused(p,id,watching,true,4001),false)
  assert.equal(watch().controlRevision,undefined)
})

test('phone merge confirmation rejects stale details while enabled approval follows the PR on its target branch', t => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-watch-merge-'))
  const p = new Pack(dir, randomUUID(), 'PR desk')
  t.after(() => { p.db.close(); rmSync(dir, {recursive:true,force:true}) })
  const thread = p.agent('Tally','Watches pull requests','T',{provider:'ollama',model:'fixture'})
  const member = p.one('select owner from threads where id=?',thread).owner
  const id = randomUUID()
  const snapshot = {kind:'pull_request',state:'OPEN',head:'a'.repeat(40),baseBranch:'main',title:'Review me',draft:true}
  p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,'example/repo',21,'https://github.com/example/repo/pull/21','[]',?,'watching',1,999)`,
    id,member,thread,JSON.stringify(snapshot))
  const watch = () => packPullRequestWatches(p).watches[0]
  assert.equal(watch().mergeRevision,undefined)
  p.run('insert into watch_care(watch) values(?)',id)
  const original = watch().mergeRevision!
  const other = randomUUID()
  p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,'example/repo',22,'https://github.com/example/repo/pull/22','[]',?,'watching',0,999)`,
    other,member,thread,JSON.stringify(snapshot))
  p.run('insert into watch_care(watch) values(?)',other)
  assert.equal(setPullRequestWatchMerge(p,other,original,true),false)
  const observe = (head: string, base: string, checked: number) => {
    p.run('insert or replace into watch_live values(?,?,?,?)',id,1,checked,
      JSON.stringify({...snapshot,head,baseBranch:base}))
  }
  observe('b'.repeat(40),'main',2)
  assert.equal(setPullRequestWatchMerge(p,id,original,true),false)
  const newHead = watch().mergeRevision!
  observe('b'.repeat(40),'staging',3)
  assert.equal(setPullRequestWatchMerge(p,id,newHead,true),false)
  const current = watch().mergeRevision!
  p.run('insert into kit_denials values(?,?)',member,'github.pull_request')
  assert.throws(() => setPullRequestWatchMerge(p,id,current,true), /grant/)
  p.run("delete from kit_denials where member=? and resource='github.pull_request'",member)
  assert.equal(watch().merge?.enabled,false)
  assert.equal(setPullRequestWatchMerge(p,id,current,true),true)
  assert.equal(watch().merge?.target,'staging')
  assert.equal(p.one('select detail from watch_merge where watch=?',id).detail,'Queued to mark ready for review')
  assert.equal(setPullRequestWatchMerge(p,id,current,true),false)

  const consent = p.one('select consent from watch_merge where watch=?',id).consent
  p.run('update watch_merge set head=?,detail=? where watch=?','b'.repeat(40),'Prior head result',id)
  assert.equal(watch().merge?.detail,'Prior head result')
  observe('c'.repeat(40),'staging',4)
  assert.equal(watch().head,'c'.repeat(40))
  assert.deepEqual(watch().merge,{enabled:true,target:'staging',detail:null})
  assert.equal(p.one('select consent from watch_merge where watch=?',id).consent,consent)

  const armed = watch().mergeRevision!
  p.run('update watch_merge set consent=? where watch=?',randomUUID(),id)
  assert.equal(setPullRequestWatchMerge(p,id,armed,false),false)
  const replacement = watch().mergeRevision!
  p.run('update pack set paused=1')
  assert.equal(setPullRequestWatchMerge(p,id,replacement,false),true)
  assert.equal(watch().status,'watching')
  assert.equal(watch().merge?.enabled,false)
  assert.equal(setPullRequestWatchMerge(p,id,watch().mergeRevision!,true),false)
})

test('a PR added from Pack Home keeps its selected watcher and can recover a lost response after reopening storage', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-start-pr-watch-'))
  const id = randomUUID()
  let p = new Pack(dir, id, 'PR desk')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const binding = {provider:'ollama' as const, model:'fixture'}
  const thread = p.agent('Tally', 'Watches PRs', 'T', binding)
  const otherThread = p.agent('Scout', 'Tracks bugs', 'S', binding)
  const watcher = p.one('select owner from threads where id=?', thread).owner
  const otherWatcher = p.one('select owner from threads where id=?', otherThread).owner
  let lookups = 0
  const run: typeof invoke = async (pack, c, tool, input) => {
    assert.equal(tool, 'github.watch')
    const data = await manageWatches(pack,c,input as Parameters<typeof manageWatches>[2],async number => {
      lookups++
      const kind = number === 19 ? 'issue' : 'pull_request'
      const state = number === 18 ? 'MERGED' : 'OPEN'
      const url = `https://github.com/example/repo/${kind === 'issue' ? 'issues' : 'pull'}/${number}`
      return {configuredRepository:'example/repo',issues:[{number,url,state,kind,title:`PR ${number}`,labels:[],baseBranch:'main',
        tracking:{providerId:`item-${number}`,repositoryId:'fixture',comments:0,reviews:0,assignees:[],linked:[],failed:[],ci:'SUCCESS'}}]}
    },c.guard)
    return {id:randomUUID(),outcome:'ok',data,summary:'Watch added',artifacts:[],provenance:[],next:null}
  }
  const args = {target:'#32',watcher,requestId:randomUUID()}
  const [first, repeated] = await Promise.all([startPullRequestWatch(p,args,run), startPullRequestWatch(p,args,run)])
  assert.deepEqual(repeated,first)
  assert.equal(lookups,1)
  assert.equal(first.status,'watching')
  assert.equal(first.watcher,'Tally')
  assert.equal(first.managed,true)
  assert.deepEqual({...p.one('select id,member,thread from github_watches')},{id:first.watchId,member:watcher,thread})
  assert.equal(p.one('select count(*) n from watch_care').n,1)

  p.db.close()
  p = new Pack(dir,id)
  assert.deepEqual(await startPullRequestWatch(p,args,run),first)
  assert.equal(lookups,1)
  await assert.rejects(startPullRequestWatch(p,{...args,target:'#18'},run),/already used/)
  await assert.rejects(startPullRequestWatch(p,{...args,watcher:otherWatcher,requestId:randomUUID()},run),/already has a watch owned by Tally/)
  await assert.rejects(startPullRequestWatch(p,{...args,target:'#19',requestId:randomUUID()},run),/Choose a GitHub pull request/)
  const finished = await startPullRequestWatch(p,{...args,target:'#18',requestId:randomUUID()},run)
  assert.equal(finished.status,'finished')
  assert.equal(finished.managed,false)
  assert.equal(p.one('select count(*) n from github_watches').n,2)
  assert.equal(p.one('select count(*) n from watch_care').n,1)
})

test('the Pack PR desk uses current observations and only counts requirements for their head', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-pr-desk-'))
  const p = new Pack(dir, randomUUID(), 'PR desk')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Tally', 'Watches PRs', 'T', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const checked = Date.now() - 15000
  const next = checked + 60000
  const baseline = {
    kind: 'pull_request', state: 'OPEN', title: 'Retry interrupted uploads', head: 'previous-head',
    baseBranch: 'main', ci: 'PENDING', linked: [], failed: [], totalComments: 0,
    checks: [{name:'Old integration',state:'SUCCESS'}],
    requiredChecks: { head: 'previous-head', base: 'main', checkedAt: checked, complete: true,
      checks: [{ name: 'Integration', state: 'SUCCESS' }], workflows: [] },
  }
  const seed = (number: number, snapshot: Record<string, unknown>, status: string) => {
    const id = randomUUID()
    const path = snapshot.kind === 'issue' ? 'issues' : 'pull'
    p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,'example/repo',?,?,'[]',?,?,?,?)`,
    id, member, thread, number, `https://github.com/example/repo/${path}/${number}`,
    JSON.stringify(snapshot), status, checked, next)
    return id
  }
  const active = seed(32, baseline, 'watching')
  const finished = seed(18, { ...baseline, state: 'MERGED' }, 'stopped')
  const manual = seed(21, baseline, 'watching')
  seed(19, { ...baseline, kind: 'issue' }, 'watching')
  seed(20, baseline, 'consolidated')

  p.run('insert into watch_care(watch) values(?)', active)
  p.run('insert into watch_merge(watch,consent,base,detail,head) values(?,?,?,?,?)',
    active, 'test-consent', 'main', 'Waiting for review', baseline.head)
  const observed = checked + 5000
  const checkLink = 'https://github.com/example/repo/actions/runs/50/job/21'
  const commentLink = 'https://github.com/example/repo/pull/32#issuecomment-14'
  const current = { ...baseline, head: 'current-head', ci: 'FAILURE', failed: ['Integration'], totalComments: 3,
    coverage:'Check details incomplete · Threads complete',
    checks:[{name:'Integration',state:'FAILURE',url:checkLink}, {name:'Typecheck',state:'PENDING'},
      {name:'Unit tests',state:'SUCCESS',url:'https://example.net/private'}, {name:'Docs',state:'SKIPPED'}],
    latestComment:{url:commentLink,by:'reviewer',at:'2026-04-04T10:00:00Z'},
    latestReview:{url:'https://github.com/example/repo/pull/32#pullrequestreview-15',by:'bot',at:'',emptyReview:true},
    latestInline:{url:'https://github.com/example/repo/pull/18#discussion_r20',by:'other',at:''},
  }
  p.run('insert into watch_live values(?,?,?,?)', active, 1, observed, JSON.stringify(current))

  const desk = packPullRequestWatches(p)
  assert.deepEqual(new Set(desk.watches.map(watch => watch.id)), new Set([active, finished, manual]))
  assert.deepEqual(desk.watches.find(row => row.id === manual)?.merge, {enabled:false})
  assert.equal(desk.watches.find(row => row.id === finished)?.merge, undefined)
  const watch = desk.watches.find(row => row.id === active)!
  assert.equal(watch.checked, observed)
  assert.equal(watch.head, 'current-head')
  assert.equal(watch.comments, 3)
  assert.deepEqual(watch.failed, ['Integration'])
  assert.deepEqual(watch.checkCounts, {attention:1,pending:1,passed:1,other:1})
  assert.equal(watch.observation, undefined)
  const withEvidence = packPullRequestWatches(p,active).watches
  assert.equal(withEvidence.find(row => row.id === manual)?.observation, undefined)
  assert.deepEqual(withEvidence.find(row => row.id === active)?.observation, {
    checkCoverage:'Check details incomplete',
    checks:[{name:'Integration',state:'FAILURE',result:'attention',url:checkLink},
      {name:'Typecheck',state:'PENDING',result:'pending'}, {name:'Unit tests',state:'SUCCESS',result:'passed'},
      {name:'Docs',state:'SKIPPED',result:'other'}],
    feedback:[{kind:'comment',author:'reviewer',at:'2026-04-04T10:00:00Z',url:commentLink}],
  })
  assert.equal(watch.required, undefined)
  assert.deepEqual(watch.merge, {enabled:true,target:'main',detail:null})
  assert.equal(watch.care?.summary, 'Checking merge requirements')
  assert.equal(desk.watches.find(row => row.id === finished)?.next, null)

  const task = dispatchWatch(p, Date.now(), active)
  assert.ok(task)
  assert.equal(packPullRequestWatches(p).watches.find(row => row.id === active)?.pollState, 'queued')
  assert.equal(dispatchWatch(p, Date.now(), active), undefined)
  p.run('update github_watches set generation=2 where id=?', active)
  const changed = packPullRequestWatches(p).watches.find(row => row.id === active)!
  assert.equal(changed.checked, checked)
  assert.deepEqual(changed.checkCounts, {attention:0,pending:0,passed:1,other:0})
  assert.equal(packPullRequestWatches(p,active).watches.find(row => row.id === active)?.observation?.feedback.length, 0)
  assert.deepEqual(changed.required, {
    met: 1, total: 1, checks: [{name:'Integration',state:'SUCCESS',met:true}],
  })
  assert.deepEqual(changed.merge, {enabled:true,target:'main',detail:'Waiting for review'})
  assert.equal(changed.care?.summary, 'Waiting for review')
  assert.equal(changed.pollState, null)
  p.run('update pack set paused=1')
  assert.deepEqual(packPullRequestWatches(p).watches.find(row => row.id === active)?.merge,
    {enabled:true,target:'main',detail:null})
})

test('repeated behavior repairs verify their requirement against the target branch or PR description', async () => {
  const contract = 'Keep the existing display order.'
  const pr = {body:'Requirements\n'+contract,base:{sha:'a'.repeat(40)}}
  const fix = {kind:'behavior' as const,source:'tests/order.test.ts',contractQuote:contract,
    whenUncertain:'retain order',supportedTest:'existing',restrictedTest:'new',ciManifest:'ci.json',ciScript:'test'}
  const file = async (route:string) => {
    assert.equal(route,'contents/tests/order.test.ts?ref='+pr.base.sha)
    return {type:'file',encoding:'base64',size:contract.length,content:Buffer.from(contract).toString('base64')}
  }
  await verifyRepairContract(fix,pr,file,true)
  await assert.rejects(verifyRepairContract(fix,pr,async()=>({}),true),/on the target branch/)
  await assert.rejects(verifyRepairContract({...fix,contractQuote:'A new rule from this patch'},pr,file,true),/absent/)
  await verifyRepairContract({...fix,source:'pr-description'},pr,async()=>assert.fail(),true)
})

test('an owner merge request for a selected PR restores managed care and repeat starts preserve it', async () => {
  const dir = mkdtempSync(join(tmpdir(),'chat-watch-merge-')), p = new Pack(dir,randomUUID(),'Chat')
  try {
    const thread = p.agent('Triage','Watch','T',{provider:'ollama',model:'fixture'})
    const c = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url = 'https://github.com/org/repo/pull/42'
    const issue = {number:42,url,state:'OPEN',kind:'pull_request',baseBranch:'staging',title:'Example',
      labels:[],tracking:{providerId:'pr42',repositoryId:'repo',head:'a'.repeat(40),comments:0,reviews:0,linked:[],failed:[],assignees:[]}}
    const start = (options:Record<string,unknown>) => manageWatches(p,c,{action:'start',target:url,...options},
      async()=>({configuredRepository:'org/repo',issues:[issue]}),c.guard)
    await start({})
    const task = (text:string) => {
      const id = p.message(thread,text)
      p.run("update events set body=json_set(body,'$.appContext',json(?)) where task=? and author='owner'",
        JSON.stringify({source:'GitHub',id:'github:pr42',url}),id)
      return p.one('select * from tasks where id=?',id)
    }
    readPlainly(p)
    for (const message of ['what is left on it?', 'do not merge it', 'merge #77'])
      assert.equal(await mergeFor(p,task(message),url),undefined)
    assert.equal(p.rows('select * from watch_merge').length,0)
    const ownerTask = task('yo merge it for me')
    const reply = await mergeFor(p,ownerTask,url)
    assert.match(reply!.text,/Merge when ready is on.*staging/)
    assert.equal(chatMergeStatuses(p)[thread][0].base,'staging')
    const policy = p.one('select * from watch_merge')
    assert.equal(policy.base,'staging')
    assert.equal(p.one('select minutes from watch_details').minutes,1)
    const repeat = await start({care:false,minutes:15})
    assert.ok('care' in repeat.watches[0] && repeat.watches[0].care === true)
    assert.equal(repeat.watches[0].minutes,1)
    assert.deepEqual(p.one('select * from watch_merge'),policy)
    assert.deepEqual(await mergeFor(p,ownerTask,url),reply)
    p.run('delete from watch_merge')
    assert.equal(chatMergeStatuses(p)[thread][0].monitoring,'Merge when ready off')
    assert.match((await mergeFor(p,ownerTask,url))!.text,/turned off/)
    assert.equal(p.rows('select * from watch_merge').length,0)
    assert.match((await mergeFor(p,task('Please merge PR #42 when ready.'),url))!.text,/staging/)
  } finally {p.db.close();rmSync(dir,{recursive:true,force:true})}
})

test('an explicit owner merge request registers a missing PR watch once', async t => {
  const dir = mkdtempSync(join(tmpdir(),'chat-watch-first-merge-'))
  const p = new Pack(dir,randomUUID(),'Chat')
  t.after(() => {p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = p.agent('Tally','Maintains PR watches','T',{provider:'ollama',model:'fixture'})
  const owner = p.one('select owner from threads where id=?',thread).owner
  const url = 'https://github.com/org/repo/pull/42'
  const issue = {number:42,url,state:'OPEN',kind:'pull_request',baseBranch:'main',title:'Example',labels:[],
    tracking:{providerId:'pr42',repositoryId:'repo',head:'a'.repeat(40),draft:false,comments:0,reviews:0,linked:[],failed:[],assignees:[]}}
  let reads = 0
  const read: NonNullable<Parameters<typeof requestOwnerMerge>[4]> = async (_p,c,tool,args) => {
    assert.equal(c.member,owner)
    assert.equal(tool,'github.issues')
    assert.deepEqual(args,{number:42,expectedRepository:'org/repo'})
    reads++
    return {configuredRepository:'org/repo',issues:[issue]} as Awaited<ReturnType<typeof read>>
  }
  const claim = (text: string) => {
    const id = p.message(thread,text)
    const task = p.claim()!
    assert.equal(task.id,id)
    return task
  }
  readPlainly(p)
  const unasked = claim('What is left on PR '+url+'?')
  assert.equal(await mergeFor(p,unasked,url,read),undefined)
  assert.equal(p.rows('select * from github_watches').length,0)
  p.finish(unasked,'completed')
  const wrong = claim('Merge pull request '+url+' into staging when ready.')
  assert.equal(await mergeFor(p,wrong,url,read),undefined)
  assert.equal(p.rows('select * from github_watches').length,0)
  p.finish(wrong,'completed')

  const cancelled = claim('Merge '+url+' into main when ready.')
  const controller = new AbortController()
  await assert.rejects(mergeFor(p,cancelled,url,async (...args: Parameters<typeof read>)=>{
    const reply = await read(...args)
    controller.abort()
    return reply
  },controller.signal),{name:'AbortError'})
  assert.equal(p.rows('select * from github_watches').length,0)
  p.finish(cancelled,'completed')

  const instruction = claim('Merge PR '+url+' into main when ready.')
  const reply = await mergeFor(p,instruction,url,read)
  assert.match(reply!.text,/Merge when ready is on.*into .main./)
  assert.equal(reads,5)
  const watch = p.one('select * from github_watches')
  const policy = p.one('select * from watch_merge')
  assert.deepEqual([watch.url,watch.thread,watch.member,policy.watch,policy.base],[url,thread,owner,watch.id,'main'])
  assert.equal(p.one('select count(*) count from watch_events where watch=? and stamp like ?',watch.id,'owner-merge:%').count,1)
  assert.deepEqual(await mergeFor(p,instruction,url,read),reply)
  assert.equal(reads,5)
  assert.deepEqual(p.one('select * from watch_merge'),policy)
  assert.equal(p.rows('select * from github_watch_checks').length,0)
})

test('the owner can move a notify-only PR watch to the named merge agent without duplicating it', async t => {
  const dir = mkdtempSync(join(tmpdir(),'chat-merge-notify-handoff-'))
  const p = new Pack(dir,randomUUID(),'Watched PRs')
  t.after(() => {p.db.close();rmSync(dir,{recursive:true,force:true})})
  const binding = {provider:'ollama' as const,model:'fixture'}
  const bolt = p.agent('Bolt','Builds PRs','B',binding)
  const tally = p.agent('Tally','Merges PRs','T',binding)
  const boltId = p.one('select owner from threads where id=?',bolt).owner
  const tallyId = p.one('select owner from threads where id=?',tally).owner
  const boltOwner = ownerPrincipal(p,boltId)
  const tallyOwner = ownerPrincipal(p,tallyId)
  const url = (n: number) => 'https://github.com/org/repo/pull/' + n
  let reads = 0
  const lookup = async (number: number) => ({configuredRepository:'org/repo',issues:[{
    number,url:url(number),state:'OPEN',kind:'pull_request',baseBranch:'main',title:'Example',labels:[],
    tracking:{providerId:'pr'+number,repositoryId:'repo',head:'a'.repeat(40),draft:true,comments:0,reviews:0,linked:[],failed:[],assignees:[]},
  }]})
  const read: NonNullable<Parameters<typeof requestOwnerMerge>[4]> = async (_p,c,tool,args) => {
    assert.equal(c.member,tallyId)
    assert.equal(tool,'github.issues')
    reads++
    return await lookup(args.number) as Awaited<ReturnType<typeof read>>
  }
  await manageWatches(p,boltOwner,{action:'start',target:url(41),care:false},lookup,()=>{})
  await manageWatches(p,boltOwner,{action:'start',target:url(42),care:true},lookup,()=>{})
  const before = p.one('select * from github_watches where number=41')
  await assert.rejects(manageWatches(p,tallyOwner,{action:'start',target:url(41),watcher:tallyId},lookup,()=>{}),/owned by Bolt/)
  assert.equal(p.one('select member from github_watches where id=?',before.id).member,boltId)

  readPlainly(p)
  const claim = (number: number) => {
    const id = p.message(tally,'Merge '+url(number)+' into main when ready.')
    const task = p.claim()!
    assert.equal(task.id,id)
    return task
  }
  const managed = claim(42)
  // A babysat watch keeps its holder; the owner's approval only turns on merging there.
  assert.match(String((await mergeFor(p,managed,url(42),read))?.text),/PR #42.* into `main`/)
  assert.equal(p.one('select member from github_watches where number=42').member,boltId)
  p.finish(managed,'completed')

  const task = claim(41)
  const reply = await mergeFor(p,task,url(41),read)
  assert.match(reply!.text,/Merge when ready is on/)
  assert.deepEqual(reply!.ids,[before.id])
  const current = p.one('select * from github_watches where id=?',before.id)
  assert.deepEqual([current.member,current.thread,current.generation],[tallyId,tally,before.generation+1])
  assert.equal(p.rows('select * from github_watches where number=41').length,1)
  assert.equal(p.one('select thread from watch_subscribers where watch=?',before.id).thread,bolt)
  const policy = p.one('select * from watch_merge where watch=?',before.id)
  assert.deepEqual(await mergeFor(p,task,url(41),read),reply)
  assert.deepEqual(p.one('select * from watch_merge where watch=?',before.id),policy)
  assert.equal(reads,4,'read once to decide and once to register, and not again for a repeat')
})

test('one chat request queues all open PR watches in the current repository', async (t) => {
  const dir = mkdtempSync(join(tmpdir(),'chat-merge-all-'))
  const p = new Pack(dir,randomUUID(),'Chat')
  t.after(() => {p.db.close();rmSync(dir,{recursive:true,force:true})})
  const binding = {provider:'ollama' as const,model:'fixture'}
  const thread = p.agent('Rivet','Watch','R',binding)
  const other = p.agent('Reviewer','Watch','V',binding)
  async function start(session: string, number: number, kind = 'pull_request') {
    const owner = ownerPrincipal(p,p.one('select owner from threads where id=?',session).owner)
    const url = `https://github.com/org/repo/${kind === 'pull_request' ? 'pull' : 'issues'}/${number}`
    await manageWatches(p,owner,{action:'start',target:url},async()=>({configuredRepository:'org/repo',issues:[{
      number,url,kind,state:'OPEN',baseBranch:'main',title:'Watch '+number,labels:[],
      tracking:{providerId:'item'+number,repositoryId:'repo',head:'a'.repeat(40),comments:0,reviews:0,linked:[],failed:[],assignees:[]},
    }]}),owner.guard)
  }
  await start(thread,35)
  await start(thread,36)
  await start(thread,37,'issue')
  await start(other,38)
  const task = (text: string) => p.one('select * from tasks where id=?',p.message(thread,text))
  readPlainly(p)
  assert.equal(await mergeFor(p,task('What is left on the PRs?'),'#35'),undefined)
  const command = task('son merge all of the prs rn please')
  for (const n of [35,36]) {
    const first = await mergeFor(p,command,'#'+n)
    assert.match(first!.text,new RegExp('PR #'+n+'.*into `main`'))
    assert.deepEqual(await mergeFor(p,command,'#'+n),first)
  }
  assert.deepEqual(p.rows('select number from watch_merge m join github_watches w on m.watch=w.id order by number').map(w=>w.number),[35,36])
  const both = task('Please merge PRs #35 and #36 now.')
  for (const n of [35,36]) assert.match((await mergeFor(p,both,'#'+n))!.text,new RegExp('PR #'+n))
  assert.ok(await mergeFor(p,task('Please merge PR #35 when ready.'),'#35'))
  const initial = chatMergeStatuses(p)[thread]
  assert.deepEqual(initial.map(row=>row.number),[35,36])
  assert.equal(chatMergeStatuses(p)[other],undefined)
  const observe = (text: string, at: number) => {
    p.run("update github_watches set checked=?,snapshot=json_set(snapshot,'$.head','test') where number=35",at)
    p.run("update watch_merge set head='test',detail=? where watch=(select id from github_watches where number=35)",text)
    return chatMergeStatuses(p)[thread]
  }
  observe('A: Waiting for required checks.',100)
  const b = observe('B: Waiting for a review.',200)
  const repeat = observe('B: Waiting for a review.',300)
  assert.equal(repeat[0].checked,300)
  assert.deepEqual(repeat[0].descriptions,b[0].descriptions)
  const c = observe('C: Waiting for the current repair.',400)
  assert.deepEqual(c[0].descriptions.slice(initial[0].descriptions.length).map(entry=>entry.text),[
    'A: Waiting for required checks.', 'B: Waiting for a review.', 'C: Waiting for the current repair.',
  ])
  assert.equal(c[0].url,'https://github.com/org/repo/pull/35')
  assert.equal(c[0].base,'main')
  assert.equal(c[0].state,'open')
  assert.deepEqual(c[1],initial[1])
  p.run("update github_watches set status='paused' where number=35")
  assert.equal(chatMergeStatuses(p)[thread][0].monitoring,'Paused')
  p.run("update github_watches set status='finished',snapshot=json_set(snapshot,'$.state','MERGED') where number=35")
  const merged = chatMergeStatuses(p)[thread][0]
  assert.equal(merged.state,'merged')
  assert.equal(merged.monitoring,'Complete')
  assert.match(merged.descriptions.at(-1)!.text,/merged/)

  const numbers = [606,609,615,622,657]
  for (const n of numbers) await start(thread,n)
  const questionTask = task('What is the status of PR #657?')
  const choices = ['Merge #657 when ready', 'Don’t queue a merge']
  for (const choice of [...choices].reverse()) {
    const id = p.askOwner(questionTask, 'Should I queue PR #657 to merge?', choices)
    p.run("update tasks set state='waiting_for_input' where id=?",questionTask.id)
    const card = p.one('select *, ? as thread from cards where id=?',thread,id)
    assert.deepEqual(JSON.parse(card.scope).answers,choices)
    p.answerAssignmentQuestion(card,choice)
    assert.throws(()=>p.answerAssignmentQuestion(card,choice), /already closed/)
    const submitted = p.one('select state,answer from cards where id=?',id)
    assert.equal(submitted.state,'submitted')
    assert.deepEqual(JSON.parse(submitted.answer),{answer:choice})
    assert.equal(p.rows("select id from events where json_extract(body,'$.request')=?",id).length,1)
    const queued = await mergeFor(p,questionTask,'#657')
    if (choice === choices[0]) assert.match(queued!.text,/PR #657.*into `main`/)
    else assert.equal(queued,undefined)
  }
  const resumed = task('please merge everything')
  const answer = (text:string) => {
    const id = p.askOwner(resumed,'Which watches should merge when ready?')
    p.run("update tasks set state='waiting_for_input' where id=?",resumed.id)
    p.answerAssignmentQuestion({...p.one('select * from cards where id=?',id),thread},text)
  }
  answer('Merge #606, #609, #615, #622, and #657 when ready')
  for (const n of numbers) assert.ok(await mergeFor(p,resumed,'#'+n))
  assert.deepEqual(p.rows("select w.number from watch_events r join github_watches w on w.id=r.watch join events e on r.stamp='owner-merge:'||e.id where e.task=? order by w.number",resumed.id).map(w=>w.number),numbers)
  answer('Do not merge any more PRs')
  assert.equal(await mergeFor(p,resumed,'#606'),undefined)
})

test('personal watches persist, coalesce checks and notify only for changes, failures, recovery and closure', async () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-watch-'))),
    id = randomUUID()
  let p = new Pack(path, id, 'Demo')
  try {
    const add = (name: string) =>
      p.one(
        'select owner from threads where id=?',
        p.agent(name, 'Engineering', 'E', {
          provider: 'ollama',
          model: 'fixture',
        }),
      ).owner
    const member = add('Dev'),
      other = add('Reviewer'),
      c = ownerPrincipal(p, member)
    const tracking = {
      ci: 'SUCCESS',
      draft: false,
      head: 'a'.repeat(40),
      linked: [] as string[],
      review: '',
      reviews: 0,
      comments: 1,
      mergeable: 'MERGEABLE',
      failed: [] as string[],
      assignees: [] as string[],
    }
    const item = {
      number: 42,
      kind: 'pull_request',
      url: 'https://github.com/org/repo/pull/42',
      title: 'Resume work',
      labels: ['runtime'],
      state: 'OPEN',
      tracking,
    }
    const lookup = async (n: number, repo?: string) => {
      assert.equal(n, 42)
      if (repo) assert.equal(repo.toLowerCase(), 'org/repo')
      return { issues: [item], configuredRepository: 'org/repo' }
    }
    const start = () =>
      manageWatches(
        p,
        c,
        { action: 'start', target: item.url + '/files?diff=split#welcome' },
        lookup,
        c.guard,
      )
    assert.equal((await start()).watches[0]?.summary, 'open · CI success')
    await start()
    const [w] = packWatchList(p)
    assert.equal(packWatchList(p).length, 1)
    assert(!dispatchWatch(p, w.next! - 1))
    tracking.ci='PENDING'
    assert.equal((await start()).watches[0].summary,'open · CI pending')
    tracking.ci='SUCCESS'
    item.state='MERGED'
    const terminal=(await start()).watches[0]
    assert.equal(terminal.status,'finished')
    assert.match(terminal.summary,/merged/)
    assert.equal(terminal.next,null)
    assert.equal(packWatchList(p)[0].status,'finished')
    item.state='OPEN'
    await start()
    const list = await invoke(p, ownerPrincipal(p, other), 'github.watch', {
      action: 'list',
    })
    assert.deepEqual(list.data, { watches: [], truncated: false })
    const reviewer = ownerPrincipal(p, other)
    p.run('insert into watch_subscribers values(?,?)', w.id, p.one('select id from threads where owner=?', other).id)
    const stop = () => invoke(p, reviewer, 'github.watch', { action: 'stop', target: item.url })
    type Watches = { watches: { status: string }[] }
    assert.equal(((await invoke(p, reviewer, 'github.watch', { action: 'list' })).data as Watches).watches.length, 1)
    assert.equal(((await stop()).data as Watches).watches[0]?.status, 'stopped')
    assert.equal(packWatchList(p)[0].status, 'stopped')
    p.run('delete from watch_subscribers where watch=?', w.id)
    await start()
    assert.deepEqual(((await stop()).data as Watches).watches, [])
    const shared = { ...c, privateAccess: false }
    assert(sessionAllows(shared, 'github.watch'))
    const care = {...c,care:{watch:w.id,url:item.url,task:c.root}}
    assert(sessionAllows(care,'desktop.verify'))
    assert.equal(sessionAllows({...care,privateAccess:false},'desktop.verify'),false)
    assert.equal(sessionAllows(care,'computer.run'),false)
    assert.equal((await invoke(p,shared,'github.watch',{action:'stop',target:item.url})).outcome,'denied')
    let failure = false
    const read: typeof invoke = async (_p, principal, tool, args) => {
      principal.guard()
      assert.equal(principal.member, member)
      assert.equal(principal.actor, 'agent')
      assert.equal(tool, 'github.issues')
      assert.deepEqual(args, { number: 42, expectedRepository: 'org/repo' })
      return {
        id: 'fixture',
        outcome: failure ? 'failed' : 'ok',
        summary: failure ? 'Check GitHub access.' : 'OK',
        data: failure ? null : await lookup(42),
        provenance: [],
        artifacts: [],
        next: null,
      }
    }
    const running = (task: string) => {
      p.run(
        "update tasks set state='running',epoch=epoch+1,started=? where id=?",
        Date.now(),
        task,
      )
      return p.one('select * from tasks where id=?', task)
    }
    async function poll() {
      const task = dispatchWatch(p, Date.now(), w.id)!
      assert.ok(task)
      assert(!dispatchWatch(p, Date.now(), w.id))
      await runWatchCheck(p, running(task), new AbortController().signal, read)
    }
    const messages = () =>
      p
        .rows("select body from events where kind='text' order by rowid")
        .map((x) => JSON.parse(x.body).text)
    await poll()
    assert.deepEqual(messages(), [])
    tracking.ci = 'FAILURE'
    tracking.failed = ['unit']
    tracking.review = 'CHANGES_REQUESTED'
    tracking.comments++
    await poll()
    await poll()
    assert.equal(messages().length, 1)
    assert.match(
      messages()[0],
      /CI failure \(unit\).*changes requested.*new comment/,
    )
    const previousCount = messages().length
    const note = (id: string, mine = false) => ({id, by:mine?'me':'nova', mine, at:'2026-12-01T19:00:00Z',url:item.url+'#issuecomment-'+id})
    // An upgraded watch adopts existing comment identities without notifying about old feedback.
    Object.assign(tracking,{latestComment:note('11'), latestReview:null, latestInline:null,threads:0})
    await poll()
    assert.equal(messages().length, previousCount)
    const review = {id:'rv1',url:item.url+'#pullrequestreview-100',state:'COMMENTED',body:'',author:{login:'review-bot'}}
    Object.assign(tracking,{reviews:tracking.reviews+1, latestReview:feedbackNote(review)})
    await poll()
    assert.equal(messages().length,previousCount)
    assert.equal(feedbackNote({...review,body:'Please update the changelog.'})?.emptyReview,undefined)
    Object.assign(tracking,{comments:tracking.comments+1, latestComment:note('12')})
    await poll()
    assert.match(messages().at(-1), /new comment from @nova.*View feedback/)
    const firstFeedback = p.one('select event from watch_feedback where watch=?',w.id).event
    await poll()
    assert.equal(messages().length, previousCount+1)
    Object.assign(tracking,{comments:tracking.comments+1, latestComment:note('13',true)})
    await poll()
    assert.equal(messages().length, previousCount+1)
    Object.assign(tracking,{latestInline:note('14'),threads:1})
    await poll()
    assert.match(messages().at(-1),/new inline reply from @nova.*1 unresolved review thread/)
    assert(p.one('select event from watch_feedback where watch=?',w.id).event>firstFeedback)
    const beforeFailure=messages().length
    failure = true
    await poll()
    await poll()
    assert.equal(messages().length, beforeFailure+1)
    failure = false
    await poll()
    assert.match(messages().at(-1), /checks resumed/)
    const interrupted = dispatchWatch(p, Date.now(), w.id)!
    running(interrupted)
    p.db.close()
    p = new Pack(path, id)
    recoverWatches(p)
    assert.equal(
      p.one('select state from tasks where id=?', interrupted).state,
      'queued',
    )
    item.state = 'MERGED'
    await runWatchCheck(
      p,
      running(interrupted),
      new AbortController().signal,
      read,
    )
    assert.match(messages().at(-1), /merged.*Watch complete/)
    assert.equal(packWatchList(p)[0].status, 'finished')
    assert(!dispatchWatch(p, Date.now(), w.id))
    item.state = 'OPEN'
    await manageWatches(
      p,
      ownerPrincipal(p, member),
      { action: 'start', target: '#42' },
      lookup,
      () => {},
    )
    const retiring = running(dispatchWatch(p, Date.now(), w.id)!)
    await runWatchCheck(
      p,
      retiring,
      new AbortController().signal,
      async (...args) => {
        const result = await read(...args)
        stopWatch(p, w.id)
        return result
      },
    )
    assert.equal(packWatchList(p)[0].status, 'stopped')
    assert.equal(messages().length, beforeFailure+3)
    await manageWatches(
      p,
      ownerPrincipal(p, member),
      { action: 'start', target: 'ORG/Repo#42' },
      lookup,
      () => {},
    )
    p.run(
      'insert into kit_denials(member,resource) values(?,?)',
      member,
      'github.watch',
    )
    await poll()
    assert.equal(packWatchList(p)[0].status, 'stopped')
    assert.match(messages().at(-1), /Access is unavailable/)
    assert.equal(
      (
        await invoke(p, ownerPrincipal(p, other), 'github.watch', {
          action: 'start',
          target: 'https://evil.test/org/repo/issues/42',
        })
      ).outcome,
      'failed',
    )
    const issueOwner = ownerPrincipal(p, other)
    item.kind = 'issue'
    item.url = 'https://github.com/org/repo/issues/42'
    await manageWatches(
      p,
      issueOwner,
      { action: 'start', target: item.url },
      lookup,
      issueOwner.guard,
    )
    const issue = packWatchList(p).find((row) => row.name === 'Reviewer')!
    tracking.linked = ['#56 open']
    tracking.assignees = ['octocat']
    const checkIssue: typeof invoke = async (_p, principal) => {
      principal.guard()
      assert.equal(principal.member, other)
      return {
        id: 'fixture',
        outcome: 'ok',
        summary: 'OK',
        data: await lookup(42),
        next: null,
        provenance: [],
        artifacts: [],
      }
    }
    await runWatchCheck(
      p,
      running(dispatchWatch(p, Date.now(), issue.id)!),
      new AbortController().signal,
      checkIssue,
    )
    assert.match(messages().at(-1), /assigned to octocat.*linked PRs #56 open/)
    tracking.linked = ['#56 merged']
    item.state = 'CLOSED'
    await runWatchCheck(
      p,
      running(dispatchWatch(p, Date.now(), issue.id)!),
      new AbortController().signal,
      checkIssue,
    )
    assert.match(
      messages().at(-1),
      /closed.*linked PRs #56 merged.*Watch complete/,
    )
  } finally {
    p.db.close()
    rmSync(path, { recursive: true, force: true })
  }
})

test('babysitting takes existing and incoming work once, keeps routine results quiet and cancels on removal', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'watch-care-')))
  const p = new Pack(dir,randomUUID(),'Care proof')
  try {
    const thread = p.agent('Triage','Review fixes','T',{provider:'ollama',model:'fixture'})
    const owner = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url = 'https://github.com/example/demo/pull/8'
    const tracking = {head:'a'.repeat(40),ci:'FAILURE',failed:['unit'],threads:1,review:'',reviews:0,comments:0,
      latestComment:null as null | {id:string,by:string,at:string,url:string,mine:boolean},assignees:[],linked:[],mergeable:'MERGEABLE'}
    const lookup = async () => ({configuredRepository:'example/demo',issues:[{url,number:8,kind:'pull_request',title:'Fix uploads',state:'OPEN',labels:[],tracking}]})
    const start = () => manageWatches(p,owner,{action:'start',target:url,care:true},lookup,owner.guard)
    await start()
    await start()
    const [w] = packWatchList(p)
    const jobs = () => p.rows('select t.* from tasks t join watch_care_jobs j on j.task=t.id where j.watch=? order by t.rowid',w.id)
    assert.equal(jobs().length,1)
    const refused = await invoke(p, owner, 'github.watch', {
      action: 'report', target: url, disposition: 'waiting', missing: 'checks', note: 'Checks are running.',
    })
    assert.equal(refused.outcome, 'denied')
    assert.match(refused.summary, /return your findings to the task that asked/i)
    const first=jobs()[0]
    assert.match(first.input,/review feedback, failing checks/)
    assert.match(String(first.display_title),/^Follow up on PR #\d+: review feedback and failing checks/)
    assert.ok(first.input.includes(url))
    const report = (disposition:string,fields:Record<string,string>={}) => manageWatches(p,
      {...owner,root:first.root,care:{task:first.id,watch:w.id,url}},
      {action:'report',disposition,note:'Checked the current PR.',target:url,...fields},lookup,owner.guard)
    await assert.rejects(report('critical',{impact:'production_outage',evidence:url}),/live read/)
    await assert.rejects(report('handled'), /full review conversation list/)
    Object.assign(tracking,{coverage:'Check details complete · Threads complete'})
    await assert.rejects(report('handled'), /1 unresolved review conversation/)
    await report('waiting',{missing:'checks'})
    const waiting=p.one('select next_work,note from watch_care where watch=?',w.id)
    assert.ok(waiting.next_work<=Date.now()+15*60000)
    p.run("update tasks set state='completed' where id=?",first.id)
    const poll = async () => {
      const task=dispatchWatch(p,Date.now(),w.id)!
      p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?",Date.now(),task)
      await runWatchCheck(p,p.one('select * from tasks where id=?',task),new AbortController().signal,
        async () => ({id:'read',outcome:'ok',summary:'OK',data:await lookup(),next:null,artifacts:[],provenance:[]}))
    }
    await poll()
    assert.equal(jobs().length,1)
    // Identical GitHub state still receives a repair retry with the earlier findings.
    p.run("update watch_care set next_work=0 where watch=?",w.id)
    await poll()
    const retry=jobs()[1]
    const stoppedAt=Date.now()
    recordUnreportedCare(p,retry.id,'The repair was interrupted.',stoppedAt)
    assert.equal(p.one('select next_work from watch_care where task=?',retry.id).next_work,stoppedAt+2*60000)
    assert.equal(p.one('select note from watch_repair_rounds where task=?',retry.id).note,'The repair was interrupted.')
    recordUnreportedCare(p,first.id,'Late completion from an older worker.')
    assert.equal(p.one('select note from watch_repair_rounds where task=?',first.id).note,'Checked the current PR.')
    assert.match(retry.input,/Previous attempt on this revision.*Checked the current PR\./)
    p.run("update tasks set state='completed' where id=?",retry.id)
    tracking.comments++
    tracking.latestComment={id:'2',by:'reviewer',at:new Date().toISOString(),url:url+'#issuecomment-2',mine:false}
    await poll()
    assert.equal(jobs().length,3)
    await poll()
    assert.equal(jobs().length,3)
    assert.equal(p.one("select count(*) n from events where kind='text'").n,0)
    await assert.rejects(report('handled'),/assignment has changed/)
    const second=jobs()[2]
    const read=randomUUID()
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
      values(?,'agent',?,'fixture',?,'fixture',?,'github.issues','fixture',1,?,'ok')`,read,owner.member,thread,second.root,Date.now())
    p.run('insert into kit_provenance values(?,?)',read,JSON.stringify([url]))
    const critical = () => manageWatches(p,{...owner,root:second.root,care:{watch:w.id,url,task:second.id}},
      {action:'report',target:url,disposition:'critical',impact:'data_loss',evidence:url,note:'Fixture confirmed data loss. Restore the backup.'},lookup,owner.guard)
    await critical()
    await critical()
    assert.equal(p.one("select count(*) n from events where kind='text'").n,1)
    tracking.threads=0
    await manageWatches(p,{...owner,root:second.root,care:{watch:w.id,url,task:second.id}},
      {action:'report',target:url,disposition:'handled',note:'All review conversations were resolved.'},lookup,owner.guard)
    assert.equal(p.one('select disposition from watch_care where watch=?',w.id).disposition,'handled')
    stopWatch(p,w.id)
    assert.equal(jobs()[2].state,'cancelled')
    assert.equal(packWatchList(p)[0].status,'stopped')
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('a blocked comparison without a dependency waits for changed evidence',async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'watch-repair-')))
  const p = new Pack(dir,randomUUID(),'Recovery')
  try {
    const thread = p.agent('Triage','PR care','T',{provider:'ollama',model:'fixture'})
    const owner = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url = 'https://github.com/example/demo/pull/543'
    const head = 'a'.repeat(40)
    const tracking = {head,ci:'FAILURE',failed:['unit'],threads:0,review:'',reviews:0,comments:0,
      latestComment:null,assignees:[],linked:[],mergeable:'MERGEABLE'}
    const lookup = async () => ({configuredRepository:'example/demo',issues:[{url,number:543,kind:'pull_request',title:'Fix uploads',state:'OPEN',labels:[],tracking}]})
    await manageWatches(p,owner,{action:'start',target:url,care:true},lookup,owner.guard)
    const w = p.one('select * from github_watches')
    const state = JSON.parse(w.snapshot)
    const job = () => p.one('select t.*,r.strategy from tasks t join watch_repair_rounds r on t.id=r.task join watch_care c on c.task=t.id')
    const observe = () => {
      p.run('update github_watches set snapshot=? where id=?',JSON.stringify(state),w.id)
      return observeCare(p,w,state)
    }
    for (const [index,strategy] of ['repair','repair','repair','compare'].entries()) {
      const task = job()
      assert.equal(task.strategy,strategy)
      assert.doesNotMatch(task.input,/Sentinel|Sentry/,'this repository uses neither review bot')
      p.run('update tasks set state=? where id=?',index ? 'blocked' : 'completed',task.id)
      recordUnreportedCare(p,task.id,'No dependency reported')
      p.run('update watch_care set next_work=0 where watch=?',w.id)
      if (index<3) assert.ok(observe())
    }
    assert.equal(observe(),undefined)
    assert.equal(p.one('select attempts from watch_care where watch=?',w.id).attempts,4)
    state.failed=['integration']
    assert.ok(observe())
    assert.equal(job().strategy,'repair')
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('a completed behavior review waits on its reported dependency across unchanged polls',async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'watch-repair-')))
  const p = new Pack(dir,randomUUID(),'Recovery')
  try {
    const thread = p.agent('Triage','PR care','T',{provider:'ollama',model:'fixture'})
    const owner = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url = 'https://github.com/example/demo/pull/14933'
    const head = 'a'.repeat(40)
    const tracking = {head,ci:'FAILURE',failed:['unit'],threads:0,review:'',reviews:0,comments:0,
      latestComment:null,assignees:[],linked:[],mergeable:'MERGEABLE'}
    const lookup = async () => ({configuredRepository:'example/demo',issues:[{url,number:14933,kind:'pull_request',title:'Fix uploads',state:'OPEN',labels:[],tracking}]})
    await manageWatches(p,owner,{action:'start',target:url,care:true},lookup,owner.guard)
    const w = p.one('select * from github_watches')
    const state = JSON.parse(w.snapshot)
    const job = () => p.one('select t.*,r.strategy from tasks t join watch_repair_rounds r on t.id=r.task join watch_care c on c.task=t.id')
    const observe = () => {
      p.run('update github_watches set snapshot=? where id=?',JSON.stringify(state),w.id)
      return observeCare(p,w,state)
    }
    const report = async (dependency?: string) => {
      const t = job()
      await manageWatches(p,{...owner,root:t.root,care:{task:t.id,watch:w.id,url}},
        {action:'report',target:url,disposition:'waiting',missing:'checks',note:'Failure confirmed on '+head.slice(0,7),dependency},lookup,owner.guard)
      p.run("update tasks set state='completed' where id=?",t.id)
    }
    await report('a reviewer response')
    state.recurringReviewFiles=[{path:'src/widget.ts',revisions:3}]
    assert.ok(observe())
    assert.equal(job().strategy,'behavior_review')
    await report('a reviewer response')
    const rounds = () => p.one('select count(*) n from watch_repair_rounds').n
    const before = rounds()
    p.run('update watch_care set next_work=0 where watch=?',w.id)
    observe()
    observe()
    assert.equal(rounds(),before,'unchanged evidence must not enqueue another behavior review')
    state.recurringReviewFiles[0].findings=[{revision:head.slice(0,8),open:true,summary:'New reviewer finding'}]
    assert.ok(observe())
    assert.equal(rounds(),before+1)
    assert.equal(job().strategy,'behavior_review')
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('matching completed CI repair reports switch evidence sources and then verify the recorded dependency',async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'watch-repair-')))
  const p = new Pack(dir,randomUUID(),'Recovery')
  try {
    const thread = p.agent('Triage','PR care','T',{provider:'ollama',model:'fixture'})
    const owner = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url = 'https://github.com/example/demo/pull/8'
    const head = 'a'.repeat(40)
    const tracking = {head,ci:'FAILURE',failed:['unit'],threads:0,review:'',reviews:0,comments:0,
      latestComment:null,assignees:[],linked:[],mergeable:'MERGEABLE'}
    const lookup = async () => ({configuredRepository:'example/demo',issues:[{url,number:8,kind:'pull_request',title:'Fix uploads',state:'OPEN',labels:[],tracking}]})
    await manageWatches(p,owner,{action:'start',target:url,care:true},lookup,owner.guard)
    const w = p.one('select * from github_watches')
    const state = JSON.parse(w.snapshot)
    const job = () => p.one('select t.*,r.strategy from tasks t join watch_repair_rounds r on t.id=r.task join watch_care c on c.task=t.id')
    const observe = () => {
      p.run('update github_watches set snapshot=? where id=?',JSON.stringify(state),w.id)
      return observeCare(p,w,state)
    }
    const report = async (dependency?: string) => {
      const t = job()
      await manageWatches(p,{...owner,root:t.root,care:{task:t.id,watch:w.id,url}},
        {action:'report',target:url,disposition:'waiting',missing:'checks',note:'Failure confirmed on '+head.slice(0,7),dependency},lookup,owner.guard)
      p.run("update tasks set state='completed' where id=?",t.id)
    }
    for (let round=1;round<=2;round++) {
      assert.equal(job().strategy,'repair')
      await report()
      p.run('update watch_care set next_work=0 where watch=?',w.id)
      assert.ok(observe())
      assert.equal(observe(),undefined)
    }
    assert.equal(job().strategy,'compare')
    assert.match(job().input,/Compare the failing check/)
    await assert.rejects(report(),/dependency/)
    await report('a fresh run of the failing job')
    assert.equal(observe(),undefined)
    p.run('update watch_care set next_work=0 where watch=?',w.id)
    assert.ok(observe())
    assert.equal(job().strategy,'verify_dependency')
    assert.match(job().input,/First verify the previously recorded dependency: a fresh run/)
    await report('a fresh run of the failing job')
    state.head='0'.repeat(40)
    assert.ok(observe())
    assert.equal(job().strategy,'repair')
    assert.match(job().input,/Prior repair results/)
    const waitingTask = job().id
    await report('a new unit CI result')
    // Existing watches may already have reached the comparison threshold.
    p.run('update watch_care set attempts=3,next_work=0 where watch=?',w.id)
    assert.equal(observe(),undefined)
    assert.equal(observe(),undefined)
    assert.equal(job().id,waitingTask)
    state.head='b'.repeat(40)
    assert.ok(observe())
    assert.notEqual(job().id,waitingTask)
    await report('a new unit CI result')
    // Green CI does not make unchanged review feedback actionable again.
    Object.assign(state,{ci:'SUCCESS',failed:[],threads:1})
    assert.ok(observe())
    await report('a reviewer response')
    p.run('update watch_care set attempts=4,next_work=0 where watch=?',w.id)
    const waitingReview = job().id
    assert.equal(observe(),undefined)
    assert.equal(observe(),undefined)
    assert.equal(job().id,waitingReview)
    state.threads=2
    assert.ok(observe())
    assert.notEqual(job().id,waitingReview)
    p.run("update tasks set state='completed' where id=?",job().id)
    Object.assign(state,{ci:'PENDING',failed:[],threads:0,requiredChecks:{head:state.head,checks:[
      {name:'Lint',appId:15368,state:'EXPECTED'}],actionsIncident:{url:'https://www.githubstatus.com/incidents/abc'}}})
    const addressed=url+'#discussion_r237'
    p.run('update watch_care set feedback=? where watch=?',addressed,w.id)
    assert.equal(observeCare(p,w,state,addressed,new Set([addressed])),undefined)
    assert.equal(p.one('select feedback from watch_care where watch=?',w.id).feedback,'')
    state.threads=1
    Object.assign(state,{recurringReviewFiles:[{path:'src/example.ts',revisions:3}]})
    assert.ok(observe())
    assert.equal(job().strategy,'behavior_review')
    assert.match(job().input,/src\/example\.ts/)
    assert.match(job().input,/review feedback/)
    assert.match(job().input,/GitHub Status reports an Actions incident/)
    assert.doesNotMatch(job().input,/Prioritize these required GitHub checks/)
    const t = job()
    const decision = {action:'report',target:url,disposition:'needs_decision',note:'Should an empty title use the default or be rejected?'}
    const c = {...owner,root:t.root,care:{task:t.id,watch:w.id,url}}
    const chore = 'No fix pushed: reads return stale. The app contract needs owner run of pnpm agent-apps, see '+url+'?tab=checks.'
    await assert.rejects(manageWatches(p,c,{...decision,note:chore},lookup,owner.guard),/Never hand the owner a command/)
    assert.equal(p.one('select disposition from watch_care where watch=?',w.id).disposition,null)
    await manageWatches(p,c,decision,lookup,owner.guard)
    // Once this work has used its questions, it holds the PR instead of failing the turn or the poll.
    p.db.exec('savepoint spent')
    for (let n = 0; n < limits.clarifications; n++) p.card(t,'input',{question:'Earlier question '+n+'?'})
    p.run("update cards set state='submitted' where task=?",t.id)
    assert.equal(finishBehaviorDecision(p,job()),false)
    p.run("update watch_care set disposition='needs_decision',next_work=0 where watch=?",w.id)
    p.run("update tasks set state='interrupted' where id=?",t.id)
    assert.equal(observe(),undefined)
    const held=p.one('select disposition,note,next_work from watch_care where watch=?',w.id)
    assert.equal(held.disposition,'waiting')
    assert.match(held.note,/empty title/)
    assert.ok(held.next_work>Date.now())
    assert.equal(observe(),undefined)
    assert.equal(p.rows("select 1 from cards where task=? and state='pending'",t.id).length,0)
    p.db.exec('rollback to spent; release spent')
    // An interrupted provider can still deliver a decision and polling never duplicates it.
    p.run("update tasks set state='interrupted' where id=?",t.id)
    assert.equal(observe(),undefined)
    assert.equal(job().state,'waiting_for_input')
    assert.equal(observe(),undefined)
    const cards=p.rows("select * from cards where task=? and state='pending'",t.id)
    assert.equal(cards.length,1)
    assert.ok(finishBehaviorDecision(p,job()))
    assert.match(JSON.parse(cards[0].scope).question,/PR #8/)
    // A chore posted as a decision by an earlier version is withdrawn, and the agent goes back to work.
    p.db.exec('savepoint chore')
    p.run('update watch_care set note=? where watch=?',chore,w.id)
    observe()
    assert.equal(p.one('select r.cancelled from tasks t join roots r on r.id=t.root where t.id=?',t.id).cancelled,1)
    assert.equal(p.one('select disposition from watch_care where watch=?',w.id).disposition,null)
    observe()
    assert.notEqual(job().id,t.id)
    assert.equal(job().state,'queued')
    p.db.exec('rollback to chore; release chore')
    // Two days without an answer hands the choice to the author, once, and never reads as a yes.
    p.db.exec('savepoint unanswered')
    p.run("insert or ignore into watch_merge(watch,consent,base,detail) values(?,'consent','main','')",w.id)
    p.run("update cards set scope=json_remove(scope,'$.watchScope') where task=?",t.id)
    assert.equal(settleBabysittingQuestions(p,Date.now()+47*3600000),0)
    assert.equal(settleBabysittingQuestions(p,Date.now()+49*3600000),1)
    assert.equal(job().state,'queued')
    assert.match(job().input,/The owner did not answer.*not approval of any option/s)
    assert.doesNotMatch(job().input,/Owner answered/)
    assert.equal(p.rows('select 1 from watch_merge where watch=?',w.id).length,0)
    assert.equal(p.rows("select 1 from cards where task=? and state='pending'",t.id).length,0)
    p.db.exec('rollback to unanswered; release unanswered')
    const answer='Use the default for an empty title.'
    p.run('update roots set requests=request_limit,ms=? where id=?',limits.computeMs,t.root)
    const input=resumeBehaviorDecision(p,cards[0],answer)
    assert.throws(()=>resumeBehaviorDecision(p,cards[0],answer))
    assert.equal(p.one('select budget_windows from roots where id=?',t.root).budget_windows,2)
    p.run("update tasks set state='queued' where id=?",t.id)
    const resumed=p.claim()!
    assert.equal(resumed.id,t.id)
    p.reserve(resumed,true)
    assert.equal(p.one('select requests from roots where id=?',t.root).requests,limits.requests+1)
    assert.equal(p.one('select note from watch_repair_rounds where task=?',t.id).note,null)
    assert.match(input,/Use the default/)
    assert.ok(input.includes(url))
    p.run("update cards set state='submitted',answer=? where id=?",JSON.stringify({answer}),cards[0].id)
    p.run("update tasks set state='completed' where id=?",t.id)
    p.run('insert into watch_behavior_checks values(?,?,?)',t.id,state.head,JSON.stringify({kind:'behavior',source:'src/example.ts'}))
    state.head='e'.repeat(40)
    assert.ok(observe())
    assert.match(job().input,/assumption the passing suite missed/)
    assert.match(job().input,/Owner decisions for this PR/)
    assert.ok(job().input.includes(answer))

    // A succession of reviewed, published behavior fixes counts across commits.
    // An independent fix or a review pointing to an older head does not count.
    const push = (revision:string,kind='behavior') => {
      p.run('insert into watch_behavior_checks values(?,?,?)',job().id,revision,JSON.stringify({kind}))
      p.run("update tasks set state='completed' where id=?",job().id)
      state.head=revision
    }
    const path='src/example.ts', f='f'.repeat(40), g='1'.repeat(40), h='2'.repeat(40), i='3'.repeat(40)
    push(f,'independent')
    const file={path,revisions:4,reviewedHeads:['b'.repeat(40),f,g,h],openHeads:[f]}
    state.recurringReviewFiles=[file]
    assert.ok(observe())
    assert.equal(job().strategy,'behavior_review')
    push(g)
    file.openHeads=[g]
    assert.ok(observe())
    assert.equal(job().strategy,'behavior_review')
    push(h)
    file.openHeads=[h]
    assert.ok(observe())
    assert.equal(job().strategy,'scope_review')
    assert.ok(job().input.includes('original scope'))
    assert.equal(p.one('select path from watch_scope_reviews where task=?',job().id).path,path)
    push(i)
    file.openHeads=[i]
    file.reviewedHeads.push(i)
    assert.ok(observe())
    assert.equal(job().state,'waiting_for_input')
    const escalation=job().id
    assert.equal(observe(),undefined)
    assert.equal(p.one("select count(*) n from cards where state='pending' and task=?",escalation).n,1)
    Object.assign(state,{threads:0,review:'APPROVED',recurringReviewFiles:[],reviewers:{Sentinel:{open:0},Sentry:{open:0}}})
    observe()
    assert.equal(p.one('select state from cards where task=?',escalation).state,'cancelled')
    Object.assign(state,{ci:'PENDING',headObservedAt:Date.now(),requiredChecks:{checks:[
      {name:'Build',appId:15368,state:'EXPECTED'}]},feedback:''})
    assert.equal(observe(),undefined)
    state.headObservedAt-=11*60000
    assert.ok(observe())
    assert.match(job().input,/required check Build/)
    p.run("update tasks set state='completed' where id=?",job().id)
    state.headObservedAt=Date.now()
    state.requiredChecks.checks[0].state='FAILURE'
    assert.ok(observe())
    assert.match(job().input,/"state":"FAILURE"/)

  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})


test('temporary GitHub read failures have a bounded retry and preserve safe diagnostics', async () => {
  const signal = new AbortController().signal
  for (const [error, message] of [
    [{ killed: true, stderr: 'private query' }, 'GitHub read timed out.'],
    [{ killed: true, stdout:'HTTP/2.0 200 OK\r\n\r\n' }, 'GitHub read timed out.'],
    [{ stderr: 'error connecting to private repository' }, 'GitHub connection interrupted.'],
    [{ stdout: 'HTTP/2.0 502 Bad Gateway\r\n\r\nprivate response' }, 'GitHub read returned HTTP 502.'],
  ] as const) {
    await assert.rejects(githubRead(signal, async () => { throw error }),
      (e: unknown) => e instanceof GithubReadError && e.message === message)
    assert.equal(pollDelay(1, 5, message), 300000)
    assert.equal(pollDelay(15, 5, message), 300000)
  }
  assert.ok(pollDelay(1, 5, 'GitHub rate limit. Retry after 3600 seconds.') >= 3600000)
  let calls = 0
  const recovered = await githubRead(signal, async () => {
    if (++calls === 1) throw {killed:true,stdout:'HTTP/2.0 200 OK\r\n\r\n'}
    return 'HTTP/2.0 200 OK\r\n\r\n{"data":true}'
  }, true)
  assert.equal(calls,2)
  assert.deepEqual(recovered,{data:true})
})

test('managed PR polling inherits the Pack setting across migration, overrides and restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-polling-')), id = randomUUID()
  let p = new Pack(dir, id, 'Polling proof')
  try {
    const thread = p.agent('Triage', 'Watch PRs', 'T', {provider:'ollama', model:'fixture'})
    const member = p.one('select owner from threads where id=?',thread).owner
    const now = Date.now()
    const lookup = (number: number) => ({
      configuredRepository:'org/repo', issues:[{number, kind:'pull_request', state:'OPEN', title:'PR '+number,
        url:'https://github.com/org/repo/pull/'+number, labels:[],
        tracking:{head:'a'.repeat(40), ci:'SUCCESS', failed:[], assignees:[], linked:[], reviews:0, comments:0}}]
    })
    const watch = async (number: number, options: Record<string, unknown>, at = now) => {
      const owner = ownerPrincipal(p, member)
      const result = await manageWatches(p, owner, {action:'start',target:lookup(number).issues[0].url,...options},
        async () => lookup(number), owner.guard, at)
      return result.watches[0]
    }
    const schedule = (number: number) => p.one('select w.id,d.minutes,w.next_at,d.custom_minutes from github_watches w join watch_details d on d.watch=w.id where w.number=?',number)
    assert.equal((await watch(1, {care:true})).minutes, 1)
    assert.equal((await watch(2, {})).minutes, 15)
    assert.equal((await watch(3, {care:true,minutes:7})).minutes, 7)
    // Reopen a v54 Pack with the inherited 15-minute wait and one deliberately customized PR.
    p.db.exec("alter table watch_details drop column custom_minutes; drop table babysitting_polling; pragma user_version=54")
    p.run('update watch_details set minutes=15 where watch=(select id from github_watches where number=1)')
    p.run('update github_watches set next_at=? where number=1',now+900000)
    p.db.close()
    p = new Pack(dir,id)
    assert.equal(packPolling(p),1)
    assert.equal(schedule(1).next_at,now+60000)
    assert.equal(schedule(2).minutes,15)
    assert.equal(schedule(3).custom_minutes,1)
    setPackPolling(p,5,now)
    assert.equal(schedule(1).next_at,now+300000)
    assert.equal(schedule(3).minutes,7)
    assert.equal((await watch(4,{care:true})).minutes,5)
    await watch(4,{action:'configure',minutes:5})
    setPackPolling(p,2,now)
    assert.equal(schedule(4).minutes,5)
    assert.equal((await watch(4,{action:'configure',minutes:null})).minutes,2)
    assert.equal((await watch(1,{action:'configure',care:false})).minutes,15)
    assert.equal((await watch(1,{action:'configure',care:true})).minutes,2)
    p.run('update watch_details set attempt=?,errors=1 where watch=?',now,schedule(4).id)
    p.run("update github_watches set error='GitHub rate limit. Retry after 500 seconds.' where number=4")
    setPackPolling(p,1,now+30000)
    assert.equal(schedule(4).next_at,now+500000)
    assert.throws(() => setPackPolling(p,0), /polling interval/)
    p.db.close()
    p = new Pack(dir,id)
    assert.equal(packPolling(p),1)
    assert.equal(schedule(4).next_at,now+500000)
    assert.equal(schedule(3).minutes,7)
    const oldLookupError = 'Could not resolve #1 in https://github.com/org/repo. Check the number and gh access to this repository, then retry.'
    p.run('update github_watches set error=?, checked=?, next_at=? where number=1',oldLookupError,now-3600000,now+1800000)
    p.run('update watch_details set attempt=?, errors=5 where watch=?',now-600000,schedule(1).id)
    recoverWatches(p)
    assert.ok(schedule(1).next_at <= Date.now())
    assert.equal(schedule(4).next_at,now+500000)
    p.run("update github_watches set error='GitHub connection interrupted.', next_at=? where number=1",now+300000)
    let wall = now + 40_000
    let catchups = 0
    const wake = checkForWake(() => { catchups++; resumeWatchReads(p,wall) }, () => wall)
    wall += 35_000
    wake()
    wall += 5_000
    wake()
    assert.equal(catchups,1)
    assert.equal(schedule(1).next_at,now+75000)
    assert.equal(schedule(4).next_at,now+500000)
    await watch(5,{care:true})
    await watch(6,{care:true})
    const task = dispatchWatch(p,Date.now(),schedule(1).id)!
    p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?",Date.now(),task)
    await runWatchCheck(p,p.one('select * from tasks where id=?',task),new AbortController().signal,
      async () => ({id:'poll',outcome:'ok',summary:'OK',data:lookup(1),next:null,artifacts:[],provenance:[]}))
    const {checked,next_at} = p.one('select checked,next_at from github_watches where number=1')
    // Four one-minute PRs plus two slower watches exceed the Pack budget.
    assert.ok(next_at-checked >= 84000 && next_at-checked < 90000)

    // Twenty more one-minute PRs push routine checks to minutes apart. An approved merge keeps a two-minute check.
    for (let number=7;number<27;number++) await watch(number,{care:true})
    const nextCheck = async () => {
      const poll = dispatchWatch(p,Date.now(),schedule(1).id)!
      p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?",Date.now(),poll)
      await runWatchCheck(p,p.one('select * from tasks where id=?',poll),new AbortController().signal,
        async () => ({id:'poll',outcome:'ok',summary:'OK',data:lookup(1),next:null,artifacts:[],provenance:[]}))
      const row = p.one('select checked,next_at from github_watches where number=1')
      return row.next_at-row.checked
    }
    const routineDelay = await nextCheck()
    p.run("insert into watch_merge(watch,consent,base,detail) values(?,?,'main','Checking')",schedule(1).id,randomUUID())
    const mergeDelay = await nextCheck()
    assert.ok(routineDelay > 400000, String(routineDelay))
    assert.ok(mergeDelay >= 120000 && mergeDelay < 130000, String(mergeDelay))

  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})


test('a named babysitter takes ownership once and must retain access through the lookup', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'wolfpack-watch-handoff-')))
  const p = new Pack(dir,randomUUID(),'Team')
  try {
    const add = (name: string) => p.agent(name,'Engineering',name[0],{provider:'ollama',model:'fixture'})
    const prune = add('Prune'), triage = add('Triage')
    const member = (thread: string) => p.one('select owner from threads where id=?',thread).owner
    const caller = ownerPrincipal(p,member(prune))
    const target = 'https://github.com/demo/app/pull/21'
    const input = {action:'start',watcher:'triage',care:true,target}
    const lookup = async () => ({configuredRepository:'demo/app',issues:[{
      number:21,url:target,kind:'pull_request',state:'OPEN',title:'Update the guide',labels:[],
      tracking:{providerId:'PR_21',repositoryId:'R_demo',head:'a'.repeat(40),ci:'SUCCESS',linked:[]},
    }]})
    await assert.rejects(manageWatches(p,caller,input,async () => {
      p.run('insert into kit_denials values(?,?)',member(triage),'github.watch')
      return lookup()
    },caller.guard))
    assert.equal(p.one('select count(*) n from github_watches').n,0)
    p.run('delete from kit_denials where member=?',member(triage))
    for (const watcher of ['triage',member(triage)]) {
      const r = await manageWatches(p,caller,{...input,watcher},lookup,caller.guard)
      assert.deepEqual(p.rows('select member,thread from github_watches').map(row => [row.member,row.thread]),[[member(triage),triage]])
      assert.equal(r.watches[0].status,'watching')
      assert.equal(p.one('select count(*) n from watch_care').n,1)
    }
    assert.equal(p.one('select count(*) n from watch_merge').n,0)
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('repair workers receive only the watch assignment and can page long owner decisions', async () => {
  const {Engine} = await import('../runtime/engine.ts')
  const {agentPrincipal} = await import('../runtime/toolkit/host.ts')
  for (const oversized of [false,true]) {
    const dir=mkdtempSync(join(tmpdir(),'watch-repair-input-'))
    const p=new Pack(dir,randomUUID(),'Repair')
    try {
      const thread=p.agent('Triage','Watch PRs','T',{provider:'ollama',model:'fixture'})
      const member=p.one('select owner from threads where id=?',thread).owner
      const owner=ownerPrincipal(p,member)
      const url='https://github.com/example/demo/pull/8'
      const tracking={head:'a'.repeat(40),ci:'FAILURE',failed:['unit'],threads:1,review:'',assignees:[],linked:[]}
      for(let i=0;i<8;i++)
        p.event(thread,null,'owner','text',{text:'Unrelated personal conversation '+ 'history '.repeat(650)})
      await manageWatches(p,owner,{action:'start',target:url,care:true},
        async()=>({configuredRepository:'example/demo',issues:[{url,number:8,kind:'pull_request',title:'Care',state:'OPEN',labels:[],tracking}]}),owner.guard)
      const task=p.claim()!
      const input=task.input+'\nEarlier review evidence: '+ '界'.repeat(oversized?51000:2500)+'\nOwner decision: preserve pagination.'
      p.run('update tasks set input=? where id=?',input,task.id)
      p.run('update roots set objective=? where id=?',input,task.root)
      const card=p.card(task,'input',{question:'Which contract should stay?',behaviorDecision:true})
      p.run("update cards set state='submitted' where id=?",card)
      let calls=0
      // Capture outside the broker: the engine records exceptions as task outcomes.
      let prompt='',hasBrief=false,recovered=''
      const engine=new Engine(new Set([p]),async (_op,args)=>{
        calls++
        const request=JSON.parse(args.body)
        prompt=JSON.stringify(request.messages.filter((m:{role:string})=>m.role==='user'))
        hasBrief=request.tools?.some((tool:{function:{name:string}})=>tool.function.name==='pack_assignment_brief')
        if(oversized){
          const segment=p.one('select id from segments where task=?',task.id).id
          const caller=agentPrincipal(p,task,segment)
          let offset:number|null=4000
          recovered=input.slice(0,offset)
          while(offset!==null){
            const page=await invoke(p,caller,'assignment.brief',{offset})
            assert.equal(page.outcome,'ok',page.summary)
            const data=page.data as {text:string;next:number|null}
            recovered+=data.text
            offset=data.next
          }
        }
        const chunk={id:'watch',object:'chat.completion.chunk',model:'fixture',
          choices:[{index:0,delta:{role:'assistant',content:'Fixture completed.'},finish_reason:'stop'}]}
        return {type:'text/event-stream',content:'data: '+JSON.stringify(chunk)+'\n\ndata: [DONE]\n\n'}
      })
      await engine.run(p,p.one('select * from tasks where id=?',task.id),new AbortController())
      assert.equal(calls,1)
      assert.doesNotMatch(prompt,/Unrelated personal conversation/)
      assert(hasBrief,'The resumed repair should have its assignment tool')
      if (oversized) {
        assert.match(prompt,/assignment.brief starting at offset 4000/)
        assert.equal(recovered,input)
      } else {
        assert.equal(prompt.split('Owner decision: preserve pagination.').length,2)
      }
    } finally {
      p.db.close()
      rmSync(dir,{recursive:true,force:true})
    }
  }
})


for (const [number, pendingMs, previousGapMs] of [[170,949000,52514],[192,986000,334315],[187,1010000,338793],
  [191,1015000,1796927578849-1796927231306],
  [193,1007000,1796927591394-1796927255589],
  [83,17*60000,1796927639964-1796927304231],
  [81,973000,1796927688609-1796927344827],
  [79,17*60000-1000,1796927717926-1796927373253],
  [188,981000,1796928181439-1796927850321]]) {
 test(`pending watch #${number} gets a free ordinary slot across busy Packs`, async () => {
  const {Engine} = await import('../runtime/engine.ts')
  const dir = mkdtempSync(join(tmpdir(),'watch-fairness-'))
  const packs = Array.from({length:Math.ceil(limits.global/limits.pack)+1},(_,i)=>new Pack(dir,randomUUID(),'Pack '+i))
  const watched=packs.at(-1)!
  try {
    for(const p of packs.slice(0,-1)) for(let i=0;i<limits.pack;i++) {
      const thread=p.agent('Worker '+i,'Work','W',{provider:'ollama',model:'fixture'})
      for(let j=0;j<2;j++) {
        const root=randomUUID()
        p.run('insert into roots(id,objective) values(?,?)',root,'Work')
        p.task(root,p.one('select owner from threads where id=?',thread).owner,thread,'Work')
      }
    }
    const thread=watched.agent('Watcher','Watch','W',{provider:'ollama',model:'fixture'})
    const owner=ownerPrincipal(watched,watched.one('select owner from threads where id=?',thread).owner)
    const observed=Date.now(), since=observed-pendingMs, checked=since-previousGapMs
    const url=`https://github.com/org/repo/pull/${number}`
    const data={configuredRepository:'org/repo',issues:[{number,kind:'pull_request',state:'OPEN',title:'PR',url,labels:[],tracking:{head:'a'.repeat(40),ci:'SUCCESS',assignees:[],linked:[],failed:[],reviews:0,comments:0}}]}
    await manageWatches(watched,owner,{action:'start',target:url,care:true},async()=>data,owner.guard,checked)
    // Seed the last completed read; dispatch and execution below use the native lifecycle.
    watched.run('update watch_details set attempt=?',checked)
    const poll=dispatchWatch(watched,since,watched.one('select id from github_watches').id)!
    assert.ok(poll)
    const engine=new Engine(new Set(packs),async()=>{throw Error('unexpected broker call')})
    let read:Promise<void>|undefined
    let providerReads=0
    let releaseRead!:()=>void
    const providerGate=new Promise<void>(resolve=>{releaseRead=resolve})
    engine.run=async(p,t,controller)=>{
      if(t.id===poll) read=runWatchCheck(p,t,controller.signal,async()=>{
        providerReads++
        await providerGate
        return {id:'fixture',outcome:'ok',summary:'OK',data,artifacts:[],provenance:[],next:null}
      })
    }
    engine.tick()
    assert.equal(engine.active.size,limits.global)
    assert.equal(watched.one('select state from tasks where id=?',poll).state,'queued')
    const stalled=watched.one('select w.checked,w.error,w.next_at,d.attempt,d.errors,a.at from github_watches w join watch_details d on d.watch=w.id join github_watch_checks x on x.watch=w.id join watch_attempts a on a.task=x.task')
    assert.deepEqual([stalled.checked,stalled.attempt,stalled.error,stalled.errors],[checked,checked,null,0])
    assert.equal(JSON.parse(watched.one('select snapshot from github_watches').snapshot).ci,'SUCCESS')
    assert.equal(observed-stalled.at,pendingMs)
    assert.equal(observed-stalled.next_at,pendingMs-60000)
    assert.equal(dispatchWatch(watched),undefined)
    assert.equal(providerReads,0)
    const released=[...engine.active.values()][0]
    released.p.finish(released.t,'completed')
    engine.active.delete(released.t)
    engine.tick()
    assert.ok(read,'the next available slot must reach the waiting Pack')
    assert.equal(providerReads,1)
    assert.equal(watched.one('select state from tasks where id=?',poll).state,'running')
    assert.equal(watched.one('select attempt from watch_details').attempt,checked)
    assert.equal(dispatchWatch(watched),undefined)
    releaseRead()
    await read
    assert.equal(watched.one('select state from tasks where id=?',poll).state,'completed')
    const completed=watched.one('select w.checked,d.attempt,w.next_at from github_watches w join watch_details d on d.watch=w.id')
    assert.ok(completed.checked>since)
    assert.equal(completed.attempt,completed.checked)
    assert.ok(completed.next_at>completed.checked)
    assert.equal(watched.one('select count(*) n from github_watch_checks').n,1)
    // Completion must clear the pending guard, but not let the next poll run early.
    assert.equal(dispatchWatch(watched,completed.next_at-1),undefined)
    const next=dispatchWatch(watched,completed.next_at)
    assert.ok(next && next!==poll)
    assert.equal(dispatchWatch(watched,completed.next_at),undefined)
  } finally {
    for(const p of packs) p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})
}

test('due GitHub polls can observe while their assigned agent is doing other work', async () => {
  const dir = mkdtempSync(join(tmpdir(),'watch-observation-during-work-'))
  const p = new Pack(dir,randomUUID(),'Watch proof')
  try {
    const thread = p.agent('Tally','Review pull requests','T',{provider:'ollama',model:'fixture'})
    const owner = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const work = p.message(thread,'Review an independent change.')
    assert.equal(p.claim()!.id,work)
    const polls = []
    for (const number of [17,18,19,20]) {
      const url = 'https://github.com/fixture/wolfpack/pull/'+number
      const issue = {number,url,kind:'pull_request',state:'OPEN',title:'Work '+number,labels:[],
        tracking:{head:'a'.repeat(40),providerId:'fixture-'+number,reviews:0,comments:0,linked:[],failed:[]}}
      await manageWatches(p,owner,{action:'start',target:url},
        async()=>({configuredRepository:'fixture/wolfpack',issues:[issue]}), owner.guard)
      const watch = p.one('select id from github_watches where url=?',url).id
      polls.push(dispatchWatch(p,Date.now(),watch))
    }
    const observe = p.claim([work])
    assert.ok(observe,'the due poll must claim a read-only slot while Tally works')
    assert.equal(observe.id,polls[0])
    assert.equal(observe.observationOnly,true)
    assert.equal(observe.observationDuringWork,true)
    const second = p.claim([work,observe.id])!, third = p.claim([work,observe.id,second.id])!
    assert.deepEqual([second.id,third.id],[polls[1],polls[2]],'checks of other pull requests start beside it')
    const running = [work,observe.id,second.id,third.id]
    assert.equal(p.claim(running),undefined,'one agent runs three checks at a time')
    p.finish(observe,'completed')
    assert.equal(p.claim(running.filter(id=>id!==observe.id))!.id,polls[3])
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

async function dueChecks(p: Pack, thread: string, numbers: number[]) {
  const owner = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
  const tasks: string[] = []
  for (const number of numbers) {
    const url = 'https://github.com/fixture/wolfpack/pull/'+number
    await manageWatches(p,owner,{action:'start',target:url},async()=>({configuredRepository:'fixture/wolfpack',issues:[
      {number,url,kind:'pull_request',state:'OPEN',title:'Work '+number,labels:[],
        tracking:{head:'a'.repeat(40),providerId:'fixture-'+number,reviews:0,comments:0,linked:[],failed:[]}}]}),owner.guard)
    tasks.push(dispatchWatch(p,Date.now(),p.one('select id from github_watches where url=? order by rowid desc',url).id)!)
  }
  return tasks
}
function checksPack(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'watch-places-'))
  const p = new Pack(dir,randomUUID(),'Watch places')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  return { p, agent: (name: string) => p.agent(name,'Review pull requests',name[0]!,{provider:'ollama',model:'fixture'}) }
}

test('a job that waits for running checks starts before the checks still queued', async t => {
  const { p, agent } = checksPack(t), thread = agent('Tally')
  const polls = await dueChecks(p,thread,[21,22,23,24])
  const first = p.claim()!, second = p.claim([first.id])!
  assert.deepEqual([first.id,second.id],polls.slice(0,2))
  const member = p.one('select owner from threads where id=?',thread).owner, root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)',root,'Handed over')
  const job = p.task(root,member,thread,'A teammate handed this over.')
  assert.equal(p.claim([first.id,second.id]),undefined,'no further check starts while the job waits for these two')
  p.finish(first,'completed')
  assert.equal(p.claim([second.id]),undefined)
  p.finish(second,'completed')
  assert.equal(p.claim()!.id,job)
  const beside = p.claim([job])!
  assert.equal(beside.id,polls[2])
  assert.equal(beside.observationOnly,true)
  assert.equal(p.claim([job,beside.id])!.id,polls[3],'once it runs, checks go on beside it')
})

test('a job that cannot start yet never stops the checks of its agent', async t => {
  const { p, agent } = checksPack(t), thread = agent('Tally')
  const member = p.one('select owner from threads where id=?',thread).owner, root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)',root,'Held')
  const held = p.task(root,member,thread,'Held by its owner.')
  p.run('insert into task_pauses(task) values(?)',held)
  const polls = await dueChecks(p,thread,[31,32])
  const first = p.claim()!
  assert.deepEqual([first.id,p.claim([first.id])!.id],polls)
})

test('a side quest and a repair behind a long line of checks start at once', async t => {
  for (const [watchers, busy] of [[2,0],[1,3]] as const) {
    const { p, agent } = checksPack(t), other = agent('Other')
    setSideSessions(p,true)
    const origin = p.message(other,'Hello')
    p.finish(p.claim()!,'completed')
    const claimed: string[] = []
    for (let i = 0; i < busy; i++) {
      p.message(agent('Busy '+i),'Work on something else.')
      claimed.push(p.claim(claimed)!.id)
    }
    const polls: string[] = []
    for (let i = 0; i < watchers; i++) polls.push(...await dueChecks(p,agent('Watcher '+i),[1,2,3,4,5,6].map(n => 100*(i+1)+n)))
    // The checks that can start are running before the other work arrives.
    for (let task = p.claim(claimed); task; task = p.claim(claimed)) claimed.push(task.id)
    assert.ok(claimed.filter(id => polls.includes(id)).length > watchers,'further checks run')
    const quest = startSide(p,p.one('select * from tasks where id=?',origin) as Parameters<typeof startSide>[1],{goal:'Look into the flaky test'}).side.root
    const member = p.one('select owner from threads where id=?',other).owner, watch = randomUUID(), root = randomUUID()
    p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,'fixture/wolfpack',900,'https://github.com/fixture/wolfpack/pull/900','[]','{"state":"OPEN"}','watching',1,1)`,watch,member,other)
    p.run('insert into watch_care(watch) values(?)',watch)
    p.run('insert into roots(id,objective) values(?,?)',root,'Repair')
    const repair = p.task(root,member,other,'Repair #900')
    p.run("insert into watch_care_jobs values(?,?,'')",repair,watch)
    const before = claimed.length
    for (let task = p.claim(claimed); task; task = p.claim(claimed)) claimed.push(task.id)
    const started = claimed.slice(before)
    assert.ok(started.includes(repair),'the repair starts')
    assert.ok(started.includes(p.one('select id from tasks where root=?',quest).id),'the side quest starts')
  }
})

test('further checks only use free places, and never keep other jobs out of theirs', async t => {
  const { p, agent } = checksPack(t), claimed: string[] = []
  for (let i = 0; i < limits.pack-2; i++) {
    p.message(agent('Busy '+i),'Work on something else.')
    claimed.push(p.claim(claimed)!.id)
  }
  const polls = await dueChecks(p,agent('Tally'),[41,42,43])
  for (const poll of polls.slice(0,2)) {
    claimed.push(p.claim(claimed)!.id)
    assert.equal(claimed.at(-1),poll)
  }
  assert.equal(p.claim(claimed),undefined,'the Pack is full')
  const owner = p.message(agent('Free'),'Please start now.')
  claimed.push(p.claim(claimed)!.id)
  assert.equal(claimed.at(-1),owner,'the second check took no place from it')
  p.message(agent('Late'),'One too many.')
  assert.equal(p.claim(claimed),undefined,'other jobs keep their limit')
  const single = checksPack(t)
  const two = await dueChecks(single.p,single.agent('Solo'),[51,52])
  const running = single.p.claim()!
  assert.equal(running.id,two[0])
  assert.equal(single.p.claim([running.id],true,true,undefined,true,0,true,true,false),undefined,'the machine has no place for more')
})

test('a Pack only remembers the further checks that still run', async t => {
  const { p, agent } = checksPack(t)
  await dueChecks(p,agent('Tally'),[71,72,73,74,75,76,77,78])
  const running: NonNullable<ReturnType<Pack['claim']>>[] = []
  for (;;) {
    for (let task = p.claim(running.map(r => r.id)); task; task = p.claim(running.map(r => r.id))) running.push(task)
    assert.deepEqual([...p['extraChecks']].sort(),running.filter(r => r.extraCheck).map(r => r.id).sort())
    if (!running.length) break
    p.finish(running.shift()!,'completed')
  }
})

test('the same pull request is never read twice at once for one agent', async t => {
  const { p, agent } = checksPack(t), thread = agent('Tally')
  const [first] = await dueChecks(p,thread,[61])
  const running = p.claim()!
  assert.equal(running.id,first)
  const watch = p.one('select watch from github_watch_checks where task=?',first).watch
  const generation = p.one('select generation from github_watches where id=?',watch).generation
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)',root,'Check GitHub #61')
  const again = p.task(root,running.owner,thread,'Check GitHub #61')
  p.run('insert into github_watch_checks values(?,?,?)',again,watch,generation)
  assert.equal(p.claim([first!]),undefined)
  p.finish(running,'completed')
  assert.equal(p.claim()!.id,again)
})

const viewChatMergeRows = `select distinct e.thread,w.url,coalesce(l.observed,w.checked) checked,
  json_extract(coalesce(l.snapshot,w.snapshot),'$.state') state,(select paused from pack) paused
  from watch_events receipt join events e on e.id=substr(receipt.stamp,13)
  join github_watches w on w.id=receipt.watch and w.thread=e.thread
  left join watch_live l on l.watch=w.id and l.generation=w.generation and l.observed>w.checked and w.status='watching'
  left join watch_merge m on m.watch=w.id
  join active_threads h on h.id=e.thread and h.owner=w.member
  where receipt.stamp like 'owner-merge:%' and e.author='owner' and e.kind='text'
  and h.peer is null and not exists(select 1 from expired_context where context=e.task)
  and not exists(select 1 from kit_disabled where tool in ('github.watch','github.issues'))
  and not exists(select 1 from kit_denials where member=w.member and (resource in ('github.watch','github.issues') or resource in (select value from json_each(w.resources))))
  and not exists(select 1 from json_each(w.resources) r where not exists(select 1 from kit_sources where id=r.value))
  order by w.number,w.url`

test('chat merge statuses match the expired_context view for expiry, denial, pause, peers and live snapshots', async t => {
  const dir = mkdtempSync(join(tmpdir(),'chat-merge-view-'))
  const p = new Pack(dir,randomUUID(),'Chat')
  t.after(() => {p.db.close();rmSync(dir,{recursive:true,force:true})})
  const binding = {provider:'ollama' as const,model:'fixture'}
  const thread = p.agent('Rivet','Watch','R',binding)
  const second = p.agent('Ledger','Watch','L',binding)
  const member = p.one('select owner from threads where id=?',thread).owner
  const peer = p.one('select owner from threads where id=?',second).owner
  for (const [session,number] of [[thread,41],[thread,42],[second,43]] as const) {
    const owner = ownerPrincipal(p,p.one('select owner from threads where id=?',session).owner)
    const url = `https://github.com/org/repo/pull/${number}`
    await manageWatches(p,owner,{action:'start',target:url},async()=>({configuredRepository:'org/repo',issues:[{
      number,url,kind:'pull_request',state:'OPEN',baseBranch:'main',title:'Watch '+number,labels:[],
      tracking:{providerId:'item'+number,repositoryId:'repo',head:'a'.repeat(40),comments:0,reviews:0,linked:[],failed:[],assignees:[]},
    }]}),owner.guard)
  }
  readPlainly(p)
  const ask = async (session: string, text: string) => {
    const task = p.one('select * from tasks where id=?',p.message(session,text))
    assert.ok(await mergeFor(p,task,'#'+/#(\d+)/.exec(text)![1]))
    return task.id as string
  }
  const expiring = await ask(thread,'Please merge PR #41 when ready.')
  await ask(thread,'Please merge PR #42 when ready.')
  await ask(second,'Please merge PR #43 when ready.')
  const current = () => {
    const viaView = p.rows(viewChatMergeRows).map(r => ({thread:r.thread,url:r.url,checked:r.checked,state:r.state,paused:r.paused}))
    const statuses = chatMergeStatuses(p)
    const rows = Object.entries(statuses).flatMap(([id,list]) => list.map(s => ({id,s})))
      .sort((a,b) => a.s.number-b.s.number || a.s.url.localeCompare(b.s.url))
    assert.deepEqual(rows.map(({id,s}) => ({thread:id,url:s.url,checked:s.checked,state:s.state})),
      viaView.map(r => ({thread:r.thread,url:r.url,checked:r.checked,state:r.state.toLowerCase()})))
    return rows.map(({s}) => s.number+':'+s.monitoring+':'+s.state)
  }
  assert.deepEqual(current(),['41:Merge when ready:open','42:Merge when ready:open','43:Merge when ready:open'])

  const w42 = p.one('select * from github_watches where number=42')
  p.run('insert into watch_live values(?,?,?,?)',w42.id,w42.generation,w42.checked+5000,
    JSON.stringify({...JSON.parse(w42.snapshot),state:'MERGED'}))
  assert.deepEqual(current(),['41:Merge when ready:open','42:Complete:merged','43:Merge when ready:open'])
  assert.equal(chatMergeStatuses(p)[thread].find(s => s.number===42)!.checked,w42.checked+5000)
  p.run('update watch_live set observed=? where watch=?',w42.checked-1,w42.id)
  assert.deepEqual(current(),['41:Merge when ready:open','42:Merge when ready:open','43:Merge when ready:open'])

  p.run("insert into kit_epoch values(?,'kit',2)",member)
  p.run("insert into kit_exposure values(?,?,'kit',1)",expiring,member)
  assert.deepEqual(current(),['42:Merge when ready:open','43:Merge when ready:open'])
  p.run("update kit_epoch set epoch=1 where member=?",member)
  assert.deepEqual(current(),['41:Merge when ready:open','42:Merge when ready:open','43:Merge when ready:open'])

  p.run("insert into kit_denials values(?,'github.watch')",peer)
  assert.deepEqual(current(),['41:Merge when ready:open','42:Merge when ready:open'])
  p.run('delete from kit_denials')

  p.run('update pack set paused=1')
  assert.deepEqual(current(),['41:Paused:open','42:Paused:open','43:Paused:open'])
  p.run('update pack set paused=0')

  p.run('update threads set peer=? where id=?',peer,thread)
  assert.deepEqual(current(),['43:Merge when ready:open'])
  p.run('update threads set peer=null where id=?',thread)
  assert.deepEqual(current(),['41:Merge when ready:open','42:Merge when ready:open','43:Merge when ready:open'])
})
