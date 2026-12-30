import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { pacedPackMessage } from '../runtime/consultation.ts'
import { conversationTasks, requestConversationCancellation, trackConversationWork } from '../runtime/conversation-work.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { Engine } from '../runtime/engine.ts'
import { Pack } from '../runtime/store.ts'
import type { PackEnvelope as Envelope } from '../runtime/pack-envelope.ts'
import { dispatchTeamMessages } from '../runtime/team-messages.ts'

const request = "will you please message every agent in the pack once, one per 30 seconds. send them a message letting them know that they're doing an amazing job."
const note = 'You’re doing an amazing job.'
const binding = {provider:'ollama',model:'fixture'} as const

test('a personal Pack message survives restart and spaces signed deliveries by the last receipt', t => {
  const dir = mkdtempSync(join(tmpdir(),'paced-pack-message-'))
  const id = randomUUID()
  let pack = new Pack(dir,id,'Fixture')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = pack.agent('HathBot','Lead','H',binding)
  for (const name of ['Triage','Harbor','Scout']) pack.agent(name,'Teammate',name[0],binding)
  pack.run('update agents set peer=id')
  const owner = pack.one('select owner from threads where id=?',thread).owner
  const allowed = pack.rows('select id,name from roster_agents where id!=? order by name',owner)
  const key = randomUUID()
  const accepted = pack.tx(()=>acceptConversationMessage(pack,thread,key,request,{teamMessages:true}))
  assert.equal(accepted.worker,true)
  trackConversationWork(pack,thread,accepted.id,request)
  assert.equal(pack.one('select state from tasks where id=?',accepted.id).state,'waiting_for_teammate')
  assert.equal(pack.one("select json_extract(body,'$.text') text from events where task=? and author='owner'",accepted.id).text,request)

  const messages = () => pack.rows("select body from outbox where json_extract(body,'$.kind')='note' order by rowid")
    .map(row=>JSON.parse(row.body) as Envelope)
  const acknowledge = (body: Envelope) => {
    pack.receive(body.to,body.from,body)
    pack.receive(body.to,body.from,body)
    const receipt = JSON.parse(pack.one("select body from outbox where json_extract(body,'$.parent')=?",body.id).body) as Envelope
    pack.receive(receipt.to,receipt.from,receipt)
    return pack.one('select confirmed_at from outbox where id=?',body.id).confirmed_at as number
  }
  dispatchTeamMessages(pack)
  const first = messages()[0]
  assert.equal(first.to,allowed[0].id)
  assert.equal(first.text,note)
  dispatchTeamMessages(pack,Date.now()+60_000)
  assert.equal(messages().length,1)
  const received = acknowledge(first)
  pack.db.close()
  pack = new Pack(dir,id,'Fixture')
  pack.run('insert into kit_denials values(?,?)',allowed[1].id,'team.leave_message')
  dispatchTeamMessages(pack,received+29_999)
  assert.equal(messages().length,1)
  dispatchTeamMessages(pack,received+30_000)
  const second = messages()[1]
  assert.equal(second.to,allowed[2].id)
  dispatchTeamMessages(pack,acknowledge(second))
  assert.equal(pack.one('select state from tasks where id=?',accepted.id).state,'completed')
  assert.equal(pack.one("select count(*) n from events where json_extract(body,'$.text')=?",note).n,2)
  assert.equal(pack.one('select delivered from team_message_batches where task=?',accepted.id).delivered,2)
  const [delivery] = conversationTasks(pack,thread)
  assert.equal(delivery.deliveryState,'blocked')
  assert.equal(delivery.deliveryDetail,'2 of 3 messages verified. Some recipients were unavailable.')
  assert.equal(JSON.parse(pack.one('select body from live_messages where source=?','task/'+accepted.id).body).status,'blocked')
  assert.equal(pack.one("select json_extract(body,'$.text') text from events where task=? and author=? order by rowid desc limit 1",accepted.id,owner).text,
    `Done. Sent “${note}” to 2 of 3 teammates. One was skipped because Pack messages are turned off for them.`)
})

const missingMessage = 'send a message to each member, one eery 5 seconds and just do it once around the horn?'

