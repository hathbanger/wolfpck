import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { globalCommands } from '../runtime/commands/global.ts'
import { CommandCenterWork } from '../runtime/command-center-work.ts'
import { mobileWork } from '../runtime/mobile-work.ts'
import { commandCenterHome, mobileActivityOutcomes, mobileNavigation, setPackAlpha } from '../runtime/command-center-home.ts'
import { slackConversation } from '../runtime/slack-dm.ts'
import { defaultPackColor, validPackColor } from '../runtime/pack-colors.ts'
import { mayRun } from '../server/roles.ts'
import { serverEnv, wolfpackd } from './fixtures/wolfpackd.ts'

const binding = {provider: 'ollama' as const, model: 'fixture'}

test('mobile directory keeps an explicitly selected Alpha across restart and never substitutes another wolf', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-mobile-nav-'))
  const id = randomUUID()
  let pack = new Pack(dir, id, 'Delivery')
  t.after(() => { pack.db.close(); rmSync(dir, {recursive:true,force:true}) })
  const alphaThread = pack.agent('Harbor', 'Coordinates delivery', 'H', binding)
  const member = pack.one('select owner from threads where id=?', alphaThread).owner
  assert.equal(mobileNavigation([pack]).packs[0].alpha?.thread, alphaThread)

  const otherThread = pack.agent('Scout', 'Supports delivery', 'S', binding)
  const other = pack.one('select owner from threads where id=?', otherThread).owner
  assert.equal(mobileNavigation([pack]).packs[0].alpha, null)
  const privateThread = slackConversation(pack, 'fixture-team', alphaThread)
  pack.event(privateThread, null, 'owner', 'text', {text:'Private connector preview'})
  pack.event(alphaThread, null, 'owner', 'text', {text:'Visible Alpha conversation'})
  pack.event(otherThread, null, 'owner', 'text', {text:'Visible specialist conversation'})
  const selected = setPackAlpha(pack, member)
  assert.equal(selected.thread, alphaThread)
  assert.throws(() => setPackAlpha(pack, randomUUID()))
  assert.equal(mobileNavigation([pack]).recentChats[0].thread, otherThread)
  assert.deepEqual(mobileNavigation([pack]).packs[0].contacts.map(row=>row.thread).sort(), [alphaThread,otherThread].sort())
  pack.db.close()

  pack = new Pack(dir,id)
  assert.equal(mobileNavigation([pack]).packs[0].alpha?.member, member)
  pack.tx(()=>pack.removeMember(member))
  assert.equal(mobileNavigation([pack]).packs[0].alpha, null)
  assert.throws(()=>setPackAlpha(pack,member))
  assert.equal(setPackAlpha(pack,other).thread,otherThread)
})

