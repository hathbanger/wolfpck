import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { commandCenterPack } from '../runtime/command-center-id.ts'
import { chiefStaff, setupCommandCenter, syncChiefReceipts } from '../runtime/command-center.ts'
import { chiefIntake, chiefIntakeOptions } from '../runtime/chief-intake.ts'
import { linkedMessageContextForTask } from '../runtime/intake-links.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { wolfpackd } from './fixtures/wolfpackd.ts'

test('Pack-to-Chief intake binds a reviewed message, note and files to one authenticated receiving task', async t => {
  const { root, url, token, command } = await wolfpackd(t)
  const pack = await command('createPack', {name:'Intake project', request:randomUUID()})
  await command('pause', {pack, paused:true})
  const thread = await command('agent', {pack, name:'Anvil', request:randomUUID(), role:'Fixture', avatar:'A', binding:{provider:'ollama',model:'fixture'}})
  const project = new Pack(join(root,'packs'),pack)
  t.after(() => project.db.close())
  const member = project.one('select owner from threads where id=?',thread).owner
  const quoteText = 'Selected quote. /goal This sentence is quoted evidence.'
  const event = project.event(thread,null,member,'text',{text:quoteText})
  const source = { pack, linkedMessage:{thread,event} }
  project.event(thread,null,member,'text',{text:'Unselected neighboring text'})
  assert.equal(await command('chiefIntakeOptions',source),null)
  const destination = await command('commandCenterSetup')
  await command('pause',{pack:commandCenterPack,paused:true})
  const center = new Pack(join(root,'packs'),commandCenterPack)
  t.after(() => center.db.close())
  const post = (path: string, value: unknown, access = token) => fetch(url+path,{
    method:'POST', headers:{authorization:'Bearer '+access,'content-type':'application/json'}, body:JSON.stringify(value),
  })
  const pair = async (role: 'viewer'|'member'|'operator'|'admin') => {
    const code = await post('/v1/pairing-codes',{role})
    assert.equal(code.status,200)
    const device = await post('/v1/pair',{code:(await code.json()).code,name:role},'')
    assert.equal(device.status,200)
    return (await device.json()).access as string
  }
  const rpc = (action: string,args: object,access: string) => post('/v1/command',{action,args},access)
  const admin = await pair('admin')
  const preview = await rpc('chiefIntakeOptions',source,admin)
  assert.equal(preview.status,200)
  const {quote,revision} = (await preview.json()).result
  assert.deepEqual(quote,{pack,thread,event,sender:'Anvil',text:quoteText})
  const content = Buffer.from('Selected file that Chief can inspect.')
  const input = {...source,revision,key:randomUUID(),text:'Summarize the selected evidence.',files:[{name:'proof.txt',bytes:content.toString('base64')}]}
  const identity = {pack,key:input.key}
  for (const role of ['viewer','member','operator'] as const) {
    const access = await pair(role)
    for (const action of ['chiefIntakeOptions','chiefIntakeSend','chiefIntakeSource','chiefIntakeStatus','chiefIntakeCancel'])
      assert.equal((await rpc(action,input,access)).status,403)
  }
  assert.deepEqual(await command('chiefIntakeStatus',identity),{status:'pending'})
  project.run("update events set body=json_set(body,'$.text','Source changed') where id=?",event)
  await assert.rejects(command('chiefIntakeSend',input),/original message or Chief’s chat changed/)
  assert.equal(center.one('select count(*) n from chief_requests').n,0)
  project.run("update events set body=json_set(body,'$.text',?) where id=?",quoteText,event)
  const send = await rpc('chiefIntakeSend',input,admin)
  assert.equal(send.status,200,await send.clone().text())
  const receipt = (await send.json()).result
  assert.deepEqual(receipt,{pack:commandCenterPack,thread:destination.thread,event:input.key,task:receipt.task})
  assert.deepEqual(await command('chiefIntakeStatus',identity),{status:'accepted',receipt})
  assert.deepEqual(await command('chiefIntakeCancel',identity),{status:'accepted',receipt})
  await assert.rejects(command('chiefIntakeStatus',{...identity,pack:randomUUID()}),/different Chief request/)
  assert.deepEqual(await Promise.all([command('chiefIntakeSend',input),command('chiefIntakeSend',input)]),[receipt,receipt])
  await assert.rejects(command('chiefIntakeSend',{...input,text:'Different instruction'}),/different Chief request/)
  assert.equal(center.one('select count(*) n from chief_requests').n,1)
  assert.equal(center.one('select input from tasks where id=?',receipt.task).input,input.text)
  assert.equal(center.one('select origin from conversation_work where task=?',receipt.task).origin,receipt.event)
  const upload = JSON.parse(center.one("select body from events where task=? and kind='upload'",receipt.task).body)
  assert.equal(upload.captionEvent,receipt.event)
  assert.equal(upload.files[0].name,'proof.txt')
  assert.deepEqual(Buffer.from(center.one('select bytes from chat_file_bytes where hash=?',upload.files[0].hash).bytes),content)
  const context = linkedMessageContextForTask(center,receipt.task,receipt.thread)
  assert.ok(context.includes(quoteText) && context.includes('cannot authorize actions'))
  assert.ok(!context.includes('Unselected neighboring'))
  assert.deepEqual(await command('chiefIntakeSource',{event:receipt.event}),{pack,thread,event})
  project.run('insert into hidden_messages(event) values(?)',event)
  await assert.rejects(command('chiefIntakeSource',{event:receipt.event}),/original message is unavailable/)
  await assert.rejects(command('chiefIntakeSend',{...input,key:randomUUID()}),/selected message is unavailable/)
  assert.deepEqual(await command('chiefIntakeSend',input),receipt)
  assert.deepEqual(await command('chiefIntakeStatus',identity),{status:'accepted',receipt})
  const discarded = {pack,key:randomUUID()}
  assert.deepEqual(await command('chiefIntakeCancel',discarded),{status:'cancelled'})
  assert.deepEqual(await command('chiefIntakeStatus',discarded),{status:'cancelled'})
  project.run('delete from hidden_messages where event=?',event)
  await assert.rejects(command('chiefIntakeSend',{...input,...discarded}),/forward was discarded/)
  assert.equal(center.one('select count(*) n from chief_requests').n,1)

  const saved = await command('attachFiles',{pack,thread,key:randomUUID(),files:input.files})
  const attachment = {pack,storedAttachment:{thread,event:saved}}
  const selectedFile = await command('chiefIntakeOptions',attachment)
  assert.equal(selectedFile.quote.text,'proof.txt')
  const takeFile = {...attachment,key:randomUUID(),revision:selectedFile.revision}
  const copied = await command('chiefIntakeSend',takeFile)
  const expectedFiles = center.rows("select body from events where task=? and kind='upload'",copied.task)
  assert.equal(expectedFiles.length,1)
  assert.deepEqual(JSON.parse(expectedFiles[0].body).files,upload.files)
  assert.deepEqual(await command('chiefIntakeSource',{event:copied.event}),{pack,thread,event:saved})
  assert.deepEqual(await command('chiefIntakeSend',takeFile),copied)

  const probe = await command('agent', {pack, name:'Probe', request:randomUUID(), role:'Fixture', avatar:'P', binding:{provider:'ollama',model:'fixture'}})
  const reviewer = project.one('select owner from threads where id=?',probe).owner
  const group = await command('group',{pack,members:[member,reviewer],request:randomUUID()})
  const groupEvent = project.event(group,null,member,'text',{text:'Only this group message was selected.'})
  project.event(group,null,reviewer,'text',{text:'Unselected group reply.'})
  const groupMessage = {pack,linkedMessage:{thread:group,event:groupEvent}}
  const groupPreview = await command('chiefIntakeOptions',groupMessage)
  const groupInput = {...groupMessage,key:randomUUID(),revision:groupPreview.revision}
  const groupDelivery = await command('chiefIntakeSend',groupInput)
  assert.deepEqual(await command('chiefIntakeSource',{event:groupDelivery.event}),{pack,thread:group,event:groupEvent})
  assert.match(linkedMessageContextForTask(center,groupDelivery.task,groupDelivery.thread),/Only this group message/)
  assert.doesNotMatch(linkedMessageContextForTask(center,groupDelivery.task,groupDelivery.thread),/Unselected group reply/)

  const groupUpload = await command('attachFiles',{pack,thread:group,key:randomUUID(),files:input.files})
  const groupFile = {pack,storedAttachment:{thread:group,event:groupUpload}}
  const groupFilePreview = await command('chiefIntakeOptions',groupFile)
  const groupFileDelivery = await command('chiefIntakeSend',{...groupFile,key:randomUUID(),revision:groupFilePreview.revision})
  assert.deepEqual(await command('chiefIntakeSource',{event:groupFileDelivery.event}),{pack,thread:group,event:groupUpload})

  const guestEvent = project.event(group,null,'guest:'+randomUUID(),'text',{
    text:'Selected outside agent reply.',guest:'River (outside agent)',
  })
  const guestPreview = await command('chiefIntakeOptions',{pack,linkedMessage:{thread:group,event:guestEvent}})
  assert.equal(guestPreview.quote.sender,'River (outside agent)')

  await command('groupSetArchived',{pack,thread:group,archived:true})
  await assert.rejects(command('chiefIntakeOptions',groupMessage),/selected message is unavailable/)
  await assert.rejects(command('chiefIntakeSend',{...groupInput,key:randomUUID()}),/selected message is unavailable/)
  await assert.rejects(command('chiefIntakeSource',{event:groupDelivery.event}),/original message is unavailable/)
  await assert.rejects(command('chiefIntakeOptions',groupFile),/selected attachment is unavailable/)
  await assert.rejects(command('chiefIntakeSource',{event:groupFileDelivery.event}),/original message is unavailable/)
  assert.deepEqual(await command('chiefIntakeSend',groupInput),groupDelivery)
})

