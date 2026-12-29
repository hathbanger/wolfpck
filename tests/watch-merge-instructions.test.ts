import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { actionReceipts } from '../runtime/orchestration-receipts.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { manageWatches } from '../runtime/github-watches.ts'
import { mergeFor, readPlainly, tryMerge } from './fixtures/owner-reader.ts'

const repo = 'acme/wolfpack'
const prUrl = (n: number) => `https://github.com/${repo}/pull/${n}`
const head = 'a'.repeat(40), newer = 'b'.repeat(40)
const lookupFor = (n: number, sha: string) => async () => ({configuredRepository:repo,issues:[{number:n,url:prUrl(n),state:'OPEN',kind:'pull_request',baseBranch:'main',title:'Change',labels:[],
  tracking:{providerId:'pr'+n,repositoryId:'repo',head:sha,draft:false,comments:0,reviews:0,linked:[],failed:[],assignees:[]}}]})

function fixture(t: { after: (f: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(),'watch-merge-text-')), id = randomUUID()
  const state = { p: new Pack(dir,id,'Merge instructions') }
  state.p.run('update pack_workspace set repository=? where id=1',repo)
  readPlainly(state.p)
  t.after(() => { state.p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const tally = state.p.agent('Tally','Maintains PR watches','T',{provider:'ollama',model:'fixture'})
  const bolt = state.p.agent('Bolt','Builds','B',{provider:'ollama',model:'fixture'})
  const turn = (thread: string, text: string) => {
    const p = state.p
    p.message(thread,text)
    const task = p.claim()!
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
    return {task,c:agentPrincipal(p,task,run)}
  }
  const reopen = () => { state.p.db.close(); state.p = new Pack(dir,id); readPlainly(state.p) }
  return {state,tally,bolt,turn,reopen}
}

const audited = [
  [238,'Please review and merge '+prUrl(238)+' to main when ready. Claude published the exact tested reconciliation. Typecheck and all 42 server tests passed.'],
  [250,'Please review and merge '+prUrl(250)+' into main when ready. It closes #128 with the desktop pairing candidate. After merge, verify #128 on GitHub.'],
  [323,'Merge when ready '+prUrl(323)+' into main at '+head+'. Use your existing Babysitting watch. Do not create a second implementation.'],
  [331,'Merge PR '+prUrl(331)+' into main when ready.'],
] as const

for (const [number,text] of audited)
  test(`the owner instruction for PR #${number} arms merge when ready on the watched head`, async t => {
    const {state,tally,turn} = fixture(t)
    const {task,c} = turn(tally,text)
    await manageWatches(state.p,c,{action:'start',target:prUrl(number)},lookupFor(number,head) as any,() => {})
    const armed = await tryMerge(state.p,c,prUrl(number),lookupFor(number,head) as any) as any
    assert.match(armed.text,/Merge when ready is on/)
    assert.equal(state.p.rows('select * from watch_merge').length,1)
    const origin = state.p.one("select id from events where task=? and author='owner'", task.id).id
    const receipt = actionReceipts(state.p)[tally]?.receipts.find(r => r.kind === 'merge')
    assert.equal(receipt?.sourceEvent, origin)
  })

test('a merge instruction reaches a PR another agent already watches, once across restart', async t => {
  const {state,tally,bolt,turn,reopen} = fixture(t)
  const b = turn(bolt,'Watch '+prUrl(238))
  await manageWatches(state.p,b.c,{action:'start',target:prUrl(238)},lookupFor(238,head) as any,() => {})
  state.p.finish(b.task,'completed')
  const {task,c} = turn(tally,audited[0][1])
  await manageWatches(state.p,c,{action:'start',target:prUrl(238)},lookupFor(238,head) as any,() => {})
  assert.equal(state.p.rows('select * from github_watches').length,1)
  const first = await tryMerge(state.p,c,'#238') as any
  assert.match(first.text,/Merge when ready is on/)
  reopen()
  state.p.run("update tasks set state='running',epoch=epoch+1 where id=?",task.id)
  const resumed = state.p.one('select * from tasks where id=?',task.id)
  const run = randomUUID()
  state.p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,resumed.thread,resumed.id,'{}')
  readPlainly(state.p,() => assert.fail('the reading was saved'))
  const replay = await tryMerge(state.p,agentPrincipal(state.p,resumed,run),prUrl(238)) as any
  assert.equal(replay.text,first.text)
  assert.equal(state.p.rows('select * from watch_merge').length,1)
  assert.equal(state.p.rows("select * from watch_events where stamp like 'owner-merge:%'").length,1)
})

test('a merge instruction pinned to an older head does not arm the merge', async t => {
  const {state,tally,turn} = fixture(t)
  const {c} = turn(tally,audited[2][1])
  await manageWatches(state.p,c,{action:'start',target:prUrl(323)},lookupFor(323,newer) as any,() => {})
  assert.equal(await tryMerge(state.p,c,prUrl(323),lookupFor(323,newer) as any),undefined)
  assert.equal(state.p.rows('select * from watch_merge').length,0)
  const scope = JSON.parse(state.p.one("select scope from cards where kind='input'").scope)
  assert.match(scope.context,/not at the commit you approved/)
  assert.equal(scope.merge.head,newer)
})

test('a pinned instruction uses the latest observation of the current watch generation', async t => {
  const {state,tally,turn} = fixture(t)
  const p = state.p, url = prUrl(323)
  const old = turn(tally,audited[2][1])
  await manageWatches(p,old.c,{action:'start',target:url,care:true},lookupFor(323,head) as any,() => {})
  const watch = p.one('select * from github_watches')
  p.run('insert into watch_live values(?,?,?,?)',watch.id,watch.generation,watch.checked+1,
    JSON.stringify({...JSON.parse(watch.snapshot),head:newer}))
  const arm = (c:ReturnType<typeof agentPrincipal>) => tryMerge(p,c,url,lookupFor(323,newer) as any)
  assert.equal(await arm(old.c),undefined)
  p.run("update cards set state='cancelled'")
  assert.equal(p.rows('select * from watch_merge').length,0)
  p.finish(old.task,'completed')
  const current = turn(tally,audited[2][1].replace(head,newer))
  const result = await arm(current.c)
  assert.equal(result?.expectedHead,newer)
  assert.equal(p.one('select head from watch_merge_requests').head,newer)
})

const slug = repo
function evidence(sha: string, n: number) {
  return {
    pr: {id:'pr'+n,number:n,state:'OPEN',isDraft:false,headRefOid:sha,baseRefName:'main',mergeable:'MERGEABLE',mergeStateStatus:'CLEAN',reviewDecision:'APPROVED'},
    repo: {id:'repo',squashMergeAllowed:true},
    ci: 'SUCCESS',
    requiredChecks: {base:'main',head:sha,checkedAt:0,complete:true,checks:[],workflows:[],workflowApprovals:{complete:true,runs:[]}},
    contexts: [], latestReviews: [{state:'APPROVED'}], reviewThreads: [], comments: [],
  }
}

async function poll(p: Pack, watch: string, observed: string, live = observed, ci = 'SUCCESS') {
  const { checkWatchMerge } = await import('../runtime/apps/watch-merge.ts')
  const { ownerPrincipal } = await import('../runtime/toolkit/host.ts')
  const w = p.one('select * from github_watches where id=?',watch)
  const state = {...JSON.parse(w.snapshot),head:observed}
  let writes = 0
  const merged = await checkWatchMerge(p,ownerPrincipal(p,w.member),w,state,new AbortController().signal,
    async () => ({...evidence(live,w.number),ci}) as any,async () => (async (route: string, method?: string) => {
      if (method === 'PUT') writes++
      return {merged:true,sha:'c'.repeat(40)}
    }) as any,async () => slug)
  return {merged,writes,detail:p.one('select detail from watch_merge where watch=?',watch).detail as string}
}

test('saved approval survives restart, waits for checks, and respects a later withdrawal', async t => {
  const {state,tally,bolt,turn,reopen} = fixture(t)
  const {c,task} = turn(tally,'Merge #351 and #352 into main once their checks pass.')
  for (const n of [351,352]) {
    await manageWatches(state.p,c,{action:'start',target:prUrl(n)},lookupFor(n,head) as any,() => {})
    assert.match((await tryMerge(state.p,c,prUrl(n)))!.text,/Merge when ready is on/)
  }
  state.p.run('insert or ignore into repository_review_opt_out values(?)',slug)
  const [a,b] = state.p.rows('select id from github_watches order by number')
  reopen()
  const pending = await poll(state.p,a.id,head,head,'PENDING')
  assert.deepEqual([pending.merged,pending.writes],[false,0])
  assert.match(pending.detail,/checks to pass/)
  state.p.finish(task,'completed')
  const withdrawal = turn(bolt,'Withdraw my merge approval for #351.')
  const event = state.p.one("select id from events where task=? and author='owner'",withdrawal.task.id).id
  state.p.run('insert into hidden_messages(event) values(?)',event)
  const held = await poll(state.p,a.id,head)
  assert.deepEqual([held.merged,held.writes],[false,0])
  assert.match(held.detail,/You asked to hold this merge/)
  const unaffected = await poll(state.p,b.id,head)
  assert.deepEqual([unaffected.merged,unaffected.writes],[true,1])
})

test('an expired or missing saved approval never falls back to ordinary watch consent', async t => {
  const {state,tally,turn} = fixture(t)
  const {c} = turn(tally,'Merge #353 into main.')
  await manageWatches(state.p,c,{action:'start',target:prUrl(353)},lookupFor(353,head) as any,() => {})
  await tryMerge(state.p,c,prUrl(353),lookupFor(353,head) as any)
  const watch = state.p.one('select id from github_watches').id
  state.p.run('update saved_merge_approvals set expires=0 where watch=?',watch)
  const expired = await poll(state.p,watch,head)
  assert.deepEqual([expired.merged,expired.writes],[false,0])
  assert.match(expired.detail,/expired/)
  state.p.run('delete from saved_merge_approvals where watch=?',watch)
  const missing = await poll(state.p,watch,head)
  assert.deepEqual([missing.merged,missing.writes],[false,0])
  assert.match(missing.detail,/approval is missing/)
})


test('a pinned head holds an otherwise green newer head across restart and still merges the approved head', async t => {
  const {state,tally,turn,reopen} = fixture(t)
  const {c} = turn(tally,audited[2][1])
  await manageWatches(state.p,c,{action:'start',target:prUrl(323)},lookupFor(323,head) as any,() => {})
  await tryMerge(state.p,c,prUrl(323),lookupFor(323,head) as any)
  state.p.run('insert or ignore into repository_review_opt_out values(?)',slug)
  const watch = state.p.one('select id from github_watches').id
  reopen()
  const held = await poll(state.p,watch,newer)
  assert.deepEqual([held.merged,held.writes],[false,0])
  assert.match(held.detail,/Approved head aaaaaaaaaaaa · the PR is now at bbbbbbbbbbbb/)
  const stale = await poll(state.p,watch,head,newer)
  assert.deepEqual([stale.merged,stale.writes],[false,0])
  const approved = await poll(state.p,watch,head)
  assert.deepEqual([approved.merged,approved.writes],[true,1])
})

test('an unpinned merge on the chat’s own watch keeps its normal dispatch', async t => {
  const {state,tally,turn} = fixture(t)
  const {c} = turn(tally,audited[3][1])
  await manageWatches(state.p,c,{action:'start',target:prUrl(331)},lookupFor(331,head) as any,() => {})
  await tryMerge(state.p,c,prUrl(331),lookupFor(331,head) as any)
  state.p.run('insert or ignore into repository_review_opt_out values(?)',slug)
  assert.equal(state.p.rows('select * from watch_merge_requests').length,0)
  const r = await poll(state.p,state.p.one('select id from github_watches').id,newer)
  assert.deepEqual([r.merged,r.writes],[true,1])
})

test('a pinned instruction for a PR already merged at a different head is refused', async t => {
  const {state,tally,turn} = fixture(t)
  const {c} = turn(tally,audited[2][1])
  await manageWatches(state.p,c,{action:'start',target:prUrl(323)},lookupFor(323,newer) as any,() => {})
  state.p.run("update github_watches set snapshot=json_set(snapshot,'$.state','MERGED')")
  await assert.rejects(tryMerge(state.p,c,prUrl(323),(async () => {
      const found = await lookupFor(323,newer)()
      found.issues[0].state = 'MERGED'
      return found
    }) as any),
    /PR #323 was merged at bbbbbbbbbbbb, which is not the commit/)
  assert.equal(state.p.rows('select * from watch_merge').length,0)
})

test('a shared watch merges only while the requesting chat keeps its access, without moving the watcher', async t => {
  const {state,tally,bolt,turn} = fixture(t)
  const b = turn(bolt,'Watch '+prUrl(238))
  await manageWatches(state.p,b.c,{action:'start',target:prUrl(238)},lookupFor(238,head) as any,() => {})
  state.p.finish(b.task,'completed')
  const {c} = turn(tally,audited[0][1])
  await manageWatches(state.p,c,{action:'start',target:prUrl(238)},lookupFor(238,head) as any,() => {})
  await tryMerge(state.p,c,prUrl(238),lookupFor(238,head) as any)
  state.p.run('insert or ignore into repository_review_opt_out values(?)',slug)
  const w = state.p.one('select * from github_watches')
  const boltMember = state.p.one('select owner from threads where id=?',bolt).owner
  const tallyMember = state.p.one('select owner from threads where id=?',tally).owner
  assert.equal(w.member,boltMember)
  assert.deepEqual(state.p.rows('select thread,member from watch_merge_requests').map(r => [r.thread,r.member]),[[tally,tallyMember]])
  state.p.run('insert into kit_denials(member,resource) values(?,?)',tallyMember,'github.pull_request')
  const revoked = await poll(state.p,w.id,head)
  assert.deepEqual([revoked.merged,revoked.writes],[false,0])
  assert.match(revoked.detail,/requested this merge no longer has access/)
  state.p.run('delete from kit_denials where member=?',tallyMember)
  state.p.run('delete from watch_subscribers where thread=?',tally)
  const unsubscribed = await poll(state.p,w.id,head)
  assert.deepEqual([unsubscribed.merged,unsubscribed.writes],[false,0])
  state.p.run('insert into watch_subscribers values(?,?)',w.id,tally)
  const restored = await poll(state.p,w.id,head)
  assert.deepEqual([restored.merged,restored.writes],[true,1])
  assert.equal(state.p.one('select member from github_watches').member,boltMember)
})

async function ownerMerge(t: { after: (f: () => void) => void }, text: string, observed: string, status: 'OPEN'|'MERGED' = 'OPEN', notifiedBy?: 'Bolt') {
  const f = fixture(t)
  const read = async () => {
    const r = await lookupFor(323,observed)()
    r.issues[0].state = status
    return r as any
  }
  if (notifiedBy) {
    const b = f.turn(f.bolt,'Watch '+prUrl(323))
    await manageWatches(f.state.p,b.c,{action:'start',target:prUrl(323),care:false},lookupFor(323,observed) as any,() => {})
    f.state.p.finish(b.task,'completed')
  }
  const {task} = f.turn(f.tally,text)
  return {...f, run: () => mergeFor(f.state.p,task,prUrl(323),read)}
}

const pinned = 'Merge PR '+prUrl(323)+' into main at '+head+' when ready.'

for (const notifiedBy of [undefined,'Bolt'] as const) {
  const where = notifiedBy ? 'a notification watch elsewhere' : 'no watch'
  test(`an owner merge pinned to an older head with ${where} writes nothing`, async t => {
    const f = await ownerMerge(t,pinned,newer,'OPEN',notifiedBy)
    const before = f.state.p.rows('select id,member,thread,generation from github_watches').map(r => [r.id,r.member,r.thread,r.generation])
    assert.equal(await f.run(),undefined)
    assert.deepEqual(f.state.p.rows('select id,member,thread,generation from github_watches').map(r => [r.id,r.member,r.thread,r.generation]),before)
    assert.equal(f.state.p.rows('select * from watch_merge').length,0)
  })
  test(`an owner merge pinned to the current head with ${where} returns the expected head`, async t => {
    const f = await ownerMerge(t,pinned,head,'OPEN',notifiedBy)
    const result = await f.run() as any
    assert.match(result.text,/Merge when ready is on/)
    assert.equal(result.expectedHead,head)
    assert.equal(f.state.p.one('select head from watch_merge_requests').head,head)
  })
  test(`an owner merge pinned to a head that differs from the merged head with ${where} is refused`, async t => {
    const f = await ownerMerge(t,pinned,newer,'MERGED',notifiedBy)
    await assert.rejects(f.run(),/PR #323 was merged at bbbbbbbbbbbb, which is not the commit/)
  })
  test(`an owner merge pinned to the merged head with ${where} reports it with the expected head`, async t => {
    const f = await ownerMerge(t,pinned,head,'MERGED',notifiedBy)
    const result = await f.run() as any
    assert.match(result.text,/already merged/)
    assert.equal(result.expectedHead,head)
  })
}
