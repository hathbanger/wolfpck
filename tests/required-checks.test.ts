import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyWorkflowRuns, assessRequiredChecks, locateWorkflows, repositoryNameLookup, requiredAtObservation, requiredEntries, requirementMet, workflowActions } from '../runtime/apps/required-checks.ts'
import { summarizeChecks } from '../runtime/apps/pr-observation.ts'
import { approveSentinelRun } from '../runtime/apps/workflow-approval.ts'

const head = 'a'.repeat(40)
const pr = { number: 7, headRefOid: head, baseRefName: 'release', baseRef: { name: 'release', branchProtectionRule: null } }
const rules = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'Build', integration_id: 5 }] } }]

test('owner approval follows the exact full Sentinel run and rechecks the PR before writing', async () => {
  const repository='example/project', base='release'
  const target={repository,base,head,number:7,attempt:1,url:'https://github.com/example/project/actions/runs/101'}
  const pull={state:'open',number:7,head:{sha:head},base:{ref:base,repo:{id:5,full_name:repository}}}
  const held={id:101,repository:pull.base.repo,head_sha:head,run_attempt:1,event:'pull_request',path:'.github/workflows/review-sentinel.yml',
    pull_requests:[pull],conclusion:'action_required'}
  let run:Record<string,unknown>=held, current=pull, jobs=0, guards=0
  const writes:string[]=[]
  const api=async()=>async(path:string,method='GET')=>{
    if(method==='POST'){writes.push(path);return null}
    if(path==='pulls/7')return current
    if(path.endsWith('/jobs?per_page=1'))return {total_count:jobs}
    assert.equal(path,'actions/runs/101')
    return run
  }
  const approve=()=>approveSentinelRun(target,new AbortController().signal,()=>{guards++},api)
  for(const change of [{run_attempt:2},{event:'pull_request_review_comment'},{path:'.github/workflows/build.yml'},
    {id:102},{head_sha:'b'.repeat(40)},{pull_requests:[]}]){
    run={...held,...change}
    await assert.rejects(approve,/changed/)
  }
  run=held
  current={...pull,head:{sha:'b'.repeat(40)}}
  await assert.rejects(approve,/changed/)
  current=pull
  jobs=1
  await assert.rejects(approve,/has jobs already/)
  assert.deepEqual(writes,[])
  jobs=0
  guards=0
  assert.match(await approve(),/GitHub accepted approval/)
  assert.equal(guards,2)
  run={...held,conclusion:null}
  assert.match(await approve(),/no longer needs approval/)
  assert.deepEqual(writes,['actions/runs/101/approve'])
})

test('approval belongs to a workflow run even if another run of the same workflow passed', () => {
  const slug='example/project'
  const held={id:101,workflow_id:13,run_attempt:1,repository:{id:5,full_name:slug},head_sha:head,
    event:'pull_request',conclusion:'action_required',pull_requests:[{number:7,head:{sha:head},base:{ref:'release',repo:{id:5}}}]}
  const success={...held,id:102,conclusion:'success'}
  const read=(...runs:Record<string,unknown>[])=>workflowActions(runs,slug,pr)
  assert.deepEqual(read(success,held),{complete:true,runs:[held],sentinelRunMissing:true})
  assert.deepEqual(read({...held,id:101,run_attempt:2,conclusion:'success'},held),{complete:true,runs:[],sentinelRunMissing:true})
  assert.equal(read({...held,pull_requests:[]},held).complete,false)
  assert.deepEqual(read({...held,head_sha:'b'.repeat(40)},{...held,event:'push'},
    {...held,pull_requests:[{...held.pull_requests[0],number:8}]}),{complete:true,runs:[],sentinelRunMissing:true})
  const sentinel={...held,path:'.github/workflows/review-sentinel.yml'}
  const comment={...sentinel,id:103,event:'pull_request_review_comment'}
  assert.equal(read(comment,sentinel).sentinelRun,sentinel.id)
  assert.equal(read(comment).sentinelRun,undefined)
  assert.equal(read(comment).sentinelRunMissing,true)
  assert.equal(read(comment,sentinel).sentinelRunMissing,false)
  assert.equal(read({...sentinel,pull_requests:[]}).sentinelRunMissing,false)
  assert.equal(read(comment,sentinel,{...sentinel,id:104,conclusion:null}).sentinelRun,undefined)
  assert.equal(read({...sentinel,name:'Review: Sentinel',path:'.github/workflows/unrelated.yml'}).sentinelRun,undefined)
})

