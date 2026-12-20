import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { answerNotifications, directAnswer, directAnswerForPush } from '../runtime/answer-notifications.ts'
import { attachFiles } from '../runtime/chat-uploads.ts'
import { acceptConversationMessage, FastConversation, setConversationModel } from '../runtime/fast-conversation.ts'
import { chiefChat, chiefMessage, setupCommandCenter } from '../runtime/command-center.ts'
import { Engine } from '../runtime/engine.ts'

const binding = {provider:'ollama',model:'fixture'} as const
const question = 'I don’t like this Add instruction thing here. Does it actually add value? What’s the difference from just sending additional instructions in the input'
const answer = 'Use the chat input for ordinary follow-ups. Add instruction targets one running task and preserves its existing assignment.'

test('direct native owner question, including an image caption, has one trusted answer notification', t=>{
  const base=mkdtempSync(join(tmpdir(),'answer-feed-'))
  let p=new Pack(base,randomUUID(),'Test Pack')
  t.after(()=>{p.db.close();rmSync(base,{recursive:true,force:true})})
  const thread=p.agent('Kestrel','iOS engineer','K',binding)
  const member=p.one('select owner from threads where id=?',thread).owner
  let feed=answerNotifications();feed.watch(p)
  const upload=attachFiles(p,{thread,key:randomUUID(),caption:question,send:true,peopleOwner:true,files:[{
    name:'sample.png',bytes:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
  }]})
  const task=p.one('select task from events where id=?',upload).task
  const claim=p.claim()!;assert.equal(claim.id,task)
  const ack=p.event(thread,task,member,'text',{text:'I’ll check.',acknowledgment:1})
  const event=p.event(thread,task,member,'text',{text:answer})
  p.tx(()=>p.finish(claim,'completed'))
  assert.equal(directAnswer(p,thread,ack),undefined)
  assert.deepEqual(directAnswer(p,thread,event),{pack:p.id,thread,event,title:'Kestrel',body:answer,answerMode:'automatic'})
  const resolved = directAnswerForPush(p,thread,event,false)!
  assert.deepEqual({...resolved.sender},{member,portrait_index:0,color:null,pattern:'solid',glasses:'none'})
  assert.equal(directAnswerForPush(p,randomUUID(),event,false),null)
  p.run('insert into hidden_messages(event) values(?)',event)
  assert.equal(directAnswerForPush(p,thread,event,false),null)
  p.run('delete from hidden_messages where event=?',event)
  p.run('insert into source_context(context,doc,version,name) values(?,?,?,?)',task,'revoked-doc','version','Source')
  assert.equal(directAnswerForPush(p,thread,event,false),null)
  p.run('delete from source_context where context=?',task)
  let notices=feed.collect(p)
  assert.equal(notices.length,1);assert.equal(notices[0].event,event);assert.equal(notices[0].notice.body,answer)
  p.db.close();p=new Pack(base,p.id);feed=answerNotifications()
  notices=feed.collect(p);assert.equal(notices.length,1);assert.equal(notices[0].event,event)
  feed.acknowledge(p,event);assert.deepEqual(feed.collect(p),[])
  // Ordinary non-admin requests and background replies are never automatic answer previews.
  const other=p.message(thread,'What happened?',true);const c=p.claim()!;assert.equal(c.id,other)
  const unauthorized=p.event(thread,other,member,'text',{text:'An ordinary member reply.'});p.tx(()=>p.finish(c,'completed'))
  assert.equal(directAnswer(p,thread,unauthorized),undefined)
  assert.equal(directAnswer(p,thread,unauthorized,true)?.answerMode,'manual')
  for(const [request,mode] of [
    ["What does 'notify me with your answer' do?",'automatic'],
    ['Can you answer and notify me when ready?',undefined],
    ['Notify me when ready.',undefined],
    ['Notify me, but do not include the answer.',undefined],
    ['What do you think? Notify me without showing your reply.',undefined],
    ['Notify me with the answer, but never include the answer in the alert.',undefined],
    ['What do you think? Do not notify me.',undefined],
    ['Can you notify me with your answer?',undefined],
    ['Send me a notification containing the actual answer.',undefined],
    ['Send me the answer as a notification.',undefined],
    ['Notify me with the answer hidden.',undefined],
    ['What’s the answer? Notify me, but keep the answer out of the notification.',undefined],
  ] as const) {
    const id=p.message(thread,request,true,undefined,false,undefined,undefined,undefined,{peopleOwner:true});const attempt=p.claim()!;assert.equal(attempt.id,id)
    const result=p.event(thread,id,member,'text',{text:'Answer evidence.'});p.tx(()=>p.finish(attempt,'completed'))
    assert.equal(directAnswer(p,thread,result)?.answerMode,mode)
  }
  p.run('insert into hidden_messages(event) values(?)',event)
  assert.equal(directAnswer(p,thread,event,true),undefined)
})

