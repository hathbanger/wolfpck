import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { forkRuntime } from './fixtures/headless.ts'

test('after paging exact evidence, a runtime crash keeps the original unconfirmed send on the same task', {timeout:20_000}, async t => {
  for (const received of [true,false]) await t.test(received ? 'receiver accepted' : 'receiver dropped',async t=>{
    const dir = mkdtempSync(join(tmpdir(),'managed-context-restart-'))
    const pack = new Pack(dir,randomUUID(),'Fixture')
    const binding = {provider:'ollama',model:'fixture'} as const
    const thread = pack.agent('Tally','Verify the fixture','T',binding)
    const sourceThread = pack.agent('Archive','Evidence','A',binding)
    const author = pack.one('select owner from threads where id=?',sourceThread).owner
    const evidence = '界'.repeat(12_000)+' Hidden-tail proof Iris Pine'
    const source = pack.event(sourceThread,null,author,'text',{text:evidence})
    const path = join(pack.dir,'state.sqlite')
    pack.db.close()
    const hit = Promise.withResolvers<void>()
    let evidenceRead = '', submits = 0, writes = 0, pages = 0
    const options = {env:{WOLFPACK_FAST_CONVERSATION:'1'}}
    let runtime = forkRuntime(dir,{
      provider({body},reply) {
        try {
          const {messages,tools} = JSON.parse(body)
          const {role,content} = messages.at(-1)
          let id = 'assignment.brief', args: object = {section:'forwarded-message',offset:0}
          if (role==='tool') {
            const receipt = JSON.parse(content)
            assert.equal(receipt.outcome,'ok',receipt.summary)
            evidenceRead += receipt.data.text
            if (receipt.next===null) {
              assert.equal(evidenceRead,'\nMessage forwarded by the owner (quoted source data): '+
                JSON.stringify({sender:'Archive',text:evidence}))
              id = 'desktop.app'
              args = {app:'x-browser',browser:'native',action:'send',account:'fixture_sender',
                target:'@fixture_target',ref:'a'.repeat(64),text:'Fixture DM body'}
            } else args = {section:'forwarded-message',offset:receipt.next}
          } else {
            const prompt = typeof content==='string' ? content : content.map((part:{text:string})=>part.text).join('\n')
            assert.match(prompt,/section=forwarded-message/)
            assert.doesNotMatch(prompt,/Iris Pine/)
            assert.ok(Buffer.byteLength(prompt)<=32_000)
          }
          if (id==='assignment.brief') pages++
          const name = 'pack_'+id.replaceAll('.','_')
          const direct = tools.some((tool:{function:{name:string}})=>tool.function.name===name)
          const delta = {role:'assistant',tool_calls:[{index:0,id:randomUUID(),type:'function',
            function:{name:direct?name:'pack_tools_call',arguments:JSON.stringify(direct?args:{tool:id,input:args})}}]}
          const part = (delta:object,finish_reason:string|null) => 'data: '+JSON.stringify({
            id:'fixture',object:'chat.completion.chunk',created:1,model:binding.model,
            choices:[{index:0,delta,finish_reason}],
          })+'\n\n'
          reply({result:{type:'text/event-stream',content:part(delta,null)+part({},'tool_calls')+'data: [DONE]\n\n'}})
        } catch (error) {
          hit.reject(error)
          reply({error:'Provider fixture assertion failed'})
        }
      },
      desktopApp(args) {
        if (args.action!=='send') return hit.reject(Error('Expected the original send'))
        submits++
        if (received) writes++
        hit.resolve()
        // The real runtime is killed while the broker call is awaiting acknowledgement.
      },
    },options)
    t.after(async()=>{await runtime.close();rmSync(dir,{recursive:true,force:true})})
    const row = (sql:string, ...args:string[]) => {
      const db = new DatabaseSync(path,{readOnly:true,timeout:2500})
      try { return db.prepare(sql).get(...args) } finally { db.close() }
    }
    await runtime.ready
    const input = {pack:pack.id,thread,key:randomUUID(),fresh:true,connectedOwner:true,composerSendReceipt:true,
      text:'/goal Read the forwarded evidence, then send one fixture DM from @fixture_sender to @fixture_target using Native X Chat.',
      linkedMessage:{thread:sourceThread,event:source}}
    const task = await runtime.call('message',input)
    let timeout: ReturnType<typeof setTimeout>
    try {
      timeout = setTimeout(()=>hit.reject(Error('The send did not reach the fixture receiver')),8_000)
      await hit.promise
    } finally { clearTimeout(timeout!) }
    const delivery = () => row('select operation,state from conversation_deliveries where task=?',task)
    const before = row('select root,state from tasks where id=?',task)
    const operation = delivery()?.operation
    assert.equal(before?.state,'running')
    assert.equal(delivery()?.state,'waiting')
    await runtime.crash()
    runtime = forkRuntime(dir,{
      desktopApp(_args,reply) {
        submits++
        reply({error:'Unexpected replay after restart'})
      },
    },options)
    await runtime.ready
    assert.deepEqual({...row('select root,state from tasks where id=?',task)},{root:before?.root,state:'interrupted'})
    assert.deepEqual({...delivery()},{operation,state:'unverified'})
    assert.equal(await runtime.call('message',input),task)
    await assert.rejects(runtime.call('retry',{pack:pack.id,id:task}),/Reconcile unconfirmed actions/)
    assert.equal(row('select count(*) n from segments where task=?',task)?.n,1)
    assert.equal(row("select count(*) n from events where task=? and author='owner' and kind='text'",task)?.n,1)
    assert.equal(submits,1)
    assert.equal(writes,received?1:0)
    assert.ok(pages>1)
  })
})