test('check totals count current attempts and preserve separate workflows, events, publishers and legacy statuses', () => {
  const job=(id:number,conclusion:string,name='CI',event='pull_request',app=42)=>({name:'tests',databaseId:id,status:'COMPLETED',
    conclusion,checkSuite:{app:{databaseId:app},workflowRun:{event,workflow:{name}}}})
  const legacy={context:'tests',state:'SUCCESS',createdAt:'2026-01-02'}
  const summary=summarizeChecks([job(7,'SUCCESS'),job(3,'FAILURE'),job(1,'FAILURE','Screens'),job(4,'SKIPPED','CI','push'),
    job(6,'SUCCESS','CI','pull_request',9),legacy,{...legacy,createdAt:'2026-01-01',state:'FAILURE'}],'FAILURE')
  assert.equal(summary.checks.length,5)
  assert.deepEqual(summary.failed,['tests'])
})
const check = { __typename: 'CheckRun', name: 'Build', isRequired: true, checkSuite: { app: { databaseId: 5 } }, status: 'COMPLETED', conclusion: 'SUCCESS' }

test('required checks follow branch protection and rulesets, including expected jobs and pinned publishers', () => {
  const classic = { ...pr, baseRef: { name: 'release', branchProtectionRule: { requiresStatusChecks: true, requiredStatusChecks: [{ context: 'legacy', app: null }] } } }
  const status = { __typename: 'StatusContext', context: 'legacy', isRequired: true, state: 'PENDING' }
  const assess = (runs: typeof check[]) => assessRequiredChecks(classic, [...runs, status], rules)
  assert.deepEqual(assess([check]).checks.map(c => c.state), ['SUCCESS','PENDING'])
  assert.equal(assess([]).checks[0].state, 'EXPECTED')
  assert.equal(assess([{...check,isRequired:false,checkSuite:{app:{databaseId:6}}}]).checks[0].state, 'EXPECTED')
  assert.equal(assess([check,{...check,conclusion:'FAILURE'}]).checks[0].state, 'FAILURE')
  assert.equal(assessRequiredChecks(pr,[check],null).complete,false)
  assert.equal(assessRequiredChecks({...pr,baseRef:null},[check],rules).complete,false)
  assert.deepEqual(assessRequiredChecks(pr,[{...check,isRequired:false,name:'Required in the title'}],[]).checks,[])
})

test('GitHub scanning diagnostics are attached to configured protections independently of CI', () => {
  const rule = {type:'code_scanning',parameters:{code_scanning_tools:[{tool:'CodeQL'}]}}
  const run = {__typename:'CheckRun',name:'CodeQL',status:'COMPLETED',conclusion:'NEUTRAL',
    title:'2 configurations not found',checkSuite:{app:{slug:'github-advanced-security'}}}
  const other = {...run, title:'Wrong publisher',checkSuite:{app:{slug:'another-app'}}}
  const policy = assessRequiredChecks(pr,[other,run],[rule,rule,{type:'code_quality'},{type:'require_secret_scanning_alert_resolution'}])
  assert.deepEqual(policy.checks,[])
  assert.deepEqual(policy.protections,[{name:'CodeQL',report:run.title},{name:'Code quality'},{name:'Secret scanning'}])
  assert.deepEqual(assessRequiredChecks(pr,[other],[rule]).protections,[{name:'CodeQL'}])
})

test('a worker read keeps requirements scoped to the same head and branch and invalidates old success', () => {
  const previous = assessRequiredChecks(pr,[check],rules)
  const observation = { head,baseBranch:'release',coverage:'Check details complete',checks:[{name:'Build',state:'FAILURE',required:true,appId:5}] }
  assert.equal(requiredAtObservation(observation,previous)?.checks[0].state,'FAILURE')
  assert.equal(requiredAtObservation({...observation,checks:[]},previous)?.checks[0].state,'EXPECTED')
  for(const changed of [{head:'b'.repeat(40)},{baseBranch:'staging'}])
    assert.equal(requiredAtObservation({...observation,...changed,checks:[]},previous),undefined)
})

test('watches share a hidden workflow source lookup briefly and retry transient failures', async () => {
  let time = 0
  const reads: number[] = []
  const lookup = repositoryNameLookup(async id => {
    reads.push(id)
    if (!time) throw Object.assign(new Error(),{stderr:id === 12 ? 'gh: Not Found (HTTP 404)' : 'gh: HTTP 503'})
    return {full_name:'example/policies'}
  }, () => time)
  const signal = new AbortController().signal
  await Promise.all([lookup(12,signal),lookup(12,signal),lookup(13,signal)])
  time++
  assert.equal(await lookup(12,signal),undefined)
  assert.equal(await lookup(13,signal),'example/policies')
  assert.deepEqual(reads,[12,13,13])
  time += 5*60000
  assert.equal(await lookup(12,signal),'example/policies')
  assert.deepEqual(reads,[12,13,13,12])
})

