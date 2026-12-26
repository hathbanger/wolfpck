import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { refreshIssueBatch, serialIssueBatchView, startIssueBatch } from '../runtime/issue-batches.ts'
import { ownerPrincipal,agentPrincipal } from '../runtime/toolkit/host.ts'
import { addNativeReviewProof,issueBatchHasOtherWork,issueReviewsRequired,recordBuildReviewCheck,reportBuildReview,setIssueReviewBots,setIssueReviewsRequired,waitForBatchReview } from '../runtime/issue-autonomy.ts'
import {
  checkWatchMerge,
  mergeBlockers,
  readMergeEvidence,
  recurringReviewFiles,
  rememberReportFindings,
  reviewersForHead,
} from '../runtime/apps/watch-merge.ts'
import { requestSentinelReview, requestSentryReview, sentinelRequest, usesSentinelLabel } from '../runtime/apps/watch-rereview.ts'
import { reportedActionsIncident } from '../runtime/apps/required-checks.ts'
import { carePresentation, observeCare } from '../runtime/apps/watch-care.ts'
import { openWatchThreads, recordThreadDecision, remainingReviewThreads } from '../runtime/apps/watch-threads.ts'
import { authorizeIssueBatchMerge, dispatchWatch, recordCareRead, manageWatches, recoverWatches, requestChatWatchMerge, runWatchCheck, stopWatch } from '../runtime/github-watches.ts'

const head = 'a'.repeat(40),
  base = 'staging',
  slug = 'example/demo'
const partial = 'Closes #143\n\n**Draft — discovery slice only. Do not merge with the closing link until the rest of #143 is verified.**'
const run = (name: string, app: string, conclusion: string) => ({
  __typename: 'CheckRun',
  name,
  checkSuite: { app: { slug: app } },
  status: 'COMPLETED',
  conclusion,
})
function ready(): Awaited<ReturnType<typeof readMergeEvidence>> {
  return {
    pr: {
      id: 'p',
      number: 17,
      state: 'OPEN',
      isDraft: false,
      headRefOid: head,
      baseRefName: base,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'APPROVED',
    },
    repo: { id: 'r', squashMergeAllowed: true },
    ci: 'SUCCESS',
    requiredChecks: {base,head,checkedAt:0,complete:true,checks:[],workflows:[],workflowApprovals:{complete:true,runs:[]}},
    contexts: [
      run('Review: Sentinel', 'github-actions', 'SUCCESS'),
      {
        ...run('Seer Code Review', 'sentry', 'SUCCESS'),
        summary: 'Review for commit ' + head + '\nNo issues found',
      },
    ],
    latestReviews: [{ state: 'APPROVED' }],
    reviewThreads: [],
    comments: [
      {
        author: { login: 'github-actions', __typename: 'Bot' },
        body:
          '<!-- sentinel-review -->\n<!-- sentinel-fingerprints ' +
          JSON.stringify({ reviewed_sha: head, open: [] }) +
          ' -->',
      },
    ],
  }
}
test('an unconfirmed merge is re-read at GitHub after restart, without repeating the write', async t => {
  const dir = mkdtempSync(join(tmpdir(),'unconfirmed-merge-')), id = randomUUID()
  let p = new Pack(dir,id,'Merge reconciliation')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = p.agent('Tally','Review','T',{provider:'ollama',model:'fixture'})
  const owner = p.one('select owner from threads where id=?',thread).owner
  const watch = randomUUID(), url = 'https://github.com/'+slug+'/pull/17'
  const state = {kind:'pull_request',state:'OPEN',head,baseBranch:base,providerId:'p',repositoryId:'r'}
  p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,?,?,?,'[]',?,'watching',0,0)`,watch,owner,thread,slug,17,url,JSON.stringify(state))
  p.run('insert into watch_care(watch) values(?)',watch)
  p.run('insert into watch_merge(watch,consent,base,detail) values(?,?,?,?)',watch,randomUUID(),base,'Checking')
  p.run('insert into repository_review_opt_out values(?)',slug)
  const evidence = ready(), signal = new AbortController().signal
  let reads = 0, writes = 0
  const poll = () => checkWatchMerge(p,ownerPrincipal(p,owner),p.one('select * from github_watches where id=?',watch),state,signal,
    async () => { reads++; return evidence }, async () => async () => {
      writes++
      evidence.pr.state = 'MERGED'
      throw Error('Connection closed before the response arrived')
    },async () => slug)
  assert.equal(await poll(),false)
  assert.match(p.one('select detail from watch_merge').detail,/merge unconfirmed/)
  p.db.close()
  p = new Pack(dir,id,'Merge reconciliation')
  assert.equal(await poll(),false)
  assert.equal(reads,2)
  assert.equal(writes,1)
})

function optionalFailures() {
  const e=ready()
  e.pr.mergeStateStatus='UNSTABLE'
  e.pr.reviewDecision=null
  e.ci='FAILURE'
  e.contexts.push(run('Console payments','github-actions','FAILURE'),run('Console stack','github-actions','FAILURE'))
  e.requiredChecks!.checks=[{name:'Build',state:'SUCCESS'}]
  e.requiredChecks!.workflows=[{path:'dependency-check-review.yml',source:7,ref:'main',state:'SUCCESS'}]
  e.requiredChecks!.workflowApprovals!.runs=[{name:'OpenAPI',approval:true,url:'https://github.com/example/demo/actions/runs/101'}]
  return e
}

test('an observation poll wakes one waiting acceptance review for the same commit', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'watch-acceptance-recheck-'))
  const p=new Pack(dir,randomUUID(),'Review recheck')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=p.agent('Tally','Review','T',{provider:'ollama',model:'fixture'})
  const member=p.one('select owner from threads where id=?',thread).owner
  const url='https://github.com/'+slug+'/pull/17'
  const watchId=randomUUID()
  const state={kind:'pull_request',state:'OPEN',head,baseBranch:base,providerId:'p',repositoryId:'r',draft:false}
  p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,?,17,?,'[]',?,'watching',0,0)`,watchId,member,thread,slug,url,JSON.stringify(state))
  p.run('insert into watch_care(watch) values(?)',watchId)
  const batch=p.message(thread,'Close all open issues one at a time and merge into '+base+'.')
  p.run("update tasks set state='waiting_for_teammate' where id=?",batch)
  p.run("insert into issue_batches values(?,?,?,'closed',?,?,null)",batch,'',slug,base,Date.now())
  p.run('insert into serial_issue_batches values(?,?)',batch,member)
  p.run("insert into watch_merge(watch,consent,base,detail) values(?,'consent',?,'Fixture')",watchId,base)
  p.run("insert into serial_issue_batch_watches values(?,?,'consent')",batch,watchId)
  const receipt={
    url:url+'#issuecomment-123',viewerDidAuthor:true,author:{__typename:'User',login:'owner'},
    createdAt:'2026-12-01T00:00:00Z',body:'Native proof for `'+head+'`',
  }
  const old=p.message(thread,'Review '+receipt.url)
  const root=p.one('select root from tasks where id=?',old).root
  const checked=JSON.stringify(['Passed tests/example.test.ts'])
  const held='Current required CI and review status are not confirmed for this exact head.'
  p.run("update tasks set state='completed' where id=?",old)
  p.run("insert into issue_batch_reviews values(?,?,'triage',?,?,'waiting',?)",watchId,head,old,checked,held)
  p.run("insert into issue_batch_review_scopes values(?,'consent',null)",old)
  p.run("insert into issue_batch_review_rechecks values(?,?,'consent',?,'triage',?,?,?)",
    old,watchId,head,receipt.url,checked,held)
  const evidence=ready()
  const required={name:'test',state:'IN_PROGRESS'}
  evidence.requiredChecks!.checks=[required]
  evidence.comments.push(receipt)
  let writes=0
  const poll=()=>checkWatchMerge(p,ownerPrincipal(p,member),p.one('select * from github_watches where id=?',watchId),
    state,new AbortController().signal,async()=>evidence,async()=>async()=>{writes++;throw Error('Unexpected merge')},async()=>slug)
  const review=()=>p.one('select r.*,t.input,t.root from issue_batch_reviews r join tasks t on t.id=r.task where r.watch=?',watchId)
  await poll()
  assert.equal(review().task,old)
  required.state='SUCCESS'
  receipt.viewerDidAuthor=false
  await poll()
  assert.equal(review().task,old)
  receipt.viewerDidAuthor=true
  evidence.pr.headRefOid='b'.repeat(40)
  await poll()
  assert.equal(review().task,old)
  evidence.pr.headRefOid=head
  const unrelated=p.message(thread,'Handle another request while watching this PR.')
  const work=p.tx(()=>p.claim())!
  assert.equal(work.id,unrelated)
  const check=dispatchWatch(p,Date.now(),watchId)!
  const observation=p.tx(()=>p.claim())!
  assert.equal(observation.id,check)
  assert.equal(observation.observationOnly,true)
  const response={configuredRepository:slug,issues:[{url,number:17,title:'Check fresh CI',labels:[],
    kind:'pull_request',state:'OPEN',baseBranch:base,tracking:{draft:false,head,providerId:'p',repositoryId:'r',
      failed:[],assignees:[],linked:[],review:'',reviews:0,comments:0}}]}
  let reads=0
  await runWatchCheck(p,observation,new AbortController().signal,async()=>({
    id:'read',outcome:'ok',summary:'Fresh observation',data:response,next:null,artifacts:[],provenance:[],
  }),async()=>{reads++;return evidence},async()=>{throw Error('Unexpected workflow approval')},async()=>slug)
  assert.equal(reads,1)
  assert.equal(p.one('select state from tasks where id=?',unrelated).state,'running')
  const next=review()
  assert.notEqual(next.task,old)
  assert.equal(next.root,root)
  assert.equal(next.checked,checked)
  assert.equal(next.verdict,null)
  assert.match(next.input,/watcher verified that all applicable GitHub merge conditions are clear/)
  assert.ok(next.input.includes(receipt.url))
  p.run("update tasks set state='completed' where id=?",next.task)
  p.run("update issue_batch_reviews set verdict='waiting',detail=? where task=?",held,next.task)
  await poll()
  assert.equal(review().task,next.task)
  assert.equal(p.one('select count(*) n from issue_batch_review_tool_retries where watch=?',watchId).n,1)
  assert.equal(writes,0)
})

