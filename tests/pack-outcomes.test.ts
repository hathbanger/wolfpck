import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { packDashboard } from '../runtime/pack-dashboard.ts'
import { recordSentryOutcomes, sentryResolutions } from '../runtime/pack-outcomes.ts'
import { readSentryIssue } from '../runtime/toolkit/integrations.ts'
import { dispatchRoutine, runTriage, saveRoutine } from '../runtime/routines.ts'

const target = 'https://mcp.sentry.dev/mcp/demo/cli'
const url = 'https://demo.sentry.io/issues/123'
const issue = { url, title:'CLI-1 · Timeout', detail:'Unresolved' }
const timestamp = (at: number) => new Date(at).toISOString()
const history = (events: object[]) => ({organizationSlug:'demo',issueId:'123',issueUrl:url,activity:events})
const resolved = (id: string, at: number) => ({id,type:'set_resolved',dateCreated:timestamp(at),author:'private@example.org'})

test('only scoped, dated resolution events can become Pack outcomes', () => {
  const now = Date.now()
  const result = history([
    resolved('101', now - 1000),
    {...resolved('102',now - 500),type:'set_resolved_in_release'},
    {...resolved('103',now - 500),type:'note'},
    resolved('104', now + 1000),
    resolved('105', now - 8 * 86400_000),
    {...resolved('106', now),dateCreated:null},
  ])
  assert.deepEqual(sentryResolutions(result,'demo','123','CLI-1 · Timeout',now), [
    {key:'demo/101',url,title:'CLI-1 · Timeout',at:now - 1000},
  ])
  assert.deepEqual(sentryResolutions(result,'other','123'),[])
  assert.deepEqual(sentryResolutions(result,'demo','456'),[])
  assert.deepEqual(sentryResolutions({...result,issueUrl:'https://other.sentry.io/issues/123'},'demo','123'),[])
})

test('a scheduled Sentry follow-up proves closures and publishes each event once across restart', async t => {
  const dir = mkdtempSync(join(tmpdir(),'pack-outcomes-')), id = randomUUID()
  let pack = new Pack(dir,id,'Acme CLI fixture')
  const other = new Pack(dir,randomUUID(),'Unrelated Pack')
  t.after(() => { pack.db.close(); other.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('HathBot','Triage','H',{provider:'ollama',model:'fixture'})
  const reporter = pack.one('select owner from threads where id=?',thread).owner
  const revision = randomUUID()
  pack.run("insert into kit_integrations(tool,target,revision) values('sentry.issues',?,?)",target,revision)
  saveRoutine(pack,{member:reporter,clock:'09:00',zone:'UTC',weekdays:false})
  const dash = (p: Pack) => packDashboard(p,{peers:new Map()}).then(result => result.outcomes)
  const now = Date.now() - 15000
  let activity: object[] = []
  let state = 'unresolved'
  let fail = false, details = 0
  const connect: NonNullable<Parameters<typeof readSentryIssue>[3]> = async (org, project, _, read) => {
    assert.equal(org,'demo')
    assert.equal(project,'cli')
    return read(async (name,args) => {
      if (name === 'get_sentry_resource')
        return {issue:{shortId:'CLI-1',url,project:'cli',status:state,title:'Timeout'}}
      assert.equal(name,'get_issue_activity')
      assert.deepEqual(args,{issueUrl:url,includeComments:false,limit:25})
      if (fail) throw Error('Provider timeout')
      return history(activity)
    })
  }
  const signal = new AbortController().signal
  const read = async (link: string) => {
    details++
    assert.equal(link,url)
    const result = await readSentryIssue(target,link,signal,connect)
    return result
  }
  const check = async (items: (typeof issue)[]) => {
    const queued = dispatchRoutine(pack,Date.now(),randomUUID())
    const task = pack.claim()!
    assert.equal(task.id,queued)
    await runTriage(pack,task,signal,async (_pack,caller,tool,input) => {
      assert.equal(caller.member,reporter)
      const id = randomUUID()
      const request = input as { issue?: string }
      let data: unknown = {items,scope:'demo/cli · 1d'}
      if (tool === 'github.issues') data = {issues:[],repository:'demo/cli',next:null}
      else if (request.issue) {
        const exact = await read(request.issue)
        // The real toolkit records these only after the successful provider receipt.
        recordSentryOutcomes(pack,exact.resolutions,caller.member,id)
        data = exact
      }
      return {id,outcome:'ok',summary:'Fixture read',data,provenance:[],artifacts:[],next:null}
    })
    assert.equal(pack.one('select state from tasks where id=?',queued!).state,'completed')
  }
  await check([issue])
  assert.equal(details,1,'Newly flagged issues are verified by an exact provider read')
  assert.deepEqual(await dash(pack),[])
  await check([])
  assert.deepEqual(await dash(pack),[])
  state='resolved'
  fail=true
  await check([])
  assert.deepEqual(await dash(pack),[])
  pack.db.close()
  pack = new Pack(dir,id)
  fail=false
  activity=[resolved('101',now+2500)]
  await check([])
  recordSentryOutcomes(pack,(await read(url)).resolutions,reporter,randomUUID())
  assert.deepEqual(await dash(pack), [
    {kind:'sentry.resolved',id:'demo/101',url,title:'CLI-1 · Timeout',at:now+2500,reporter:'HathBot'},
  ])
  state='unresolved'
  await check([issue])
  state='resolved'
  activity=[resolved('102',now+4500),...activity]
  await check([])
  assert.deepEqual((await dash(pack)).map(row=>row.id),['demo/102','demo/101'])
  assert.deepEqual(await dash(other),[])
  assert.doesNotMatch(JSON.stringify(await dash(pack)),/private@example/)
})
