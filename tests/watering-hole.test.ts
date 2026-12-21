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
    assert.equal((await room('close',opened.page)).open,false)
    await assert.rejects(room(...args))
  } finally {
    restarted.child.kill('SIGTERM')
    await exited(restarted.child)
  }
})
