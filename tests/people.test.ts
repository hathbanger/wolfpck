import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { requestsPersonSuggestion } from '../runtime/consultation.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { lookupPeople, peopleDirectory, peoplePending, reviewPerson, xPersonRequest } from '../runtime/people.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { roleFor } from '../server/roles.ts'
import { telegramInbox, telegramUpdate } from '../server/telegram.ts'

test('Telegram sightings stay pending, can be merged, and share only approved fields in each Pack', t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-people-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'server'))
  const game = {id:uuid(),name:'Game'}, docs = {id:uuid(),name:'Docs'}, unrelated = {id:uuid(),name:'Unrelated'}
  const packs = [game,docs,unrelated]
  const packIds = packs.map(pack=>pack.id)
  const first = {pack:game.id, context:'Game playtester', email:'', telegram:'', github:'player-fixture',x:'player_x'}
  const second = {pack:docs.id, context:'Reviews docs', email:'person@example.test', telegram:'', github:''}
  const human = {name:'Charlie Example',aliases:['Charlie','Cee'],memberships:[first,second]}
  const {id} = reviewPerson(root,{action:'save',fields:human},packs)
  const inbox = telegramInbox(join(root,'server','server.sqlite'),'500',{
    pack:game.id, member:uuid(), users:['12'], invites:[], brief:'',owner:{user:'34',repository:'example/game'},
  })
  t.after(()=>inbox.close())
  const see = (update_id: number, user: number, username: string) => {
    return inbox.receive(telegramUpdate({
      update_id, message:{message_id:update_id, chat:{id:user,type:'private'},from:{id:user,is_bot:false,username},text:'Hello'},
    })!)
  }
  assert.equal(see(1,13,'unlisted_fixture'),false)
  assert.equal(see(2,12,'charlie_fixture'),true)
  assert.equal(peoplePending(root,packIds),1)
  const [pending] = peopleDirectory(root,packs).suggestions
  assert.equal(pending.fields.memberships[0].pack,game.id)
  assert.equal(pending.fields.memberships[0].telegram,'charlie_fixture')
  assert.deepEqual(lookupPeople(root,game.id,'charlie_fixture'),[])
  assert.equal(lookupPeople(root,game.id,'Cee')[0].email,'')
  assert.equal(lookupPeople(root,docs.id,'Charlie')[0].email,'person@example.test')
  assert.deepEqual(lookupPeople(root,unrelated.id,'Charlie'),[])
  assert.equal(lookupPeople(root,game.id,'@PLAYER_X')[0].name,'Charlie Example')
  assert.equal(lookupPeople(root,game.id,'Cee')[0].x,'player_x')
  assert.equal(lookupPeople(root,docs.id,'Cee')[0].x,undefined)
  assert.deepEqual(lookupPeople(root,docs.id,'@PLAYER_X'),[])
  assert.throws(()=>reviewPerson(root,{action:'save',id,version:2,suggestion:pending.id,fields:human},packs),/changed/)
  assert.equal(peoplePending(root,packIds),1)
  reviewPerson(root,{action:'save',id,version:1,suggestion:pending.id,fields:{
    ...human,memberships:[{...first,telegram:'charlie_fixture'},second],
  }},packs)
  assert.equal(lookupPeople(root,game.id,'@CHARLIE_FIXTURE')[0].github,'player-fixture')
  assert.deepEqual(lookupPeople(root,docs.id,'@charlie_fixture'),[])
  assert.equal(see(3,12,'charlie_fixture'),true)
  assert.equal(peoplePending(root,packIds),0)
  assert.equal(see(4,12,'charlie_second'),true)
  const changed = peopleDirectory(root,packs).suggestions[0]
  reviewPerson(root,{action:'dismiss',suggestion:changed.id},packs)
  assert.equal(see(5,12,'charlie_second'),true)
  assert.equal(peoplePending(root,packIds),0)
  const person = peopleDirectory(root,packs).people[0]
  reviewPerson(root,{action:'save',id,version:person.version,fields:{...human,memberships:[second]}},packs)
  assert.deepEqual(lookupPeople(root,game.id,'Charlie'),[])
  assert.equal(lookupPeople(root,docs.id,'Charlie')[0].context,'Reviews docs')
  reviewPerson(root,{action:'delete',id,version:3},packs)
  assert.deepEqual(lookupPeople(root,docs.id,'Charlie'),[])
  assert.equal(roleFor('peopleDirectory'),'admin')
  assert.equal(roleFor('peopleReview'),'admin')
})