test('Alpha messages cannot consume recent specialist slots and older active groups remain discoverable', t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-mobile-recent-'))
  const packs:Pack[]=[]
  t.after(()=>{for(const pack of packs) pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const first=new Pack(dir,randomUUID(),'First');packs.push(first)
  const lead=first.agent('Lead','Coordinates','L',binding)
  const specialist=first.agent('Specialist','Supports','S',binding)
  const member=first.one('select owner,binding from threads where id=?',lead)
  const teammate=first.one('select owner from threads where id=?',specialist).owner
  setPackAlpha(first,member.owner)
  const group=randomUUID()
  first.run('insert into threads(id,owner,binding) values(?,?,?)',group,member.owner,member.binding)
  first.run('insert into groups values(?,?)',group,JSON.stringify([member.owner,teammate]))
  first.run('insert into group_titles(thread,title) values(?,?)',group,'Long-running review')
  const add=(p:Pack,thread:string,at:number,text:string)=>{
    const event=p.event(thread,null,p.one('select owner from threads where id=?',thread).owner,'text',{text})
    p.run('update events set at=? where id=?',at,event)
  }
  add(first,group,1,'Older group')
  add(first,specialist,2,'Specialist reply')
  add(first,lead,100,'Alpha reply')
  for(let i=0;i<8;i++){
    const pack=new Pack(dir,randomUUID(),'Pack '+i);packs.push(pack)
    const thread=pack.agent('Alpha '+i,'Lead','A',binding)
    add(pack,thread,200+i,'Newer Alpha reply')
  }
  // An old group must remain in the full directory even after all recent slots are occupied.
  for(let i=0;i<9;i++){
    const thread=first.agent('Worker '+i,'Worker','W',binding)
    add(first,thread,10+i,'Newer specialist reply')
  }
  const navigation=mobileNavigation(packs)
  assert.equal(navigation.recentChats.length,8)
  assert.ok(navigation.recentChats.every(row=>!row.title.startsWith('Alpha ') && row.thread!==lead))
  const inbox=mobileNavigation(packs,undefined,true).recentChats
  assert.deepEqual(inbox.slice(0,8).map(row=>row.at),[207,206,205,204,203,202,201,200])
  assert.equal(inbox[8].thread,lead)
  assert.ok(inbox.some(row=>row.thread===specialist))
  assert.equal(inbox.at(-1)?.thread,group)
  const card=navigation.packs.find(row=>row.id===first.id)!
  assert.deepEqual(card.groups,[{thread:group,name:'Long-running review'}])
  assert.ok(!navigation.recentChats.some(row=>row.thread===group))
  assert.ok(!card.contacts.some(row=>row.thread===group))
  first.run('insert into group_archive(thread,at) values(?,?)',group,Date.now())
  assert.deepEqual(mobileNavigation(packs).packs.find(row=>row.id===first.id)?.groups,[])
  assert.ok(!mobileNavigation(packs,undefined,true).recentChats.some(row=>row.thread===group))
})

test('the iPhone inbox lists chats by their newest incoming message', t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-mobile-incoming-'))
  const p=new Pack(dir,randomUUID(),'Inbox')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const [quiet,older,newer]=['Quiet','Older','Newer'].map(name=>p.agent(name,'Helps',name[0],binding))
  const add=(thread:string,at:number,text:string,mine=false)=>{
    const event=p.event(thread,null,mine?'owner':String(p.one('select owner from threads where id=?',thread).owner),'text',{text})
    p.run('update events set at=? where id=?',at,event)
  }
  add(older,1,'First answer')
  add(newer,2,'Second answer')
  add(older,3,'My reply',true)
  add(quiet,4,'Only I wrote here',true)
  const rows=()=>mobileNavigation([p],undefined,true).recentChats.map(row=>[row.thread,row.preview])
  assert.deepEqual(rows(),[[newer,'Second answer'],[older,'First answer']])
  add(newer,6,'## Ready\n\nPasses **every check** in `main`:\n\n- [Preview](https://example.com/a)\n- 2 * 3 * 4 and snake_case\n\n| Page | Load |\n| --- | --- |\n| Home | 1 s |')
  assert.equal(rows()[0][1],'Ready Passes every check in main: Preview 2 * 3 * 4 and snake_case Page · Load Home · 1 s')
  p.run("update events set at=2 where at=6")
  add(quiet,5,'Here now')
  assert.deepEqual(rows()[0],[quiet,'Here now'])
  assert.equal(mobileNavigation([p]).recentChats.find(row=>row.thread===older)?.preview,'My reply')
})

test('verified Pack outcomes appear in the mobile feed with their source and reporter', t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-mobile-outcomes-'))
  const pack=new Pack(dir,randomUUID(),'Delivery')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=pack.agent('Harbor','Triage','H',binding)
  const member=pack.one('select owner from threads where id=?',thread).owner
  pack.run('insert into pack_outcomes values(?,?,?,?,?,?,?,?)','sentry.resolved','example/one','https://example.sentry.io/issues/123','Timeout resolved',10,member,'Harbor',randomUUID())
  assert.deepEqual(mobileActivityOutcomes([pack]),[{
    kind:'sentry.resolved',id:'example/one',url:'https://example.sentry.io/issues/123',title:'Timeout resolved',
    at:10,reporter:'Harbor',pack:pack.id,packName:'Delivery',
  }])
})

