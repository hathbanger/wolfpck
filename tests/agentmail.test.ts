import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentMailService } from '../server/agentmail.ts'
import { secretStore } from '../runtime/secrets.ts'

test('one AgentMail credential can serve different Packs without sharing mailboxes or repeating delivery', async () => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-agentmail-test-'))
  const vault = secretStore(join(dir,'sealed'),randomBytes(32))
  const pack = randomUUID()
  const other = randomUUID()
  const member = randomUUID()
  const signal = new AbortController().signal
  const inbox = 'vox@wolfpck.dev'
  const otherInbox = 'scout@wolfpck.dev'
  let attempts = 0
  let uncertain = false
  const provider: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin,'https://api.agentmail.to')
    assert.equal(init?.redirect,'error')
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer am_fixture_value')
    if (url.pathname === '/v0/inboxes') return Response.json({inboxes:[{inbox_id:inbox},{inbox_id:otherInbox}]})
    assert.match(url.pathname,/^\/v0\/inboxes\/(vox|scout)%40wolfpck\.dev\/messages/)
    if (init?.method === 'GET') return Response.json({messages:[]})
    attempts++
    if (uncertain) throw new Error('dropped response')
    return Response.json({message_id:'sent-1',thread_id:'thread-1'})
  }
  const database = join(dir,'agentmail.sqlite')
  let mail = agentMailService(database,() => vault,provider)
  const admin = (args: Record<string,unknown>) => mail.admin({pack,...args},signal)
  try {
    assert.equal((await admin({action:'status'})).connected,false)
    const result = await admin({action:'connect',key:'am_fixture_value'})
    assert.equal(result.connected,true)
    assert.equal(JSON.stringify(result).includes('am_fixture_value'),false)
    assert.equal((await admin({pack:other,action:'list'})).inboxes.length,2)
    assert.equal((await mail.use({pack,member,action:'read'},signal)).failure,'setup_required')
    await admin({action:'assign',member,inbox,canSend:false})
    await assert.rejects(admin({action:'assign',pack:other,member,inbox,canSend:true}),/already assigned/)
    await admin({action:'assign',pack:other,member,inbox:otherInbox,canSend:false})
    assert.equal((await mail.use({pack:other,member,action:'read',input:{}},signal)).inbox,otherInbox)
    const send = {pack,member,root:randomUUID(),action:'send',input:{to:[inbox],subject:'Self check',text:'Self check'}}
    assert.equal((await mail.use(send,signal)).failure,'denied')
    assert.equal(attempts,0)
    await admin({action:'assign',member,inbox,canSend:true})
    const first = await mail.use(send,signal)
    assert.deepEqual(first.data,{message_id:'sent-1',thread_id:'thread-1'})
    assert.deepEqual(await mail.use(send,signal),first)
    assert.equal(attempts,1)
    const dropped = {...send,root:randomUUID()}
    uncertain = true
    assert.equal((await mail.use(dropped,signal)).failure,'unknown')
    mail.close()
    mail = agentMailService(database,() => vault,provider)
    assert.equal((await mail.use(dropped,signal)).failure,'unknown')
    assert.equal(attempts,2)
    await admin({action:'assign',member,inbox:null})
    assert.equal((await mail.use(send,signal)).failure,'setup_required')
  } finally {
    mail.close()
    rmSync(dir,{recursive:true,force:true})
  }
})
