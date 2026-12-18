import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { test } from 'node:test'
import { chiefConnectorMessage, chiefMessage } from '../runtime/command-center.ts'
import { commandCenterPack } from '../runtime/command-center-id.ts'
import { linkedMessageContextForTask } from '../runtime/intake-links.ts'
import { Pack } from '../runtime/store.ts'
import { exited, launch, wolfpackd } from './fixtures/wolfpackd.ts'

test('Chief forward authenticates the owner and accepts only the selected reply into the exact current project chat', async t => {
  const { root, url, token, command, server } = await wolfpackd(t)
  const base = join(root, 'packs')
  const post = (path: string, body: object, auth = token, method = 'POST') => fetch(url + path, {
    method, headers: { authorization: 'Bearer ' + auth, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  async function pair(role: string) {
    const code = await post('/v1/pairing-codes', {role})
    assert.equal(code.status, 200)
    const device = await post('/v1/pair', { code: (await code.json()).code, name: role }, '')
    assert.equal(device.status, 200)
    return device.json()
  }
  const rpc = (action: string, args: object, auth: string) => post('/v1/command', { action, args }, auth)
  const { thread } = await command('commandCenterSetup')
  const project = await command('createPack', {name:'Forward project', request:randomUUID()})
  const other = await command('createPack', {name:'Second project', request:randomUUID()})
  for (const pack of [project,other,commandCenterPack]) await command('pause', {pack, paused:true})
  const addAgent = (pack: string, name: string) => command('agent', { pack, name, request: randomUUID(), role:'Fixture', avatar:name[0], binding:{provider:'ollama',model:'fixture'} })
  const probe = await addAgent(project, 'Probe')
  const anvil = await addAgent(project, 'Anvil')
  const otherProbe = await addAgent(other, 'Probe')
  const center = new Pack(base,commandCenterPack)
  const dest = new Pack(base,project)
  const second = new Pack(base,other)
  t.after(() => {center.db.close();dest.db.close();second.db.close()})
  const chief = center.one('select owner from threads where id=?',thread).owner
  const member = dest.one('select owner from threads where id=?',probe).owner
  const secondMember = second.one('select owner from threads where id=?',otherProbe).owner
  const task = center.tx(() => chiefMessage(center,thread,randomUUID(),'Unselected private owner request'))
  const text = 'Selected Chief reply\n\nOnly this paragraph crosses Packs.  '
  const event = center.event(thread,task,chief,'text',{text,quote:{text:'Unselected private snippet'}})
  center.event(thread,task,chief,'text',{text:'Unselected neighboring reply'})
  center.event(thread,task,chief,'upload',{name:'unselected-attachment.png',captionEvent:event})
  const source = {pack:commandCenterPack,thread,event}
  const owners = () => dest.rows("select id,thread,task,body from events where author='owner' and kind='text'")
  for (const role of ['viewer','member','operator']) {
    const device = await pair(role)
    assert.equal((await rpc('chiefForwardOptions',source,device.access)).status,403)
    assert.equal((await rpc('chiefForwardReply',{...source,pack:project},device.access)).status,403)
  }
  const admin = await pair('admin')
  const preview = await rpc('chiefForwardOptions',source,admin.access)
  assert.equal(preview.status,200)
  const { quote, revision, packs } = (await preview.json()).result
  assert.deepEqual(quote,{...source,sender:'Chief',text})
  assert.deepEqual(packs.map((p: any) => p.id).sort(),[project,other].sort())
  assert.deepEqual(packs.find((p: any) => p.id===project).recipients.find((a: any) => a.name==='Probe'),{name:'Probe',thread:probe,member})
  // Selecting a project or dismissing the panel has no write command.
  assert.equal(center.one('select count(*) n from chief_forwards').n,0)
  assert.deepEqual(owners(),[])
  const req = { ...source, revision, key:randomUUID(), destinationPack:project, destinationThread:probe, member, instruction:'Check the quoted reply, please.' }
  await assert.rejects(command('chiefForwardOptions',{...source,pack:project}))
  await assert.rejects(command('chiefForwardOptions',{...source,thread:anvil}), /personal chat/)
  await assert.rejects(command('chiefForwardOptions',{...source,event:randomUUID()}), /no longer available/)
  const ownerEvent = center.one("select id from events where task=? and author='owner'",task).id
  await assert.rejects(command('chiefForwardOptions',{...source,event:ownerEvent}), /no longer available/)
  const connectedOrigin = chiefConnectorMessage(center,'slack:TTEST:UTEST',randomUUID(),'Unselected connected message')
  const connectedTask = center.one('select task from events where id=?',connectedOrigin).task
  const connectedReply = center.event(thread,connectedTask,chief,'text',{text:'Connector-only reply'})
  await assert.rejects(command('chiefForwardOptions',{...source,event:connectedReply}), /no longer available/)
  for (const wrong of [{destinationPack:other}, {destinationPack:commandCenterPack}, {destinationThread:anvil}]) {
    assert.equal((await command('chiefForwardReply',{...req,...wrong})).status,'target-unavailable-unreserved')
    assert.equal(center.one('select count(*) n from chief_forwards where id=?',req.key).n,0)
  }
  await assert.rejects(command('chiefForwardReply',{...req,attachments:[]}), /Invalid request/)
  center.run("update events set body=json_set(body,'$.text','Changed text') where id=?",event)
  await assert.rejects(command('chiefForwardReply',req),/reply changed/)
  center.run("update events set body=json_set(body,'$.text',?) where id=?",text,event)
  center.run('insert into hidden_messages(event) values(?)',event)
  await assert.rejects(command('chiefForwardReply',req),/no longer available to forward/)
  center.run('delete from hidden_messages where event=?',event)
  center.run('insert into source_context values(?,?,?,?)',task,randomUUID(),randomUUID(),'Expired fixture doc')
  await assert.rejects(command('chiefForwardReply',req),/no longer available to forward/)
  center.run('delete from source_context where context=?',task)
  assert.deepEqual(owners(),[])
  const response = await rpc('chiefForwardReply',req,admin.access)
  assert.equal(response.status,200)
  const receipt = (await response.json()).result
  assert.deepEqual(receipt,{pack:project,thread:probe,event:req.key,task:receipt.task})
  assert.equal(dest.one('select owner from tasks where id=?',receipt.task).owner,member)
  assert.equal(dest.one('select context_root from roots where id=?',req.key).context_root,null)
  assert.equal(dest.one('select origin from conversation_work where task=?',receipt.task).origin,receipt.event)
  assert.equal(owners().length,1)
  const body = JSON.parse(owners()[0].body)
  assert.deepEqual(Object.keys(body).sort(),['chiefForward','quote','text'])
  assert.deepEqual(body.quote,quote)
  assert.equal(body.text,req.instruction)
  assert.match(linkedMessageContextForTask(dest,receipt.task,probe),/Only this paragraph crosses Packs/)
  assert.deepEqual(await Promise.all([command('chiefForwardReply',req),command('chiefForwardReply',req)]),[receipt,receipt])
  await assert.rejects(command('chiefForwardReply',{...req,instruction:'Different instruction'}),/bound to a different/)
  await assert.rejects(command('chiefForwardReply',{...req,destinationPack:other,member:secondMember,destinationThread:otherProbe}),/bound to a different/)
  assert.equal((await post(`/v1/devices/${admin.id}`, {role:'operator'}, token, 'PATCH')).status,200)
  assert.equal((await rpc('chiefForwardReply',req,admin.access)).status,403)
  dest.run('insert into removed_members(member,removed_at) values(?,?)',member,Date.now())
  // The committed attempt could have lost its acknowledgment; removing the
  // target must not turn its retry into an unreserved result or allow retargeting.
  await assert.rejects(command('chiefForwardReply',req),/previous attempt may have been delivered/)
  await assert.rejects(command('chiefForwardReply',{...req,destinationPack:other,member:secondMember,destinationThread:otherProbe}),/bound to a different/)
  const unusedKey = randomUUID()
  const unavailable = await command('chiefForwardReply',{...req,key:unusedKey})
  assert.equal(unavailable.status,'target-unavailable-unreserved')
  assert.equal(unavailable.packs.find((p: any) => p.id===project).recipients.some((a: any) => a.thread===probe),false)
  assert.equal(center.one('select count(*) n from chief_forwards where id=?',unusedKey).n,0)
  assert.equal(center.one('select count(*) n from chief_forwards where id=?',req.key).n,1)
  center.run('insert into hidden_messages(event) values(?)',event)
  await assert.rejects(command('chiefForwardReply',req),/no longer available to forward/)
  assert.equal(center.one('select count(*) n from chief_forwards where id=?',req.key).n,1)
  assert.equal(owners().length,1)
  assert.equal(second.one("select count(*) n from events where author='owner' and kind='text'").n,0)

  const anvilAuthor = dest.one('select owner from threads where id=?',anvil).owner
  const anvilMessage = dest.event(anvil,null,anvilAuthor,'text',{text:'Exact Anvil reply'})
  dest.run('delete from removed_members where member=?',member)
  const key = randomUUID()
  await command('message',{pack:project,thread:probe,key,text:'Exact Anvil forward instruction',linkedMessage:{thread:anvil,event:anvilMessage}})
  const ordinary = dest.one("select body from events where author='owner' and (id=? or json_extract(body,'$.requestKey')=?)",key,key)
  assert.deepEqual(JSON.parse(ordinary.body).quote,{thread:anvil,event:anvilMessage,sender:'Anvil',text:'Exact Anvil reply'})

  center.run('delete from hidden_messages where event=?',event)
  const noInstruction = await command('chiefForwardReply',{
    ...req, key:randomUUID(), instruction:'', destinationPack:other, member:secondMember, destinationThread:otherProbe,
  })
  assert.equal(second.one("select json_extract(body,'$.text') text from events where id=?",noInstruction.event).text,
    'Please review this reply I forwarded from Chief.')
  server.child.kill('SIGTERM')
  await exited(server.child)
  const restarted = launch(root)
  try {
    const { port } = await restarted.listening
    const retry = await fetch(`http://127.0.0.1:${port}/v1/command`, {
      method:'POST', headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({action:'chiefForwardReply',args:req}),
    })
    assert.equal(retry.status,200)
    assert.deepEqual((await retry.json()).result,receipt)
    assert.equal(owners().filter(row => row.thread===probe).length,2,'one Chief forward and one same-Pack Anvil forward')
  } finally {
    restarted.child.kill('SIGTERM')
    await exited(restarted.child)
  }

})