test('native directory uses current scoped destinations and only operators can designate an Alpha', async t=>{
  const {url,token,command}=await wolfpackd(t)
  const pack=await command<string>('createPack',{name:'Delivery'})
  const thread=await command<string>('agent',{pack,name:'Harbor',role:'Lead',avatar:'H',binding})
  const snapshot=await command<any>('snapshot',{pack})
  const member=snapshot.threads.find((row:{id:string})=>row.id===thread).owner
  const other=await command<string>('createPack',{name:'Support'})
  const foreignThread=await command<string>('agent',{pack:other,name:'Scout',role:'Lead',avatar:'S',binding})
  const foreign=(await command<any>('snapshot',{pack:other})).threads.find((row:{id:string})=>row.id===foreignThread).owner
  const initial=await command<any>('packs',{navigationOnly:true})
  assert.ok(initial.packs.find((row:{id:string})=>row.id===pack).contacts.some((row:{thread:string})=>row.thread===thread))
  assert.equal(initial.packs.find((row:{id:string})=>row.id===pack).alpha.thread,thread)
  assert.equal(initial.chief,undefined)
  const initialOtherColor = initial.packs.find((row:{id:string})=>row.id===other).colorTheme
  await assert.rejects(command('packThemeSet',{pack,colorTheme:'bad-color'}))
  assert.equal(await command('packThemeSet',{pack,colorTheme:'rose'}),'rose')
  const colored=await command<any>('packs',{navigationOnly:true})
  assert.equal(colored.packs.find((row:{id:string})=>row.id===pack).colorTheme,'rose')
  assert.equal(colored.packs.find((row:{id:string})=>row.id===other).colorTheme,initialOtherColor)
  assert.equal((await command<any>('snapshot',{pack})).pack.colorTheme,'rose')
  await assert.rejects(command('packAlphaSet',{pack,member:foreign}))
  assert.equal((await command<any>('packAlphaSet',{pack,member})).thread,thread)
  assert.equal(mayRun('member','packAlphaSet',pack),false)
  assert.equal(mayRun('viewer','packAlphaSet',pack),false)
  assert.equal(mayRun('operator','packAlphaSet',pack),true)
  assert.equal(mayRun('operator','packCapacityHiringSet',pack),false)
  assert.equal(mayRun('admin','packCapacityHiringSet',pack),true)
  await assert.rejects(command('packCapacityHiringSet',{pack,member:foreign,enabled:true}))
  assert.equal((await command<any>('packCapacityHiringSet',{pack,member,enabled:true})).enabled,true)
  assert.equal((await command<any>('packDashboard',{pack})).capacityHiring.enabled,true)
  assert.equal((await command<any>('packDashboard',{pack:other})).capacityHiring.enabled,false)
  assert.equal((await command<any>('packCapacityHiringSet',{pack,member,enabled:false})).enabled,false)
  const post=async(path:string,body:unknown,auth=token)=>fetch(url+path,{method:'POST',
    headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)})
  const {code}=await (await post('/v1/pairing-codes',{role:'viewer'})).json()
  const paired=await (await post('/v1/pair',{code,name:'Viewer phone'},'')).json()
  const access=paired.access ?? paired.token
  assert.equal((await post('/v1/command',{action:'packs',args:{navigationOnly:true}},access)).status,200)
  assert.equal((await post('/v1/command',{action:'packAlphaSet',args:{pack,member}},access)).status,403)
  assert.equal((await post('/v1/command',{action:'packCapacityHiringSet',args:{pack,member,enabled:true}},access)).status,403)
  assert.equal((await post('/v1/command',{action:'packThemeSet',args:{pack,colorTheme:'mint'}},access)).status,403)
  assert.equal((await post('/v1/command',{action:'commandCenter',args:{navigationOnly:true}},access)).status,403)
})

