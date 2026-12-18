import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { managedHomebase, resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke, ownerPrincipal } from '../runtime/toolkit/host.ts'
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
  const state = {log:syntheticLog,logs:0,logError:false,prHead:head,jobUrl:url,revokeOnRead:false,advanceOnRead:false}
  const provider = {
    async resolveRemotes(actual: string) {
      assert.equal(actual,checkout)
      return [{name:'origin',github:repo,url:`https://github.com/${repo}`}]
    },
    async connect(actual: string) {
      assert.equal(actual,repo)
      return async (endpoint: string, method?: string) => {
        assert.ok(!method || method === 'GET')
        if (endpoint.startsWith('actions/jobs/')) {
          const id = Number(endpoint.split('/').at(-1))
          return {...job,id,html_url:id === job.id ? state.jobUrl : url.replace(String(job.id),String(id))}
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
      if (state.logError) throw Error('provider stderr must not reach the model')
      return state.log
    },
  }
  const read = (input = {}, principal = c) => invoke(p,principal,'github.repository',
    {action:'job_diagnostics',job:job.id,revision:head,...input},undefined,undefined,false,undefined,provider)
  return {p,member,read,state}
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

test('wrong head, wrong repository and unrelated same-head job never fetch a log', async t => {
  const {read,state} = fixture(t)
  assert.equal((await read({revision:'b'.repeat(40)})).outcome,'stale')
  assert.equal((await read({job:job.id+1})).outcome,'denied')
  state.jobUrl = url.replace(repo,'different/repo')
  assert.equal((await read()).outcome,'stale')
  state.jobUrl = url
  state.prHead = 'c'.repeat(40)
  assert.equal((await read()).outcome,'stale')
  assert.equal(state.logs,0)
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

test('unassigned reads keep annotations without excerpts; unavailable, changed and revoked reads fail closed', async t => {
  const {p,member,read,state} = fixture(t)
  const ordinary = await read({},ownerPrincipal(p,member))
  assert.equal(ordinary.outcome,'ok',ordinary.summary)
  assert.doesNotMatch(JSON.stringify(ordinary),/jobLog/)
  assert.equal(state.logs,0)
  state.logError = true
  const unavailable = await read()
  assert.equal(unavailable.outcome,'ok',unavailable.summary)
  assert.match(JSON.stringify(unavailable),/"status":"unavailable"/)
  assert.doesNotMatch(JSON.stringify(unavailable),/provider stderr/)
  state.logError = false
  state.advanceOnRead = true
  const changed = await read()
  assert.equal(changed.outcome,'stale',changed.summary)
  assert.equal(changed.data,null)
  state.advanceOnRead = false
  state.prHead = head
  state.revokeOnRead = true
  const revoked = await read()
  assert.equal(revoked.outcome,'denied',revoked.summary)
  assert.equal(revoked.data,null)
})
