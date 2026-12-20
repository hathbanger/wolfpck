import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chiefChat, chiefMessage, chiefStaff, linkCommandCenter, setupCommandCenter } from '../runtime/command-center.ts'
import { chiefTaskAmendment } from '../runtime/chief-task-amendments.ts'
import { workForTask } from '../runtime/conversation-work.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'

const binding = {provider:'ollama',model:'fixture'} as const
function fixture(t: {after: (cleanup: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(),'chief-task-amendment-'))
  const workId = randomUUID()
  let work = new Pack(dir,workId,'Receiver')
  const packs = new Set([work])
  let center = setupCommandCenter(dir,packs)
  const centerId = center.id
  t.after(() => { for (const p of packs) p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const chief = chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const thread = work.agent('Lead','Keep original task','L',binding)
  const member = work.one('select owner from threads where id=?',thread).owner
  const lead = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Ask Lead to prepare a private report.',{ownerComposer:true}))
  const turn = center.tx(()=>center.claim())!, segment = randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',segment,chief.thread,lead,'{}')
  const sent = chiefStaff(center,agentPrincipal(center,turn,segment),{action:'dispatch',pack:work.id,member,
    request:'Prepare the original report.',criteria:'Keep the original completion check.'})
  assert.ok('assignment' in sent && typeof sent.assignment === 'string')
  assert.ok('task' in sent && typeof sent.task === 'string')
  const task = sent.task
  const first = work.tx(()=>work.claim())!
  assert.equal(first.id,task)
  const artifact = work.event(thread,task,member,'text',{text:'Original result'})
  work.tx(()=>work.finish(first,'completed'))
  const update = {assignment:sent.assignment,pack:work.id,task,thread,member,revision:1,mode:'continue',text:'Approved literal only.'}
  const envelope = {pack:center.id,thread:chief.thread,authenticatedOwner:true,directComposer:true}
  const send = (payload: object = update, key = randomUUID(), authority = envelope) =>
    chiefTaskAmendment(center,packs,{...authority,key,text:'/amend task '+JSON.stringify(payload)})
  return {
    dir, get center() { return center }, get work() { return work }, first, artifact, update, envelope, send,
    restart() { for (const p of packs) p.db.close(); packs.clear(); work=new Pack(dir,workId);center=new Pack(dir,centerId);packs.add(work);packs.add(center);linkCommandCenter(packs) },
    receipt() { return center.one(`select json_extract(body,'$.chiefTaskAmendmentReceipt') receipt from events
      where json_type(body,'$.chiefTaskAmendmentReceipt')='object'`).receipt },
  }
}

test('native Chief message command sends an exact correction to a separate original owner task', {timeout: 10000}, async t=>{
  const {startRuntime} = await import('../runtime/service.ts')
  const {Server} = await import('node:net')
  t.mock.method(Server.prototype,'listen',function(this: InstanceType<typeof Server>,socket: string) {
    assert.match(socket,/^\/tmp\/wolfpack-.*\.sock$/)
    return this
  })
  const {Engine} = await import('../runtime/engine.ts')
  const {trackConversationWork} = await import('../runtime/conversation-work.ts')
  const f = fixture(t)
  const thread = f.work.agent('Writer','Own the original artifact','W',binding)
  const member = f.work.one('select owner from threads where id=?',thread).owner
  const text = 'Keep the tracker original.'
  const task = f.work.tx(()=>{
    const id = f.work.message(thread,text)
    trackConversationWork(f.work,thread,id,text)
    return id
  })
  const first = f.work.tx(()=>f.work.claim())!
  assert.equal(first.id,task)
  const artifact = f.work.event(thread,task,member,'text',{text:'Tracker original'})
  f.work.tx(()=>f.work.finish(first,'completed'))
  f.work.run('update pack set paused=1')
  f.center.run('update pack set paused=1')
  let engine!: InstanceType<typeof Engine>
  let command!: (action:string,args:Record<string,unknown>)=>Promise<unknown>
  let shutdown: ()=>void|Promise<void> = ()=>{}
  try {
    await startRuntime(f.dir,{
      onCommand: handle=>{ command=handle }, onShutdown: handle=>{ shutdown=handle },
      onResume:()=>{}, ready:()=>{}, notice:()=>{},changed:()=>{},
      broker:async()=>{ throw Error('This host command does not need a model or broker.') },
    },undefined,(packs,broker)=>engine=new Engine(packs,broker))
    const key = randomUUID()
    const literal = 'Only this approved artifact correction.'
    const message = '/amend task '+JSON.stringify({...f.update,task,thread,member,mode:'artifact',artifact,text:literal})
    const input = {pack:f.center.id,thread:f.envelope.thread,key,text:message}
    await assert.rejects(command('chiefMessage',{...input,connectedOwner:false}),/directly as the owner/)
    await assert.rejects(command('chiefMessage',{...input,connectedOwner:true,replyTo:randomUUID()}),/directly as the owner/)
    assert.equal(await command('chiefMessage',{...input,connectedOwner:true}),key)
    assert.equal(await command('chiefMessage',{...input,connectedOwner:true}),key)
    const result = JSON.parse(f.receipt())
    assert.equal(result.task,task)
    assert.equal(result.thread,thread)
    assert.equal(result.member,member)
    const received = f.work.one("select task,thread,json_extract(body,'$.text') text from events where id=?",result.event)
    assert.deepEqual({...received},{task,thread,text:literal})
    assert.equal(f.work.one('select state from tasks where id=?',task).state,'completed')
    assert.equal(f.work.one('select count(*) n from tasks where root=?',first.root).n,1)
    assert.equal(f.work.one('select count(*) n from conversation_instructions where task=?',task).n,0)
    assert.equal(workForTask(f.work,f.update.task)?.revision,1)
  } finally {
    await shutdown()
    for (const p of engine?.packs ?? []) p.db.close()
  }
})

test('direct Chief amendment survives recipient commit and sender receipt interruption without duplicate work',t=>{
  const f = fixture(t), key = randomUUID()
  const source = f.center.event.bind(f.center)
  f.center.event = (...args) => {
    if (args[4] && typeof args[4]==='object' && 'chiefTaskAmendmentReceipt' in args[4]) throw Error('Fixture lost sender ACK')
    return source(...args)
  }
  assert.throws(()=>f.send(f.update,key),/lost sender ACK/)
  f.restart()
  assert.equal(f.send(f.update,key),key)
  const receipt = f.receipt()
  assert.equal(f.send(f.update,key),key)
  assert.equal(f.receipt(),receipt)
  const stored = JSON.parse(receipt)
  assert.equal(stored.task,f.update.task)
  assert.equal(stored.thread,f.update.thread)
  assert.equal(stored.member,f.update.member)
  assert.equal(stored.pack,f.update.pack)
  assert.equal(stored.revision,2)
  assert.equal(f.work.one("select json_extract(body,'$.text') text from events where id=?",stored.event).text,f.update.text)
  assert.throws(()=>f.send({...f.update,text:'Not approved.'},key),/bound/)
  const next = f.work.tx(()=>f.work.claim())!
  assert.equal(next.id,f.first.id)
  assert.equal(next.root,f.first.root)
  assert.equal(next.epoch,f.first.epoch+1)
  assert.match(next.input,/Prepare the original report\.[\s\S]+Approved literal only/)
  assert.equal(f.work.one('select criteria from tasks where id=?',next.id).criteria,f.first.criteria)
  assert.equal(f.work.one('select count(*) n from tasks where root=?',next.root).n,1)
  assert.equal(f.work.one('select count(*) n from conversation_instructions where task=?',next.id).n,1)
  assert.equal(f.work.tx(()=>f.work.claim()),undefined)
})

test('only the exact current owner route can amend; completed artifact corrections do not enqueue',t=>{
  const f = fixture(t)
  assert.throws(()=>f.send(f.update,randomUUID(),{...f.envelope,authenticatedOwner:false}),/directly as the owner/)
  assert.throws(()=>f.send(f.update,randomUUID(),{...f.envelope,directComposer:false}),/directly as the owner/)
  assert.throws(()=>f.send(f.update,randomUUID(),{...f.envelope,thread:randomUUID()}),/personal chat/)
  assert.throws(()=>f.send({...f.update,pack:randomUUID()}),/unavailable/)
  assert.throws(()=>f.send({...f.update,member:randomUUID()}),/destination/)
  assert.throws(()=>f.send({...f.update,thread:randomUUID()}),/unavailable/)
  assert.throws(()=>f.send({...f.update,revision:2}),/stale/)
  f.center.run("insert into kit_disabled(tool) values('chief.staff')")
  assert.throws(()=>f.send(),/revoked/)
  f.center.run("delete from kit_disabled where tool='chief.staff'")
  f.work.run("insert into conversation_deliveries values(?,?,'unverified',?,0)",f.update.task,'fixture','Unconfirmed earlier effect')
  assert.throws(()=>f.send(),/unconfirmed/)
  assert.equal(workForTask(f.work,f.update.task)?.revision,1)
  f.work.run('delete from conversation_deliveries where task=?',f.update.task)
  const change={...f.update,mode:'artifact',artifact:f.artifact}
  assert.throws(()=>f.send({...change,artifact:randomUUID()}),/no longer current/)
  f.send(change)
  const result = JSON.parse(f.receipt())
  assert.equal(f.work.one('select state from tasks where id=?',f.update.task).state,'completed')
  assert.equal(f.work.one('select count(*) n from conversation_instructions where task=?',f.update.task).n,0)
  assert.equal(f.work.one("select json_extract(body,'$.taskAmendment.artifact') artifact from events where id=?",result.event).artifact,f.artifact)
  assert.equal(f.work.tx(()=>f.work.claim()),undefined)
  f.work.run('update roots set cancelled=1 where id=?',f.first.root)
  assert.throws(()=>f.send({...change,revision:2}),/no longer authorized/)
})
