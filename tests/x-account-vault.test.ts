import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { exited, launch } from './fixtures/wolfpackd.ts'
import { desktopRelay } from '../server/relay.ts'

test('X credentials can be sealed by the desktop owner without granting an agent access', {timeout:15000}, async (t) => {
  const root=mkdtempSync(join(tmpdir(),'wolfpack-x-account-vault-'))
  const pack=new Pack(join(root,'packs'),randomUUID(),'Widgets fixture')
  const thread=pack.agent('Vox','Growth lead','V',{provider:'ollama',model:'fixture'})
  const packId=pack.id
  const member=pack.one('select id from active_agents where name=?','Vox').id
  pack.db.close()
  const server=launch(root)
  t.after(async()=>{
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root,{recursive:true,force:true})
  })
  const {port}=await server.listening
  const local=readFileSync(join(root,'server','control.token'),'utf8').trim()
  const call=(path:string,body:unknown,token=local)=>fetch('http://127.0.0.1:'+port+path,{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),
  })
  const pairing=await (await call('/v1/pairing-codes',{role:'admin'})).json()
  const remote=await (await call('/v1/pair',{code:pairing.code,name:'Remote admin'},'')).json()
  const unavailable='/v1/broker/'+randomUUID()+'/credential'
  assert.equal((await call(unavailable,{},remote.token)).status,403)
  assert.equal((await call(unavailable,{})).status,404)
  const scope='account.x.chat-pin'
  const form=await (await call('/v1/command',{action:'form',args:{pack:packId,thread,kind:'secret',scope}})).json()
  const id=form.result
  assert.match(id,/^[a-f0-9-]{36}$/)
  assert.equal((await call('/v1/secrets',{pack:packId,id,value:'9876'},remote.token)).status,403)
  assert.equal((await call('/v1/secrets',{pack:packId,id,value:'example'})).status,400)
  const saved=await call('/v1/secrets',{pack:packId,id,value:'9876'})
  assert.equal(saved.status,200)
  assert.deepEqual(await saved.json(),{result:{ref:id,status:'saved'}})
  const file=join(root,'sealed',packId,id)
  assert.ok(existsSync(file))
  const now=new Pack(join(root,'packs'),packId,'Widgets fixture')
  try {
    assert.equal(now.one('select enabled,scope from grants where member=? and ref=?',member,id).enabled,0)
    assert.equal(now.rows("select id from operations where kind='grant.use' and json_extract(args,'$.ref')=?",id).length,0)
    assert.equal(now.one('select tasks.state from tasks join cards on tasks.id=cards.task where cards.id=?',id).state,'completed')
  } finally { now.db.close() }
})

test('a browser credential is redeemable once during its specific desktop request', async () => {
  const connection=new AbortController()
  const calls:Record<string,unknown>[]=[]
  const relay=desktopRelay(()=>({send:event=>calls.push(event),closed:connection.signal}))
  const value='fixture-local-credential'
  const request=relay.call('desktopApp',{action:'sign_in'},undefined,()=>value)
  const id=String(calls.at(-1)?.id)
  assert.doesNotMatch(JSON.stringify(calls),new RegExp(value))
  assert.equal(relay.takeCredential(randomUUID()),undefined)
  assert.equal(relay.takeCredential(id),value)
  assert.equal(relay.takeCredential(id),undefined)
  relay.settle(id,{result:'ready'})
  assert.equal(await request,'ready')
  const lifetime=new AbortController()
  const waiting=relay.call('desktopApp',{action:'sign_in'},lifetime.signal,()=>value)
  const waitingId=String(calls.at(-1)?.id)
  lifetime.abort()
  assert.equal(relay.takeCredential(waitingId),undefined)
  await assert.rejects(waiting,/abort/i)
})