test('owner iPhone Chats opens the Workshop Alpha and crew in their personal threads', async t=>{
  const projects = mkdtempSync(join(tmpdir(), 'wolfpack-workshop-chat-'))
  t.after(() => rmSync(projects, {recursive:true, force:true}))
  const {command, url, token} = await wolfpackd(t, {...serverEnv, WOLFPACK_OWNER_PROJECTS:projects})
  const mason = await command('workshopAlpha')
  const dexter = await command('workshopInfo')
  const navigation = await command('commandCenter', {navigationOnly:true, home:true, recentChats:true})
  const card = navigation.packs.find((row:{id:string}) => row.id === mason.pack)
  assert.equal(card.alpha.thread, mason.thread)
  for (const [name, thread] of [['Mason', mason.thread], ['Dexter', dexter.thread]]) {
    const contact = card.contacts.find((row:{name:string}) => row.name === name)
    assert.equal(contact.thread, thread)
    const snapshot = await command('snapshot', {pack:card.id})
    assert.ok(snapshot.threads.some((row:{id:string;owner:string}) => row.id === thread && row.owner === contact.member))
  }
  assert.ok(!(await command('packs', {navigationOnly:true})).packs.some((row:{id:string}) => row.id === mason.pack))
  const containsWorkshop = (rows:{id:string}[]) => rows.some(row => row.id === mason.pack)
  assert.equal(containsWorkshop(await command('packs')),false)
  assert.equal(containsWorkshop(await command('packs', {client:'ios'})),true)
  const nativeHeaders = {'content-type':'application/json','user-agent':'Wolfpack/1 CFNetwork/1 Darwin/1'}
  const post = async (path:string, body:unknown, auth:string) =>
    (await fetch(url+path,{method:'POST',headers:{...nativeHeaders,authorization:'Bearer '+auth},body:JSON.stringify(body)})).json()
  for (const role of ['admin','viewer']) {
    const {code} = await post('/v1/pairing-codes',{role},token)
    const {access} = await post('/v1/pair',{code,name:'iPhone'},'')
    const {result} = await post('/v1/command',{action:'packs',args:{ownerChatDirectory:true}},access)
    assert.equal(containsWorkshop(result),role === 'admin')
  }
})

test('Pack color defaults are stable and an explicit choice survives restart and stays scoped', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-pack-color-'))
  const id = randomUUID()
  let pack = new Pack(dir, id, 'Delivery')
  const other = new Pack(dir, randomUUID(), 'Other')
  t.after(() => { pack.db.close(); other.db.close(); rmSync(dir, {recursive:true,force:true}) })
  assert.equal(mobileNavigation([pack]).packs[0].colorTheme, defaultPackColor(id))
  assert.equal(validPackColor('invalid'), false)
  assert.equal(validPackColor('rose'), true)
  assert.equal(mayRun('member', 'packThemeSet'), false)
  assert.equal(mayRun('operator', 'packThemeSet'), true)
  const before = mobileNavigation([other]).packs[0].colorTheme
  pack.run("update pack set colorTheme='rose'")
  pack.db.close()
  pack = new Pack(dir, id)
  assert.equal(mobileNavigation([pack]).packs[0].colorTheme, 'rose')
  assert.equal(mobileNavigation([other]).packs[0].colorTheme, before)
})


test('directory and recent chat coats use the same portrait fallback as the opened wolf', t => {
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-mobile-coats-'))
  const pack=new Pack(dir,randomUUID(),'Coats')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const other=pack.agent('Custom','Verify explicit coat','C',binding)
  const custom=pack.one('select owner from threads where id=?',other).owner
  pack.run("update agents set color='violet' where id=?",custom)
  const thread=pack.agent('Legacy','Verify fallback','L',binding)
  const member=pack.one('select owner from threads where id=?',thread).owner
  pack.run('update agents set color=null where id=?',member)
  assert.equal(pack.one('select portrait_index from active_agents where id=?',member).portrait_index,1)
  pack.event(thread,null,member,'text',{text:'Legacy preview'})
  pack.event(other,null,custom,'text',{text:'Custom preview'})
  const result=mobileNavigation([pack])
  for(const [id,color] of [[thread,'jade'],[other,'violet']]) {
    assert.equal(result.packs[0].contacts.find(row=>row.thread===id)?.color,color)
    assert.equal(result.recentChats.find(row=>row.thread===id)?.color,color)
  }
})

