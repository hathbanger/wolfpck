import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { Pack } from '../runtime/store.ts'
import { chiefMessage, chiefConnectorMessage } from '../runtime/command-center.ts'
import { devices } from '../server/devices.ts'
import { wolfpackd } from './fixtures/wolfpackd.ts'

const auth = (token: string) => ({ authorization: `Bearer ${token}` })

test('real daemon sends only exact neutral Chief routing to local owner Desktop', { timeout: 30000 }, async t => {
  const s = await wolfpackd(t)
  const target = await s.command<{pack:string;thread:string}>('commandCenterSetup')
  const center = new Pack(join(s.root,'packs'),target.pack)
  t.after(()=>center.db.close())
  center.run('update pack set paused=1')
  const { owner } = center.one('select owner from threads where id=?',target.thread)
  const registry = devices(join(s.root,'server/server.sqlite'))
  t.after(()=>registry.close())
  const paired = registry.add('Other admin','admin')
  const control = registry.localControlDevice(s.token)!
  const streams = new AbortController()
  t.after(()=>streams.abort())
  async function listen(path: string, token: string) {
    const response = await fetch(s.url+path,{headers:auth(token),signal:streams.signal})
    assert.equal(response.status,200)
    const events: any[] = []
    void (async () => {
      let pending = ''
      for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
        pending += chunk
        const frames = pending.split('\n\n')
        pending = frames.pop()!
        for (const frame of frames) {
          const data = frame.split('\n').find(line=>line.startsWith('data: '))
          if (data) events.push(JSON.parse(data.slice(6)))
        }
      }
    })().catch(error=>{ if (!streams.signal.aborted) throw error })
    return events
  }
  const [desktop,shared,other] = await Promise.all([
    listen('/v1/events?desktop=1',s.token), listen('/v1/events',s.token), listen('/v1/events?desktop=1',paired.token),
  ])
  const lookup = (token: string, more = {}) => fetch(s.url+'/v1/chief-notification-target',{headers:{...auth(token),...more}})
  assert.deepEqual((await (await lookup(s.token)).json()).result,target)
  assert.equal((await lookup(paired.token)).status,403)
  assert.equal((await lookup(s.token,{'x-forwarded-for':'192.0.2.1'})).status,403)
  const final = (task: string) => center.event(target.thread,task,owner,'text',{
    text:'Synthetic preview must never leave the chat',defaultView:'full',segment:randomUUID(),
  })
  const remote = chiefConnectorMessage(center,'telegram:11:22',randomUUID(),'Synthetic connector request')
  const event = center.tx(()=>{
    const task = chiefMessage(center,target.thread,randomUUID(),'Synthetic direct request')
    center.event(target.thread,task,owner,'text',{text:'Queued',acknowledgment:true})
    final(center.one('select task from events where id=?',remote).task)
    return final(task)
  })
  for (let i=0;i<80 && !desktop.some(x=>x.type==='chiefNotice');i++) await delay(50)
  assert.deepEqual(desktop.filter(x=>x.type==='chiefNotice'), [{type:'chiefNotice',target:{...target,event}}])
  for (const list of [shared,other]) assert.ok(!list.some(x=>x.type==='chiefNotice'||x.type==='notice'))
  registry.setRole(paired.id,'operator',true)
  assert.equal((await lookup(paired.token)).status,403)
  assert.equal((await fetch(s.url+'/v1/command',{method:'POST',headers:{...auth(paired.token),'content-type':'application/json'},
    body:JSON.stringify({action:'snapshot',args:{pack:target.pack}})})).status,403)
  // The production API cannot downgrade local control. Exercise the live gate
  // against a changed credential record while its original SSE remains open.
  const db = new DatabaseSync(join(s.root,'server/server.sqlite'))
  try { db.prepare("update devices set role='operator' where id=?").run(control.id) } finally { db.close() }
  assert.equal((await lookup(s.token)).status,403)
  center.tx(()=>final(chiefMessage(center,target.thread,randomUUID(),'Synthetic denied request')))
  await delay(3300)
  assert.equal(desktop.filter(x=>x.type==='chiefNotice').length,1)
  streams.abort()
})
