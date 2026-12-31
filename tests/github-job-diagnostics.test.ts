import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { managedHomebase, resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import type { z } from 'zod'
import { catalog, KitError } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, checkHostAction, invoke, ownerPrincipal, toolPresentation } from '../runtime/toolkit/host.ts'
import { observeCare } from '../runtime/apps/watch-care.ts'
import { updateIssue } from '../runtime/toolkit/issue-update.ts'
import { rememberReviewTarget } from '../runtime/pr-review-handoff.ts'
import { nativeToolReply } from '../runtime/toolkit/native-wire.ts'

const repo = 'example/console'
const target = `https://github.com/${repo}/pull/42`
const url = `https://github.com/${repo}/actions/runs/50284719322/job/155103150942`
const head = 'b08e71220909ddc1fd51c2316b5c63c9d8083675'
const job = {id:155103150942,run_id:50284719322,run_attempt:1,head_sha:head,html_url:url,status:'completed',conclusion:'failure',steps:[
  {number:3,name:'Set up browser',conclusion:'success',started_at:'2026-12-18T10:00:00Z',completed_at:'2026-12-18T10:00:04Z'},
  {number:4,name:'Console integration',conclusion:'failure',started_at:'2026-12-18T10:00:04Z',completed_at:'2026-12-18T10:00:09Z'},
  {number:5,name:'Post cleanup',conclusion:'success',started_at:'2026-12-18T10:00:09Z',completed_at:'2026-12-18T10:00:12Z'},
]}
const syntheticLog = [
  '2026-12-18T10:00:01.1000000Z Error: tunnel setup-only.example:443',
  '2026-12-18T10:00:04.1000000Z Error: tunnel ambiguous.example:443',
  '2026-12-18T10:00:05.1000000Z ##[group]Run npx playwright test',
  '2026-12-18T10:00:05.2000000Z 1) [console] › console.spec.ts:31:5 › DO NOT RETURN ENV',
  '2026-12-18T10:00:05.3000000Z ##[endgroup]',
  '2026-12-18T10:00:06.1000000Z \x1b[31m  1) [console] › console.spec.ts:31:5 › web: console: add card from setup\x1b[0m',
  '2026-12-18T10:00:06.2000000Z     Error: browser reached tunnel rpc.tempo.xyz:443',
  '2026-12-18T10:00:06.3000000Z 2) [console] › console.spec.ts:31:5 › authorization: fixture_password',
  '2026-12-18T10:00:06.4000000Z received headers {"Cookie":"fixture_cookie_value"}',
  '2026-12-18T10:00:06.5000000Z Error: token=fixture_password tunnel private.example:443',
  '2026-12-18T10:00:06.5500000Z 3) arbitrary SHORT_FIXTURE_VALUE',
  '2026-12-18T10:00:06.6000000Z 3) [console] › console.spec.ts:31:5 › ***',
  '2026-12-18T10:00:06.7000000Z      ##[error]Process completed with exit code 1',
  '2026-12-18T10:00:10.1000000Z Error: tunnel cleanup-only.example:443',
].join('\n')

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'care-diagnostics-')))
  const packs = join(dir,'profile','packs')
  mkdirSync(packs,{recursive:true})
  const p = new Pack(packs,randomUUID(),'Care fixture')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const checkout = managedHomebase(packs,p.id)
  mkdirSync(checkout,{recursive:true})
  saveWorkspace(p,'Care fixture',resolveWorkspace({homebase:checkout},packs,{path:checkout,repository:repo}).settings)
  const thread = p.agent('Watcher','Care','W',{provider:'ollama',model:'fixture'})
  const member = p.one('select owner from threads where id=?',thread).owner
  const task = p.tx(() => p.message(thread,'Inspect the failed CI check'))
  const run = randomUUID(), watch = randomUUID(), now = Date.now()
  p.run("update tasks set state='running' where id=?",task)
  p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')",run,thread,task)
  p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,?,42,?,'[]',?,'watching',?,?)`,watch,member,thread,repo,target,
    JSON.stringify({head,providerId:'PR_fixture',checks:[{url,state:'FAILURE'}]}),now,now+60000)
  p.run("insert into watch_care_jobs values(?,?,'')",task,watch)
  p.run('insert into watch_care(watch,task) values(?,?)',watch,task)
  const c = agentPrincipal(p,p.one('select * from tasks where id=?',task),run)
  const state = {log:syntheticLog,logs:0,logError:undefined as unknown,skipped:false,prHead:head,jobUrl:url,revokeOnRead:false,advanceOnRead:false}
  const provider = {
    async resolveRemotes(actual: string) {
      assert.equal(actual,checkout)
      return [{name:'origin',github:repo,url:`https://github.com/${repo}`}]
    },
    async connect(actual: string) {
      assert.equal(actual,repo)
      return async (endpoint: string, method?: string) => {
        assert.ok(!method || method === 'GET')
        if (endpoint === 'check-runs/90')
          return {id:90,status:'completed',conclusion:'failure',name:'Licence check',head_sha:head,app:{slug:'licences',name:'Licences'},
            output:{title:'Check hit an error',summary:null,text:'No licence policy is configured'}}
        if (endpoint === 'check-runs/91') return {id:91,app:{slug:'github-actions'}}
        if (endpoint.startsWith('actions/jobs/')) {
          const id = Number(endpoint.split('/').at(-1))
          if (id === 90 || id === 91) throw Error('Not Found')
          return {...job,...(state.skipped && {conclusion:'skipped'}),id,html_url:id === job.id ? state.jobUrl : url.replace(String(job.id),String(id))}
        }
        if (endpoint === 'pulls/42') return {number:42,node_id:'PR_fixture',state:'open',head:{sha:state.prHead},base:{repo:{full_name:repo}}}
        if (endpoint === `check-runs/${job.id}/annotations?per_page=30`)
          return [{path:'console.spec.ts',start_line:31,annotation_level:'failure',message:'Process completed with exit code 1'}]
        assert.fail(endpoint)
      }
    },
    async readJobLog(actual: string, id: number) {
      assert.equal(actual,repo)
      assert.equal(id,job.id)
      state.logs++
      if (state.revokeOnRead) p.run("update github_watches set status='paused' where id=?",watch)
      if (state.advanceOnRead) state.prHead = 'c'.repeat(40)
      if (state.logError) throw state.logError
      return state.log
    },
  }
  const read = (input = {}, principal = c) => invoke(p,principal,'github.repository',
    {action:'job_diagnostics',job:job.id,revision:head,...input},undefined,undefined,false,undefined,provider)
  return {p,member,read,state,c,watch,checkout}
}