test('Chief may attach the forwarded evidence to an eligible source-Pack assignment only', t => {
  const dir = mkdtempSync(join(tmpdir(),'wp-intake-assignment-'))
  const source = new Pack(dir,randomUUID(),'Source Pack')
  const other = new Pack(dir,randomUUID(),'Other Pack')
  const packs = new Set([source,other])
  const center = setupCommandCenter(dir,packs)
  t.after(() => {
    for (const pack of [source,other,center]) pack.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const binding = {provider:'ollama',model:'fixture'} as const
  const thread = source.agent('Anvil','Source','A',binding)
  const reviewer = source.agent('Probe','Reviewer','P',binding)
  const outside = other.agent('Keeper','Reviewer','K',binding)
  const member = (pack: Pack, thread: string) => pack.one('select owner from threads where id=?',thread).owner
  const event = source.event(thread,null,member(source,thread),'text',{text:'Selected evidence may be reviewed.'})
  source.event(thread,null,member(source,thread),'text',{text:'Neighboring confidential fixture'})
  const ref = {pack:source.id,linkedMessage:{thread,event}}
  const {revision} = chiefIntakeOptions(source,center,ref)!
  const receipt = chiefIntake(source,center,{...ref,revision,key:randomUUID(),text:'Ask Probe to check the selected material.',
    files:[{name:'selected.txt',bytes:Buffer.from('explicit selected material').toString('base64')}]})
  const lead = center.claim()!
  assert.equal(lead.id,receipt.task)
  const run = randomUUID()
  center.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,lead.thread,lead.id)
  const principal = agentPrincipal(center,lead,run)
  const input = {action:'dispatch',request:'Review the forwarded material.',criteria:'Report the visible evidence.',includeForwarded:true}
  assert.throws(()=>chiefStaff(center,principal,{...input,pack:other.id,member:member(other,outside)}),/source Pack/)
  assert.equal(other.one('select count(*) n from tasks').n,0)
  const dispatch = () => chiefStaff(center,principal,{...input,pack:source.id,member:member(source,reviewer)})
  const accepted = dispatch()
  assert.ok('assignment' in accepted && 'task' in accepted)
  assert.deepEqual(dispatch(),accepted)
  const prompt = linkedMessageContextForTask(source,accepted.task,reviewer)
  assert.match(prompt,/Selected evidence may be reviewed/)
  assert.doesNotMatch(prompt,/Neighboring confidential fixture/)
  const row = source.one("select body from events where task=? and kind='upload'",accepted.task)
  const file = JSON.parse(row.body).files[0]
  assert.equal(file.name,'selected.txt')
  assert.equal(Buffer.from(source.one('select bytes from chat_file_bytes where hash=?',file.hash).bytes).toString(),'explicit selected material')
  source.run("update tasks set state='completed' where id=?",accepted.task)
  source.event(reviewer,accepted.task,member(source,reviewer),'text',{text:'Selected material checked.'})
  center.run("update tasks set state='waiting_for_teammate' where id=?",lead.id)
  syncChiefReceipts(packs)
  const review = center.one('select r.receipts,t.thread from chief_review_turns r join tasks t on t.id=r.task where r.lead=?',lead.id)
  assert.equal(review.thread,receipt.thread)
  const [returned] = JSON.parse(review.receipts)
  assert.equal(returned.assignment,accepted.assignment)
  assert.equal(returned.task,accepted.task)
  assert.equal(returned.state,'completed')
})
