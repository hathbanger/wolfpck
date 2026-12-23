import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {test} from 'node:test'
import {exited,launch,wolfpackd} from './fixtures/wolfpackd.ts'

test('Watering Hole CLI retries after a daemon restart and steers one Alpha assignment', {timeout:60000}, async t=>{
  const {root,command,server}=await wolfpackd(t)
  const pack=await command('createPack',{name:'Testing'})
  const cli=async (...args:string[])=>JSON.parse((await promisify(execFile)(process.execPath,
    [join(import.meta.dirname,'../server/ctl.ts'),'--root',root,'--json',...args,'--pack',pack],{timeout:15000})).stdout)
  await command('pause',{pack,paused:true})
  const lead=await cli('agent','create','--name','Ash','--role','Fixture','--provider','ollama','--model','fixture')
  const agent=(await cli('agent','list')).find((a:{thread:string})=>a.thread===lead.thread)
  await command('packAlphaSet',{pack,member:agent.id})
  const room=(...args:string[])=>cli('watering-hole',...args)
  await assert.rejects(room('send','--text','Before opening'))
  const opened=await room('open','--agent','Ash')
  assert.equal(opened.thread,lead.thread)
  await assert.rejects(room('send','--agent','Unexpected','--text','Wrong Alpha'))
  const args=['send','--agent','Ash','--request',randomUUID(),'--as','Build helper','--text','Review the new control']
  const first=await room(...args)
  assert.equal(first.thread,opened.thread)
  server.child.kill('SIGTERM')
  await exited(server.child)
  const restarted=launch(root)
  try {
    await restarted.listening
    assert.deepEqual(await room(...args),first)
    const update=['send',first.task,'--request',randomUUID(),'--as','Build helper','--text','Check iPhone too']
    const second=await room(...update)
    assert.equal(second.task,first.task)
    assert.equal(second.revision,first.revision+1)
    assert.deepEqual(await room(...update),second)
    assert.equal((await room('read',first.task)).event,second.event)
    assert.equal((await room('read')).messages.length,0)
    const snapshot=await cli('snapshot','--history','full')
    const messages=snapshot.events.filter((e:any)=>e.task===first.task && e.body.wateringHole)
    assert.deepEqual(messages.map((e:any)=>e.id),[first.event,second.event])
    assert.equal(messages[0].body.operator,'Watering Hole · Build helper')
    await assert.rejects(room('read',first.task,'--wait','--timeout','1'),
      (error:any)=>error.code===124 && JSON.parse(error.stdout).openWork===0)
    assert.equal((await room('close',opened.page)).open,false)
    await assert.rejects(room(...args))
  } finally {
    restarted.child.kill('SIGTERM')
    await exited(restarted.child)
  }
})

test('an iPhone owner follow-up quotes the shared post exactly once without sending work or posting to the room',async t=>{
  const {Pack}=await import('../runtime/store.ts')
  const {viewerAuthStore}=await import('../server/viewer-auth/store.ts')
  const {pageInteract}=await import('../runtime/page-interactions.ts')
  const {root,command}=await wolfpackd(t)
  const pack=await command('createPack',{name:'Design'})
  await command('pause',{pack,paused:true})
  const thread=await command('agent',{pack,request:randomUUID(),name:'Ash',role:'Design',avatar:'A',binding:{provider:'ollama',model:'fixture'}})
  const db=new Pack(join(root,'packs'),pack,'Design')
  const auth=viewerAuthStore(join(root,'server'),()=>Buffer.alloc(32,7))
  t.after(()=>{db.db.close();auth.close()})
  const member=db.one('select owner from threads where id=?',thread).owner
  await command('packAlphaSet',{pack,member})
  const room=(operation:object)=>command('wateringHole',{pack,operation})
  const {page}=await room({action:'open'})
  auth.saveConfig({owner:['github:owner']})
  const {secret}=auth.createSession({provider:'github',subject:'1',login:'owner'})
  const identity=auth.session(secret)!
  await pageInteract(db,page,{ownerPage:false,owner:true,session:identity.id,viewer:identity.viewer},
    {action:'discuss',key:randomUUID(),text:'The secret message is “cobalt mountain”. Do not create a task.'},async()=>'Understood.')
  const before=await room({action:'read'})
  const args={pack,thread,client:'ios',key:randomUUID(),text:'What’s the secret message?'}
  const accepted=await command('message',args)
  assert.equal(accepted,args.key)
  assert.equal(await command('message',args),accepted)
  const snapshot=await command('snapshot',{pack,history:'full'})
  const replies=snapshot.events.filter((e:any)=>e.thread===thread && e.body.conversationTurn===accepted)
  assert.equal(replies.length,1)
  assert.equal(replies[0].author,member)
  assert.match(replies[0].body.text,/shared Watering Hole[\s\S]+> The secret message is “cobalt mountain”/)
  assert.equal(db.one('select count(*) n from conversation_turns where id=?',args.key).n,0)
  assert.equal(db.one('select count(*) n from tasks where thread=?',thread).n,0)
  assert.deepEqual(await room({action:'read'}),before)
})

test('a post made while the server drains for an update is accepted and survives the restart',{timeout:60000},async t=>{
  const {root,url,token,command,server}=await wolfpackd(t)
  const pack=await command('createPack',{name:'Testing'})
  const cli=async (...args:string[])=>JSON.parse((await promisify(execFile)(process.execPath,
    [join(import.meta.dirname,'../server/ctl.ts'),'--root',root,'--json',...args,'--pack',pack],{timeout:15000})).stdout)
  const lead=await cli('agent','create','--name','Ash','--role','Fixture','--provider','ollama','--model','fixture')
  const agent=(await cli('agent','list')).find((a:{thread:string})=>a.thread===lead.thread)
  await command('packAlphaSet',{pack,member:agent.id})
  await cli('watering-hole','open')
  const drain=await fetch(url+'/v1/desktop/command',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({action:'deploymentDrain',args:{mode:'begin'}})})
  assert.equal(drain.status,200)
  const send={action:'send',key:randomUUID(),as:'Dev',text:'New work'}
  await assert.rejects(command('wateringHole',{pack,operation:send}),/finishing active work/)
  const request=randomUUID()
  let heard=()=>{}
  const waiting=new Promise<void>(done=>{heard=done})
  const held=new Promise<any>((done,fail)=>{
    const child=execFile(process.execPath,[join(import.meta.dirname,'../server/ctl.ts'),'--root',root,'--json','watering-hole','send',
      '--as','Dev','--request',request,'--text','Start after the update','--pack',pack],{timeout:40000},
      (error,stdout)=>error ? fail(error) : done(JSON.parse(stdout)))
    child.stderr!.on('data',data=>{if (String(data).includes('Waiting for the server update')) heard()})
  })
  await Promise.race([waiting,held.then(()=>assert.fail('The assignment did not wait for the update'))])
  const operation={action:'say',key:randomUUID(),as:'Dev',text:'Can you hear me during the update?'}
  const posted=await command('wateringHole',{pack,operation})
  assert.equal(posted.messages.at(-1).question,operation.text)
  server.child.kill('SIGTERM')
  await exited(server.child)
  const restarted=launch(root)
  try {
    await restarted.listening
    const {messages}=await cli('watering-hole','read')
    assert.deepEqual(messages.map((m:{question:string;request:string})=>[m.question,m.request]),[[operation.text,posted.request]])
    const started=await held
    assert.equal(started.request,request)
    assert.deepEqual(await cli('watering-hole','send','--as','Dev','--request',request,'--text','Start after the update'),started)
  } finally {
    restarted.child.kill('SIGTERM')
    await exited(restarted.child)
  }
})