test('assigned care host and native agent receive bounded failed Console evidence, not raw output', async t => {
  const {read,state} = fixture(t)
  const result = await read()
  assert.equal(result.outcome,'ok',result.summary)
  assert.equal(state.logs,1)
  assert.deepEqual(result.provenance,[url])
  const reply = nativeToolReply(result)
  assert.equal(reply.success,true)
  const raw = reply.contentItems[0].text!
  const {data} = JSON.parse(raw) as {data:{items:Record<string,unknown>[]}}
  assert.ok(data.items.some(item => item.step === 4 && item.name === 'Console integration'))
  assert.ok(data.items.some(item => item.line === 31))
  assert.deepEqual(data.items[0]?.jobLog,{status:'matched',job:job.id,runId:job.run_id,attempt:1,excerpts:[
    {step:4,evidence:[{kind:'test',text:'web: console: add card from setup'},{kind:'error',text:'tunnel rpc.tempo.xyz:443'},
      {kind:'error',text:'Process completed with exit code 1'}]},
  ]})
  assert.ok(Buffer.byteLength(raw) < 4096)
  assert.doesNotMatch(raw,/fixture_password|fixture_cookie|DO NOT RETURN|SHORT_FIXTURE|\*\*\*|private\.example|setup-only|ambiguous\.example|cleanup-only/)
})

