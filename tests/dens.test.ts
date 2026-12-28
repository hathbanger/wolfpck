import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { packAlphaContacts, setPackAlpha } from '../runtime/command-center-home.ts'
import { acceptDen, addressDen, createDen, denAnswer, denPreview, packDens } from '../runtime/dens.ts'
import { createDenRoutines } from '../runtime/owner-routines.ts'
import { chatRoutineList, dispatchChatRoutine, stopChatRoutine } from '../runtime/chat-routines.ts'
import { mayRun } from '../server/roles.ts'
import { wolfpackd } from './fixtures/wolfpackd.ts'
import { readSidebarDen, sidebarWolfGroups, withPackDens } from '../ui/sidebar-den.ts'

const binding = {provider:'ollama' as const,model:'fixture'}
const plan = {name:'Daily UX',mission:'Exercise each customer journey in local fixtures.',
  wolves:[{name:'Lens',role:'Check phone and desktop workflows'},{name:'Relay',role:'Check contributor flows'}]}
function fixture(t:TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'wp-dens-'))
  const id = uuid()
  let p = new Pack(dir,id,'Studio')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = p.agent('Rowan','Pack Alpha','R',binding)
  const alpha = packAlphaContacts(p).alpha!.member
  function ask(text:string, owner=true) {
    const turn = acceptConversationMessage(p,thread,uuid(),text,{peopleOwner:owner,connectedOwner:owner,fresh:true})
    const row = p.one('select * from tasks where id=?',turn.id)
    p.run("update tasks set state='running' where id=?",row.id)
    const run = uuid()
    p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,thread,row.id)
    return {task:row.id,c:agentPrincipal(p,row,run,p.rows('select id,name from roster_agents where id<>?',alpha).map(m=>({id:m.id,name:m.name})))}
  }
  return {p,thread,alpha,ask,reopen(){p.db.close();p=new Pack(dir,id);return p}}
}

test('an Alpha proposes once, the authenticated owner creates once, and the same Pack can address the crew after restart',async t=>{
  const f=fixture(t)
  let {p}=f
  const {thread,alpha}=f
  const question = acceptConversationMessage(p,thread,uuid(),'Hey Rowan can you spin up another den of wolves in this Pack? Do you have that capability?',{peopleOwner:true,connectedOwner:true})
  assert.equal(question.worker,true)
  assert.equal(packDens(p).length,0)
  p.run("update tasks set state='completed' where id=?",question.id)
  const {task,c}=f.ask('Please propose a daily UX den with two specialists.')
  p.run("insert into kit_denials values(?,'workspace.push')",alpha)
  const proposal = await invoke(p,c,'team.den',plan)
  assert.equal(proposal.outcome,'ok',proposal.summary)
  const {code}=proposal.data as {code:string}
  assert.deepEqual((await invoke(p,c,'team.den',plan)).data,proposal.data)
  assert.equal(p.rows('select * from roster_agents').length,1)
  assert.equal(packDens(p).length,0)
  const text=denPreview(p,task)!.replyOptions[0]
  assert.equal(text,'Create Den '+code)
  p.run("update tasks set state='completed' where id=?",task)
  p=f.reopen()
  const key=uuid()
  const accept=()=>p.tx(()=>acceptDen(p,thread,key,text,code))
  p.run("insert into kit_denials values(?,'team.den')",alpha)
  assert.throws(accept,/available proposal/)
  p.run("delete from kit_denials where resource='team.den'")
  assert.equal(accept(),key)
  p=f.reopen()
  assert.equal(accept(),key)
  p.tx(()=>acceptDen(p,thread,uuid(),text,code))
  assert.equal(packAlphaContacts(p).alpha?.member,alpha)
  const den=addressDen(p,'daily UX')
  assert.deepEqual(addressDen(p,den.id),den)
  assert.equal(p.rows('select * from groups').length,1)
  assert.equal(p.rows('select * from roster_agents').length,3)
  assert.deepEqual(den.wolves.map(w=>w.name),['Lens','Relay'])
  assert.deepEqual(JSON.parse(p.one('select members from groups where id=?',den.thread).members),den.wolves.map(w=>w.id))
  assert.equal(p.rows("select * from kit_denials where resource='workspace.push'").length,3)
  assert.equal(chatRoutineList(p).length,0)
  const turn=f.ask('Review onboarding friction and return concrete findings.')
  const result=await invoke(p,turn.c,'team.consult',{den:den.name,focus:'review',useOwnerRequest:true})
  assert.equal(result.outcome,'ok',result.summary)
  assert.deepEqual(p.rows('select t.owner from consultations c join tasks t on c.child=t.id order by c.rowid').map(r=>r.owner),den.wolves.map(w=>w.id))
})