test('a casual paced request waits for the message and resumes the same batch exactly once', t => {
  const dir = mkdtempSync(join(tmpdir(),'paced-pack-message-content-'))
  const pack = new Pack(dir,randomUUID(),'Fixture')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = pack.agent('HathBot','Lead','H',binding)
  pack.agent('Harbor','Teammate','H',binding)
  pack.agent('Triage','Teammate','T',binding)
  const {id,worker} = pack.tx(()=>acceptConversationMessage(pack,thread,randomUUID(),missingMessage,{teamMessages:true}))
  assert.equal(worker,true)
  trackConversationWork(pack,thread,id,missingMessage)
  const batch = pack.one('select * from team_message_batches where task=?',id)
  assert.equal(batch.interval,5000)
  assert.equal(batch.message,'')
  assert.equal(JSON.parse(batch.recipients).length,2)
  assert.equal(pack.one('select state from tasks where id=?',id).state,'waiting_for_input')
  dispatchTeamMessages(pack,Date.now()+60_000)
  assert.equal(pack.one('select count(*) n from outbox').n,0)
  const card = pack.one("select c.*,t.thread from cards c join tasks t on t.id=c.task where t.id=? and c.kind='input'",id)
  assert.equal(JSON.parse(card.scope).question,'What should the message say?')
  assert.equal(JSON.parse(card.scope).packMessageBody,true)
  assert.throws(()=>pack.tx(()=>pack.answerAssignmentQuestion(card,'   ')),/Enter a message/)
  const olderClientShortcut = 'Continue any useful work that does not require the missing detail. Leave blocked steps on hold and tell me what remains.'
  assert.throws(()=>pack.tx(()=>pack.answerAssignmentQuestion(card,olderClientShortcut)),/Write the message/)
  pack.tx(()=>pack.answerAssignmentQuestion(card,'Thanks for the quick check.'))
  assert.throws(()=>pack.tx(()=>pack.answerAssignmentQuestion(card,'A different reply.')),/already closed/)
  assert.equal(pack.one('select state from tasks where id=?',id).state,'waiting_for_teammate')
  assert.equal(pack.one('select message from team_message_batches where task=?',id).message,'Thanks for the quick check.')
  dispatchTeamMessages(pack)
  assert.equal(pack.one("select count(*) n from outbox where json_extract(body,'$.kind')='note'").n,1)
  assert.equal(pack.one('select count(*) n from conversation_turns').n,0)
  assert.deepEqual(pacedPackMessage('Send a message to every member in this Pack, one every 5 seconds, just once: “Thanks!”'),
    {message:'Thanks!',interval:5000})
  assert.deepEqual(pacedPackMessage('Send a message to each member, one every 5 seconds?'), {interval:5000})
  assert.deepEqual(pacedPackMessage('Send a message to each member, one every 5 seconds, once around the horn: “Thanks!”'),
    {message:'Thanks!',interval:5000})
})

test('a Pack-wide draft, quoted example or external request never starts a batch', t => {
  const dir = mkdtempSync(join(tmpdir(),'paced-pack-message-scope-'))
  const pack = new Pack(dir,randomUUID(),'Fixture')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = pack.agent('HathBot','Lead','H',binding)
  pack.agent('Triage','Teammate','T',binding)
  for (const text of [
    `“${request}”`, `Draft a message first. ${request}`, `Don’t send yet. ${request}`,
    `What if I say "${missingMessage}"?`,
    'Send a message to each member on Slack, one every 5 seconds.',
    'Send a message to each member, one every 5 seconds and repeat for one hour.',
    'Send a message to each member, one every 5 seconds, twice around the horn?',
    'Send a message to each member, one every 5 seconds, once around the horn? Then do it again.',
    'Send a message to each member, one every 5 seconds: "Thanks!" only if I approve.',
  ]) {
    assert.equal(pacedPackMessage(text),undefined)
    pack.tx(()=>acceptConversationMessage(pack,thread,randomUUID(),text,{teamMessages:true}))
  }
  pack.tx(()=>acceptConversationMessage(pack,thread,randomUUID(),request,{}))
  dispatchTeamMessages(pack)
  assert.equal(pack.one('select count(*) n from team_message_batches').n,0)
  assert.equal(pack.one('select count(*) n from outbox').n,0)
})