test('required workflows belong to their ruleset repositories even if the source name is unavailable', async () => {
  const slug = 'example/project'
  const path = '.github/workflows/policy.yml'
  const rules = [{type:'workflows', parameters:{workflows:[11,12,13].map(repository_id => ({
    path, repository_id, ref:'refs/heads/main',
  }))}}]
  const reads: number[] = []
  const lookup = async (id:number) => {
    reads.push(id)
    return id === 11 ? 'Example/Project' : id === 12 ? 'example/policies' : undefined
  }
  const current = assessRequiredChecks(pr,[],rules)
  await locateWorkflows(current.workflows,slug,11,lookup)
  assert.deepEqual(reads,[12,13])
  assert.deepEqual(requiredEntries(current).map(w => [w.location,w.definedIn,w.source,w.ref]),[
    ['local',undefined,11,'refs/heads/main'],
    ['external','example/policies',12,'refs/heads/main'],
    ['external',undefined,13,'refs/heads/main'],
  ])
  assert.equal(current.complete,true)
  assert.equal(requiredEntries(current).some(requirementMet),false)
  const unknown = assessRequiredChecks(pr,[],rules)
  await locateWorkflows(unknown.workflows,slug,undefined,lookup)
  assert.deepEqual(unknown.workflows.map(w => w.location),['local','external','unknown'])
  const invalid = assessRequiredChecks(pr,[],[{type:'workflows',parameters:{workflows:[{path,repository_id:'R_opaque'}]}}])
  assert.equal(invalid.complete,false)
  assert.deepEqual(invalid.workflows,[])
})

test('a required workflow uses the applicable PR, head and branch and GitHub’s required-workflow run', () => {
  const slug = 'example/project'
  const path = '.github/workflows/policy.yml'
  const wf = {type:'workflows',parameters:{workflows:[{path,repository_id:12,ref:'refs/heads/main'}]}}
  const run = {path,repository:{id:1,full_name:slug},head_sha:head,workflow_id:8,
    workflow_url:'https://api.github.com/repos/'+slug+'/actions/required_workflows/8',pull_requests:[{number:7,base:{ref:'release',repo:{id:1}},head:{sha:head}}],
    status:'completed',conclusion:'success',run_number:53,run_attempt:1}
  const state = (runs: Record<string,unknown>[]) => {
    const result = assessRequiredChecks(pr,[],[wf])
    applyWorkflowRuns(result,runs,slug,7)
    return result.workflows[0].state
  }
  assert.equal(state([run]),'SUCCESS')
  assert.equal(state([run,{...run,run_attempt:2,status:'in_progress'}]),'IN_PROGRESS')
  assert.equal(state([{...run,workflow_url:run.workflow_url.replace('required_workflows','workflows')}]),'EXPECTED')
  assert.equal(state([{...run,head_sha:'b'.repeat(40)}]),'EXPECTED')
  assert.equal(state([{...run,pull_requests:[]}]),'EXPECTED')
})

test('Babysitter tries held PR workflows, remembers accepted and denied attempts, and retries a new attempt',async t=>{
  const {approveHeldWorkflows}=await import('../runtime/apps/workflow-approval.ts')
  const {GithubWriteRejected}=await import('../runtime/toolkit/github-repository.ts')
  const {Pack}=await import('../runtime/store.ts')
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {randomUUID}=await import('node:crypto')
  const dir=mkdtempSync(join(tmpdir(),'wp-run-approval-'))
  const p=new Pack(dir,randomUUID(),'Watch fixture')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const repository='example/project',base='release',watch=randomUUID()
  const thread=p.agent('Scout','QA','S',{provider:'ollama',model:'fixture'})
  const {owner}=p.one('select owner from threads where id=?',thread)
  p.run(`insert into github_watches(id,member,thread,repository,number,url,snapshot,status,checked,next_at,resources)
    values(?,?,?,?,?,?,?,'watching',0,0,'[]')`,watch,owner,thread,repository,7,'https://github.com/example/project/pull/7','{}')
  const target={repository,base,head,number:7}
  const runs=[101,102,103].map(id=>({name:'CI '+id,url:'https://github.com/example/project/actions/runs/'+id,
    path:'.github/workflows/ci.yml',event:id===103?'pull_request_review':'pull_request',attempt:1,approval:true,status:''}))
  const pr={state:'open',number:7,head:{sha:head},base:{ref:base,repo:{id:1,full_name:repository}}}
  const writes:number[]=[]
  const api=async()=>async(path:string,method='GET')=>{
    if(path==='pulls/7')return pr
    const id=Number(path.split('/')[2])
    if(method==='POST') {writes.push(id);if(id===102)throw new GithubWriteRejected('403');return null}
    if(path.includes('/jobs?')) return {total_count:0}
    return {id,head_sha:head,path:runs[0].path,event:'pull_request',conclusion:'action_required',
      run_attempt:runs[id-101].attempt,repository:pr.base.repo,pull_requests:[pr]}
  }
  const policy={head,base,complete:true,checkedAt:0,checks:[],workflows:[],workflowApprovals:{complete:true,runs}} as Parameters<typeof approveHeldWorkflows>[3]
  const poll=()=>approveHeldWorkflows(p,watch,target,policy,new AbortController().signal,()=>{},api)
  await poll()
  assert.deepEqual(runs.map(r=>r.status),['accepted','admin-needed',''])
  await poll()
  assert.deepEqual(writes,[101,102])
  runs[1].attempt++
  await poll()
  assert.deepEqual(writes,[101,102,102])
})