test('ineligible requests cannot recruit and duplicate or foreign memberships roll back',async t=>{
  const {p,ask,alpha}=fixture(t)
  const {c}=ask('Can I create a Den?',false)
  assert.equal((await invoke(p,c,'team.den',plan)).outcome,'denied')
  const owner=ask('Propose a new Den.').c
  assert.equal((await invoke(p,{...owner,scheduled:true},'team.den',plan)).outcome,'denied')
  assert.equal((await invoke(p,{...owner,readOnlyTask:true},'team.den',plan)).outcome,'denied')
  const other=p.agent('River','Designer','R',binding)
  const member=p.one('select owner from threads where id=?',other).owner
  setPackAlpha(p,member)
  assert.equal((await invoke(p,owner,'team.den',plan)).outcome,'denied')
  assert.throws(()=>p.tx(()=>createDen(p,alpha,uuid(),plan)),/Alpha changed/)
  setPackAlpha(p,alpha)
  for(const wolves of [[plan.wolves[0],{name:'River',member:uuid()}],[plan.wolves[0],plan.wolves[0]],[]])
    assert.throws(()=>p.tx(()=>createDen(p,alpha,uuid(),{...plan,wolves})))
  assert.equal(p.rows('select * from roster_agents').length,2)
  const single={...plan,wolves:[{name:'River',member}]}
  const id=uuid()
  const den=p.tx(()=>createDen(p,alpha,id,single))
  assert.equal(den.thread,other)
  assert.equal(p.rows('select * from groups').length,0)
  assert.throws(()=>p.tx(()=>createDen(p,alpha,id,plan)),/different Den/)
  assert.throws(()=>p.tx(()=>createDen(p,alpha,uuid(),{...single,name:'Extra'})),/already belongs/)
  p.tx(()=>p.removeMember(member))
  assert.equal(packDens(p)[0].active,false)
  assert.throws(()=>addressDen(p,den.id),/unavailable/)
})

test('one Den schedule is atomic, retryable and reaches every personal chat',t=>{
  const {p,alpha}=fixture(t)
  const den=p.tx(()=>createDen(p,alpha,uuid(),plan))
  const now=Date.now(),firstAt=now+120000
  const schedule=()=>createDenRoutines(p,den,{instruction:'Exercise your workflow.',everyMinutes:1440,firstAt},now)
  p.run("insert into kit_denials values(?,'routine.chat')",den.wolves[1].id)
  assert.throws(schedule,/turned off/)
  assert.deepEqual(chatRoutineList(p),[])
  p.run("delete from kit_denials where resource='routine.chat'")
  const ids=schedule().map(r=>r.id)
  assert.deepEqual(schedule().map(r=>r.id),ids)
  assert.deepEqual(chatRoutineList(p).map(r=>r.den),[den.id,den.id])
  for(let i=0;i<2;i++) assert.ok(dispatchChatRoutine(p,firstAt+i*2000))
  assert.deepEqual(p.rows('select t.owner from chat_routine_ticks x join tasks t on x.task=t.id').map(r=>r.owner).sort(),den.wolves.map(w=>w.id).sort())
  assert.equal(dispatchChatRoutine(p,firstAt+5000),undefined)
  stopChatRoutine(p,ids[0])
  assert.deepEqual(schedule().map(r=>r.id),ids)
  assert.equal(chatRoutineList(p,undefined,ids[0])[0].status,'stopped')
  assert.throws(()=>createDenRoutines(p,den,{instruction:'Exercise your workflow.',everyMinutes:1440,firstAt,occurrences:2},now),/occurrence count/)
  assert.equal(chatRoutineList(p).length,2)
})

test('wolfpackd exposes shared Dens on roster snapshots and addresses the right group by name',async t=>{
  const {command}=await wolfpackd(t)
  const pack=await command('createPack',{name:'Test'})
  const thread=await command('agent',{pack,name:'Rowan',role:'Lead',avatar:'R',binding})
  const alpha=(await command('snapshot',{pack})).threads.find((r:{id:string})=>r.id===thread).owner
  for(const action of ['denCreate','denRoutineCreate']) {
    assert.equal(mayRun('operator',action),false)
    assert.equal(mayRun('admin',action),true)
  }
  assert.equal(mayRun('viewer','packDens'),true)
  const args={pack,alpha,request:uuid(),plan}
  const den=await command('denCreate',args)
  assert.deepEqual(await command('denCreate',args),den)
  assert.deepEqual(await command('packDens',{pack}),[den])
  const text='Review this customer journey.'
  const input={pack,den:plan.name,key:uuid(),text}
  await assert.rejects(command('message',{...input,thread}))
  const sent=await command('message',input)
  assert.equal(await command('message',{...input,den:den.id}),sent)
  const other=await command('denCreate',{pack,alpha,request:uuid(),plan:{...plan,name:'Research',wolves:[{name:'River',role:'Investigate'}]}})
  await assert.rejects(command('message',{...input,den:other.id}),/different message or Den/)
  await assert.rejects(command('message',{...input,text:'Do different work.'}),/different message or Den/)
  const snapshot=await command('snapshot',{pack})
  assert.equal(snapshot.events.filter((e:any)=>e.thread===den.thread && e.author==='owner').length,1)
  const layout=withPackDens(readSidebarDen(pack),snapshot.agents)
  const groups=sidebarWolfGroups<{id:string}>(snapshot.agents,layout,w=>w.id)
  assert.deepEqual(groups.get('pack-'+den.id)?.map(w=>w.id),den.wolves.map((w:any)=>w.id))
  assert.ok(groups.get('den')?.some(w=>w.id===alpha))
})

