import assert from 'node:assert/strict'
import { createHash, randomUUID as uuid } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, bindDiagnostics, invoke } from '../runtime/toolkit/host.ts'
import { slackBridge } from '../server/slack.ts'

test('pausing the Slack alert watch stops the eyes reaction and the summary reply until it resumes', {timeout:20_000}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-alert-watch-'))
  const pack = uuid()
  const sentry = {id:'C234',app:'A567',bot:'B567',organization:'example',environment:'staging' as const}
  const channel = {id:'C123',app:'A123',bot:'U567',repository:'example/repo',councils:[],access:'operator' as const,sentry}
  const config = {team:'T123',pack,thread:uuid(),channel,
    pairingHash:createHash('sha256').update('x').digest('hex'),pairingExpires:Date.now()+60_000}
  for (const [file,body] of [['slack.json',JSON.stringify(config)],['slack-bot-token','xoxb-fixture'],['slack-app-token','xapp-fixture']])
    writeFileSync(join(dir,file),body,{mode:0o600})
  const socket = new EventTarget()
  const reactions:string[] = [], replies:string[] = []
  let connected = false
  t.mock.method(globalThis,'WebSocket',function () {
    connected = true
    return Object.assign(socket,{send() {},close() { socket.dispatchEvent(new Event('close')) }})
  })
  t.mock.method(globalThis,'fetch',async (url:string, init?:RequestInit)=>{
    if (url.endsWith('auth.test')) return Response.json({ok:true,team_id:config.team,user_id:channel.bot},
      {headers:{'x-oauth-scopes':'groups:history,reactions:write'}})
    if (url.endsWith('apps.connections.open')) return Response.json({ok:true,url:'wss://fixture.slack.com'})
    const body = JSON.parse(String(init?.body ?? '{}'))
    if (url.endsWith('reactions.add')) { reactions.push(body.timestamp); return Response.json({ok:true}) }
    if (url.endsWith('chat.postMessage')) { replies.push(body.thread_ts); return Response.json({ok:true,ts:'999.'+replies.length}) }
    return Response.json({ok:true,messages:[]})
  })
  const bridge = slackBridge(dir,async ()=>({}),()=>true)
  t.after(()=>{bridge.close();rmSync(dir,{recursive:true,force:true})})
  for (let count=0;!connected && count<60;count++) await delay(50)
  assert.ok(connected)
  const alert = (ts:string) => socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({
    type:'events_api',payload:{team_id:config.team,api_app_id:channel.app,event:{type:'message',channel:sentry.id,app_id:sentry.app,bot_id:sentry.bot,ts,blocks:[
      {type:'section',text:{type:'mrkdwn',text:'<https://example.sentry.io/issues/123/?environment=staging&alert_type=issue|*Test alert*>'}},
      {type:'context',elements:[{type:'mrkdwn',text:'Project: <https://example.sentry.io/projects/web|web> · Short ID: WEB-1'}]},
    ]}},
  })}))
  const settle = async (until:()=>boolean) => {
    for (let count=0;!until() && count<300;count++) { bridge.changed(pack); await delay(50) }
  }

  alert('100.001')
  await settle(()=>reactions.includes('100.001') && replies.includes('100.001'))
  assert.deepEqual([reactions,replies],[['100.001'],['100.001']])

  assert.deepEqual(bridge.alertWatch!({pack,action:'status'}),{channel:'#alerts-staging',id:'C234',paused:false})
  assert.match(bridge.alertWatch!({pack:uuid(),action:'pause'}).failure ?? '',/no Slack alert watch/)
  const watch = (action:'status'|'pause'|'resume') => {
    const result = bridge.alertWatch!({pack,action})
    if ('failure' in result) throw Error(result.failure)
    return result
  }
  const paused = watch('pause')
  assert.equal(paused.paused,true)
  assert.ok(existsSync(join(dir,'slack-alerts-paused.json')))
  assert.equal(watch('pause').since,paused.since)

  alert('200.001')
  await delay(600)
  assert.deepEqual([reactions,replies],[['100.001'],['100.001']])

  assert.equal(watch('resume').paused,false)
  alert('300.001')
  await settle(()=>reactions.includes('300.001') && replies.includes('300.001'))
  assert.deepEqual([reactions,replies],[['100.001','300.001'],['100.001','300.001']])
})

test('the owner can ask their chat agent to pause the Slack alert watch, and other chats cannot', async t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-alert-watch-tool-'))
  const pack = new Pack(join(root,'packs'),uuid(),'Team')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true});bindDiagnostics(async()=>{throw Error('unbound')})})
  const thread = pack.agent('HathBot','Lead','H',{provider:'ollama',model:'fixture'})
  const calls: {op:string,args:Record<string,unknown>}[] = []
  bindDiagnostics(async (op,args)=>{
    calls.push({op,args})
    if (op!=='slackAlertWatch') throw Error('unexpected '+op)
    return {channel:'#alerts-staging',id:'C234',paused:args.action==='pause',...(args.action==='pause' ? {since:'2026-12-20T18:00:00.000Z'} : {})}
  })
  async function run(text: string, action: string, owner = true) {
    const id = acceptConversationMessage(pack,thread,uuid(),text,{},true).id
    if (owner) pack.run("update events set body=json_set(body,'$.peopleOwner',1) where task=? and author='owner'",id)
    const row = pack.one('select * from tasks where id=?',id)
    pack.run("update tasks set state='running' where id=?",id)
    const segment = uuid()
    pack.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",segment,thread,id)
    try { return await invoke(pack,agentPrincipal(pack,row,segment),'slack.alert_watch',{action}) }
    finally { pack.run("update tasks set state='completed' where id=?",id) }
  }
  const ask = 'hey will you please stop the alerts-staging watch with the reaction emoji’s for now.'
  assert.equal((await run(ask,'pause',false)).outcome,'denied')
  assert.equal(calls.length,0)
  const paused = await run(ask,'pause')
  assert.equal(paused.outcome,'ok',paused.summary)
  assert.equal(paused.summary,'#alerts-staging alert watch is paused: no reactions or replies on new alerts')
  assert.deepEqual(calls.at(-1),{op:'slackAlertWatch',args:{pack:pack.id,action:'pause'}})
  const resumed = await run('turn the alerts-staging reactions back on','resume')
  assert.equal(resumed.summary,'#alerts-staging alert watch is running')
})