test('cancelling the desktop task stops the rest of the batch', t => {
  const dir = mkdtempSync(join(tmpdir(),'paced-pack-message-cancel-'))
  const pack = new Pack(dir,randomUUID(),'Fixture')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = pack.agent('HathBot','Lead','H',binding)
  pack.agent('Harbor','Teammate','H',binding)
  pack.agent('Triage','Teammate','T',binding)
  const {id} = pack.tx(()=>acceptConversationMessage(pack,thread,randomUUID(),request,{teamMessages:true}))
  trackConversationWork(pack,thread,id,request)
  dispatchTeamMessages(pack)
  assert.ok(requestConversationCancellation(pack,thread,id))
  dispatchTeamMessages(pack,Date.now()+60_000)
  assert.equal(pack.one('select state from tasks where id=?',id).state,'cancelled')
  assert.deepEqual(pack.rows('select state from outbox').map(row=>row.state),['cancelled'])
})

function batchFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'paused-pack-message-'))
  const pack = new Pack(dir,randomUUID(),'Fixture')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = pack.agent('HathBot','Lead','H',binding)
  for (const name of ['Triage','Harbor']) pack.agent(name,'Teammate',name[0],binding)
  pack.run('update agents set peer=id')
  const {id} = pack.tx(()=>acceptConversationMessage(pack,thread,randomUUID(),request,{teamMessages:true}))
  trackConversationWork(pack,thread,id,request)
  const sent: Envelope[] = []
  const engine = new Engine(new Set([pack]),async()=>{throw Error('No provider call is needed')})
  Object.assign(engine,{peer:async()=>({send:async(_to: unknown,body: Envelope)=>{
    sent.push(body)
    pack.receive(body.to,body.from,body)
    const receipt = JSON.parse(pack.one("select body from outbox where json_extract(body,'$.parent')=?",body.id).body) as Envelope
    pack.receive(receipt.to,receipt.from,receipt)
    return true
  }})})
  return {
    pack, id, sent,
    pause: (paused: boolean, job = id) => pack.tx(()=>pack.setTaskPaused(job,paused)),
    queued: () => pack.rows("select * from outbox where state='queued' and json_extract(body,'$.kind')='note'"),
    async step(at = Date.now()) {
      dispatchTeamMessages(pack,at)
      for (const row of this.queued()) await engine.deliver(pack,row)
    },
  }
}

test('a paused batch sends nothing, and neither does one under a paused job', async t => {
  const f = batchFixture(t)
  f.pause(true)
  await f.step()
  assert.equal(f.sent.length,0)
  f.pause(false)
  const {root,owner,thread} = f.pack.one('select root,owner,thread from tasks where id=?',f.id)
  const above = f.pack.task(root,owner,thread,'The job above it','waiting_for_teammate')
  f.pack.run('update tasks set parent=? where id=?',above,f.id)
  f.pause(true,above)
  await f.step()
  assert.equal(f.sent.length,0)
  f.pause(false,above)
  await f.step()
  assert.equal(f.sent.length,1)
})

test('a batch paused midway goes on with the next teammate and sends nothing twice', async t => {
  const f = batchFixture(t)
  await f.step()
  assert.equal(f.sent.length,1)
  const later = Date.now()+60_000
  f.pause(true)
  await f.step(later)
  assert.equal(f.sent.length,1)
  f.pause(false)
  await f.step(later)
  await f.step(later+60_000)
  await f.step(later+120_000)
  assert.equal(f.sent.length,2)
  assert.equal(new Set(f.sent.map(body=>body.to)).size,2)
  assert.equal(f.pack.one('select delivered from team_message_batches where task=?',f.id).delivered,2)
  assert.equal(f.pack.one('select state from tasks where id=?',f.id).state,'completed')
})

test('a message waiting to leave stays when its batch is paused, however long that takes', async t => {
  const f = batchFixture(t)
  dispatchTeamMessages(f.pack)
  assert.equal(f.queued().length,1)
  f.pause(true)
  await f.step()
  assert.equal(f.sent.length,0)
  assert.equal(f.queued()[0].tries,0)
  assert.ok(f.queued()[0].next > Date.now(),'it does not hold up other messages')
  f.pack.run("update outbox set body=json_set(body,'$.expires',?)",Date.now()-1)
  await f.step()
  f.pause(false)
  await f.step()
  await f.step()
  await f.step(Date.now()+60_000)
  await f.step(Date.now()+120_000)
  assert.equal(f.sent.length,2)
  assert.equal(new Set(f.sent.map(body=>body.to)).size,2)
  assert.equal(f.pack.one('select state from tasks where id=?',f.id).state,'completed')
})