async function propose(p:Pack, f:Pick<ReturnType<typeof fixture>,'thread'|'alpha'|'ask'>, name=plan.name) {
  const {task,c}=f.ask('Please propose a den called '+name+'.')
  const result=await invoke(p,c,'team.den',{...plan,name})
  assert.equal(result.outcome,'ok',result.summary)
  const preview=denPreview(p,task)!
  p.run("update tasks set state='completed' where id=?",task)
  const event=p.event(f.thread,task,f.alpha,'text',preview)
  return {code:(result.data as {code:string}).code,event,task}
}

test('a plain yes answers the proposal just shown, and an unclear reply does not',async t=>{
  const f=fixture(t), {p,thread,alpha}=f
  assert.equal(denAnswer(p,thread,'yes'),undefined)
  const {code,event}=await propose(p,f)
  for(const text of ['yes','ok!','Yes please','yep, do it.','make the den','no. make the den','create Daily UX','ok make the Daily UX den please'])
    assert.equal(denAnswer(p,thread,text),code,text)
  for(const text of ['no','yes?','yes but drop Relay','ok later','ok what does Lens do','make the page','make a den','add Warden to the den','don’t make the den','yes, make it five wolves'])
    assert.equal(denAnswer(p,thread,text),undefined,text)
  setPackAlpha(p,alpha)
  assert.equal(denAnswer(p,p.agent('River','Designer','R',binding),'yes'),undefined)

  p.event(thread,null,alpha,'text',{text:'The extension is built. The den is waiting for your OK.'})
  assert.equal(denAnswer(p,thread,'ok!'),code)
  p.event(thread,null,alpha,'text',{text:'Should I merge the other change too?'})
  assert.equal(denAnswer(p,thread,'ok!'),undefined)
  assert.equal(denAnswer(p,thread,'ok!',event),code)
  assert.equal(denAnswer(p,thread,'yes',uuid()),undefined)
  assert.equal(denAnswer(p,thread,'make the den'),code)
  p.run('update events set at=at-660000,body=body where id=?',event)
  p.run('update den_proposals set created=created-660000')
  assert.equal(denAnswer(p,thread,'make the den'),undefined)
  assert.equal(denAnswer(p,thread,'yes',event),code)

  p.run("insert into kit_denials values(?,'team.den')",alpha)
  assert.equal(denAnswer(p,thread,'yes',event),undefined)
  p.run("delete from kit_denials where resource='team.den'")
  p.run('update den_proposals set created=created-7*86400000')
  assert.equal(denAnswer(p,thread,'yes',event),undefined)
})

test('a yes takes the newest proposal and never one already created',async t=>{
  const f=fixture(t), {p,thread}=f
  await propose(p,f,'First')
  const {code}=await propose(p,f,'Second')
  assert.equal(denAnswer(p,thread,'yes'),code)
  assert.equal(denAnswer(p,thread,'create First'),undefined)
  p.tx(()=>acceptDen(p,thread,uuid(),'yes',code))
  assert.deepEqual(packDens(p).map(d=>d.name),['Second'])
  for(const text of ['yes','make the den','create First']) assert.equal(denAnswer(p,thread,text),undefined)
})

test('a typed yes creates the proposed Den through the server, and an agent relaying one does not',async t=>{
  const {command,root}=await wolfpackd(t)
  const pack=await command('createPack',{name:'Test'})
  const thread=await command('agent',{pack,name:'Rowan',role:'Lead',avatar:'R',binding})
  const p=new Pack(join(root,'packs'),pack)
  t.after(()=>p.db.close())
  const alpha=packAlphaContacts(p).alpha!.member
  const task=p.tx(()=>p.message(thread,'Propose a den.'))
  p.run("update tasks set state='completed' where id=?",task)
  const code='1a2b3c4d'
  p.run('insert into den_proposals(code,task,alpha,thread,plan,created) values(?,?,?,?,?,?)',code,task,alpha,thread,JSON.stringify(plan),Date.now())
  p.event(thread,task,alpha,'text',denPreview(p,task)!)
  await command('message',{pack,thread,key:uuid(),text:'make the den',operator:'Claude Code'})
  assert.deepEqual(await command('packDens',{pack}),[])
  const key=uuid()
  const sent=await command('message',{pack,thread,key,text:'make the den'})
  assert.equal(await command('message',{pack,thread,key,text:'make the den'}),sent)
  const dens=await command('packDens',{pack})
  assert.deepEqual(dens.map((d:any)=>[d.name,d.wolves.map((w:any)=>w.name)]),[[plan.name,['Lens','Relay']]])
})