test('three disjoint managed reviews can run under Tally and a poll can proceed independently', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'concurrent-managed-review-'))
  const id=randomUUID()
  let p=new Pack(dir,id,'Review queue')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=p.agent('Tally','Triage','T',{provider:'ollama',model:'fixture'})
  const owner=p.one('select owner from threads where id=?',thread).owner
  const batch=p.tx(()=>p.message(thread,'Close all open GitHub issues one at a time and merge into staging.'))
  p.run("update tasks set state='waiting_for_teammate' where id=?",batch)
  p.run("insert into issue_batches values(?,?,?,'closed',?,?,null)",batch,'',slug,base,Date.now())
  p.run('insert into serial_issue_batches values(?,?)',batch,owner)
  const lead=p.one('select * from tasks where id=?',batch)
  const jobs=[17,18,19,20].map(number=>{
    const url='https://github.com/'+slug+'/pull/'+number
    const watch=randomUUID(), consent=randomUUID()
    p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,?,?,'[]',?,'watching',0,0)`,watch,owner,thread,slug,number,url,JSON.stringify({head}))
    p.run("insert into watch_merge(watch,consent,base,detail) values(?,?,?,'Fixture')",watch,consent,base)
    p.run('insert into serial_issue_batch_watches values(?,?,?)',batch,watch,consent)
    waitForBatchReview(p,lead,{id:watch,repository:slug,url},head,consent)
    return {watch,task:p.one('select task from issue_batch_reviews where watch=?',watch).task}
  })
  p.db.close()
  p=new Pack(dir,id,'Review queue')
  const active=Array.from({length:3},()=>p.tx(()=>p.claim())!)
  assert.deepEqual(active.map(job=>job.id),jobs.slice(0,3).map(job=>job.task))
  assert.ok(active.every(job=>job.owner===owner && job.thread===thread))
  assert.equal(p.claim(),undefined)
  p.tx(()=>p.finish(active[0],'completed'))
  // A poll for the completed job uses the freed slot during the other exact-PR reviews.
  const poll=p.tx(()=>{
    const poll=p.message(thread,'Observe the completed review.')
    const watch=p.one('select generation from github_watches where id=?',jobs[0].watch)
    p.run('insert into github_watch_checks values(?,?,?)',poll,jobs[0].watch,watch.generation)
    return poll
  })
  const fourth=p.tx(()=>p.claim())!
  assert.equal(fourth.id,jobs[3].task)
  p.tx(()=>p.finish(fourth,'completed'))
  const checking=p.tx(()=>p.claim())!
  assert.equal(checking.id,poll)
  assert.equal(checking.observationOnly,undefined)
})

test('an existing PR replaces expired backlog consent and needs a fresh exact-head Tally review', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'batch-existing-pr-'))
  const id = randomUUID()
  let p = new Pack(dir, id, 'Existing PR review')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const model = { provider: 'ollama', model: 'fixture' } as const
  const thread = p.agent('Tally', 'Triage', 'T', model)
  const builderThread = p.agent('Bolt', 'Builder', 'B', model)
  const member = p.one('select owner from threads where id=?', thread).owner
  const builder = p.one('select owner from threads where id=?', builderThread).owner
  const batch = p.tx(() => p.message(thread, 'Close all open issues one at a time with Bolt against '+base+' and merge them.'))
  const lead = p.one('select * from tasks where id=?', batch)
  p.run("update tasks set state='waiting_for_teammate' where id=?", batch)
  p.run("insert into issue_batches values(?,?,?,'closed',?,?,null)", batch, '', slug, base, Date.now())
  p.run('insert into serial_issue_batches values(?,?)', batch, builder)
  const target = 'https://github.com/'+slug+'/pull/17'
  const issue = 'https://github.com/'+slug+'/issues/5'
  p.run('insert into issue_batch_items(batch,url) values(?,?)', batch, issue)
  const principal = ownerPrincipal(p, member)
  const signal = AbortSignal.timeout(5000)
  const tracking = { head, providerId: 'p', repositoryId: 'r', reviews: 0, comments: 0,
    threads: 0, failed: [], linked: [], assignees: [], draft: false, homeClosingIssue: issue }
  const response = { configuredRepository: slug, repository: slug, tracker: 'github', canonical: true,
    homepage: null, total: 1, next: null, checkedAt: Date.now(), issues: [
      { number: 17, url: target, kind: 'pull_request' as const, state: 'OPEN', title: 'PR', labels: [],
        baseBranch: base, tracking: { ...tracking, review: '', mergeable: '', ci: '' }, updated: '', excerpt: '',
        author: { login: 'fixture', type: 'User' as const } },
    ] }
  const adopt = () => authorizeIssueBatchMerge(p, lead, null, { url: target, base }, slug, signal, issue, async () => response)
  response.issues[0].tracking.draft = true
  await assert.rejects(adopt, /still a draft/)
  response.issues[0].tracking.draft = false
  response.issues[0].tracking.homeClosingIssue = 'https://github.com/'+slug+'/issues/4'
  await assert.rejects(adopt, /closes only the assigned issue/)
  assert.equal(p.one('select count(*) n from watch_merge').n, 0)
  response.issues[0].tracking.homeClosingIssue = issue
  const row = () => p.one('select * from issue_batches where task=?', batch)
  const closingPull = { url: target, base, state: 'OPEN' }
  const inventory = (pulls: typeof closingPull[], total: number) => async () => ({
    repository: slug, configuredRepository: slug, total: 1, next: null,
    issues: [{ url: issue, title: 'Existing issue', state: 'OPEN',
      triage: { assignees: 0, closingPRs: total, closingPulls: pulls } }],
  })
  const authorize: typeof authorizeIssueBatchMerge = (p, lead, worker, pr, repo, signal, linked) =>
    authorizeIssueBatchMerge(p, lead, worker, pr, repo, signal, linked, async () => response)
  await refreshIssueBatch(p, row(), signal, inventory([closingPull], 2), authorize)
  await refreshIssueBatch(p, row(), signal, inventory([closingPull, { ...closingPull, url: target.replace('/17', '/18') }], 2), authorize)
  assert.equal(p.one('select count(*) n from watch_merge').n, 0)
  await manageWatches(p,principal,{action:'start',target,care:true},async()=>response,principal.guard)
  const legacyWatch = p.one('select * from github_watches')
  const oldBatch = p.tx(()=>p.message(thread,'An earlier backlog'))
  const oldReview = p.tx(()=>p.message(thread,'An earlier native-proof request'))
  p.run("update tasks set state='completed' where id in (?,?)",oldReview,oldBatch)
  p.run("insert into issue_batches values(?,?,?,'closed',?,?,null)",oldBatch,'',slug,base,Date.now())
  p.run('insert into serial_issue_batches values(?,?)',oldBatch,builder)
  p.run('insert into watch_merge(watch,consent,base,detail) values(?,?,?,?)',legacyWatch.id,'old-consent',base,'old')
  p.run('insert into serial_issue_batch_watches values(?,?,?)',oldBatch,legacyWatch.id,'old-consent')
  p.run("insert into issue_batch_reviews values(?,?,'triage',?,null,'waiting','Native fixture was unavailable')",
    legacyWatch.id,head,oldReview)
  const ownerEvent = p.one("select id from events where task=? and author='owner'",batch).id
  p.run("insert into watch_events(watch,stamp,detail,at) values(?,?,'Old confirmation',?)",
    legacyWatch.id,'owner-merge:'+ownerEvent,Date.now())
  assert.equal(await checkWatchMerge(p,principal,legacyWatch,JSON.parse(legacyWatch.snapshot),signal,
    async()=>{throw Error('An ended batch must not inspect or write for merge')},undefined,async()=>slug),false)
  assert.match(p.one('select detail from watch_merge').detail,/previous backlog ended/)
  await refreshIssueBatch(p, row(), signal, inventory([closingPull], 1), authorize)
  const currentConsent = p.one('select consent from watch_merge').consent
  await refreshIssueBatch(p, row(), signal, inventory([closingPull], 1), authorize)
  assert.equal(p.one('select count(*) n from watch_merge').n, 1)
  assert.notEqual(currentConsent,'old-consent')
  assert.equal(p.one('select consent from watch_merge').consent,currentConsent)
  assert.deepEqual(p.rows('select consent,task,verdict from issue_batch_previous_reviews').map(r=>[r.consent,r.task,r.verdict]),
    [['old-consent',oldReview,'waiting']])
  assert.equal(p.one('select count(*) n from issue_batch_reviews').n,0)
  assert.equal(p.one('select issue from issue_batch_existing_prs').issue, issue)
  assert.equal(p.one('select worker from issue_batch_items').worker, null)
  assert.deepEqual(serialIssueBatchView(p).map(row => [row.url,row.pr]), [[issue,target]])

  const watch = p.one('select * from github_watches')
  const evidence = ready()
  evidence.repo.nameWithOwner = slug
  evidence.pr.headRepository = { id: evidence.repo.id }
  evidence.pr.closingIssuesReferences = { totalCount: 1, nodes: [{ url: issue, state: 'OPEN' }] }
  const priorReceipt = {
    url: target+'#issuecomment-123', viewerDidAuthor:true, author:{login:'fixture',__typename:'User'},
    createdAt:new Date(Date.now()-30_000).toISOString(), body:'Native proof for `'+head+'`\nThe acceptance proof passed.',
  }
  const bogusReceipt = {...priorReceipt, url:target+'#issuecomment-234',
    createdAt:new Date().toISOString(), editor:{login:'different-author'} }
  evidence.comments.push(priorReceipt, bogusReceipt)
  let merges = 0
  const poll = () => checkWatchMerge(p, ownerPrincipal(p,member), watch, JSON.parse(watch.snapshot), signal, async () => evidence,
    async () => async () => { merges++; return { merged: true, sha: head } }, async () => slug)
  assert.equal(await poll(), false)
  assert.equal(await poll(), false)
  assert.equal(p.one('select count(*) n from issue_batch_reviews').n, 1)
  const task = p.tx(() => p.claim())!
  assert.equal(task.owner, member)
  assert.ok(task.input.includes(issue))
  assert.ok(task.input.includes(priorReceipt.url))
  assert.ok(!task.input.includes(bogusReceipt.url))
  assert.match(task.input, /focused isolated tests that do not bind sockets or launch the desktop/)
  assert.deepEqual(serialIssueBatchView(p)[0].quietTasks, [task.id])
  const segment = randomUUID()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)', segment, thread, task.id, '{}', '{}')
  const tally = agentPrincipal(p, task, segment)
  const verdict = { target, head, verdict: 'ready', detail: 'Verified the existing PR against the issue.' }
  assert.throws(() => reportBuildReview(p, tally, verdict), /Run a relevant isolated test/)
  recordBuildReviewCheck(p, tally, { action: 'check', target, tests: ['tests/feature.test.ts'] },
    { revision: head, checks: ['Passed tests/feature.test.ts'] })
  const nextPoll = () => p.one('select next_at from github_watches where id=?',watch.id).next_at
  const regularPollAt = Date.now()+60_000
  p.run('update github_watches set next_at=? where id=?',regularPollAt,watch.id)
  reportBuildReview(p, tally, verdict)
  assert.equal(nextPoll(),regularPollAt)
  assert.equal(await poll(),false)
  assert.equal(merges,0)
  const inFlight = dispatchWatch(p,Date.now(),watch.id)!
  p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?",Date.now(),inFlight)
  await runWatchCheck(p,{ ...p.one('select * from tasks where id=?',inFlight), observationOnly:true },signal,
    async()=>{
      p.tx(()=>p.finish(task,'completed'))
      assert.ok(nextPoll()<=Date.now())
      return {id:'read',outcome:'ok',summary:'OK',data:response,next:null,artifacts:[],provenance:[]}
    },async()=>evidence)
  assert.ok(nextPoll()<=Date.now(),'the in-flight observation preserves the completion wake')
  evidence.pr.headRepository.id = 'fork'
  assert.equal(await poll(), false)
  assert.equal(merges, 0)
  evidence.pr.headRepository.id = evidence.repo.id
  evidence.pr.closingIssuesReferences.nodes[0].url = 'https://github.com/'+slug+'/issues/4'
  assert.equal(await poll(), false)
  assert.equal(merges, 0)
  evidence.pr.closingIssuesReferences.nodes[0].url = issue
  p.db.close()
  p = new Pack(dir, id, 'Existing PR review')
  assert.equal(await poll(), true, p.one('select detail from watch_merge').detail)
  assert.equal(merges, 1)
  assert.equal(p.one('select task from issue_batch_reviews').task,task.id)

  // The owner switches off the earlier merge policy and the PR description changes
  // its closing issue while the head stays the same.
  p.run('delete from watch_merge where watch=?',watch.id)
  p.run("update tasks set state='completed' where id=?",batch)
  const otherIssue = issue.replace('/5','/4')
  const newBatch=p.tx(()=>p.message(thread,'Close every open issue one at a time with Bolt and merge into '+base+'.'))
  p.run("update tasks set state='waiting_for_teammate' where id=?",newBatch)
  p.run("insert into issue_batches values(?,?,?,'closed',?,?,null)",newBatch,'',slug,base,Date.now())
  p.run('insert into serial_issue_batches values(?,?)',newBatch,builder)
  p.run('insert into issue_batch_items(batch,url) values(?,?)',newBatch,otherIssue)
  response.issues[0].tracking.homeClosingIssue=otherIssue
  evidence.pr.closingIssuesReferences.nodes[0].url=otherIssue
  await authorize(p,p.one('select * from tasks where id=?',newBatch),null,{url:target,base},slug,signal,otherIssue)
  const newConsent = p.one('select consent from watch_merge').consent
  assert.notEqual(newConsent,currentConsent)
  assert.equal(await poll(),false)
  assert.equal(merges,1)
  assert.equal(p.one('select verdict from issue_batch_reviews').verdict,null)
  const newReview=p.one('select task from issue_batch_reviews').task
  assert.notEqual(newReview,task.id)
  assert.ok(p.one('select input from tasks where id=?',newReview).input.includes(otherIssue))
  assert.deepEqual(p.rows('select consent,task,verdict from issue_batch_previous_reviews where task=?',task.id)
    .map(r=>[r.consent,r.task,r.verdict]),[[currentConsent, task.id, 'ready']])
  assert.deepEqual(p.rows('select consent,issue from issue_batch_review_scopes where task=?',newReview)
    .map(r=>[r.consent,r.issue]),[[newConsent,otherIssue]])


  const reportWaiting = (expectedTask:string, failedCheck?: 'selection' | 'sandbox', passedCheck = false) => {
    const job=p.tx(()=>p.claim())!
    assert.equal(job.id,expectedTask)
    const segment=randomUUID()
    p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',segment,thread,job.id,'{}','{}')
    if (passedCheck) recordBuildReviewCheck(p,agentPrincipal(p,job,segment),
      { action:'check',target,tests:['tests/route.test.ts'] },{ revision:head,checks:['Passed tests/route.test.ts'] })
    if (failedCheck) {
      const invocation=randomUUID()
      p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
        values(?,'agent',?,?,?,?,?,'github.pull_request','fixture',1,?,?,'failed')`,
        invocation,job.owner,p.id,thread,segment,job.root,Date.now(),Date.now())
      const reason = failedCheck === 'selection'
        ? 'Supply the exact source edits to check.'
        : 'Isolated test failed: tests/socket.test.ts. The test requested an operation outside its sandbox. Compare with the same test on the unmodified revision.'
      p.run('insert into toolkit_failures values(?,?,?)',invocation,'tool',reason)
    }
    reportBuildReview(p,agentPrincipal(p,job,segment),{target,head,verdict:'waiting',detail:'Waiting for native proof.'})
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,?,?,?,?,'github.review_build','fixture',1,?,?,'ok')`,
      randomUUID(),job.owner,p.id,thread,segment,job.root,Date.now(),Date.now())
    return job
  }
  const waitForNativeProof = (expectedTask:string, failedCheck?: 'selection' | 'sandbox', passedCheck = false) => {
    const job = reportWaiting(expectedTask,failedCheck,passedCheck)
    p.tx(()=>p.finish(job,'completed'))
  }
  waitForNativeProof(newReview)
  const receipt={
    url:target+'#issuecomment-456',viewerDidAuthor:false,author:{login:'fixture',__typename:'User'},
    createdAt:new Date(Date.now()+30_000).toISOString(),body:'Native proof for `'+head+'`\nThe native acceptance proof passed.',
  }
  evidence.comments.push(receipt)
  assert.equal(await poll(),false)
  assert.equal(p.one('select task from issue_batch_reviews').task,newReview)
  receipt.viewerDidAuthor=true
  receipt.body=receipt.body.replace(head,'f'.repeat(40))
  assert.equal(await poll(),false)
  assert.equal(p.one('select task from issue_batch_reviews').task,newReview)
  receipt.body=receipt.body.replace('f'.repeat(40),head)
  const createdAt=receipt.createdAt
  receipt.createdAt=new Date(0).toISOString()
  assert.equal(await poll(),false)
  assert.equal(p.one('select task from issue_batch_reviews').task,newReview)
  receipt.createdAt=createdAt
  assert.equal(await poll(),false)
  const recheck=p.one('select task,checked,verdict from issue_batch_reviews')
  assert.notEqual(recheck.task,newReview)
  assert.equal(recheck.verdict,null)
  assert.equal(recheck.checked,null)
  assert.ok(p.one('select input from tasks where id=?',recheck.task).input.includes(receipt.url))
  assert.equal(p.one('select task from issue_batch_review_rechecks').task,newReview)
  waitForNativeProof(recheck.task,'selection')
  assert.equal(await poll(),false)
  const sandboxRetry=p.one('select task,checked,verdict from issue_batch_reviews')
  assert.notEqual(sandboxRetry.task,recheck.task)
  assert.equal(sandboxRetry.checked,null)
  assert.equal(sandboxRetry.verdict,null)
  assert.match(p.one('select input from tasks where id=?',sandboxRetry.task).input,/nonempty tests array/)
  assert.ok(p.one('select input from tasks where id=?',sandboxRetry.task).input.includes(receipt.url))
  assert.deepEqual(p.rows('select task,reason from issue_batch_review_tool_retries').map(r=>[r.task,r.reason]),
    [[recheck.task,'isolated test setup']])
  waitForNativeProof(sandboxRetry.task,'sandbox',true)
  assert.equal(await poll(),false)
  assert.equal(p.one('select task from issue_batch_reviews').task,sandboxRetry.task)
  assert.equal(p.one('select count(*) n from issue_batch_review_rechecks').n,1)
  assert.equal(p.one('select count(*) n from issue_batch_review_tool_retries').n,1)
  assert.equal(merges,1)

  // Older runs could finish after recording isolated checks without saving a verdict.
  p.run('update issue_batch_reviews set verdict=null,detail=null where task=?',sandboxRetry.task)
  assert.equal(await poll(),false)
  assert.equal(p.one('select task from issue_batch_reviews').task,sandboxRetry.task)
  const localRun = { target, head, command:'node scripts/local-proof.ts', checks:['Downloaded exact bytes'], result:'passed' }
  assert.throws(()=>addNativeReviewProof(p,{...localRun,head:'f'.repeat(40)}),/verified this PR head/)
  assert.throws(()=>addNativeReviewProof(p,{...localRun,target:target.replace('/17','/18')}),/verified this PR head/)
  p.run('update github_watches set next_at=? where id=?',Date.now()+60_000,watch.id)
  addNativeReviewProof(p,{...localRun,result:'failed'})
  assert.ok(p.one('select next_at from github_watches where id=?',watch.id).next_at>Date.now())
  assert.equal(await poll(),false)
  assert.equal(p.one('select task from issue_batch_reviews').task,sandboxRetry.task)
  const receiptStarted=performance.now()
  const received=addNativeReviewProof(p,localRun)
  assert.deepEqual(addNativeReviewProof(p,localRun),received)
  assert.ok(p.one('select next_at from github_watches where id=?',watch.id).next_at<=Date.now())
  p.db.close()
  p=new Pack(dir,id,'Existing PR review')
  assert.equal(await poll(),false)
  t.diagnostic(`Local receipt to queued Tally review across a Pack reopen: ${Math.round(performance.now()-receiptStarted)} ms`)
  const resumed=p.one('select task,checked,verdict from issue_batch_reviews')
  assert.notEqual(resumed.task,sandboxRetry.task)
  assert.equal(resumed.verdict,null)
  assert.deepEqual(JSON.parse(resumed.checked),['Passed tests/route.test.ts'])
  const resumedInput=p.one('select input from tasks where id=?',resumed.task).input
  assert.ok(resumedInput.includes(received.receipts[0].id))
  assert.match(resumedInput,/Downloaded exact bytes/)
  assert.match(resumedInput,/previous managed review already ran these isolated checks/)
  assert.equal(merges,1)
  waitForNativeProof(resumed.task)
  assert.equal(await poll(),false)
  assert.equal(p.one('select task from issue_batch_reviews').task,resumed.task)
  assert.equal(p.one("select count(*) n from issue_batch_review_rechecks where receipt like 'local:%'").n,1)
  const secondRun = {...localRun,checks:['Downloaded bytes and verified the filename']}
  // Make a new review active so the receipt arrives before it can finish waiting.
  const activeReceipt = addNativeReviewProof(p,secondRun)
  assert.equal(await poll(),false)
  const activeTask = p.one('select task from issue_batch_reviews').task
  const runningReview = reportWaiting(activeTask)
  const latest = addNativeReviewProof(p,{...secondRun,checks:['Verified browser and desktop downloads']})
  assert.equal(await poll(),false)
  assert.equal(p.one('select task from issue_batch_reviews').task,activeTask)
  p.run('update github_watches set next_at=? where id=?',Date.now()+60_000,watch.id)
  p.tx(()=>p.finish(runningReview,'completed'))
  assert.ok(nextPoll()<=Date.now())
  assert.equal(await poll(),false)
  const finishedReview = p.one('select task,checked from issue_batch_reviews')
  assert.notEqual(finishedReview.task,activeTask)
  assert.deepEqual(JSON.parse(finishedReview.checked),['Passed tests/route.test.ts'])
  assert.equal(p.one('select proof from issue_batch_review_native_inputs where task=?',activeTask).proof,activeReceipt.receipts[0].id)
  assert.equal(p.one('select proof from issue_batch_review_native_inputs where task=?',finishedReview.task).proof,latest.receipts[0].id)
  assert.equal(await poll(),false)
  assert.equal(p.one('select task from issue_batch_reviews').task,finishedReview.task)
  assert.equal(issueReviewsRequired(p,slug),true)
  setIssueReviewsRequired(p,newBatch,false)
  p.db.close()
  p=new Pack(dir,id,'Existing PR review')
  assert.equal(issueReviewsRequired(p,slug),false)
  assert.equal(serialIssueBatchView(p).find(row=>row.url===otherIssue)?.reviewsRequired,false)
  const checks = evidence.requiredChecks!
  checks.checks = [{name:'Required CI',state:'FAILURE'}]
  assert.equal(await poll(),false)
  assert.match(p.one('select detail from watch_merge').detail,/Required CI.*failure/)
  assert.equal(merges,1)
  checks.checks = [{name:'Required CI',state:'SUCCESS'}]
  evidence.pr.reviewDecision = 'REVIEW_REQUIRED'
  assert.equal(await poll(),false)
  assert.match(p.one('select detail from watch_merge').detail,/Approval required/)
  evidence.pr.reviewDecision = null
  assert.equal(await checkWatchMerge(p,ownerPrincipal(p,member),watch,JSON.parse(watch.snapshot),signal,
    async()=>evidence,async()=>{
      setIssueReviewsRequired(p,newBatch,true)
      return async()=>{ throw Error('The changed policy must be rechecked before merging') }
    },async()=>slug),false)
  assert.match(p.one('select detail from watch_merge').detail,/Review policy changed/)
  setIssueReviewsRequired(p,newBatch,false)
  assert.equal(await poll(),true)
  assert.equal(merges,2)
  assert.equal(p.one('select task from issue_batch_reviews').task,finishedReview.task)
  const quoted = p.tx(()=>p.message(thread,'> Example: merge into '+base+'\n\nClose all open GitHub issues one at a time with Bolt.'))
  p.run("update tasks set state='waiting_for_teammate' where id=?",quoted)
  // This persisted base could have come from the earlier quote parser or repository discovery.
  p.run("insert into issue_batches values(?,?,?,'closed',?,?,null)",quoted,'',slug,base,Date.now())
  p.run('insert into serial_issue_batches values(?,?)',quoted,builder)
  p.run('insert into issue_batch_items(batch,url) values(?,?)',quoted,issue)
  assert.match(await authorizeIssueBatchMerge(p,p.one('select * from tasks where id=?',quoted),null,
    {url:target,base},slug,signal,issue,async()=>{throw Error('Quoted example cannot read or arm this PR')}),/explicit backlog instruction/)
  assert.equal(p.one('select consent from watch_merge').consent,newConsent)
  p.run("update tasks set state='completed' where id=?",newBatch)
  p.run('update watch_merge set consent=? where watch=?','quoted-legacy-consent',watch.id)
  p.run('insert into serial_issue_batch_watches values(?,?,?)',quoted,watch.id,'quoted-legacy-consent')
  p.run('insert into issue_batch_existing_prs values(?,?,?,?)',quoted,watch.id,'quoted-legacy-consent',issue)
  assert.equal(await checkWatchMerge(p,ownerPrincipal(p,member),watch,JSON.parse(watch.snapshot),signal,
    async()=>{throw Error('An adopted watch authorized only by quoted text must not check for merge')},undefined,async()=>slug),false)
  assert.match(p.one('select detail from watch_merge').detail,/backlog instruction needs an explicit merge target/)
})

test('an adopted PR releases the serial slot when its closing link is removed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'batch-removed-closing-link-'))
  const p = new Pack(dir, randomUUID(), 'Backlog')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const model = { provider: 'ollama', model: 'fixture' } as const
  const thread = p.agent('Tally', 'Triage', 'T', model)
  const bolt = p.agent('Bolt', 'Builder', 'B', model)
  const member = p.one('select owner from threads where id=?', thread).owner
  const builder = p.one('select owner from threads where id=?', bolt).owner
  const task = p.tx(() => p.message(thread, 'Close all open issues one at a time with Bolt and merge into '+base+'.'))
  const issue = 'https://github.com/'+slug+'/issues/5'
  const target = 'https://github.com/'+slug+'/pull/17'
  const principal = ownerPrincipal(p, member)
  const signal = new AbortController().signal
  p.run("update tasks set state='waiting_for_teammate' where id=?", task)
  p.run("insert into issue_batches values(?,?,?,'closed',?,?,null)", task, '', slug, base, Date.now()+60_000)
  p.run('insert into serial_issue_batches values(?,?)', task, builder)
  p.run('insert into issue_batch_items(batch,url) values(?,?)', task, issue)
  await authorizeIssueBatchMerge(p, p.one('select * from tasks where id=?', task), null, {url:target, base},
    slug, signal, issue, async () => ({
      configuredRepository: slug, repository: slug, tracker: 'github', canonical: true,
      homepage: null, total: 1, next: null, checkedAt: Date.now(),
      issues: [{number:17, url:target, kind:'pull_request', state:'OPEN', title:'PR', labels:[], baseBranch:base,
        tracking:{head, providerId:'p', repositoryId:'r', comments:0, reviews:0, threads:0, failed:[], linked:[],
          assignees:[], draft:false, homeClosingIssue:issue, review:'', mergeable:'', ci:''},
        updated:'', excerpt:'', author:{login:'fixture', type:'User'}}],
    }))
  const watch = p.one('select * from github_watches')
  const consent = p.one('select consent from watch_merge').consent
  const evidence = ready()
  evidence.pr.headRepository = {id:'r'}
  let merges = 0
  const poll = () => checkWatchMerge(p, principal, watch, JSON.parse(watch.snapshot), signal, async () => evidence,
    async () => async () => { merges++; return {merged:true, sha:head} }, async () => slug)
  assert.equal(issueBatchHasOtherWork(p, task), true)
  p.run('insert into issue_batch_preflight values(?,?,?,?)',task,issue,'dependency','Waiting for #201.')
  assert.equal(await checkWatchMerge(p,principal,watch,JSON.parse(watch.snapshot),signal,
    async()=>{throw Error('A blocked adoption must not check or merge the PR')},undefined,async()=>slug),false)
  assert.equal(p.one('select detail from watch_merge').detail,'Waiting for #201.')
  assert.equal(issueBatchHasOtherWork(p,task),false)
  assert.equal(p.one('select consent from watch_merge').consent,consent)
  p.run('delete from issue_batch_preflight where batch=? and url=?',task,issue)
  await poll()
  assert.equal(p.one('select consent from watch_merge').consent, consent, 'missing link data cannot revoke consent')
  evidence.pr.closingIssuesReferences = {totalCount:0, nodes:[]}
  assert.equal(await poll(), false)
  assert.equal(merges, 0)
  assert.equal(issueBatchHasOtherWork(p, task), false)
  assert.equal(p.rows('select * from watch_merge').length, 0)
  assert.equal(p.one('select closed_at from issue_batch_items where url=?', issue).closed_at, null)
  assert.equal(p.one('select consent from issue_batch_existing_prs').consent, consent)

  const ownerTask = p.tx(() => p.message(thread, 'Merge '+target+' into '+base+' now.'))
  const request = requestChatWatchMerge(p, p.one('select * from tasks where id=?', ownerTask))
  assert.match(request?.text ?? '', /Merge when ready is on/)
  assert.notEqual(p.one('select consent from watch_merge').consent, consent)
  assert.equal(issueBatchHasOtherWork(p, task), false)
  evidence.pr.reviewDecision = 'CHANGES_REQUESTED'
  assert.equal(await poll(), false, 'standalone consent still requires the ordinary reviews')
  assert.equal(merges, 0)
  evidence.pr.reviewDecision = 'APPROVED'
  assert.equal(await poll(), true)
  assert.equal(merges, 1)
  p.run("update github_watches set status='finished' where id=?", watch.id)
  assert.equal(issueBatchHasOtherWork(p, task), false, 'the history of a finished watch cannot occupy a slot')
})

for (const nextHasPR of [true,false]) test('one-at-a-time adoption holds the slot across restart before '+
  (nextHasPR ? 'another existing PR' : 'a new build'), async t=>{
  const dir=mkdtempSync(join(tmpdir(),'serial-existing-pr-')), id=randomUUID()
  let p=new Pack(dir,id,'Backlog')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const thread=p.agent('Tally','Triage','T',model)
  p.agent('Bolt','Builder','B',model)
  const batch=p.tx(()=>p.message(thread,'Close all open issues one at a time with Bolt, merge into '+base+'.'))
  const signal=new AbortController().signal
  const listing=(number:number,hasPR:boolean) => ({
    url:'https://github.com/'+slug+'/issues/'+number,title:'Issue '+number,state:'OPEN',
    triage:{assignees:0,closingPRs:Number(hasPR),closingPulls:hasPR ?
      [{url:'https://github.com/'+slug+'/pull/'+(20+number),base,state:'OPEN'}] : []},
  })
  const first=listing(1,true), next=listing(2,nextHasPR)
  let open=[first,next]
  const page=(issues:typeof open)=>({repository:slug,configuredRepository:slug,total:issues.length,next:null,issues})
  const lookup=async (_a?:string,_b?:string,_c?:AbortSignal,number?:number)=>
    page(number===1 ? [{...first,state:'CLOSED'}] : open)
  const authorize:typeof authorizeIssueBatchMerge=(p,lead,worker,pr,repo,signal,issue)=>
    authorizeIssueBatchMerge(p,lead,worker,pr,repo,signal,issue,async()=>({
      tracker:'github', repository:slug,configuredRepository:slug,canonical:true,homepage:null,total:1,next:null,checkedAt:Date.now(),
      issues:[{number:Number(pr.url.split('/').pop()),url:pr.url,kind:'pull_request',state:'OPEN',title:'PR',labels:[],
        baseBranch:base,tracking:{head,providerId:'p'+issue,repositoryId:'r',reviews:0,comments:0,threads:0,failed:[],
          linked:[],assignees:[],draft:false,homeClosingIssue:issue,review:'',mergeable:'',ci:''},
        updated:'',excerpt:'',author:{login:'fixture',type:'User'}}],
    }))
  await startIssueBatch(p,p.tx(()=>p.claim())!,signal,lookup)
  const workers=()=>p.rows('select url from issue_batch_items where worker is not null').map(r=>r.url)
  const adopted=()=>p.rows('select issue from issue_batch_existing_prs order by issue').map(r=>r.issue)
  assert.deepEqual(workers(),[])
  const refresh=()=>refreshIssueBatch(p,p.one('select * from issue_batches where task=?',batch),signal,lookup,authorize)
  await refresh()
  assert.deepEqual(adopted(),[first.url])
  assert.deepEqual(workers(),[])
  p.db.close()
  p=new Pack(dir,id,'Backlog')
  await refresh()
  assert.deepEqual(adopted(),[first.url])
  assert.deepEqual(workers(),[])
  open=[next]
  await refresh()
  assert.deepEqual(adopted(),nextHasPR ? [first.url,next.url] : [first.url])
  assert.deepEqual(workers(),nextHasPR ? [] : [next.url])
})

test('a fast PR goes to Bolt before Tally and a requested repair goes back to Bolt on the same head',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'batch-merge-review-'))
  const p=new Pack(dir,randomUUID(),'Merge review')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const thread=p.agent('Tally','Triage','T',model)
  const builderThread=p.agent('Bolt','Builder','B',model)
  const member=p.one('select owner from threads where id=?',thread).owner
  const builder=p.one('select owner from threads where id=?',builderThread).owner
  const batch=p.tx(()=>p.message(thread,'Close all open issues with Bolt.'))
  p.run("update tasks set state='waiting_for_teammate' where id=?",batch)
  p.run("insert into issue_batches values(?,?,?,'closed',?,?,null)",batch,'',slug,base,Date.now())
  p.run('insert into serial_issue_batches values(?,?)',batch,builder)
  const url='https://github.com/'+slug+'/pull/17'
  const fastThread=p.agent('Fast builder','Builder','F',model)
  const worker=p.tx(()=>p.message(fastThread,'Implement the small issue.'))
  p.run("update tasks set state='completed' where id=?",worker)
  p.run('insert into issue_batch_items(batch,url,worker) values(?,?,?)',batch,'https://github.com/'+slug+'/issues/5',worker)
  p.run("insert into issue_build_lanes values(?,'fast',null)",worker)
  p.run('insert into consultation_pr_targets values(?,?,?,1,1)',worker,url,head)
  const c=ownerPrincipal(p,member)
  const source='fixture-source'
  p.run("insert into kit_sources(id,kind,label,location) values(?,'disk',?,?)",source,'fixture','/fixture')
  const issue={number:17,url,kind:'pull_request',state:'OPEN',title:'PR',labels:[],baseBranch:base,
    tracking:{head,providerId:'p',repositoryId:'r',reviews:0,comments:0,threads:0,failed:[],linked:[],assignees:[]}}
  await manageWatches(p,c,{action:'start',target:url,care:true},async()=>({configuredRepository:slug,issues:[issue]}),c.guard,
    Date.now(),new Set([source,'github.issues']))
  const watch=p.one('select * from github_watches')
  assert.deepEqual(JSON.parse(watch.resources),[source])
  p.run('insert into watch_merge(watch,consent,base,detail) values(?,?,?,?)',watch.id,'consent',base,'Checking')
  p.run('insert into serial_issue_batch_watches values(?,?,?)',batch,watch.id,'consent')
  const native = addNativeReviewProof(p,{target:url,head,result:'passed',
    command:'node scripts/native-fixture.ts',checks:['Verified the desktop workflow']})
  const evidence = ready()
  evidence.contexts=[]
  evidence.comments=[]
  let merges=0
  const poll=()=>checkWatchMerge(p,c,watch,JSON.parse(watch.snapshot),AbortSignal.timeout(3000),
    async()=>evidence,async()=>async()=>{merges++;return {merged:true,sha:head}},async()=>slug)
  assert.equal(await poll(),false)
  assert.equal(await poll(),false)
  assert.equal(p.one('select count(*) n from issue_batch_reviews').n,1)
  const claimReview=(expectedThread:string)=>{
    const task=p.tx(()=>p.claim())!
    assert.equal(task.thread,expectedThread)
    const segment=randomUUID()
    p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',segment,expectedThread,task.id,'{}','{}')
    return {task,principal:agentPrincipal(p,task,segment)}
  }
  const bolt=claimReview(builderThread)
  assert.ok(bolt.task.input.includes(native.receipts[0].id))
  assert.equal(await poll(),false)
  assert.equal(p.one('select count(*) n from issue_batch_reviews').n,1)
  const verdict={target:url,head,verdict:'ready',detail:'Checked the acceptance test.'}
  assert.throws(()=>reportBuildReview(p,bolt.principal,verdict),/Run a relevant isolated test/)
  recordBuildReviewCheck(p,bolt.principal,{action:'check',target:url,tests:['tests/feature.test.ts']},
    {revision:'b'.repeat(40),checks:['Passed tests/feature.test.ts']})
  assert.throws(()=>reportBuildReview(p,bolt.principal,verdict),/Run a relevant isolated test/)
  const clear=(review:{task:any;principal:typeof bolt.principal},revision:string)=>{
    recordBuildReviewCheck(p,review.principal,{action:'check',target:url,tests:['tests/feature.test.ts']},
      {revision,checks:['Passed tests/feature.test.ts']})
    reportBuildReview(p,review.principal,{...verdict,head:revision})
    p.tx(()=>p.finish(review.task,'completed'))
  }
  clear(bolt,head)
  assert.equal(await poll(),false)
  const tally=claimReview(thread)
  reportBuildReview(p,tally.principal,{...verdict,verdict:'changes',detail:'The new case regresses an existing behavior.'})
  p.tx(()=>p.finish(tally.task,'completed'))
  assert.equal(await poll(),false)
  const repair=p.tx(()=>p.claim())!
  assert.equal(repair.owner,builder)
  assert.match(repair.input,new RegExp(head))
  assert.equal(merges,0)
  p.tx(()=>p.finish(repair,'completed'))
  const next='c'.repeat(40)
  watch.snapshot=JSON.stringify({...JSON.parse(watch.snapshot),head:next})
  p.run('update github_watches set snapshot=? where id=?',watch.snapshot,watch.id)
  evidence.pr.headRefOid=next
  evidence.requiredChecks!.head=next
  assert.equal(await poll(),false)
  clear(claimReview(builderThread),next)
  assert.equal(await poll(),false)
  clear(claimReview(thread),next)
  setIssueReviewBots(p,batch,['Sentry'])
  assert.equal(await poll(),false)
  assert.match(p.one('select detail from watch_merge').detail,/^Sentry clearance pending · No Sentry review has started.*“Require a separate review” in the Issue queue$/)
  setIssueReviewBots(p,batch,[])
  assert.equal(await poll(),true)
  assert.equal(merges,1)
})
test('a denied thread hands off once, wakes on new evidence, and keeps the merge blocked during independent reviews', async () => {
  const dir=mkdtempSync(join(tmpdir(),'thread-care-')), p=new Pack(dir,randomUUID(),'Thread handoff')
  try {
    const thread=p.agent('Triage','Watch','T',{provider:'ollama',model:'fixture'})
    const owner=ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url='https://github.com/'+slug+'/pull/17', link=url+'#discussion_r17'
    const issue={number:17,url,kind:'pull_request',state:'OPEN',title:'Review script',labels:[],baseBranch:base,
      tracking:{head,providerId:'p',repositoryId:'r',reviews:1,comments:1,threads:1,failed:[],linked:[],assignees:[]}}
    await manageWatches(p,owner,{action:'start',target:url,care:true},async()=>({configuredRepository:slug,issues:[issue]}),owner.guard)
    const w=p.one('select * from github_watches'), state=JSON.parse(w.snapshot)
    const target={id:'thread17',path:'.github/workflows/example.yml',isResolved:false,
      comments:{nodes:[{url:link,bodyText:'Review this line.',author:{__typename:'Bot',login:'github-advanced-security'}}]},
      latest:{totalCount:1,nodes:[{id:'comment17',updatedAt:'2026-12-01T00:00:00Z'}]}}
    const read=()=>openWatchThreads(p,w.id,url,head,[target])
    state.openThreads=read()
    p.run('update github_watches set snapshot=? where id=?',JSON.stringify(state),w.id)
    const task=p.one('select task from watch_care').task
    const c={...owner,care:{watch:w.id,task,url}}
    p.tx(()=>{recordThreadDecision(p,c,head,state.openThreads[0],'access'); recordThreadDecision(p,c,head,state.openThreads[0],'access')})
    assert.equal(p.one("select count(*) n from watch_events where stamp like 'thread-access:%'").n,1)
    state.openThreads=read()
    p.run("update tasks set state='completed' where id=?",task)
    assert.equal(observeCare(p,w,state,link),undefined)
    assert.equal(observeCare(p,w,state,link),undefined)
    assert.equal(remainingReviewThreads(state),0)
    const e=ready()
    e.reviewThreads=[target]
    assert.ok(mergeBlockers(e,base).includes('1 open review thread'))
    assert.equal(carePresentation({},w,state,false,thread).group,'maintainer')
    assert.equal(carePresentation({disposition:'needs_decision'},w,state,false,thread).group,'decision')
    assert.equal(carePresentation({disposition:'critical'},w,state,false,thread).group,'attention')
    p.run('update kit_settings set revision=revision+1')
    state.openThreads=read()
    assert.equal(remainingReviewThreads(state),1)
    const next=observeCare(p,w,state,link)!
    assert.ok(next)
    const resumed={...owner,care:{watch:w.id,task:next,url}}
    await manageWatches(p,resumed,{action:'report',disposition:'waiting',note:'Maintainer interaction is independent of both reviews.',
      target:url,revision:head,independentThreads:[target.id]},async()=>({}),owner.guard)
    state.openThreads=read()
    assert.equal(remainingReviewThreads(state),0)
    target.latest.totalCount++
    state.openThreads=read()
    assert.equal(remainingReviewThreads(state),1)
    assert.equal(state.openThreads[0].disposition,undefined)
  } finally {p.db.close();rmSync(dir,{recursive:true,force:true})}
})
test('the current Sentinel approval explains the merge hold and takes precedence over an old task note', () => {
  const e=ready()
  e.requiredChecks!.workflowApprovals!.runs=[{name:'Review: Sentinel',approval:true,sentinelReview:true,url:'https://github.com/example/demo/actions/runs/101'}]
  assert.deepEqual(mergeBlockers(e,base,undefined,undefined,['Sentinel','Sentry']),[])
  e.comments=[]
  const message='Sentinel needs workflow approval on GitHub'
  assert.deepEqual(mergeBlockers(e,base,undefined,undefined,['Sentinel','Sentry']),[message])
  const state={head,baseBranch:base,requiredChecks:e.requiredChecks,reviewers:reviewersForHead(e)}
  const waiting={state:'completed',disposition:'waiting',strategy:'verify_dependency',dependency:'old test output'}
  const w={consent:'yes',merge_head:head,merge_detail:'Checking merge requirements'}
  assert.equal(carePresentation(waiting,w,state,false,'t').summary,message)
  e.requiredChecks!.head='c'.repeat(40)
  assert.ok(!mergeBlockers(e,base,undefined,undefined,['Sentinel','Sentry']).includes(message))
  assert.equal(carePresentation(waiting,w,state,false,'t').summary,w.merge_detail)
})

test('an unchanged Sentinel report waiting for approval does not keep dispatching comment repairs', async () => {
  const dir=mkdtempSync(join(tmpdir(),'held-review-')), p=new Pack(dir,randomUUID(),'Held review')
  try {
    const thread=p.agent('Triage','Review','T',{provider:'ollama',model:'fixture'})
    const owner=ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url='https://github.com/'+slug+'/pull/17', report=url+'#issuecomment-101'
    const issue={number:17,url,kind:'pull_request',title:'Fix dates',state:'OPEN',baseBranch:base,labels:[],
      tracking:{head,providerId:'p',repositoryId:'r',threads:0,review:'APPROVED',ci:'SUCCESS',comments:0,reviews:0,assignees:[],failed:[],linked:[]}}
    await manageWatches(p,owner,{action:'start',target:url,care:true},async()=>({configuredRepository:slug,issues:[issue]}),owner.guard)
    const w=p.one('select * from github_watches'),state=JSON.parse(w.snapshot)
    p.run("insert into watch_merge(watch,consent,base,detail) values(?,'owner',?,'Checking')",w.id,base)
    state.requiredChecks={head,base,checks:[],workflows:[],workflowApprovals:{runs:[
      {name:'Review: Sentinel',url:url+'/checks',approval:true,sentinelReview:true}]}}
    state.reviewers={Sentinel:{open:null,links:[report]},Sentry:{open:0,links:[]}}
    const first=observeCare(p,w,state,report)
    assert.ok(first)
    p.run("update tasks set state='completed' where id=?",first)
    p.run("update watch_care set disposition='waiting',next_work=0 where task=?",first)
    assert.equal(observeCare(p,w,state),undefined)
    state.threads=1
    assert.ok(observeCare(p,w,state))
  } finally {p.db.close();rmSync(dir,{recursive:true,force:true})}
})

test('an owner proof handoff reaches the reviewer ahead of queued automatic conflict repairs', async t => {
  const dir = mkdtempSync(join(tmpdir(),'owner-proof-priority-'))
  const p = new Pack(dir,randomUUID(),'Proof handoff')
  t.after(() => {p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = p.agent('Tally','Reviewer','T',{provider:'ollama',model:'fixture'})
  const owner = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
  const url = 'https://github.com/'+slug+'/pull/17'
  const issue = {number:17,url,kind:'pull_request',title:'Repair',state:'OPEN',baseBranch:'main',labels:[],
    tracking:{head,providerId:'p',repositoryId:'r',threads:0,comments:0,reviews:0,linked:[],failed:[],assignees:[]}}
  await manageWatches(p,owner,{action:'start',target:url,care:true},
    async()=>({configuredRepository:slug,issues:[issue]}),owner.guard)
  const watch=p.one('select * from github_watches')
  const runningTask=p.message(thread,'Finish the current review.')
  const running=p.claim()!
  assert.equal(running.id,runningTask)
  const repair=observeCare(p,watch,{...JSON.parse(watch.snapshot),mergeable:'CONFLICTING'})
  assert.ok(repair)
  const handoff=p.message(thread,'Record the passing native proof for PR #42.')
  assert.equal(p.claim(),undefined,'the existing running reviewer turn finishes first')
  p.finish(running,'completed')
  const claimed=p.claim()!
  assert.equal(claimed.id,handoff)
  p.finish(claimed,'completed')
  assert.equal(p.claim()!.id,repair,'the background job resumes from its original queue entry')
})

test('a newly observed head retires a queued automatic repair for the previous head', async t => {
  const dir=mkdtempSync(join(tmpdir(),'stale-watch-repair-'))
  const p=new Pack(dir,randomUUID(),'Repair superseded')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=p.agent('Tally','Review','T',{provider:'ollama',model:'fixture'})
  const owner=ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
  const target='https://github.com/'+slug+'/pull/17'
  const issue={number:17,url:target,kind:'pull_request',state:'OPEN',baseBranch:'main',title:'Repair',labels:[],
    tracking:{head,providerId:'p17',repositoryId:'r',threads:0,comments:0,reviews:0,linked:[],failed:[],assignees:[]}}
  await manageWatches(p,owner,{action:'start',target,care:true},
    async()=>({configuredRepository:slug,issues:[issue]}),owner.guard)
  const watch=p.one('select * from github_watches')
  const state=JSON.parse(watch.snapshot)
  const repair=observeCare(p,watch,{...state,mergeable:'CONFLICTING'})!
  assert.equal(p.one('select state from tasks where id=?',repair).state,'queued')
  assert.equal(observeCare(p,watch,{...state,head:'b'.repeat(40),mergeable:'MERGEABLE'}),undefined)
  assert.equal(p.one('select state from tasks where id=?',repair).state,'cancelled')
  assert.equal(p.one('select task from watch_care where watch=?',watch.id).task,null)
  const replacement = observeCare(p,watch,{...state,head:'b'.repeat(40),mergeable:'CONFLICTING'})
  assert.ok(replacement)
  assert.equal(p.claim()?.id,replacement)
  observeCare(p,watch,{...state,head:'c'.repeat(40),mergeable:'MERGEABLE'})
  assert.equal(p.one('select state from tasks where id=?',replacement).state,'running')
})

test('merge checks the target branch, resolved conversations and both independent reviewers', () => {
  assert.deepEqual(mergeBlockers(ready(),base,undefined,undefined,['Sentinel','Sentry']), [])
  for (const change of [
    (e: ReturnType<typeof ready>) => {
      e.pr.isDraft = true
    },
    (e) => {
      e.pr.mergeStateStatus = 'BEHIND'
    },
    (e) => {
      e.latestReviews = [{ state: 'CHANGES_REQUESTED' }]
    },
    (e) => {
      e.reviewThreads = [{ isResolved: false }]
    },
    (e) => {
      e.pr.mergeStateStatus = 'BLOCKED'
    },
    (e) => {
      e.pr.mergeable = 'UNKNOWN'
    },
    (e) => {
      e.pr.headRefOid = 'b'.repeat(40)
    },
    (e) => {
      e.pr.baseRefName = 'main'
    },
    (e) => {
      e.comments = []
    },
    (e) => {
      e.comments[0].author.login = 'contributor'
    },
    (e) => {
      e.comments[0].body = e.comments[0].body.replace(
        '"open":[]',
        '"open":[{}]',
      )
    },
    (e) => {
      e.contexts[1].checkSuite.app.slug = 'other'
    },
    (e) => {
      e.contexts[1].conclusion = 'SKIPPED'
    },
    (e) => {
      e.contexts[1].summary = 'Timed out'
      e.contexts[1].conclusion = 'NEUTRAL'
    },
  ] as Array<(e: ReturnType<typeof ready>) => void>) {
    const e = ready()
    change(e)
    assert.ok(mergeBlockers(e,base,undefined,undefined,['Sentinel','Sentry']).length)
  }
  const e = ready()
  e.contexts[1] = {
    ...e.contexts[1],
    conclusion: 'NEUTRAL',
    summary: 'Review for commit ' + head + '\n1 comment published',
  }
  assert.deepEqual(mergeBlockers(e,base,undefined,undefined,['Sentinel','Sentry']), ['1 open Sentry finding'])
  e.reviewThreads = [
    {
      isResolved: true,
      comments: {
        nodes: [
          {
            author: { login: 'sentry', __typename: 'Bot' },
            commit: { oid: head },
          },
        ],
      },
    },
  ]
  assert.deepEqual(mergeBlockers(e,base,undefined,undefined,['Sentinel','Sentry']), [])
  e.reviewThreads[0].comments.nodes[0].originalCommit={oid:'d'.repeat(40)}
  assert.deepEqual(mergeBlockers(e,base,undefined,undefined,['Sentinel','Sentry']),['1 open Sentry finding'])
  e.contexts=e.contexts.filter(r=>r.name!=='Seer Code Review')
  assert.equal(reviewersForHead(e).Sentry.previousFindingsAt,'d'.repeat(40))
  const plain = ready()
  plain.comments = []
  plain.contexts = plain.contexts.filter(check => !['Review: Sentinel','Seer Code Review'].includes(check.name))
  assert.deepEqual(mergeBlockers(plain, base), [], 'a repository without review bots merges on its own rules')
  assert.deepEqual(mergeBlockers(plain, base, undefined, undefined, ['Sentinel']), ['Sentinel clearance pending'])
})

test('a PR description can hold a green pull request without treating quoted examples as a hold', () => {
  const e = ready()
  e.pr.body = partial
  assert.deepEqual(mergeBlockers(e,base),['PR description asks to hold the merge'])
  e.pr.body = 'Closes #146\n\n**Draft; do not merge.** This is the synthetic first step.'
  assert.deepEqual(mergeBlockers(e,base),['PR description asks to hold the merge'])
  e.pr.body = 'Adds a labeled setting.\n\n> Do not merge before finishing.\n\n```text\nDo not merge.\n```'
  assert.deepEqual(mergeBlockers(e,base),[])
})
test('review status follows the latest trusted attempt on this commit', () => {
  const evidence=ready()
  const clean={...evidence.contexts[1],databaseId:102}
  const pending={...clean,status:'IN_PROGRESS',conclusion:null,summary:null,startedAt:new Date().toISOString()}
  evidence.contexts=[evidence.contexts[0],{...pending,databaseId:101},clean,
    {...pending,databaseId:120,checkSuite:{app:{slug:'another-app'}}}]
  assert.equal(reviewersForHead(evidence).Sentry.open,0)
  assert.equal(reviewersForHead(evidence).Sentry.pending,undefined)
  evidence.contexts.push({...pending,databaseId:103})
  const reviewing=reviewersForHead(evidence).Sentry
  assert.equal(reviewing.open,null)
  assert.equal(reviewing.pending,true)
  assert.equal(reviewing.startedAt,pending.startedAt)
  evidence.contexts.push({...clean,databaseId:104,summary:'Review for commit '+ 'b'.repeat(40)+'\nNo issues found'})
  assert.equal(reviewersForHead(evidence).Sentry.open,null)
})
test('a waiting watch names CI failures and shows its own polling state', () => {
  const watch={owner:'Triage',thread:'here',next_at:Date.now()+60000}
  const state={failed:['Console payments','Console stack'],reviewers:{Sentry:{open:0},Sentinel:{open:0}}}
  const care={disposition:'waiting',note:'Awaiting Sentry',next_work:Date.now()+3600000}
  const message=(w:Record<string,unknown>=watch,s:Record<string,unknown>=state)=>carePresentation(care,w,s,false,'here').summary
  assert.match(message(),/^2 CI checks failing · next check /)
  assert.equal(message({...watch,pollState:'queued'}),'2 CI checks failing · refresh queued')
  assert.equal(message({...watch,pollState:'running'},{failed:[],reviewers:{Sentry:{pending:true}}}),'Sentry reviewing · refreshing now')
  const blocked = {...care,state:'blocked'}
  const merging = {...watch,consent:true,merge_head:'head',merge_detail:'1 open review thread'}
  assert.match(carePresentation(blocked,merging,{...state,head:'head'},false,'here').summary,/^Repair stopped · retry at /)
  assert.match(carePresentation({...blocked,next_work:1},merging,state,false,'here').summary,/retry due on the next check/)
})
test('a missing, unsuccessful or unverified required result holds an otherwise clean merge', () => {
  const awaiting=optionalFailures()
  const approvals=awaiting.requiredChecks!.workflowApprovals!
  assert.deepEqual(mergeBlockers(awaiting,base),[])
  awaiting.requiredChecks!.workflows[0]={path:'openapi.yml',source:7,ref:'main',state:'ACTION_REQUIRED',url:approvals.runs[0].url}
  assert.deepEqual(mergeBlockers(awaiting,base),['OpenAPI awaits workflow approval'])
  awaiting.requiredChecks!.workflows[0].state='SUCCESS'
  approvals.runs=[]
  approvals.complete=false
  assert.deepEqual(mergeBlockers(awaiting,base),[])
  for (const state of ['EXPECTED','FAILURE','IN_PROGRESS','CANCELLED','ACTION_REQUIRED']) {
    const e = ready()
    e.requiredChecks!.checks = [{name:'Build',state}]
    assert.ok(mergeBlockers(e,base).some(reason => reason.includes('Build')))
  }
  const e = ready()
  for (const state of ['SKIPPED','NEUTRAL']) {
    e.requiredChecks!.checks=[{name:'Build',state}]
    assert.deepEqual(mergeBlockers(e,base),[])
  }
  e.requiredChecks!.complete = false
  assert.ok(mergeBlockers(e,base).includes('Required checks unverified'))
  e.requiredChecks!.complete = true
  e.requiredChecks!.workflows = [{path:'policy.yml',source:7,ref:'main',state:'IN_PROGRESS'}]
  assert.ok(mergeBlockers(e,base).some(reason => reason.includes('policy.yml')))
  e.requiredChecks!.workflows[0].state = 'SUCCESS'
  assert.deepEqual(mergeBlockers(e,base),[])
})
test('recurring review evidence counts distinct original revisions on files with open threads', () => {
  const thread = (path: string, oid: string, isResolved: boolean) => ({path,isResolved,comments:{nodes:[{originalCommit:{oid},commit:{oid:head}}]}})
  assert.deepEqual(recurringReviewFiles([thread('a.ts',head,true),thread('a.ts','b'.repeat(40),false),
    thread('a.ts',head,true),thread('b.ts',head,false),thread('c.ts','b'.repeat(40),true),thread('c.ts',head,true)]),
    [{path:'a.ts',revisions:2,reviewedHeads:[head,'b'.repeat(40)],openHeads:['b'.repeat(40)],findings:[]}])
})
test('current Sentinel summary can reopen a file from resolved inline feedback or an older summary', () => {
  const evidence = ready()
  const url = 'https://github.com/example/demo/pull/17#issuecomment-100'
  const report = evidence.comments[0]
  Object.assign(evidence.repo,{nameWithOwner:slug})
  Object.assign(evidence.pr,{number:17})
  Object.assign(report,{url,body:'<!-- sentinel-review -->\n<!-- sentinel-fingerprints '+JSON.stringify({
    reviewed_sha:head,open:[{file:'labels.ts',title:'Keep empty labels'}],
  })+' -->'})
  const current = reviewersForHead(evidence).Sentinel.findings!
  assert.equal(current[0].url,url)
  const previous = {...current[0],revision:'b'.repeat(40)}
  const thread = {path:previous.path,isResolved:true,comments:{nodes:[{originalCommit:{oid:previous.revision}}]}}
  assert.equal(recurringReviewFiles([thread],current)[0].revisions,2)
  const history = rememberReportFindings([previous],current)
  assert.deepEqual(rememberReportFindings(history,current),history)
  assert.equal(recurringReviewFiles([],current,history)[0].findings[0].open,true)
  assert.deepEqual(recurringReviewFiles([],[],history),[])
  Object.assign(report,{lastEditedAt:'now',editor:{login:'some-user',__typename:'User'}})
  assert.equal(reviewersForHead(evidence).Sentinel.findings,undefined)
})
test('care discovers both review sources and starts one repair with merge switched off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'care-reviews-'))
  const p = new Pack(dir,randomUUID(),'Review proof')
  try {
    const thread=p.agent('Triage','Watch','T',{provider:'ollama',model:'fixture'})
    const owner=ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url='https://github.com/'+slug+'/pull/17'
    const issues=[{number:17,kind:'pull_request',state:'OPEN',title:'Correct the release date',url,labels:[],baseBranch:base,
      tracking:{head,providerId:'p',repositoryId:'r',ci:'SUCCESS',review:'APPROVED',reviews:0,comments:0,threads:0,assignees:[],linked:[],failed:[]}}]
    const data={configuredRepository:slug,issues}
    await manageWatches(p,owner,{action:'start',target:url,care:true},async()=>data,owner.guard)
    const w=p.one('select * from github_watches')
    const other=url.replace('/17','/18')
    await manageWatches(p,owner,{action:'start',target:other},async()=>({configuredRepository:slug,
      issues:[{...issues[0],number:18,url:other,tracking:{...issues[0].tracking,providerId:'other'}}]}),owner.guard)
    const assignment={...owner,care:{watch:w.id,task:'care-job',url}}
    const list=await manageWatches(p,assignment,{action:'list'},async()=>data,owner.guard)
    assert.deepEqual(list.watches.map(watch=>watch.url),[url])
    assert.equal(p.rows('select * from watch_care_jobs').length,0)
    const evidence=ready()
    evidence.repo.nameWithOwner=slug
    evidence.requiredChecks!.checks=[{name:'Build',state:'FAILURE',failedSteps:['Format changed files']}]
    evidence.comments[0].body=evidence.comments[0].body.replace('"open":[]','"open":["wrong-month"]')
    evidence.comments[0].url=url+'#issuecomment-101'
    evidence.reviewThreads=[{isResolved:false,comments:{nodes:[{url:url+'#discussion_r102',author:{login:'sentry',__typename:'Bot'},commit:{oid:head}}]}}]
    assert.equal(reviewersForHead(evidence).Sentry.open,1)
    const poll=async()=>{
      const task=dispatchWatch(p,Date.now(),w.id)!
      p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?",Date.now(),task)
      await runWatchCheck(p,p.one('select * from tasks where id=?',task),new AbortController().signal,
        async()=>({id:'read',outcome:'ok',summary:'OK',data,next:null,artifacts:[],provenance:[]}),async()=>evidence)
    }
    await manageWatches(p,owner,{action:'configure',target:url,minutes:15},async()=>data,owner.guard)
    const seer=evidence.contexts[1]
    evidence.contexts[1]={...seer,status:'IN_PROGRESS',conclusion:null,startedAt:new Date().toISOString()}
    await poll()
    const schedule=()=>p.one('select checked,next_at from github_watches where id=?',w.id)
    const reviewing=schedule()
    assert.ok(reviewing.next_at-reviewing.checked>=60000 && reviewing.next_at-reviewing.checked<63000)
    evidence.contexts[1]=seer
    await poll()
    const finished=schedule()
    assert.ok(finished.next_at-finished.checked>=15*60000)
    assert.equal(p.rows('select * from watch_merge').length,0)
    const jobs=p.rows('select tasks.id,input from watch_care_jobs join tasks on tasks.id=watch_care_jobs.task')
    assert.equal(jobs.length,1)
    assert.match(jobs[0].input,/Prioritize these required GitHub checks for staging/)
    assert.match(jobs[0].input,/Format changed files/)
    for(const link of [evidence.comments[0].url,url+'#discussion_r102']) assert.ok(jobs[0].input.includes(link))
    assert.deepEqual(JSON.parse(p.one('select snapshot from github_watches where id=?',w.id).snapshot).reviewers,reviewersForHead(evidence))
    const nextHead='b'.repeat(40)
    const observation={...data,issues:[{...issues[0],tracking:{...issues[0].tracking,head:nextHead}}]}
    const worker={...assignment,care:{...assignment.care,task:jobs[0].id}}
    recordCareRead(p,assignment,observation,101)
    assert.equal(p.rows('select * from watch_live').length,0)
    recordCareRead(p,worker,observation,103)
    recordCareRead(p,worker,data,102)
    recordCareRead(p,worker,{...data,configuredRepository:'example/elsewhere'},104)
    recordCareRead(p,worker,{...data,issues:[{...issues[0],tracking:{...issues[0].tracking,providerId:'other'}}]},105)
    assert.equal(JSON.parse(p.one('select snapshot from watch_live').snapshot).head,nextHead)
    assert.equal(p.one('select observed from watch_live').observed,103)
    assert.equal(JSON.parse(p.one('select snapshot from github_watches where id=?',w.id).snapshot).head,head)
    p.run("update tasks set state='interrupted' where id in (select task from watch_care_jobs)")
    recoverWatches(p)
    await poll()
    assert.equal(p.rows('select * from watch_care_jobs').length,2)
    evidence.pr.headRefOid='b'.repeat(40)
    await poll()
    assert.equal(JSON.parse(p.one('select snapshot from github_watches where id=?',w.id).snapshot).reviewers,undefined)
    // The same PR keeps receiving observations while its repair owns all GitHub writes.
    const repair=p.claim()!
    assert.equal(p.one('select watch from watch_care_jobs where task=?',repair.id).watch,w.id)
    const same=dispatchWatch(p,Date.now(),w.id)
    const otherWatch=p.one('select id from github_watches where number=18').id
    const independent=dispatchWatch(p,Date.now(),otherWatch)
    const live=p.claim([repair.id])!
    assert.equal(live.id,same)
    assert.equal(live.observationOnly,true)
    evidence.pr.headRefOid=head
    p.run('insert into watch_merge(watch,consent,base,detail) values(?,?,?,?)',w.id,'opted-in',base,'Old merge status')
    await runWatchCheck(p,live,new AbortController().signal,
      async()=>({id:'read',outcome:'ok',summary:'OK',data,next:null,artifacts:[],provenance:[]}),async()=>evidence)
    const saved=JSON.parse(p.one('select snapshot from github_watches where id=?',w.id).snapshot)
    assert.equal(saved.threads,1)
    assert.equal(saved.reviewers.Sentry.open,1)
    assert.match(p.one('select detail from watch_merge where watch=?',w.id).detail,/1 open review thread/)
    assert.equal(p.one('select task from watch_care where watch=?',w.id).task,repair.id)
    const otherPoll=p.claim([repair.id])!
    assert.equal(otherPoll.id,independent)
    assert.equal(otherPoll.observationOnly,undefined)
    p.finish(otherPoll,'completed')
    p.finish(repair,'completed')
    const unwinding=dispatchWatch(p,Date.now(),w.id)!
    const last=p.claim([repair.id])!
    assert.equal(last.id,unwinding)
    assert.equal(last.observationOnly,true)
    p.finish(last,'completed')
    const exclusive=dispatchWatch(p,Date.now(),w.id)
    const full=p.claim()!
    assert.equal(full.id,exclusive)
    assert.equal(full.observationOnly,undefined)
  } finally {
    p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})
test('ordinary PRs can request Sentinel after the protected workflow skips a gated synchronize event', async () => {
  const dir=mkdtempSync(join(tmpdir(),'review-gated-sync-')), p=new Pack(dir,randomUUID(),'Review')
  try {
    const thread=p.agent('Triage','Watch','T',{provider:'ollama',model:'fixture'})
    const c=ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url='https://github.com/'+slug+'/pull/17'
    const issue={number:17,url,kind:'pull_request',state:'OPEN',title:'Update dates',labels:['ai-review'],baseBranch:'staging',
      tracking:{head,providerId:'p',repositoryId:'r',reviews:0,comments:0,threads:0,linked:[],assignees:[],failed:[]}}
    await manageWatches(p,c,{action:'start',target:url,care:true},async()=>({configuredRepository:slug,issues:[issue]}),c.guard)
    const w=p.one('select * from github_watches'), state=JSON.parse(w.snapshot)
    state.reviewers={Sentinel:{open:null,previousFindingsAt:'c'.repeat(40)}}
    const pr={baseRefOid:'b'.repeat(40),baseRefName:'staging'}
    const yaml=`on: {pull_request: {types: [opened, reopened, ready_for_review, labeled, synchronize]}}