test('Work keeps actionable versions and exact result destinations across Packs', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-work-'))
  const packs=['North','South'].map(name=>new Pack(dir,randomUUID(),name))
  t.after(()=>{for(const p of packs)p.db.close();rmSync(dir,{recursive:true,force:true})})
  const [north,south]=packs
  const lead=north.agent('Anvil','Lead','A',binding)
  const blocked=north.message(lead,'Review the new build')
  north.run("update tasks set state='blocked',epoch=9 where id=?",blocked)
  const waiting=north.message(lead,'Delegate the follow-up')
  const operation=randomUUID()
  north.run("insert into operations values(?,?,'team.assignment',?,'pending')",operation,waiting,JSON.stringify({question:'Let Scout handle this?'}))
  north.run("update tasks set state='waiting_for_approval' where id=?",waiting)
  const decision=north.event(lead,waiting,'system','approval',{id:operation})
  const thread=south.agent('Harbor','Developer','H',binding)
  const owner=south.one('select owner from threads where id=?',thread).owner
  const task=south.message(thread,'Publish the plan')
  const event=south.event(thread,task,owner,'text',{text:'[Open the plan](https://example.com/plan)'})
  south.run("update tasks set state='completed' where id=?",task)
  const running=north.message(lead,'Review release')
  north.run("update tasks set state='running',started=1 where id=?",running)
  const update=north.event(lead,running,north.one('select owner from threads where id=?',lead).owner,'text',{text:'Checking the latest build.'})
  north.event(lead,running,north.one('select owner from threads where id=?',lead).owner,'text',{text:'Operator-only details.',lane:'operator'})
  const summaries = new CommandCenterWork(async()=>({summaries:[{source:1,summary:'Operator-only details.'}]}))
  const legacy = (await commandCenterHome(packs,false)).work
  await summaries.read(packs,legacy,true).refresh
  assert.equal(summaries.read(packs,legacy,false).work[0].summary,'Operator-only details.')
  const context = {packs:new Set(packs),commandCenterWork:summaries,draining:()=>false} as Parameters<typeof globalCommands>[0]
  const feed = await globalCommands(context,'commandCenterHome',{home:true,workSummaries:true,activityFeed:true,workFeed:true})
  const {deck,work}:Awaited<ReturnType<typeof commandCenterHome>> = feed
  const active=work.find(row=>row.id===running)!
  assert.equal(active.avatarKey,north.one('select owner from tasks where id=?',running).owner)
  assert.equal(active.event,update)
  assert.equal(active.summary,'Checking the latest build.')
  assert.equal(active.at,north.one('select at from events where id=?',update).at)
  const rows=mobileWork(packs,deck.items)
  assert.equal(rows.decisions.find(x=>x.task===blocked)?.epoch,9)
  assert.equal(rows.decisions.find(x=>x.approval===operation)?.event,decision)
  assert.deepEqual(rows.finished.map(x=>[x.pack,x.thread,x.event,x.result]),[[south.id,thread,event,'[Open the plan](https://example.com/plan)']])
  south.run('insert into hidden_messages(event) values(?)',event)
  north.run("update operations set state='denied' where id=?",operation)
  const fallback=mobileWork(packs,deck.items).finished[0]
  assert.equal(fallback.event,south.one("select id from events where task=? and author='owner' and kind='text' order by rowid limit 1",task).id)
  assert.equal(fallback.result,'')
  assert.ok(!mobileWork(packs,deck.items).decisions.some(x=>x.approval===operation))
})
