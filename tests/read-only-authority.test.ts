import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { requestedReadOnlyScope } from '../runtime/read-only.ts'
import { agentPrincipal, access, invoke } from '../runtime/toolkit/host.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { toolFind, toolCall } from '../runtime/toolkit/native-wire.ts'
import { createIssue } from '../runtime/toolkit/create-issue.ts'
import { updateIssue } from '../runtime/toolkit/issue-update.ts'
import { pullRequest } from '../runtime/toolkit/pull-request.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const binding = {provider:'ollama' as const, model:'fixture'}
const filing = {action:'create',title:'Synthetic chart finding',body:'The two labels disagree.'}
const repository = 'example/synthetic-chart'

function fixture(t: {after: (cleanup:()=>void)=>void}) {
  const dir = mkdtempSync(join(tmpdir(),'wp-owner-read-only-'))
  const id = randomUUID()
  const packs=join(dir,'profile','packs'), homebase=join(dir,'chart')
  mkdirSync(packs,{recursive:true}); mkdirSync(homebase)
  let p = new Pack(packs,id,'Synthetic chart')
  saveWorkspace(p,'Synthetic chart',resolveWorkspace({homebase},packs).settings)
  t.after(()=>{p.db.close(); rmSync(dir,{recursive:true,force:true})})
  return {p,reopen:()=>{p.db.close(); p = new Pack(packs,id,'Synthetic chart'); return p}}
}

function actor(p: Pack, task: Row) {
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  return agentPrincipal(p,task,run)
}

test('read-only authority distinguishes owner instructions from quoted evidence and a feature name',()=>{
  assert.equal(requestedReadOnlyScope('Inspect the chart. Keep this task read-only.'),'task')
  assert.equal(requestedReadOnlyScope('Keep the checkout read-only. File an issue.'),'workspace')
  assert.equal(requestedReadOnlyScope('No file edits. File an issue.'),'workspace')
  assert.equal(requestedReadOnlyScope('This is a read-only task.'),'task')
  assert.equal(requestedReadOnlyScope('Read-only mode breaks the dashboard. Fix it.'),undefined)
  assert.equal(requestedReadOnlyScope('The log says “Keep this task read-only.” File an issue.'),undefined)
  assert.equal(requestedReadOnlyScope('Read the code:\n> Keep this task read-only.\nFile an issue.'),undefined)
})

for (const scope of ['task','workspace'] as const) test(`owner ${scope} restriction survives restart, agrees across tools and guards receiving writes`,async t=>{
  const f = fixture(t)
  let p = f.p
  const thread = p.agent('Anvil','Investigates chart evidence','A',binding)
  const objective = scope === 'task' ? 'Inspect the synthetic chart. Keep this task read-only.' : 'Keep the checkout read-only. File an issue for the synthetic chart finding.'
  const id = p.message(thread,objective)
  const task = p.claim()!
  assert.equal(task.id,id)
  let c = actor(p,task)
  assert.equal(c.readOnlyScope,scope)
  assert.throws(()=>access(p,c,'workspace.edit'),/unavailable/)
  p = f.reopen()
  p.retry(id)
  const resumed = p.claim()!
  assert.equal(resumed.id,id)
  c = actor(p,resumed)
  assert.equal(c.readOnlyScope,scope)
  const kit = accountToolkit(p,c,AbortSignal.timeout(10000))
  const found = await kit.call(toolFind,{tools:['github.create_issue']})
  const schema = (found.data as Row).tools.find((item:Row)=>item.id==='github.create_issue').input
  assert.deepEqual(schema.properties.action.enum,scope==='task' ? ['check'] : ['check','create'])
  const check = await kit.call('toolkit.check',{tool:'github.create_issue',input:filing})
  assert.equal((check.data as Row).status,scope==='task' ? 'denied' : 'available')
  const read = await kit.call('toolkit.check',{tool:'github.create_issue',input:{action:'check'}})
  assert.equal((read.data as Row).status,'available')
  const received: Row[] = []
  const connect = async()=>async(route:string,method?:string,data?:Row)=>{
    if (!route) return {full_name:repository,has_issues:true}
    if (route === 'issues/25' && received.length) return received[0]
    assert.equal(route,'issues')
    assert.equal(method,'POST')
    const record = {...data,number:25,html_url:`https://github.com/${repository}/issues/25`,state:'open'}
    received.push(record)
    return record
  }
  const file = ()=>createIssue(p,c,filing,AbortSignal.timeout(10000),new Set(),()=>access(p,c,'github.create_issue',filing),connect,async()=>repository)
  if (scope === 'task') {
    assert.equal((await kit.call(toolCall,{tool:'github.create_issue',input:filing})).outcome,'denied')
    assert.equal((await kit.call('github.create_issue',filing)).outcome,'denied')
    await assert.rejects(file(),/task read-only/)
    await assert.rejects(updateIssue(p,c,{action:'comment',target:`https://github.com/${repository}/issues/25`,body:'Synthetic comment.'},AbortSignal.timeout(10000),new Set(),()=>{},connect),/task read-only/)
    await assert.rejects(pullRequest(p,c,{action:'open'},AbortSignal.timeout(10000),()=>{}),/task read-only/)
    assert.equal(received.length,0)
    assert.equal(p.one('select count(*) n from kit_receipts').n,0)
    assert.equal(((await invoke(p,c,'toolkit.check',{tool:'github.watch',input:{action:'merge_when_ready',target:'#25'}})).data as Row).status,'denied')
    assert.equal(((await invoke(p,c,'toolkit.check',{tool:'github.issue_update',input:{action:'inspect',target:'#25'}})).data as Row).status,'available')
  } else {
    assert.equal((await file()).status,'created')
    assert.equal((await file()).status,'filing confirmed')
    assert.equal(received.length,1)
    assert.equal(received[0].number,25)
    assert.equal(p.one('select count(*) n from kit_receipts').n,1)
  }
})
