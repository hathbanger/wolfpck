import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chiefChat, chiefMessage, chiefStaff, setupCommandCenter } from '../runtime/command-center.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { Engine } from '../runtime/engine.ts'
import { startRuntime } from '../runtime/service.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

const binding = {provider:'ollama',model:'fixture'} as const

test('native Chief owner chat amends the exact original Pack task without an assignment or duplicate work', {timeout: 15000}, async t => {
  t.mock.method(Server.prototype,'listen',function(this: Server,socket: string) {
    assert.match(socket,/^\/tmp\/wolfpack-.*\.sock$/)
    return this
  })
  t.mock.method(Engine.prototype,'tick',()=>{})
  const dir = mkdtempSync(join(tmpdir(),'chief-direct-owner-'))
  const workId = randomUUID()
  const work = new Pack(dir,workId,'Receiver')
  const other = new Pack(dir,randomUUID(),'Other')
  const center = setupCommandCenter(dir,new Set([work,other]))
  const chief = chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const thread = work.agent('Writer','Own the original tracker','W',binding)
  const member = work.one('select owner from threads where id=?',thread).owner
  const objective = 'Keep the tracker original.'
  const task = work.tx(() => {
    const id = work.message(thread,objective)
    trackConversationWork(work,thread,id,objective)
    return id
  })
  const first = work.tx(()=>work.claim())!
  assert.equal(first.id,task)
  work.event(thread,task,member,'text',{text:'Tracker original'})
  work.tx(()=>work.finish(first,'completed'))
  const before = work.one('select * from roots where id=?',first.root)
  const makeOriginal = (p: Pack, name: string, request: string) => {
    const thread = p.agent(name,'Own this original work','W',binding)
    const member = p.one('select owner from threads where id=?',thread).owner
    const task = p.tx(()=>{
      const task = p.message(thread,request)
      trackConversationWork(p,thread,task,request)
      return task
    })
    const turn = p.tx(()=>p.claim())!
    assert.equal(turn.id,task)
    p.event(thread,task,member,'text',{text:'Original output'})
    p.tx(()=>p.finish(turn,'completed'))
    return {pack:p.id,task,root:turn.root,thread,member,revision:1,state:'completed'}
  }
  const desktop = makeOriginal(work,'Desktop lead','Prepare desktop verification')
  const ios = makeOriginal(work,'Kestrel','Finish iOS parity')
  const graphThread = work.agent('Bastion','Own the graph','B',binding)
  const graphMember = work.one('select owner from threads where id=?',graphThread).owner
  const graphLead = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Ask Bastion to update the graph index.',{ownerComposer:true}))
  const graphTurn = center.claim()!, graphSegment = randomUUID()
  center.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',graphSegment,chief.thread,graphLead,'{}')
  const sent = chiefStaff(center,agentPrincipal(center,graphTurn,graphSegment),{action:'dispatch',pack:work.id,member:graphMember,
    request:'Update graph index',criteria:'Verify the original graph evidence.'})
  assert.ok('assignment' in sent && typeof sent.assignment === 'string')
  assert.ok('task' in sent && typeof sent.task === 'string')
  const graphTask = work.claim()!
  assert.equal(graphTask.id,sent.task)
  work.tx(()=>work.finish(graphTask,'blocked'))
  center.tx(()=>center.finish(graphTurn,'completed'))
  const graph = {pack:work.id,task:sent.task,root:graphTask.root,thread:graphThread,member:graphMember,revision:1,state:'blocked'}
  const integration = makeOriginal(work,'Bolt','Finish integration')
  const foreign = makeOriginal(other,'Outside','Private unpublished report')
  const ambiguous = makeOriginal(other,'Kestrel','Finish iOS follow-up')
  const tracker = {pack:workId,task,root:first.root,thread,member,revision:1,state:'completed'}
  const literal = 'SAME approved pin plus existing structural-output and compact addenda'
  const text = `Please deliver ${literal} to original desktop, Kestrel iOS, Bastion graph, tracker and Bolt integration assignments. Your previous watch conditions now satisfied; recover/resume ONLY their existing tasks if needed, not duplicate.`
  const targets = [desktop,ios,graph,tracker,integration]
  for (const p of [center,work,other]) p.db.close()
  let command!: (action:string,args:Record<string,unknown>)=>Promise<unknown>
  let shutdown: ()=>void|Promise<void> = ()=>{}
  let active!: Set<Pack>
  const start = () => startRuntime(dir,{
    onCommand: handle=>{ command=handle }, onShutdown: handle=>{ shutdown=handle },
    onResume:()=>{}, ready:()=>{}, notice:()=>{},changed:()=>{},
    broker:async()=>{ throw Error('This fixture scripts Chief toolkit calls.') },
  },undefined,(packs,broker)=>{ active=packs; return new Engine(packs,broker) })
  const read = () => ({chiefPack:[...active].find(p=>p.id===center.id)!,receiver:[...active].find(p=>p.id===workId)!})
  const find = {action:'find_task',pack:workId,task}
  const apply = {action:'amend_task',pack:workId,task,root:first.root,thread,member,revision:1}
  const claim = (p: Pack, expected: unknown) => {
    const turn = p.tx(()=>p.claim())!, segment = randomUUID()
    assert.equal(String(turn.id),expected)
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',segment,chief.thread,turn.id,'{}')
    const principal = agentPrincipal(p,turn,segment)
    return {turn,call:(args: Record<string,unknown>)=>invoke(p,principal,'chief.staff',args)}
  }
  try {
    await start()
    const {chiefPack,receiver} = read()
    const input = {pack:center.id,thread:chief.thread,text}
    const existingQuote = chiefPack.event(chief.thread,null,'owner','text',{text:'Earlier owner message.'})
    for (const variant of [{connectedOwner:false},{connectedOwner:true,pack:other.id},{connectedOwner:true,replyTo:existingQuote}]) {
      const id = await command('chiefMessage',{...input,key:randomUUID(),...variant})
      const {turn,call} = claim(chiefPack,id)
      const denied = await call(find)
      assert.equal(denied.outcome,'denied',denied.summary)
      chiefPack.tx(()=>chiefPack.finish(turn,'completed'))
    }
    const ambiguousId = await command('chiefMessage',{...input,key:randomUUID(),connectedOwner:true})
    const blocked = claim(chiefPack,ambiguousId)
    assert.equal((await blocked.call({action:'find_task'})).outcome,'denied')
    assert.equal((await blocked.call(apply)).outcome,'denied')
    chiefPack.tx(()=>chiefPack.finish(blocked.turn,'completed'))
    const outsider = [...active].find(p=>p.id===other.id)!
    outsider.run('insert into hidden_messages(event) select origin from conversation_work where task=?',ambiguous.task)
    const prefixId = await command('chiefMessage',{...input,key:randomUUID(),connectedOwner:true,
      text:`Please deliver ${literal} to original task ${String(desktop.task).slice(0,8)} assignments.`})
    const prefix = claim(chiefPack,prefixId)
    assert.deepEqual((await prefix.call({action:'find_task'})).data,{tasks:[desktop]})
    chiefPack.tx(()=>chiefPack.finish(prefix.turn,'completed'))
    const key = randomUUID()
    const id = await command('chiefMessage',{...input,key,connectedOwner:true})
    assert.equal(typeof id,'string')
    if(typeof id!=='string') throw Error('Chief did not return a task ID')
    assert.equal(await command('chiefMessage',{...input,key,connectedOwner:true}),id)
    const {call} = claim(chiefPack,id)
    assert.equal(chiefPack.one('select count(*) n from chief_assignments').n,1)
    assert.equal((await call({...find,pack:other.id})).outcome,'denied')
    assert.equal((await call({action:'find_task',pack:foreign.pack,task:foreign.task})).outcome,'denied')
    assert.equal((await call(apply)).outcome,'denied')
    assert.deepEqual((await call({action:'find_task'})).data,{tasks:targets})
    assert.equal((await call({...find,task:randomUUID()})).outcome,'denied')
    assert.deepEqual((await call(find)).data,{pack:workId,task,root:first.root,thread,member,revision:1,state:'completed'})
    assert.equal((await call({...apply,thread:randomUUID()})).outcome,'denied')
    assert.equal((await call({...apply,member:randomUUID()})).outcome,'denied')
    assert.equal((await call({...apply,revision:2})).outcome,'failed')
    assert.equal((await call({...apply,request:'A model cannot add this.'})).outcome,'failed')
    chiefPack.run("insert into kit_disabled(tool) values('chief.staff')")
    assert.equal((await call(apply)).outcome,'denied')
    chiefPack.run("delete from kit_disabled where tool='chief.staff'")
    const outcome = await call(apply)
    assert.equal(outcome.outcome,'ok',outcome.summary)
    const receipt = outcome.data as {event:string;revision:number;task:string;root:string}
    assert.equal(receipt.task,task)
    assert.equal(receipt.root,first.root)
    assert.equal(receipt.revision,2)
    const received = receiver.one("select task,thread,json_extract(body,'$.text') text from events where id=?",receipt.event)
    assert.deepEqual({...received},{task,thread,text:literal})
    assert.deepEqual({...receiver.one('select * from roots where id=?',first.root)},{...before})
    assert.equal(receiver.one('select criteria from tasks where id=?',task).criteria,first.criteria)
    assert.deepEqual((await call(apply)).data,outcome.data)
    for (const {state: _state,...destination} of [desktop,ios,graph,integration]) {
      const sent = await call({action:'amend_task',...destination})
      assert.equal(sent.outcome,'ok',sent.summary)
      const {event} = sent.data as {event:string}
      assert.deepEqual({...receiver.one("select task,thread,json_extract(body,'$.text') text from events where id=?",event)},
        {task:destination.task,thread:destination.thread,text:literal})
    }
    await shutdown()
    for (const p of active) p.db.close()
    active = new Set()
    shutdown = ()=>{}
    await start()
    const live = read()
    assert.equal(await command('chiefMessage',{...input,key,connectedOwner:true}),id)
    assert.equal(live.chiefPack.one('select count(*) n from tasks where id=?',id).n,1)
    assert.equal(live.receiver.one('select count(*) n from tasks where root=?',first.root).n,1)
    assert.equal(live.receiver.one('select count(*) n from conversation_instructions where task=?',task).n,1)
    assert.equal(live.receiver.one("select count(*) n from events where task=? and json_type(body,'$.taskAmendment')='object'",task).n,1)
    assert.equal(live.receiver.one('select task from events where id=?',receipt.event).task,task)
    const resumedTasks = targets.map(()=>live.receiver.tx(()=>live.receiver.claim())!)
    assert.deepEqual(new Set(resumedTasks.map(r=>r.id)),new Set(targets.map(r=>r.task)))
    for (const target of targets) {
      const resumed = resumedTasks.find(r=>r.id===target.task)!
      assert.equal(resumed.root,target.root)
      assert.ok(resumed.input.includes(literal))
      assert.equal(live.receiver.one("select count(*) n from events where task=? and json_type(body,'$.taskAmendment')='object'",target.task).n,1)
    }
    assert.equal(resumedTasks.find(r=>r.id===task)!.epoch,first.epoch+1)
    assert.equal(live.receiver.tx(()=>live.receiver.claim()),undefined)
  } finally {
    await shutdown()
    for (const p of active ?? []) p.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})