test('personal chat keeps the full case with the lead and tool dispatch requires owner provenance', async t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-people-chat-'))
  const pack = new Pack(join(root,'packs'),uuid(),'Test Pack')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true})})
  const binding = {provider:'ollama',model:'fixture'} as const
  const thread = pack.agent('Summit','Lead','S',binding)
  const owner = pack.one('select owner from threads where id=?',thread).owner
  pack.agent('Flint','Teammate','F',binding)
  const text = 'Use the ones you make! You have the tools to use the computer. Will you please ask Charlie for his gh handle so we can test?'
  const first = acceptConversationMessage(pack,thread,uuid(),text,{})
  assert.equal(first.worker,true)
  const task = pack.one('select * from tasks where id=?',first.id)
  assert.equal(task.owner,owner)
  assert.equal(task.input,text)
  assert.equal(task.parent,null)
  pack.run("update tasks set state='interrupted' where id=?",first.id)
  assert.doesNotThrow(()=>pack.retry(first.id))
  assert.equal(pack.one('select input from tasks where id=?',first.id).input,text)
  assert.throws(()=>acceptConversationMessage(pack,thread,uuid(),'Will you please ask @Charlie for his gh handle?',{}),/Choose an agent/)
  const teammate = acceptConversationMessage(pack,thread,uuid(),'Ask Flint to run tests.',{})
  assert.equal(pack.one('select name from agents where id=(select owner from tasks where id=?)',teammate.id).name,'Flint')

  const choices = [{id:pack.id,name:'Test Pack'}]
  async function runContactTool(input: string, tool: 'people.suggest'|'people.lookup', args: unknown, admin: boolean, existing?: string) {
    const id = existing ?? acceptConversationMessage(pack,thread,uuid(),input,{},true).id
    if (admin) pack.run("update events set body=json_set(body,'$.peopleOwner',1) where task=? and author='owner'",id)
    const row = pack.one('select * from tasks where id=?',id)
    pack.run("update tasks set state='running' where id=?",id)
    const segment = uuid()
    pack.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",segment,thread,id)
    try { return await invoke(pack,agentPrincipal(pack,row,segment),tool,args) }
    finally { pack.run("update tasks set state='completed' where id=?",id) }
  }
  assert.equal(requestsPersonSuggestion('Charlie Example goes by Cee.'),true)
  assert.equal(requestsPersonSuggestion('Charlie Example’s email is person@example.test.'),true)
  assert.equal(requestsPersonSuggestion('“Charlie Example goes by Cee.” is the example.'),false)
  assert.equal(requestsPersonSuggestion('Do you know if Charlie Example goes by Cee?'),false)
  const supplied = {name:'Charlie Example', aliases:['Charlie'],github:'charlie-fixture'}
  const remember = 'Remember this contact. Charlie Example goes by Charlie and GitHub charlie-fixture.'
  assert.equal((await runContactTool(remember,'people.suggest',supplied,false)).outcome,'denied')
  assert.equal((await runContactTool('Review the build.', 'people.suggest',supplied,true)).outcome,'denied')
  assert.equal((await runContactTool(remember,'people.suggest',supplied,true)).outcome,'ok')
  assert.deepEqual(lookupPeople(root,pack.id,'Charlie'),[])
  const [suggestion] = peopleDirectory(root,choices).suggestions
  reviewPerson(root,{action:'save',suggestion:suggestion.id,fields:suggestion.fields},choices)
  assert.equal((await runContactTool(text,'people.lookup',{query:'Charlie'},false,first.id)).outcome,'denied')
  const result = await runContactTool('Who is Charlie?','people.lookup',{query:'Charlie'},true)
  assert.equal(result.outcome,'ok')
  assert.deepEqual(result.data,{matches:[{
    name:'Charlie Example',aliases:['Charlie'],github:'charlie-fixture',context:'',telegram:'',email:'',
  }]})
})


test('an X recipient stays with the lead and quoted X requests or explicit handles do not need an alias lookup', t=>{
  const root = mkdtempSync(join(tmpdir(),'wolfpack-people-x-'))
  const pack = new Pack(join(root,'packs'),uuid(),'Test Pack')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true})})
  const thread = pack.agent('Lead','Lead','L',{provider:'ollama',model:'fixture'})
  pack.agent('Sender','Sender','S',{provider:'ollama',model:'fixture'})
  const request = 'yo lead wil you have sender dm Charlie Example on X? have lead send him a joke about production outages.'
  assert.deepEqual(xPersonRequest(request),{recipient:'Charlie Example',topic:'dm Charlie Example on X'})
  assert.equal(xPersonRequest('How can I DM Charlie on X?'),undefined)
  assert.equal(xPersonRequest('“Have Sender DM Charlie on X” is an example.'),undefined)
  assert.equal(xPersonRequest('Please DM @charlie_x on X.'),undefined)
  const {id,worker} = acceptConversationMessage(pack,thread,uuid(),request,{peopleOwner:true})
  assert.equal(worker,true)
  assert.equal(pack.one('select input from tasks where id=?',id).input,request)
  const body = JSON.parse(pack.one("select body from events where task=? and author='owner'",id).body)
  assert.equal(body.xRecipient,'Charlie Example')
  assert.equal(body.peopleOwner,1)
})