jobs:
  sentinel:
    if: |
      github.actor != 'dependabot[bot]' && (
        (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository &&
          (github.event.action != 'labeled' || github.event.label.name == 'ai-review') &&
          (github.event.action != 'synchronize' ||
            (github.base_ref == 'staging' && contains(github.event.pull_request.labels.*.name, 'auto-merge-candidate'))) &&
          !(github.event.action == 'opened' && contains(github.event.pull_request.labels.*.name, 'ai-review'))))
    steps:
      - uses: Acme-Labs/Sentinel-gh-action@${head}
`
    assert.equal(usesSentinelLabel(yaml,{base:'staging',labels:['ai-review']}),true)
    assert.equal(usesSentinelLabel(yaml,{base:'staging',labels:['ai-review','auto-merge-candidate']}),false)
    assert.equal(usesSentinelLabel(yaml,{base:'staging'}),false)
    const writes:string[]=[]
    let labels=['ai-review','auto-merge-candidate'], conclusion:string|null='skipped'
    const api=async()=>async(route:string,method='GET')=>{
      if(method==='DELETE'){writes.push(method);labels=labels.filter(label=>label!=='ai-review');return []}
      if(method==='POST'){writes.push(method);labels.push('ai-review');return labels.map(name=>({name}))}
      if(route.startsWith('pulls/'))return {node_id:'p',head:{sha:head,repo:{full_name:slug}},base:{sha:pr.baseRefOid},state:'open',labels:labels.map(name=>({name}))}
      if(route.startsWith('contents/'))return {encoding:'base64',size:yaml.length,content:Buffer.from(yaml).toString('base64')}
      return {total_count:1,workflow_runs:[{head_sha:head,pull_requests:[{number:17}],conclusion}]}
    }
    const check=()=>requestSentinelReview(p,c,w,state,pr,new AbortController().signal,api,async()=>slug)
    await check()
    labels=['ai-review']
    conclusion=null
    await check()
    conclusion='success'
    await check()
    assert.deepEqual(writes,[])
    conclusion='skipped'
    await check()
    await check()
    assert.deepEqual(writes,['DELETE','POST'])
    assert.equal(p.one('select phase from watch_review_requests').phase,'sent')
  } finally { p.db.close();rmSync(dir,{recursive:true,force:true}) }
})

test('request a fresh Sentinel review through an opted-in base workflow and recover an interrupted label change', async (t) => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-01T12:00:00Z')})
  const dir=mkdtempSync(join(tmpdir(),'review-label-')), p=new Pack(dir,randomUUID(),'Review')
  try {
    const thread=p.agent('Triage','Watch','T',{provider:'ollama',model:'fixture'})
    const c=ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const url='https://github.com/'+slug+'/pull/17'
    const issue={number:17,url,kind:'pull_request',state:'OPEN',title:'Update dates',labels:['ai-review'],baseBranch:base,
      tracking:{head,providerId:'p',repositoryId:'r',reviews:0,comments:0,threads:0,linked:[],assignees:[],failed:[]}}
    await manageWatches(p,c,{action:'start',target:url,care:true},async()=>({configuredRepository:slug,issues:[issue]}),c.guard)
    const w=p.one('select * from github_watches'), state=JSON.parse(w.snapshot)
    state.reviewers={Sentinel:{open:null,previousFindingsAt:'c'.repeat(40)}}
    const pr={baseRefOid:'b'.repeat(40),baseRefName:base}
    let labeled=true, loseResponse=true, running=true, current=head, supported=false
    const writes:string[]=[]
    const yaml=`on: {pull_request: {types: [labeled]}}
