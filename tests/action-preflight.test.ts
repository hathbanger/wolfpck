import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { chiefChat, chiefMessage, setupCommandCenter } from '../runtime/command-center.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'

const binding = {provider:'ollama' as const, model:'fixture'}
const outside = 'https://github.com/example/synthetic-chart/issues/25'
const comment = (target: string) => ({action:'comment',target,body:'The two chart labels disagree.'})

function actor(p: Pack) {
  const task = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,task.thread,task.id,'{}')
  return agentPrincipal(p,task,run)
}
async function preflight(p: Pack,c: Principal,tool: string,input: Row) {
  return (await invoke(p,c,'toolkit.check',{tool,input})).data as Row
}test('managed PR head scope and ordinary personal access differ during local admission',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wp-action-review-'))
  const packs=join(dir,'profile','packs'),homebase=join(dir,'chart')
  mkdirSync(packs,{recursive:true}); mkdirSync(homebase)
  const p=new Pack(packs,randomUUID(),'Review fixture')
  saveWorkspace(p,'Review fixture',resolveWorkspace({homebase},packs).settings)
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=p.agent('Anvil','Investigates chart evidence','A',binding)
  p.message(thread,'Review the synthetic pull request.')
  const normal=actor(p)
  assert.equal((await preflight(p,normal,'github.issue_update',comment(outside))).status,'available')
  const target='https://github.com/example/synthetic-chart/pull/7',head='a'.repeat(40)
  const managed={...normal,batchReview:{url:target,head}}
  const wrong={action:'check',target,revision:'b'.repeat(40),tests:['npm test']}
  const check=await preflight(p,managed,'github.pull_request',wrong)
  assert.equal(check.status,'denied')
  assert.equal((await invoke(p,managed,'github.pull_request',wrong)).summary,check.reason)
  assert.equal((await preflight(p,managed,'github.pull_request',{...wrong,revision:head})).status,'available')
  const read={action:'diff',target,revision:'b'.repeat(40)}
  const review=await preflight(p,managed,'github.issue_update',read)
  assert.equal(review.status,'denied')
  assert.equal((await invoke(p,managed,'github.issue_update',read)).summary,review.reason)
})

test('Chief checks the exact receiving agent without creating an assignment',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wp-action-chief-'))
  const team=new Pack(dir,randomUUID(),'Review fixture'), packs=new Set([team])
  const thread=team.agent('Anvil','Investigates chart evidence','A',binding)
  const member=team.one('select owner from threads where id=?',thread).owner
  const center=setupCommandCenter(dir,packs)
  t.after(()=>{for(const pack of packs) pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const chief=chiefChat(center)!
  center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Ask Anvil to inspect the synthetic chart.',{ownerComposer:true}))
  const c=actor(center)
  const input={action:'dispatch',pack:team.id,member,request:'Inspect the chart.',criteria:'Return the labels.'}
  const invalid={...input,member:randomUUID()}
  const check=await preflight(center,c,'chief.staff',invalid)
  assert.equal(check.status,'failed')
  assert.equal((await invoke(center,c,'chief.staff',invalid)).summary,check.reason)
  assert.equal((await preflight(center,c,'chief.staff',input)).status,'available')
  assert.equal(center.one('select count(*) n from chief_assignments').n,0)
  assert.equal(team.one('select count(*) n from tasks').n,0)
  const sent=await invoke(center,c,'chief.staff',input)
  assert.equal(sent.outcome,'ok',sent.summary)
  const receiving=team.one('select owner,input from tasks where id=?',(sent.data as Row).task)
  assert.equal(receiving.owner,member)
  assert.match(receiving.input,/Inspect the chart/)
  assert.equal((await preflight(center,c,'chief.staff',input)).status,'available')
  assert.equal(team.one('select count(*) n from tasks').n,1)
})
