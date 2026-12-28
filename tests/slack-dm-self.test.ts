import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Pack } from '../runtime/store.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { agentPrincipal, bindDiagnostics, invoke } from '../runtime/toolkit/host.ts'
import { slackBridge } from '../server/slack.ts'

async function bridgeFor(t: test.TestContext, owner?: string, dm?: string, onOpen?: (db: DatabaseSync) => void, allowed = () => true, packId = randomUUID(), rejectMethod?: string) {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-dm-self-'))
  const config = {team:'T123',pack:packId,thread:randomUUID(),pairingHash:'0'.repeat(64),pairingExpires:1}
  for (const [file,body] of [['slack.json',JSON.stringify(config)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(dir,file),body,{mode:0o600})
  const db = new DatabaseSync(join(dir,'server.sqlite'))
  db.exec('create table slack_owners(team text primary key,user text not null)')
  if (owner) db.prepare('insert into slack_owners values(?,?)').run(config.team,owner)
  db.close()
  const scope = {team:config.team,home:config.thread,key:randomUUID(),origin:randomUUID()}
  const pairedDM = () => {
    if (!dm) return
    const live = new DatabaseSync(join(dir,'server.sqlite'))
    live.prepare(`insert into slack_dm_turns(key,team,pack,thread,channel,ts,root,user,text,origin,created) values(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(scope.key,config.team,config.pack,config.thread,dm,'100.000001','100.000001',owner!,'hi',scope.origin,Date.now())
    live.close()
  }
  const calls: {method:string,body:Record<string,unknown>}[] = []
  let listening = false
  t.mock.method(globalThis,'WebSocket',function () { listening = true; return Object.assign(new EventTarget(),{send(){},close(){}}) })
  t.mock.method(globalThis,'fetch',async (url:string,init?:RequestInit) => {
    const method = url.split('/').at(-1)!
    if (method==='auth.test') return Response.json({ok:true,team_id:config.team,user_id:'UBOT00001'})
    if (method==='apps.connections.open') return Response.json({ok:true,url:'wss://fixture.slack.com'})
    const body = JSON.parse(String(init?.body ?? '{}'))
    calls.push({method,body})
    if (method===rejectMethod) return Response.json({ok:false,error:'missing_scope'})
    if (method==='conversations.open') {
      if (onOpen) { const live = new DatabaseSync(join(dir,'server.sqlite')); onOpen(live); live.close() }
      return Response.json({ok:true,channel:{id:'D0OWNER01'}})
    }
    if (method==='chat.postMessage') return Response.json({ok:true,channel:'D0OWNER01',ts:'170.000100'})
    return Response.json({ok:true})
  })
  const bridge = slackBridge(dir,async () => [],allowed)
  t.after(() => { bridge.close(); rmSync(dir,{recursive:true,force:true}) })
  for (let i=0;!listening && i<60;i++) await delay(50)
  pairedDM()
  return {bridge,calls,pack:config.pack,scope}
}

test('a DM to a known Slack ID reports only the scope for opening the conversation', async t => {
  const root = mkdtempSync(join(tmpdir(),'wolfpack-dm-scope-'))
  const id = randomUUID(), pack = new Pack(join(root,'packs'),id,'Team')
  t.after(() => { pack.db.close(); rmSync(root,{recursive:true,force:true}) })
  const {bridge,calls} = await bridgeFor(t,undefined,undefined,undefined,() => true,id,'conversations.open')
  bindDiagnostics(async (op,args,signal) => {
    assert.equal(op,'slackDirectMessage')
    return bridge.directMessage!(args,signal ?? new AbortController().signal)
  })
  t.after(() => bindDiagnostics(async () => { throw Error('unbound') }))
  const thread = pack.agent('Nova','Analyst','N',{provider:'ollama',model:'fixture'})
  const task = acceptConversationMessage(pack,thread,randomUUID(),'Will you send our 12 hr report to Finch on Slack?',{peopleOwner:true,connectedOwner:true},true).id
  pack.run("update events set body=json_set(body,'$.peopleOwner',1) where task=? and author='owner'",task)
  pack.run("update tasks set state='running' where id=?",task)
  const run = randomUUID()
  pack.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,thread,task)
  const principal = agentPrincipal(pack,pack.one('select * from tasks where id=?',task),run)
  const result = await invoke(pack,principal,'slack.dm',{to:'U0FINCH001',text:'Fixture report'})
  assert.equal(result.outcome,'failed',result.summary)
  assert.deepEqual(calls.map(x=>x.method),['conversations.open'])
  assert.match(result.summary,/im:write/)
  assert.doesNotMatch(result.summary,/users:read/)
})

test('a self DM goes to the paired Slack owner without a People email or member ID', async t => {
  const {bridge,calls,pack} = await bridgeFor(t,'U0OWNER01')
  const receipt = await bridge.directMessage!({pack,input:{self:true,text:'Your report: https://pages.example.test/p/x'}},new AbortController().signal)
  assert.deepEqual(receipt,{user:'U0OWNER01',channel:'D0OWNER01',ts:'170.000100'})
  assert.deepEqual(calls.map(c=>c.method),['conversations.open','chat.postMessage'])
  assert.equal(calls[0].body.users,'U0OWNER01')
  assert.ok(!calls.some(c=>c.method==='users.lookupByEmail'))
})

test('a self DM is refused, and nothing is sent, when Slack has no paired owner', async t => {
  const {bridge,calls,pack} = await bridgeFor(t)
  const receipt = await bridge.directMessage!({pack,input:{self:true,text:'hi'}},new AbortController().signal)
  assert.match(String((receipt as {failure?:string}).failure),/hasn’t paired the owner/)
  assert.equal(calls.length,0)
})

test('a self DM for another Pack is refused', async t => {
  const {bridge,calls} = await bridgeFor(t,'U0OWNER01')
  const receipt = await bridge.directMessage!({pack:randomUUID(),input:{self:true,text:'hi'}},new AbortController().signal)
  assert.match(String((receipt as {failure?:string}).failure),/unavailable/)
  assert.equal(calls.length,0)
})

test('a self DM reuses the owner’s paired DM, so it needs no im:write scope', async t => {
  const {bridge,calls,pack} = await bridgeFor(t,'U0OWNER01','D0OWNER01')
  const receipt = await bridge.directMessage!({pack,input:{self:true,text:'Your report'}},new AbortController().signal)
  assert.deepEqual(receipt,{user:'U0OWNER01',channel:'D0OWNER01',ts:'170.000100'})
  assert.deepEqual(calls.map(c=>c.method),['chat.postMessage'])
  assert.equal(calls[0].body.channel,'D0OWNER01')
})

for (const [name,change] of [
  ['revoked',(db: DatabaseSync)=>db.exec("delete from slack_owners where team='T123'")],
  ['re-paired to someone else',(db: DatabaseSync)=>db.exec("update slack_owners set user='U0OTHER01' where team='T123'")],
] as const) test(`a self DM posts nothing when the owner pairing is ${name} mid-send`, async t => {
  const {bridge,calls,pack} = await bridgeFor(t,'U0OWNER01',undefined,change)
  const receipt = await bridge.directMessage!({pack,input:{self:true,text:'Your report'}},new AbortController().signal)
  assert.match(String((receipt as {failure?:string}).failure),/pairing changed/)
  assert.deepEqual(calls.map(c=>c.method),['conversations.open'])
})


test('a named DM can send under the original authenticated owner request', async t => {
  const {bridge,calls,pack,scope} = await bridgeFor(t,'U0OWNER01','D0PAIRED01')
  const receipt = await bridge.directMessage!({pack,scope,input:{to:'U0OTHER01',text:'Approved message'}},new AbortController().signal)
  assert.deepEqual(receipt,{user:'U0OTHER01',channel:'D0OWNER01',ts:'170.000100'})
  assert.deepEqual(calls.map(c=>c.method),['conversations.open','chat.postMessage'])
  assert.equal(calls[0].body.users,'U0OTHER01')
})

for (const [name,revoke] of [
  ['owner pairing',(db: DatabaseSync)=>db.exec("delete from slack_owners where team='T123'")],
  ['owner request',(db: DatabaseSync)=>db.exec("delete from slack_dm_turns")],
] as const) test(`a named DM stops when the ${name} is revoked during channel resolution`, async t => {
  const {bridge,calls,pack,scope} = await bridgeFor(t,'U0OWNER01','D0PAIRED01',revoke)
  const receipt = await bridge.directMessage!({pack,scope,input:{to:'U0OTHER01',text:'Approved message'}},new AbortController().signal)
  assert.match(String((receipt as {failure?:string}).failure),/Nothing was sent/)
  assert.deepEqual(calls.map(c=>c.method),['conversations.open'])
})

test('a named DM stops when the Pack connector is disabled during channel resolution', async t => {
  let enabled = true
  const {bridge,calls,pack} = await bridgeFor(t,undefined,undefined,()=>{enabled=false},()=>enabled)
  const receipt = await bridge.directMessage!({pack,input:{to:'U0OTHER01',text:'Approved message'}},new AbortController().signal)
  assert.match(String((receipt as {failure?:string}).failure),/Nothing was sent/)
  assert.deepEqual(calls.map(c=>c.method),['conversations.open'])
})