test('a fast answer and a native Chief answer use the exact persisted reply',async t=>{
  const base=mkdtempSync(join(tmpdir(),'answer-native-'))
  const p=new Pack(base,randomUUID(),'Fixture'),packs=new Set([p])
  t.after(()=>{for(const pack of packs) pack.db.close();rmSync(base,{recursive:true,force:true})})
  const thread=p.agent('Probe','Reviewer','P',binding),member=p.one('select owner from threads where id=?',thread).owner
  setConversationModel(p,member,binding.model)
  const fast=new FastConversation(packs,async()=>{throw Error('Unexpected broker call')},()=>{},async()=>({text:JSON.stringify({action:'reply',text:'Four checks passed.'})}))
  t.after(()=>fast.stop())
  const {id,worker}=p.tx(()=>acceptConversationMessage(p,thread,randomUUID(),'How many checks passed?',{peopleOwner:true}))
  assert.equal(worker,false);fast.tick()
  let reply: any
  for(let i=0;i<100&&!reply;i++){reply=p.rows("select id from events where author=? and json_extract(body,'$.conversationTurn')=?",member,id)[0];if(!reply) await delay(25)}
  assert.ok(reply)
  assert.equal(directAnswer(p,thread,reply.id)?.answerMode,'automatic')
  assert.equal(directAnswer(p,thread,reply.id,true)?.answerMode,'manual')
  const center=setupCommandCenter(base,packs),chief=chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify({provider:'codex-account',model:'fixture'}))
  const task=center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'What did the pack finish?',{ownerComposer:true,reportAuthorized:true,authenticatedDirectOwner:true}))
  const engine=new Engine(packs,async()=>{throw Error('Unexpected broker call')},undefined,{available:()=>true,turn:async input=>{
    const id=randomUUID();input.opened(id);input.reserve();return {id,text:'The checks passed.',draft:undefined,usage:undefined,rateLimits:undefined,context:undefined}
  }})
  await engine.run(center,center.claim()!,new AbortController())
  const event=center.one("select id from events where task=? and author=? and kind='text'",task,chief.member).id
  assert.deepEqual(directAnswer(center,chief.thread,event),{pack:center.id,thread:chief.thread,event,title:'Chief',body:'The checks passed.',answerMode:'automatic'})
})

test('work the owner unblocked by answering its question sends one resolved alert on its final reply', t=>{
  const base=mkdtempSync(join(tmpdir(),'answer-resolved-'))
  const p=new Pack(base,randomUUID(),'Test Pack')
  t.after(()=>{p.db.close();rmSync(base,{recursive:true,force:true})})
  const thread=p.agent('Kestrel','iOS engineer','K',binding)
  const member=p.one('select owner from threads where id=?',thread).owner
  const id=p.message(thread,'Add 5617994994 as approved for you to DM',true)
  const claim=p.claim()!;assert.equal(claim.id,id)
  const card=p.card(claim,'input',{question:'Which account?'})
  p.run("update cards set state='submitted',answer=? where id=?",JSON.stringify({answer:'Approve it'}),card)
  const interim=p.event(thread,id,member,'text',{text:'Approving it now.'})
  const final=p.event(thread,id,member,'text',{text:'Approved. It can DM you on Telegram.'})
  p.tx(()=>p.finish(claim,'completed'))
  assert.equal(directAnswer(p,thread,interim),undefined)
  assert.deepEqual(directAnswer(p,thread,final),{pack:p.id,thread,event:final,title:'Kestrel · Resolved',
    body:'Add 5617994994 as approved for you to DM · Approved. It can DM you on Telegram.',answerMode:'automatic'})
  const plain=p.message(thread,'Tidy the release notes',true);const c=p.claim()!;assert.equal(c.id,plain)
  const done=p.event(thread,plain,member,'text',{text:'Tidied.'});p.tx(()=>p.finish(c,'completed'))
  assert.equal(directAnswer(p,thread,done),undefined,'work nobody unblocked stays quiet')
})