jobs:
  review:
    if: github.event.label.name == 'ai-review'
    steps:
      - uses: Acme-Labs/Sentinel-gh-action@${head}
`
    assert.equal(usesSentinelLabel(yaml.replace('[labeled]','[labeled, synchronize]')),false)
    const api=async()=>async(route:string,method='GET')=>{
      if(method==='DELETE'){writes.push(method);labeled=false;return []}
      if(method==='POST'){
        writes.push(method)
        if(loseResponse){loseResponse=false;throw Error('Network interrupted')}
        labeled=true;return [{name:'ai-review'}]
      }
      if(route.startsWith('pulls/'))return {node_id:'p',head:{sha:current,repo:{full_name:slug}},base:{sha:pr.baseRefOid},state:'open',labels:labeled?[{name:'ai-review'}]:[]}
      if(route.startsWith('contents/'))return {encoding:'base64',size:yaml.length,content:Buffer.from(supported?yaml:'on: push').toString('base64')}
      return {total_count:running?1:0,workflow_runs:running?[{head_sha:head,pull_requests:[{number:17}],conclusion:null}]:[]}
    }
    const check=()=>requestSentinelReview(p,c,w,state,pr,new AbortController().signal,api,async()=>slug)
    await check()
    supported=true
    await check()
    running=false
    current='d'.repeat(40)
    await check()
    assert.deepEqual(writes,[])
    current=head
    await assert.rejects(check(),/Network interrupted/)
    assert.equal(labeled,false)
    await check()
    await check()
    assert.equal(labeled,true)
    assert.deepEqual(writes,['DELETE','POST','POST'])
    assert.equal(p.one('select phase from watch_review_requests').phase,'sent')
    const evidence=ready()
    evidence.comments=[]
    state.requiredChecks={...evidence.requiredChecks,sentinelRunMissing:true}
    evidence.requiredChecks=state.requiredChecks
    const blockers=()=>mergeBlockers(evidence,base,sentinelRequest(p,w.id,head),undefined,['Sentinel','Sentry'])
    assert.match(blockers().join(' '),/waiting for GitHub to start/)
    t.mock.timers.tick(4*60000)
    await check()
    t.mock.timers.tick(60000)
    state.requiredChecks.sentinelRunMissing=undefined
    await check()
    state.requiredChecks.sentinelRunMissing=true
    running=true
    await check()
    assert.equal(writes.length,3)
    running=false
    await Promise.all([check(),check()])
    assert.deepEqual(writes,['DELETE','POST','POST','DELETE','POST'])
    assert.match(blockers().join(' '),/requested again/)
    t.mock.timers.tick(6*60000)
    await check()
    assert.equal(writes.length,5)
    assert.match(blockers().join(' '),/no Sentinel review run after two requests/)
    state.requiredChecks.sentinelRunMissing=false
    assert.deepEqual(blockers(),['Sentinel clearance pending'])
    const oldFinding={open:null,previousFindingsAt:'c'.repeat(40)}
    state.reviewers.Sentry=oldFinding
    const requests:string[]=[]
    const sentryApi=async()=>async(route:string,method='GET',body?:Record<string,unknown>)=>{
      if(method==='POST'){requests.push(String(body?.body));return {id:42}}
      return {node_id:'p',head:{sha:current,repo:{full_name:slug}},state:'open',draft:false}
    }
    const seer=(comments:Array<{body:string}> = [],resolvedRevisions:string[]=[])=>requestSentryReview(p,c,w,state,pr,comments,new AbortController().signal,
      {createApi:sentryApi,resolveRepo:async()=>slug,resolvedRevisions})
    await seer()
    assert.equal(requests.length,0)
    w.snapshot=JSON.stringify({...state})
    await seer([{body:'@sentry review\n'+head}])
    assert.equal(requests.length,0)
    Object.assign(state,{requiredChecks:{head,checks:[{name:'Build',state:'FAILURE'}],workflows:[]}})
    await seer()
    assert.equal(requests.length,0)
    Object.assign(state,{headObservedAt:Date.now(),requiredChecks:{head,checks:[{name:'Build',state:'IN_PROGRESS'}],workflows:[]}})
    await seer()
    assert.equal(requests.length,0)
    Object.assign(state,{requiredChecks:{head,checks:[{name:'Build',state:'SUCCESS'}],workflows:[]}})
    state.reviewers.Sentinel.open=1
    await seer()
    assert.equal(requests.length,0)
    state.reviewers.Sentinel.open=0
    p.run("insert into watch_events(watch,stamp,detail,at) values(?,?,'Previous request',?)",w.id,'sentry-request:'+pr.baseRefOid,Date.now()-60000)
    await seer()
    assert.equal(requests.length,0)
    assert.ok(state.reviewers.Sentry.nextRequestAt>Date.now())
    await seer([],['d'.repeat(40)])
    assert.equal(requests.length,0)
    await seer([],[pr.baseRefOid])
    assert.equal(requests.length,1)
    t.mock.timers.tick(30*60000)
    await seer()
    await seer()
    assert.equal(requests.length,1)
    assert.ok(requests[0].includes(head))
    assert.equal(p.rows('select * from watch_merge').length,0)
    p.run('insert into watch_merge(watch,consent,base,detail) values(?,?,?,?)',w.id,'owner',base,'Reviewing')
    current='e'.repeat(40)
    state.head=current
    state.reviewers.Sentinel={open:null,previousFindingsAt:head}
    state.reviewers.Sentry={open:null,previousFindingsAt:head}
    state.requiredChecks={head:current,base,checks:[{name:'Build',state:'SUCCESS'}],workflows:[]}
    w.snapshot=JSON.stringify(state)
    await seer()
    assert.equal(requests.length,1)
    state.requiredChecks.complete=true
    await seer()
    assert.equal(requests.length,2)
    state.requiredChecks.workflowApprovals={runs:[{name:'Review: Sentinel',approval:true,sentinelReview:true,url:'https://github.com/example/demo/actions/runs/101'}]}
    await seer()
    await seer()
    assert.equal(requests.length,2)
    assert.ok(requests[1].includes(current))
  } finally {p.db.close();rmSync(dir,{recursive:true,force:true})}
})
test('only an enabled watch can send a merge for the observed SHA and revocation during a read prevents delivery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watch-merge-')),
    p = new Pack(dir, randomUUID(), 'Test')
  try {
    const thread = p.agent('Triage', 'Watch', 'T', {
      provider: 'ollama',
      model: 'fixture',
    })
    const c = ownerPrincipal(
      p,
      p.one('select owner from threads where id=?', thread).owner,
    )
    const url = 'https://github.com/' + slug + '/pull/17'
    const item = {
      number: 17,
      state: 'OPEN',
      kind: 'pull_request',
      url,
      title: 'Fixture',
      labels: [],
      baseBranch: base,
      tracking: {
        head,
        providerId: 'p',
        repositoryId: 'r',
        comments: 0,
        reviews: 0,
        threads: 0,
        assignees: [],
        linked: [],
        failed: [],
        review: 'APPROVED',
      },
    }
    await manageWatches(
      p,
      c,
      { action: 'start', care: true, target: url },
      async () => ({ configuredRepository: slug, issues: [item] }),
      c.guard,
    )
    const w = p.one('select * from github_watches'),
      state = JSON.parse(w.snapshot),
      signal = new AbortController().signal
    const enable = () =>
      p.run(
        "insert into watch_merge(watch,consent,base,detail) values(?,?,?,'Checking')",
        w.id,
        randomUUID(),
        base,
      )
    const writes: unknown[] = []
    const api =
      async () => async (path: string, method?: string, body?: object) => {
        writes.push([path, method, body])
        return { merged: true, sha: 'c'.repeat(40) }
      }
    const go = (inspect: typeof readMergeEvidence = async () => ready()) =>
      checkWatchMerge(p, c, w, state, signal, inspect, api, async () => slug)
    const draftState = {...state,draft:true}
    const draft = {node_id:'p',number:17,state:'open',head:{sha:head},base:{ref:base,repo:{node_id:'r'}},draft:true}
    const confirmed = {id:'p',number:17,repository:{id:'r'},isDraft:false,state:'OPEN',headRefOid:head,baseRefName:base}
    const readyWrites: string[] = []
    const promote = (current = draft, response = confirmed, onRead = () => {}) =>
      checkWatchMerge(p,c,w,draftState,signal,async()=>{throw Error('Draft promotion must precede CI reads.')},
        async()=>async(path, method='GET')=>{
          assert.equal(method,'GET')
          assert.equal(path,'pulls/17')
          onRead()
          return current
        },async()=>slug,async(id,_signal,guard)=>{
          guard()
          readyWrites.push(id)
          return response
        })
    assert.equal(await promote(),false)
    enable()
    assert.equal(await promote({...draft,base:{...draft.base,ref:'main'}}),false)
    assert.equal(await promote({...draft,head:{sha:'b'.repeat(40)}}),false)
    assert.equal(await promote({...draft,state:'closed'}),false)
    assert.equal(await promote({...draft,node_id:'other'}),false)
    const held = {...draft,body:partial}
    assert.equal(await promote(held),false)
    assert.equal(p.one('select detail from watch_merge').detail,'PR description asks to hold the merge')
    assert.equal(await promote(draft,confirmed,()=>{p.run('delete from watch_merge')}),false)
    assert.deepEqual(readyWrites,[])
    enable()
    assert.equal(await promote(), 'ready_for_review')
    assert.equal(p.one('select ready_observed from watch_merge').ready_observed,1)
    assert.equal(await promote(),false) // An author returned this PR to draft.
    assert.deepEqual(readyWrites,['p'])
    p.run('delete from watch_merge')
    enable()
    assert.equal(await promote(draft,{...confirmed,isDraft:true}),false)
    assert.equal(p.one('select ready_observed from watch_merge').ready_observed,0)
    assert.equal(await promote({...draft,draft:false}),'ready_for_review') // Lost response, GitHub is already ready.
    assert.deepEqual(readyWrites,['p','p'])
    assert.deepEqual(writes,[])
    p.run('delete from watch_merge')
    assert.equal(await go(), false)
    enable()
    assert.equal(
      await go(async () => {
        const e = ready()
        e.pr.headRefOid = 'b'.repeat(40)
        return e
      }),
      false,
    )
    assert.equal(
      await go(async () => {
        p.run('delete from watch_merge')
        return ready()
      }),
      false,
    )
    assert.deepEqual(writes, [])
    enable()
    const e=optionalFailures()
    const observation={...state,ci:e.ci,failed:['Console payments','Console stack'],requiredChecks:e.requiredChecks}
    assert.equal(observeCare(p,w,observation),undefined)
    p.run('delete from watch_merge')
    assert.ok(observeCare(p,w,observation))
    enable()
    assert.equal(await go(async()=>e), true)
    assert.deepEqual(writes, [
      ['pulls/17/merge', 'PUT', { sha: head, merge_method: 'squash' }],
    ])
    stopWatch(p, w.id)
    assert.equal(p.rows('select * from watch_merge').length, 0)
    assert.equal(await go(), false)
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a GitHub Actions incident explains missing jobs while observed failures and merge requirements stay active',() => {
  const data = {id:'abc123',name:'CI delivery delayed',status:'investigating',components:[{name:'Actions',status:'major_outage'}]}
  const incident = reportedActionsIncident({incidents:[data]},Date.now())
  assert.ok(incident)
  assert.equal(reportedActionsIncident({incidents:[{...data,status:'resolved'}]},Date.now()),undefined)
  assert.equal(reportedActionsIncident({incidents:[{...data,components:[{name:'Issues',status:'major_outage'}]}]},Date.now()),undefined)
  const e=ready()
  e.requiredChecks!.actionsIncident=incident
  e.requiredChecks!.checks=[{name:'Build',appId:15368,state:'EXPECTED'}]
  const w={consent:1,owner:'Triage'}
  const s={requiredChecks:e.requiredChecks}
  assert.match(carePresentation({},w,s,false,'').summary,/GitHub Actions incident/)
  assert.ok(mergeBlockers(e,base).some(msg => msg.includes('Build')))
  e.requiredChecks!.checks[0].state='FAILURE'
  assert.doesNotMatch(carePresentation({},w,s,false,'').summary,/incident/)
  e.requiredChecks!.checks[0]={name:'External CI',appId:1234,state:'EXPECTED'}
  assert.doesNotMatch(carePresentation({},w,s,false,'').summary,/incident/)
})

test('exact-commit backlog reviews start in parallel with the same reviewer on separate PRs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'parallel-pr-reviews-'))
  const p = new Pack(dir, randomUUID(), 'Parallel reviews')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const model = { provider: 'ollama', model: 'fixture' } as const
  const thread = p.agent('Tally', 'Triage', 'T', model)
  const builderThread = p.agent('Bolt', 'Builder', 'B', model)
  const member = p.one('select owner from threads where id=?', thread).owner
  const builder = p.one('select owner from threads where id=?', builderThread).owner
  const batch = p.tx(() => p.message(thread, 'Close issues against main.'))
  p.run("update tasks set state='waiting_for_teammate' where id=?", batch)
  p.run("insert into issue_batches values(?,?,?,'closed','main',?,null)", batch, '', slug, Date.now())
  p.run('insert into serial_issue_batches values(?,?)', batch, builder)
  const owner = ownerPrincipal(p, member)
  const ordinary = p.tx(() => p.message(thread,'Check the queue.'))
  const claimedOrdinary = p.claim()!
  assert.equal(claimedOrdinary.id, ordinary)

  const reviews = []
  let unattendedRepair: string | undefined
  for (const number of [17, 18, 19, 20]) {
    const target = 'https://github.com/'+slug+'/pull/'+number
    const response = { configuredRepository: slug, repository: slug, tracker: 'github', canonical: true,
      homepage: null, total: 1, next: null, checkedAt: Date.now(), issues: [
        { number, url: target, kind: 'pull_request' as const, state: 'OPEN', title: 'PR', labels: [],
          baseBranch: 'main', tracking: { head, providerId: 'p'+number, repositoryId: 'r',
            reviews: 0, comments: 0, threads: 0, failed: [], linked: [], assignees: [], draft: false,
            review: '', mergeable: '', ci: '' }, updated: '', excerpt: '',
          author: { login: 'fixture', type: 'User' as const } },
      ] }
    await manageWatches(p,owner,{action:'start',target,care:true},async()=>response,owner.guard)
    const watch = p.one('select id from github_watches where number=?',number).id
    if (number===17) {
      const active=p.one('select * from github_watches where id=?',watch)
      unattendedRepair=observeCare(p,active,{...JSON.parse(active.snapshot),mergeable:'CONFLICTING'})
      assert.ok(unattendedRepair)
    }
    const consent = 'batch-'+number
    p.run("insert into watch_merge(watch,consent,base,detail) values(?,?,'main','Fixture')",watch,consent)
    p.run('insert into serial_issue_batch_watches values(?,?,?)',batch,watch,consent)
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)',root, 'Review '+target)
    const task = p.task(root,member,thread,'Review '+target)
    p.run("insert into issue_batch_reviews(watch,head,phase,task) values(?,?,'triage',?)", watch, head, task)
    p.run('insert into issue_batch_review_scopes values(?,?,null)',task,consent)
    reviews.push({task,watch,root,consent})
  }

  assert.equal(p.claim(),undefined,'regular Tally work retains its exclusive session')
  p.finish(claimedOrdinary,'completed')
  const [first,second,third,fourth] = reviews
  const competing = p.task(first.root,member,thread,'Review the same PR in the builder phase')
  p.run("insert into issue_batch_reviews(watch,head,phase,task) values(?,?,'builder',?)",
    first.watch,head,competing)
  p.run('insert into issue_batch_review_scopes values(?,?,null)',competing,first.consent)
  const firstClaim = p.claim()!
  assert.equal(firstClaim.id,first.task)
  assert.equal(p.one('select state from tasks where id=?',unattendedRepair!).state,'queued')
  assert.equal(firstClaim.scopedReview,true)
  const poll = dispatchWatch(p,Date.now(),first.watch)!
  const secondClaim = p.claim()!
  assert.equal(secondClaim.id,second.task)
  assert.equal(secondClaim.scopedReview,true)
  assert.equal(p.claim()!.id,third.task)
  const observation = p.claim()!
  assert.equal(observation.id,poll)
  assert.equal(observation.observationOnly,true)
  assert.equal(p.claim(),undefined,'three scoped reviews fill the reviewer’s concurrent capacity')
  p.finish(secondClaim,'completed')
  const fourthClaim = p.claim()!
  assert.equal(fourthClaim.id,fourth.task)
  p.finish(firstClaim,'completed')
  assert.equal(p.claim(),undefined,'the same PR waits while its poll is still active')
  p.finish(observation,'completed')
  const competingClaim = p.claim()!
  assert.equal(competingClaim.id,competing)

  for (const task of [third.task, fourthClaim.id, competingClaim.id])
    p.finish(p.one('select * from tasks where id=?',task),'completed')
  const repair = p.claim()!
  assert.equal(repair.id, unattendedRepair)
  for (const task of [competing, fourth.task])
    p.run("update tasks set state='queued',started=null where id=?",task)
  const unrelatedReview = p.claim()
  assert.ok(unrelatedReview,'a running repair leaves capacity to review a different PR')
  assert.equal(unrelatedReview.id,fourth.task)
  assert.equal(unrelatedReview.scopedReview,true)
  assert.equal(p.claim(),undefined,'the current repair still excludes reviews of its own PR')
  p.finish(repair,'completed')
  assert.equal(p.claim()!.id,competing)
  p.finish(p.one('select * from tasks where id=?',competing),'completed')
  const stale = p.task(first.root,member,thread,'Obsolete PR review')
  p.run("insert into issue_batch_reviews(watch,head,phase,task) values(?,?,'triage',?)",
    first.watch,'b'.repeat(40),stale)
  p.run('insert into issue_batch_review_scopes values(?,?,null)',stale,first.consent)
  assert.equal(p.claim(),undefined,'a review of a different commit cannot run through the normal chat lane')
})

test('the configured builder can run an automatic conflict repair while Tally retains the watch', async t => {
  const dir=mkdtempSync(join(tmpdir(),'managed-conflict-builder-'))
  const p=new Pack(dir,randomUUID(),'Builder routing')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const model={provider:'ollama',model:'fixture'} as const
  const triageThread=p.agent('Tally','Triage','T',model)
  const builderThread=p.agent('Bolt','Builder','B',model)
  const triage=p.one('select owner from threads where id=?',triageThread).owner
  const builder=p.one('select owner from threads where id=?',builderThread).owner
  const who=ownerPrincipal(p,triage)
  const target='https://github.com/'+slug+'/pull/17'
  const data={configuredRepository:slug,issues:[{number:17,url:target,kind:'pull_request',state:'OPEN',
    baseBranch:'main',title:'Repair',labels:[],tracking:{head,providerId:'p17',repositoryId:'r',
      comments:0,reviews:0,threads:0,linked:[],failed:[],assignees:[]}}]}
  await manageWatches(p,who,{action:'start',target,care:true},async()=>data,who.guard)
  const watch=p.one('select * from github_watches')
  const state={...JSON.parse(watch.snapshot),mergeable:'CONFLICTING'}
  const repair=observeCare(p,watch,state)!
  assert.equal(p.one('select owner from tasks where id=?',repair).owner,triage)
  const batch=p.message(triageThread,'Close open issues on main.')
  p.run("update tasks set state='waiting_for_teammate' where id=?",batch)
  p.run("insert into issue_batches values(?,?,?,'closed','main',?,null)",batch,'',slug,Date.now())
  p.run('insert into serial_issue_batches values(?,?)',batch,builder)
  p.run("insert into watch_merge(watch,consent,base,detail) values(?,'batch-consent','main','Checking')",watch.id)
  p.run("insert into serial_issue_batch_watches values(?,?,'batch-consent')",batch,watch.id)
  p.run("insert into kit_denials values(?, 'github.pull_request')",builder)
  observeCare(p,watch,state)
  assert.equal(p.one('select owner from tasks where id=?',repair).owner,triage)
  p.run("delete from kit_denials where member=? and resource='github.pull_request'",builder)
  observeCare(p,watch,state)
  assert.equal(p.one('select owner from tasks where id=?',repair).owner,builder)
  p.run("update watch_merge set consent='different-consent' where watch=?",watch.id)
  observeCare(p,watch,state)
  assert.equal(p.one('select owner from tasks where id=?',repair).owner,triage)
  p.run("update watch_merge set consent='batch-consent' where watch=?",watch.id)
  observeCare(p,watch,state)
  const task=p.claim()!
  assert.deepEqual([task.id,task.owner,task.thread],[repair,builder,builderThread])
  assert.equal(p.rows('select * from watch_care_jobs').length,1)
  const segment=randomUUID()
  p.run('insert into segments values(?,?,?,?,null,null,null,?)',segment,builderThread,repair,JSON.stringify(model),'{}')
  const worker=agentPrincipal(p,task,segment)
  const lookup=async()=>data
  const listed=await manageWatches(p,worker,{action:'list'},lookup,worker.guard)
  assert.deepEqual(listed.watches.map(w=>w.url),[target])
  const report={action:'report',target,disposition:'waiting',note:'The current base moved.',dependency:'Read the new main tip'}
  await assert.rejects(manageWatches(p,{...who,care:worker.care},report,lookup,who.guard),/assignment has changed/)
  await manageWatches(p,worker,report,lookup,worker.guard)
  assert.equal(p.one('select note from watch_repair_rounds where task=?',repair).note,report.note)
  assert.equal(p.one('select member from github_watches').member,triage)
  assert.equal(p.one('select consent from watch_merge').consent,'batch-consent')
  p.run("insert into kit_denials values(?, 'github.pull_request')",builder)
  assert.throws(worker.guard,/Access is unavailable/)
  p.run("delete from kit_denials where member=? and resource='github.pull_request'",builder)
  assert.doesNotThrow(worker.guard)
  p.run('delete from watch_merge where watch=?',watch.id)
  assert.throws(worker.guard,/Access is unavailable/)
})

test('unticked boxes under a before-merging heading hold the merge, and other open boxes do not', () => {
  const blocked = (body: string) => {
    const e = ready()
    e.pr.body = body
    return mergeBlockers(e, base).includes('PR description asks to hold the merge')
  }
  for (const body of ['## Before marking ready\n- [ ] Build the iOS app', '**Before merging:**\n\n* [ ] Try it on a phone', '### Before this lands\n- [x] Tests\n- [ ] Migration rehearsal'])
    assert.equal(blocked(body), true, body)
  for (const body of ['## Before marking ready\n- [x] Build the iOS app', '## Before merging\n- [x] Done\n\n## Later\n- [ ] Dark mode', '## Verification\n- [ ] Full suite', '```\n## Before merging\n- [ ] Example\n```', 'Before merging branches, Git compares them.\n- [ ] Follow-up'])
    assert.equal(blocked(body), false, body)
})