test('job_log reads the report of a check that is not an Actions job, and keeps the original error otherwise', async t => {
  const {read,state} = fixture(t)
  const result = await read({action:'job_log',job:90,revision:undefined})
  assert.equal(result.outcome,'ok',result.summary)
  const data = result.data as {text:string; url:string; items:Record<string,unknown>[]}
  assert.match(data.text,/Check hit an error[\s\S]*No licence policy is configured/)
  assert.equal(data.url,`https://github.com/${repo}/runs/90`)
  assert.equal(data.items[0].app,'Licences')
  assert.equal(state.logs,0)
  assert.equal((await read({action:'job_log',job:91,revision:undefined})).outcome,'failed')
})

test('a log that does not come back says why, without quoting GitHub', async t => {
  const {read,state,c} = fixture(t)
  const reader = {...c,care:undefined}
  const why = async () => read({action:'job_log',revision:undefined},reader)
  for (const [error,reason] of [
    [Object.assign(Error('x'),{stderr:'gh: secret words (HTTP 404)'}),/no longer has this log/],
    [Object.assign(Error('x'),{code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'}),/over 6 MB/],
    [Object.assign(Error('x'),{killed:true}),/took too long/],
    [Error('secret words'),/^GitHub did not return this log\.$/],
  ] as const) {
    state.logError = error
    const result = await why()
    assert.equal(result.outcome,'failed')
    assert.match(result.summary,reason)
    assert.doesNotMatch(result.summary,/secret words/)
  }
  state.logError = new KitError('limited','GitHub reached its request limit.')
  assert.equal((await why()).outcome,'limited')
  const before = state.logs
  state.skipped = true
  assert.match((await why()).summary,/was skipped/)
  assert.equal(state.logs,before)
})

test('a job reads on its own commit, says when the pull request moved, and never crosses repositories', async t => {
  const {read,state} = fixture(t)
  const text = (result: Awaited<ReturnType<typeof read>>) => (result.data as {text:string | null; revision:string})
  const named = await read({revision:'b'.repeat(40)})
  assert.equal(named.outcome,'ok',named.summary)
  assert.equal(text(named).revision,head)
  assert.match(text(named).text!,new RegExp('ran on '+head+', not on '+'b'.repeat(40)))
  assert.equal(text(await read({revision:undefined})).text,null)
  state.prHead = 'c'.repeat(40)
  assert.match(text(await read()).text!,/assigned pull request is now at c{40}/)
  state.jobUrl = url.replace(repo,'different/repo')
  const logs = state.logs
  assert.equal((await read()).outcome,'failed')
  assert.equal(state.logs,logs)
})

test('real-stack Console TAP failures deliver the case and bounded network evidence', async t => {
  const {read,state} = fixture(t)
  const title = 'web: console: add card: the Add card form sets each entry under its label, Expiry beside Security code, the field in use edged in Acme blue, at 1440, 390 and 320px'
  state.log = [
    '2026-12-18T10:00:06.1000000Z error: \'BLOCKED: tunnel unrelated.example:443\'',
    '2026-12-18T10:00:06.2000000Z # Subtest: ' + title,
    '2026-12-18T10:00:06.3000000Z not ok 11 - ' + title,
    '2026-12-18T10:00:06.4000000Z   ---',
    '2026-12-18T10:00:06.5000000Z   error: \'BLOCKED: the Add card form: browser reached tunnel rpc.tempo.xyz:443 (screenshot png/failed.png; at https://private.example/wallet)\'',
    '2026-12-18T10:00:06.6000000Z   error: \'BLOCKED: token=fixture_password tunnel private.example:443\'',
    '2026-12-18T10:00:06.7000000Z   ...',
    '2026-12-18T10:00:06.8000000Z   error: \'BLOCKED: tunnel outside.example:443\'',
  ].join('\n')
  const result = await read()
  assert.equal(result.outcome,'ok',result.summary)
  const raw = nativeToolReply(result).contentItems[0].text!
  const {data} = JSON.parse(raw) as {data:{items:Record<string,unknown>[]}}
  assert.deepEqual(data.items[0]?.jobLog,{status:'matched',job:job.id,runId:job.run_id,attempt:1,excerpts:[
    {step:4,evidence:[{kind:'test',text:title},{kind:'error',text:'tunnel rpc.tempo.xyz:443'}]},
  ]})
  assert.doesNotMatch(raw,/fixture_password|private\.example|unrelated\.example|outside\.example|failed\.png/)
})

test('unassigned reads keep annotations without excerpts; an unavailable log says so and a revoked read fails closed', async t => {
  const {p,member,read,state} = fixture(t)
  const ordinary = await read({},ownerPrincipal(p,member))
  assert.equal(ordinary.outcome,'ok',ordinary.summary)
  assert.doesNotMatch(JSON.stringify(ordinary),/jobLog/)
  assert.equal(state.logs,0)
  state.logError = Error('provider stderr must not reach the model')
  const unavailable = await read()
  assert.equal(unavailable.outcome,'ok',unavailable.summary)
  assert.match(JSON.stringify(unavailable),/"status":"unavailable"/)
  assert.doesNotMatch(JSON.stringify(unavailable),/provider stderr/)
  state.logError = false
  state.advanceOnRead = true
  const changed = await read()
  assert.equal(changed.outcome,'ok',changed.summary)
  assert.match(JSON.stringify(changed.data),/is now at c{40}/)
  state.advanceOnRead = false
  state.prHead = head
  state.revokeOnRead = true
  const revoked = await read()
  assert.equal(revoked.outcome,'denied',revoked.summary)
  assert.equal(revoked.data,null)
})

const other = `https://github.com/${repo}/pull/7`
const issue = `https://github.com/${repo}/issues/9`
const foreign = 'https://github.com/different/repo/pull/42'

test('a watch reads its repository and defaults to its pull request only for reads', t => {
  const {c} = fixture(t)
  const run = (tool: Parameters<typeof checkHostAction>[1], input: Record<string,unknown>) => { checkHostAction(c,tool,input); return input }
  for (const [tool,action] of [['github.issue_update','inspect'],['github.issue_update','diff'],['github.pull_request','inspect']] as const) {
    for (const url of [other,issue,target]) assert.equal(run(tool,{action,target:url}).target,url)
    assert.equal(run(tool,{action}).target,target)
    assert.throws(() => run(tool,{action,target:foreign}),/watched repository/)
  }
  assert.equal(run('github.pull_request',{}).target,target)
  assert.equal(run('github.issues',{number:9}).number,9)
  assert.deepEqual(run('github.issues',{expectedRepository:'different/repo'}),{number:42,expectedRepository:repo})
  assert.deepEqual(run('github.issues',{author:'octocat'}),{author:'octocat',expectedRepository:repo})
  assert.deepEqual(run('github.pull_request',{action:'inspect',base:'main'}),{action:'inspect',base:'main'})
  for (const action of ['check','update','open']) assert.throws(() => run('github.pull_request',{action,base:'main'}),{outcome:'denied'})
  const wider = {...c,care:{...c.care!,repositories:[repo,'different/repo']}}
  checkHostAction(wider,'github.issue_update',{action:'inspect',target:foreign})
  for (const action of ['comment','resolve_thread']) assert.throws(() => checkHostAction(wider,'github.issue_update',{action,target:foreign}),{outcome:'denied'})
  for (const action of ['inspect','check','update']) assert.throws(() => checkHostAction(wider,'github.pull_request',{action,target:foreign}),{outcome:'denied'})
  const writes = [
    ...['comment','resolve_thread','review','line_comment','close','edit_pr_description','retire_draft','unknown'].map(action => ['github.issue_update',action] as const),
    ...['check','update','open','unknown'].map(action => ['github.pull_request',action] as const),
    ...['rerun_failed','report','start','stop','merge_when_ready','unknown'].map(action => ['github.watch',action] as const),
  ]
  for (const [tool,action] of writes) for (const url of [other,issue,foreign,undefined]) {
    const input: Record<string,unknown> = {action,target:url}
    assert.throws(() => run(tool,input),{outcome:'denied'},`${tool} ${action} ${url}`)
    assert.equal(input.target,url)
  }
  for (const field of ['issueTarget','reviewTarget']) {
    assert.throws(() => run('team.consult',{[field]:issue}),/assigned to this watch/)
    assert.throws(() => run('team.consult',{additional:[{[field]:other}]}),/assigned to this watch/)
  }
})

test('another pull request can be inspected and diffed without gaining review hand-off', async t => {
  const {p,c} = fixture(t)
  const api = async (endpoint: string, method?: string) => {
    assert.ok(!method || method === 'GET')
    if (endpoint.startsWith('issues/7/comments')) return []
    if (endpoint === 'issues/7') return {number:7,title:'Other',body:'',state:'open',html_url:other,updated_at:'2026-12-23T00:00:00Z',comments:0,pull_request:{},user:{login:'x',type:'User'}}
    if (endpoint === 'pulls/7') return {number:7,state:'open',html_url:other,changed_files:1,head:{sha:head},base:{sha:'a'.repeat(40),repo:{full_name:repo}}}
    if (endpoint.startsWith('pulls/7/files')) return [{filename:'a.ts',status:'modified',additions:1,deletions:0,patch:'@@ -0,0 +1 @@\n+x'}]
    return []
  }
  for (const action of ['inspect','diff']) {
    const input = {action,target:other}
    checkHostAction(c,'github.issue_update',input)
    const data = await updateIssue(p,c,input,new AbortController().signal,new Set(),() => {},async () => api)
    assert.ok(data.url.startsWith(other))
  }
  const reader = {...c,privateAccess:true}
  const remembered = () => p.rows('select url from consultation_pr_targets').map(row => row.url)
  rememberReviewTarget(p,reader,other,head,false,true)
  assert.deepEqual(remembered(),[])
  rememberReviewTarget(p,reader,target,head,false,true)
  assert.deepEqual(remembered(),[target])
})

test('a passing job returns its steps', async t => {
  for (const state of ['SUCCESS','SKIPPED','IN_PROGRESS']) {
    const f = fixture(t)
    f.p.run('update github_watches set snapshot=? where id=?',JSON.stringify({head,providerId:'PR_fixture',checks:[{url,state}]}),f.watch)
    const saved = job.steps[1]!.conclusion
    job.steps[1]!.conclusion = 'success'
    try {
      const result = await f.read()
      assert.equal(result.outcome,'ok',result.summary)
      const data = result.data as {items:Record<string,unknown>[],text:string}
      assert.deepEqual(data.items[0],{step:3,name:'Set up browser',conclusion:'success'})
      assert.match(data.text,/No failed step/)
      assert.equal(f.state.logs,0)
    } finally { job.steps[1]!.conclusion = saved }
  }
})

test('an agent reads any finished job log with secrets removed, a watch included, and guests cannot', async (t) => {
  const { read, state, c } = fixture(t)
  const reader = { ...c, care: undefined }
  const jwt = [{ alg: 'none' }, { sub: 'fixture' }, 'signature'].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')
  state.log = [
    '2026-12-18T10:00:05.1000000Z   COMMIT: ' + head,
    '2026-12-18T10:00:05.2000000Z   FLY_API_TOKEN: fixture-fly-value',
    '2026-12-18T10:00:05.3000000Z \x1b[31mSet-Cookie: id=fixture-cookie; Path=/\x1b[0m',
    '2026-12-18T10:00:05.4000000Z cloning https://bot:fixture-pass@example.com/x.git',
    '2026-12-18T10:00:05.5000000Z got ' + jwt,
    '2026-12-18T10:00:05.6000000Z {"Cookie":"fixture-json-cookie"}',
    ...Array.from({ length: 300 }, (_, index) => '2026-12-18T10:00:06.0000000Z step ' + index),
    '2026-12-18T10:00:07.0000000Z deployed',
  ].join('\n')
  const log = (input = {}, principal: typeof c = reader) => read({ action: 'job_log', revision: undefined, ...input }, principal)

  const found = await log({ find: 'commit' })
  assert.equal(found.outcome, 'ok', found.summary)
  assert.equal((found.data as { text: string }).text, '1:   COMMIT: ' + head)

  const first = (await log({ offset: 0 })).data as { text: string; next: number }
  assert.doesNotMatch(first.text, /fixture-|eyJ|\x1b/)
  assert.match(first.text, /FLY_API_TOKEN: \[redacted\]/)
  assert.equal(first.next, 200)
  const last = (await log()).data as { text: string; next: number | null }
  assert.match(last.text, /307: deployed$/)
  assert.equal(last.next, null)
  assert.equal(((await log({ find: 'fixture-fly' })).data as { text: string }).text, '')

  const reads = state.logs + 2
  state.prHead = 'c'.repeat(40)
  const watched = (await log({}, c)).data as { text: string; items: { moved?: string }[] }
  assert.match(watched.text, /307: deployed$/)
  assert.doesNotMatch(watched.text, /fixture-|eyJ/)
  assert.match(watched.items[0]!.moved!, /is now at c{40}/)
  state.revokeOnRead = true
  const revoked = await log({}, c)
  assert.equal(revoked.outcome, 'denied')
  assert.equal(revoked.data, null)
  assert.notEqual((await log({}, { ...reader, externalConversation: true })).outcome, 'ok')
  assert.notEqual((await log({}, { ...reader, telegramGuestLevel: 'read' as never })).outcome, 'ok')
  assert.equal(state.logs, reads)
})

test('agents only see the job evidence available to this assignment', async t => {
  const {c,read,state} = fixture(t)
  for (const restricted of [{...c, privateAccess:false}, {...c, externalConversation:true}]) {
    const offer = toolPresentation(restricted, 'github.repository', catalog['github.repository'])
    assert.equal(offer.input.safeParse({action:'job_log',job:job.id}).success,false)
    assert.equal(offer.input.safeParse({action:'job_diagnostics',job:job.id}).success,true)
    assert.doesNotMatch(offer.description,/job_log/)
    assert.match(offer.description,/job_diagnostics/)
    assert.notEqual((await read({action:'job_log',job:job.id},restricted)).outcome,'ok')
  }
  assert.equal(state.logs,0)
})

test('a watch reads another watched repository unless that is more private than its own', async t => {
  const {p,c} = fixture(t)
  const care = {...c,care:{...c.care!,repositories:[repo,'different/repo']}}
  const hidden: Record<string,boolean> = {[repo]:false,'different/repo':true}
  const read = () => updateIssue(p,care,{action:'inspect',target:foreign},new AbortController().signal,new Set(),() => {},
    async (name) => async (route: string) => route === '' ? {private:hidden[name]} :
      {number:42,title:'Elsewhere',body:'',state:'open',html_url:foreign,updated_at:'2026-12-23T00:00:00Z',comments:0,head:{sha:head},base:{sha:head,ref:'main'},user:{login:'x',type:'User'}})
  await assert.rejects(read(),{outcome:'denied'})
  hidden['different/repo'] = false
  assert.match((await read()).text!,/Elsewhere/)
  hidden['different/repo'] = hidden[repo] = true
  assert.match((await read()).text!,/Elsewhere/)
})

test('a watch is offered only what it may do, and a refused settings read is not offered again', async t => {
  const {p,c,read,watch} = fixture(t)
  const offer = (id: string, principal = c) => {
    const tool = toolPresentation(principal,id,catalog[id as keyof typeof catalog])
    const shape = (tool.input as z.ZodObject).shape as Record<string,any>
    const action = shape.action
    return {fields:Object.keys(shape),actions:(action.unwrap?.() ?? action).options as string[]}
  }
  assert.deepEqual(offer('github.watch').actions,['list','report'])
  assert.deepEqual(offer('github.watch',{...c,care:{...c.care!,reviewOnly:true}}).actions,['list','report','rerun_failed'])
  assert.deepEqual(offer('github.issue_update').actions,['inspect','diff','comment','resolve_thread'])
  assert.deepEqual(offer('github.pull_request').actions,['inspect','check','update'])
  for (const field of ['hostedFixtureFallback','draftRevision','desktopProof']) assert(!offer('github.pull_request').fields.includes(field))
  for (const id of ['github.watch','github.issue_update','github.pull_request'])
    for (const action of offer(id).actions) checkHostAction(c,id as 'github.watch',{action,target})
  assert(offer('github.repository').actions.includes('permissions'))
  p.run("insert into watch_facts(watch,reason,subject,head,state,at) values(?,'unreadable','permissions','','denied',?)",watch,Date.now())
  const run = p.one('select id from segments').id
  const later = agentPrincipal(p,p.one('select * from tasks'),run)
  assert(!offer('github.repository',later).actions.includes('permissions'))
  assert(offer('github.repository',later).actions.includes('job_log'))
  p.run('update watch_facts set at=1')
  assert(offer('github.repository',agentPrincipal(p,p.one('select * from tasks'),run)).actions.includes('permissions'))
  assert.equal((await read()).outcome,'ok')
})

test('a care job is told which repository holds a required workflow that is not in its own', t => {
  const {p,watch} = fixture(t)
  p.run("update tasks set state='completed'")
  p.run('update watch_care set task=null')
  const row = p.one('select * from github_watches where id=?',watch)
  const path = '.github/workflows/policy.yml'
  const task = observeCare(p,row,{...JSON.parse(row.snapshot),state:'OPEN',baseBranch:'main',threads:0,checks:[],
    requiredChecks:{head,base:'main',checkedAt:0,complete:true,checks:[],workflows:[{path,source:7,repository:'example/policies',ref:'main',state:'FAILURE'}]}})
  const {input} = p.one('select input from tasks where id=?',task!)
  assert.match(input,/"definedIn":"example\/policies"/)
  assert.match(input,/External workflows live in another repository/)
})

test('an unreadable external workflow stays outstanding with run guidance before the first file read', t => {
  const {p,watch} = fixture(t)
  p.run("update tasks set state='completed'")
  p.run('update watch_care set task=null')
  const row = p.one('select * from github_watches where id=?',watch)
  const workflow = {path:'.github/workflows/policy.yml',source:7,ref:'refs/heads/main',location:'external',state:'EXPECTED'}
  const requiredChecks = {head,base:'staging',checkedAt:0,complete:true,checks:[],workflows:[workflow]}
  const task = observeCare(p,row,{...JSON.parse(row.snapshot),state:'OPEN',baseBranch:'staging',threads:0,checks:[],requiredChecks})
  const {input} = p.one('select input from tasks where id=?',task!)
  assert.match(input,/required workflow in another repository/)
  assert.match(input,/"state":"EXPECTED"/)
  assert.match(input,/"source":7/)
  assert.match(input,/Do not look for their files on the PR, base or default branch/)
  assert.match(input,/run and job evidence for this head/)
  const reply = catalog['github.watch'].output.parse({truncated:false,watches:[{
    url:target,status:'watching',title:'PR',summary:'',checked:0,next:null,error:null,
    requiredChecks:{...requiredChecks,workflows:[workflow,{...workflow,source:8,repository:'example/policies'}]},
  }]})
  assert.deepEqual(reply.watches[0].requiredChecks?.workflows,[workflow,{...workflow,source:8,repository:'example/policies'}])
})
