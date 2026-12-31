import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { setSideSessions, startSide, stopSide } from '../runtime/side-sessions.ts'
import { retryReviewRun } from '../runtime/apps/watch-review-retry.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { inboxUpdates, pendingNotificationItems } from '../runtime/pack-inbox.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { agentPrincipal, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { pullRequest } from '../runtime/toolkit/pull-request.ts'
import { adoptReviewReadyWatch, assessReviewReady, enrollPublishedReview, reviewReadyPolicy, reviewReadyBlockers, setReviewReadyPolicy } from '../runtime/apps/watch-review-ready.ts'
import { dispatchWatch, manageWatches, runWatchCheck, recoverWatches } from '../runtime/github-watches.ts'
import { checkWatchMerge, enableWatchMerge } from '../runtime/apps/watch-merge.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

for (const fromPublication of [false,true]) for (const uncertain of [false,true]) test((fromPublication ? 'ordinary publish' : 'existing managed watch')+' to review only, '+(uncertain ? 'uncertain ready mutation' : 'confirmed ready mutation'), async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'wp-ready-')))
  const packs = join(root,'profile','packs'), repo = join(root,'repo'), remote = join(root,'remote')
  mkdirSync(repo); mkdirSync(packs,{recursive:true})
  const id = randomUUID()
  let p = new Pack(packs,id,'Disposable review-only policy')
  t.after(() => { p.db.close(); rmSync(root,{recursive:true,force:true}) })
  const git = (args: string[], cwd=repo) => execFileSync('/usr/bin/git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  let baseHead = 'a'.repeat(40)
  if (fromPublication) {
  git(['init','--bare',remote]); git(['init','-b','main'])
  git(['remote','add','origin','https://github.com/fixture/project.git'])
  writeFileSync(join(repo,'sum.mjs'),'export const sum = (a,b) => a-b\n')
  git(['add','.']); git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Initial']); git(['push',remote,'main'])
  baseHead = git(['rev-parse','HEAD'])
  }
  const slug = 'fixture/project', url = 'https://github.com/'+slug+'/pull/17', signal = new AbortController().signal
  saveWorkspace(p,'Disposable review-only policy',resolveWorkspace({homebase:repo},packs).settings)
  const policy = {repository:slug,preChecks:['Web CI','License'],postChecks:['Review: Sentinel'],advisoryChecks:['License provider']}
  if (fromPublication) {
    await assert.rejects(setReviewReadyPolicy(p,{...policy,repository:'other/repo'},signal),/does not match/)
    assert.ok(await setReviewReadyPolicy(p,policy,signal))
  } else p.run('insert into review_ready_policy values(1,?,?)',randomUUID(),JSON.stringify({...policy,homebase:repo}))
  const thread = p.agent('Builder','Publishes issue fixes','B',{provider:'ollama',model:'fixture'})
  p.message(thread,'Publish the fix for issue 42.')
  const job = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',run,thread,job.id,'{}','{}')
  const principal = {...agentPrincipal(p,job,run),issueBuild:{task:job.id,url:'https://github.com/'+slug+'/issues/42',repository:slug}}
  const repoNode = {id:'repo-id',node_id:'repo-id',full_name:slug,nameWithOwner:slug,default_branch:'main'}
  let pr: Row | undefined, creates = 0
  let head = '', pre = 'FAILURE', post = '', marks = 0, approvals = 0, reviewedThreads: Row[] = [], findings:Row[]=[]
  const commands = async (file: string,args: string[],cwd: string) => {
    if (file === '/usr/bin/git') return git(args.map(s=>s===`https://github.com/${slug}.git`?remote:s),cwd)
    const path = args[3]
    if (path === `repos/${slug}`) return JSON.stringify(repoNode)
    if (path === `repos/${slug}/git/ref/heads/main` || path === `repos/${slug}/branches/main`) return JSON.stringify({object:{sha:baseHead},commit:{sha:baseHead}})
    if (path?.startsWith(`repos/${slug}/pulls?`)) return JSON.stringify(pr?[pr]:[])
    if (path === `repos/${slug}/pulls/17`) return JSON.stringify(pr)
    if (path === `repos/${slug}/pulls` && args.includes('POST')) {
      creates++
      assert.ok(args.includes('draft=true'))
      const branch = args.find(arg=>arg.startsWith('head='))!.slice(5)
      head = git(['--git-dir',remote,'rev-parse',branch])
      pr = {number:17,node_id:'pr-id',html_url:url,title:'Fix addition',body:'Closes #42',draft:true,state:'open',
        head:{ref:branch,sha:head,repo:repoNode},base:{ref:'main',sha:baseHead,repo:repoNode}}
      return JSON.stringify(pr)
    }
    throw Error('Unexpected provider command: '+args.join(' '))
  }
  const input = {action:'open',base:'main',revision:baseHead,title:'Fix addition',body:'Closes #42',edits:[{path:'sum.mjs',before:'a-b',after:'a+b'}]}
  const pub = () => pullRequest(p,principal,input,signal,principal.guard,commands)
  let watch: string
  if (fromPublication) {
    const published = await pub()
    assert.equal(published.url,url)
    const babysitting = 'babysitting' in published && published.babysitting
    assert.ok(babysitting && babysitting.care)
    watch = babysitting.id
    assert.equal((await pub()).url,url)
    assert.equal(creates,1)
  } else {
    head = 'd'.repeat(40)
    pr = {number:17,node_id:'pr-id',html_url:url,title:'Fix addition',body:'Closes #42',draft:true,state:'open',
      head:{ref:'fix',sha:head,repo:repoNode},base:{ref:'main',sha:baseHead,repo:repoNode}}
    const owner=ownerPrincipal(p,principal.member)
    await manageWatches(p,owner,{action:'start',target:url,care:true},async()=>({configuredRepository:slug,issues:[{number:17,url,kind:'pull_request',state:'OPEN',baseBranch:'main',title:'Fix addition',labels:[],tracking:{providerId:'pr-id',repositoryId:'repo-id',head,draft:true,reviews:0,comments:0,assignees:[],linked:[],failed:[],review:'',mergeable:'MERGEABLE',ci:'SUCCESS'}}]}),owner.guard)
    watch=p.one('select id from github_watches where url=?',url).id
    const adopt=()=>adoptReviewReadyWatch(p,url,signal,async()=>async()=>pr!)
    assert.equal((await adopt()).id,watch)
    assert.equal((await adopt()).id,watch)
  }
  assert.equal(p.one('select count(*) n from github_watches').n,1)
  assert.equal(p.one('select count(*) n from watch_care').n,1)
  assert.equal(p.one('select publisher from watch_review_ready').publisher,principal.member)
  p.finish(job,'completed')
  const read: Parameters<typeof runWatchCheck>[3] = async () => ({outcome:'ok',id:randomUUID(),summary:'fixture',provenance:[url],artifacts:[],next:null,
    data:{configuredRepository:slug,issues:[{number:17,url,kind:'pull_request',state:'OPEN',baseBranch:'main',title:'Fix addition',labels:[],tracking:{
      providerId:'pr-id',repositoryId:'repo-id',head,draft:pr!.draft,reviews:0,comments:0,assignees:[],linked:[],failed:[],review:'',mergeable:'MERGEABLE',ci:'SUCCESS'}}]}})
  const evidence: NonNullable<Parameters<typeof runWatchCheck>[4]> = async()=>({repo:repoNode,
    pr:{id:'pr-id',number:17,state:'OPEN',headRefOid:head,isDraft:pr!.draft,baseRefName:'main',mergeable:'MERGEABLE',body:pr!.body,
      reviewDecision:'REVIEW_REQUIRED',closingIssuesReferences:{nodes:[{url:'https://github.com/'+slug+'/issues/42'}]}},
    contexts:[{name:'Web CI',conclusion:pre},{name:'License',conclusion:'SUCCESS'},{name:'License provider',conclusion:'FAILURE',isRequired:false},...(post?[{name:'Review: Sentinel',conclusion:post,status:'COMPLETED',checkSuite:{app:{slug:'github-actions'}}}]:[])],
    reviewThreads:reviewedThreads,comments:post==='SUCCESS'?[{author:{__typename:'Bot',login:'github-actions'},url:url+'#issuecomment-42',body:'<!-- sentinel-review -->\n<!-- sentinel-fingerprints '+JSON.stringify({reviewed_sha:head,open:findings})+' -->',updatedAt:'2026-01-01T00:00:00Z'}]:[],latestReviews:[],ci:pre==='SUCCESS'?'FAILURE':pre,
    requiredChecks:{head,base:'main',checkedAt:Date.now(),complete:true,checks:[{name:'Web CI',state:pre},{name:'License',state:'SUCCESS'},{name:'Review: Sentinel',state:post||'EXPECTED'}],workflows:[]}})
  const resolve = async()=>slug
  const assess: typeof assessReviewReady = (pack,c,w,r,state,e,abort,observe) => assessReviewReady(pack,c,w,r,state,e,abort,observe,
    resolve,async()=>async()=>pr!,async(_id,_signal,guard)=>{
      guard(); marks++; if (uncertain) return undefined
      pr!.draft=false
      return {id:'pr-id',number:17,repository:{id:'repo-id'},state:'OPEN',isDraft:false,baseRefName:'main',headRefOid:head}
    })
  const decision = () => p.one('select * from watch_review_ready where watch=?',watch)
  const poll = async () => {
    const task = dispatchWatch(p,Date.now(),watch)
    assert.ok(task)
    p.run("update tasks set state='running',started=? where id=?",Date.now(),task)
    const current = p.one('select * from tasks where id=?',task)
    await runWatchCheck(p,current,signal,read,evidence,async()=>{approvals++;throw Error('must never approve held workflow')},resolve,assess)
  }
  await poll()
  assert.match(decision().decision,/Blocked:.*Web CI: FAILURE/)
  assert.equal(pendingNotificationItems(p).filter(item=>item.kind==='review').length,0)
  assert.equal(marks,0)
  const repair = p.one('select task from watch_care where watch=?',watch).task
  assert.ok(repair,'existing Babysitter queues a current-head repair')
  const repairing = p.claim()!
  assert.equal(repairing.id,repair)
  const repairRun=randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',repairRun,repairing.thread,repairing.id,'{}','{}')
  const carePrincipal=agentPrincipal(p,repairing,repairRun)
  assert.equal(carePrincipal.care?.watch,watch)
  let ciQueued=6,retryWrites=0,runAttempt=1,runStatus='completed',runPR=17
  const retryApi:Parameters<typeof retryReviewRun>[5]=async()=>async(endpoint,method)=>{
    if(endpoint==='pulls/17')return pr!
    if(endpoint.startsWith('actions/variables/'))return {value:'6'}
    if(endpoint.startsWith('actions/runs?status=queued'))return {total_count:ciQueued}
    if(endpoint==='actions/runs/123')return {id:123,head_sha:head,head_branch:pr!.head.ref,event:'pull_request',repository:repoNode,
      status:runStatus,conclusion:'failure',run_attempt:runAttempt,pull_requests:[{number:runPR,head:{ref:pr!.head.ref},base:{ref:'main',repo:{id:repoNode.id}}}]}
    if(endpoint==='actions/runs/123/rerun-failed-jobs' && method==='POST'){
      retryWrites++
      if(uncertain)throw Error('uncertain response')
      runAttempt=2;runStatus='queued';return null
    }
    throw Error('Unexpected retry endpoint '+endpoint)
  }
  const request={target:url,revision:head,runId:123,attempt:1,note:'Runner failed before executing tests.'}
  await assert.rejects(retryReviewRun(p,carePrincipal,{...request,revision:'e'.repeat(40)},signal,carePrincipal.guard,retryApi),/active review-only Babysitter|exact open PR head/)
  runPR=18
  await assert.rejects(retryReviewRun(p,carePrincipal,request,signal,carePrincipal.guard,retryApi),/exact open PR head/)
  runPR=17
  await assert.rejects(retryReviewRun(p,principal,request,signal,principal.guard,retryApi),/Run stopped/)
  assert.equal(retryWrites,0)
  await assert.rejects(retryReviewRun(p,carePrincipal,request,signal,carePrincipal.guard,retryApi),/Nothing was restarted/)
  ciQueued=0
  if(uncertain) await assert.rejects(retryReviewRun(p,carePrincipal,request,signal,carePrincipal.guard,retryApi),/receipt unavailable/)
  else assert.equal((await retryReviewRun(p,carePrincipal,request,signal,carePrincipal.guard,retryApi)).retry.status,'confirmed')
  // Someone else's restart counts too, even with nothing recorded here.
  p.run("delete from watch_events where stamp like 'retry-actions:%'")
  runAttempt=2;runStatus='completed'
  await assert.rejects(retryReviewRun(p,carePrincipal,{...request,attempt:2},signal,carePrincipal.guard,retryApi),/already restarted once/)
  p.run("insert into watch_events(watch,stamp,detail,at,task) values(?,?,?,?,?)",watch,`retry-actions:${head}:123`,'recorded',Date.now(),repair)
  // Simulate a delayed provider read: the durable receipt still prevents a second submission.
  runAttempt=1;runStatus='completed'
  await assert.rejects(retryReviewRun(p,carePrincipal,request,signal,carePrincipal.guard,retryApi),/already recorded/)
  assert.equal(retryWrites,1)
  setSideSessions(p,true)
  const {side}=startSide(p,p.one('select * from tasks where id=?',job.id) as never,{goal:'Merge it',subject:url})
  const sideJob=p.one('select * from tasks where root=?',side.root), sideRun=randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',sideRun,sideJob.thread,sideJob.id,'{}','{}')
  const inSide=agentPrincipal(p,sideJob,sideRun)
  const fromSide=(more={})=>retryReviewRun(p,inSide,{...request,...more},signal,()=>{},retryApi)
  await assert.rejects(fromSide(),/Run stopped/,'not while it is not running')
  p.run("update tasks set state='running' where id=?",sideJob.id)
  await assert.rejects(fromSide({revision:'e'.repeat(40)}),/active review-only Babysitter/)
  await assert.rejects(fromSide(),/already recorded/,'it shares the one restart with the repair job')
  p.tx(()=>stopSide(p,side,'Done.'))
  assert.equal(retryWrites,1)

  // The receiving repair task is confirmed; fixture GitHub then reports its new head.
  p.finish(repairing,'completed')
  head = 'b'.repeat(40); pr!.head.sha=head; pre='SUCCESS'
  const settleRepair = () => {
    const queued = p.rows("select t.* from watch_care c join tasks t on t.id=c.task where c.watch=? and t.state in ('queued','running')",watch)[0]
    if (queued) {
      p.run("update tasks set state='running',started=? where id=?",Date.now(),queued.id)
      p.finish(queued,'completed')
    }
  }
  settleRepair()
  await poll()
  assert.equal(marks,1)
  assert.match(decision().decision,uncertain ? /did not confirm/ : /awaiting a fresh post-ready/)
  assert.equal(!!decision().transition,!uncertain)
  p.db.close(); p = new Pack(packs,id); recoverWatches(p)
  assert.equal(p.one('select count(*) n from watch_care').n,1)
  await poll()
  assert.equal(marks,1)
  assert.match(decision().decision,uncertain ? /unconfirmed attempt/ : /Review: Sentinel: EXPECTED/)
  if (uncertain) pr!.draft=false // Verified manual/provider recovery; never resend an unknown write.
  post='SUCCESS'
  const desktop = desktopMessages()
  desktop.watch(p)
  settleRepair()
  await poll()
  assert.match(decision().decision,/^Review requested:.*License provider FAILURE/)
  const requiredAdvisory=await evidence(slug,17,signal)
  requiredAdvisory.requiredChecks!.checks.push({name:'License provider',state:'FAILURE'})
  assert.ok(reviewReadyBlockers(requiredAdvisory,policy,false).includes('License provider: FAILURE'),'an advisory can never override a GitHub requirement')
  assert.equal(decision().head,head)
  const readyItems = pendingNotificationItems(p).filter(item=>item.kind==='review')
  assert.equal(readyItems.length,1)
  const body=JSON.parse(p.one('select body from events where id=?',readyItems[0].id).body)
  assert.deepEqual(body.reviewReadyAdvisories,['License provider FAILURE'])
  assert.ok(desktop.collect(p).some(notice=>notice.event===readyItems[0].id && notice.attention===true),'desktop and push attention carry the fresh ready decision')
  assert.equal(inboxUpdates(p).find(item=>item.id===readyItems[0].id)?.url,url)
  assert.deepEqual(JSON.parse(decision().issues),['https://github.com/'+slug+'/issues/42'])
  const observed = decision().observed_at
  settleRepair()
  await poll()
  assert.equal(decision().observed_at,observed,'quiet polls do not produce a new decision')
  assert.deepEqual(pendingNotificationItems(p).filter(item=>item.kind==='review'),readyItems)
  assert.equal(desktop.collect(p).filter(notice=>notice.event===readyItems[0].id).length,0)
  findings=[{file:'sum.mjs',title:'A verified finding'}]
  await poll()
  assert.match(decision().decision,/Blocked:.*Sentinel has 1 unresolved findings/)
  assert.equal(pendingNotificationItems(p).filter(item=>item.kind==='review').length,0)
  findings=[]
  settleRepair()
  await poll()
  assert.match(decision().decision,/^Review requested:/)
  assert.equal(p.rows('select 1 from watch_merge where watch=?',watch).length,0,'a published fix is not set to merge by itself')
  enableWatchMerge(p,watch,'main',false)
  const own = p.one('select * from github_watches where id=?',watch)
  let inspected = 0
  const inspect = async()=>{inspected++;throw Error('evidence unavailable')}
  assert.equal(await checkWatchMerge(p,ownerPrincipal(p,own.member),own,JSON.parse(own.snapshot),signal,inspect,undefined,async()=>slug),false)
  assert.equal(inspected,1,'the owner’s merge request is evaluated like any other')
  p.run('delete from watch_merge where watch=?',watch)
  head='c'.repeat(40); pr!.head.sha=head
  reviewedThreads=[{id:'review-thread',isResolved:false,comments:{nodes:[]}}]
  await poll()
  assert.equal(decision().head,head)
  assert.match(decision().decision,/Blocked:.*Unresolved review threads/)
  assert.equal(pendingNotificationItems(p).filter(item=>item.kind==='review').length,0)
  await setReviewReadyPolicy(p,null,signal)
  assert.equal(decision().decision,'')
  assert.equal(approvals,0)
  assert.equal(marks,1)
})
