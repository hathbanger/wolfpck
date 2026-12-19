import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { Engine } from '../runtime/engine.ts'
import { intakeMessage } from '../runtime/intake-links.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, bindDiagnostics, invoke } from '../runtime/toolkit/host.ts'

const binding = {provider:'ollama',model:'fixture'} as const
const tail = 'The exact answer is Cedar Lantern.'
const message = 'Read the forwarded evidence, then send one fixture DM from @fixture_sender to @fixture_target via native X Chat.'
const send = {app:'x-browser',browser:'native',action:'send',account:'fixture_sender',
  target:'@fixture_target',ref:'a'.repeat(64),text:'Fixture DM body'}
const evidencePrefix = 'Message forwarded by the owner (quoted source data): '
function toolResponse(name: string, input: object) {
  const part = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
    id: 'fixture', object: 'chat.completion.chunk', created: 1, model: binding.model,
    choices: [{index:0,delta,finish_reason}],
  }) + '\n\n'
  return {type:'text/event-stream',content:
    part({role:'assistant',tool_calls:[{index:0,id:randomUUID(),type:'function',
      function:{name,arguments:JSON.stringify(input)}}]},null) +
    part({},'tool_calls') + 'data: [DONE]\n\n'}
}

for (const delivered of [true,false]) {
  test('paged context and an unconfirmed DM stay on one task across restart (receiver '+(delivered?'accepted':'did not accept')+')',async t=>{
    const dir = mkdtempSync(join(tmpdir(),'managed-context-'))
    const packId = randomUUID()
    let pack = new Pack(dir, packId, 'Fixture')
    t.after(() => {
      bindDiagnostics(async()=>[])
      pack.db.close()
      rmSync(dir,{recursive:true,force:true})
    })
    const thread = pack.agent('Tally','Read and deliver evidence','T',binding)
    const sourceThread = pack.agent('Archivist','Fixture source','A',binding)
    const author = pack.one('select owner from threads where id=?',sourceThread).owner
    const header = '\n'+evidencePrefix+JSON.stringify({sender:'Archivist',text:''}).slice(0,-2)
    const text = 'x'.repeat(999-header.length)+'😀'+'界'.repeat(12_000)+tail
    const source = pack.event(sourceThread,null,author,'text',{text})
    pack.event(sourceThread,null,author,'text',{text:'Unselected private record Red Poppy'})
    const quote = intakeMessage(pack,{thread:sourceThread,event:source})!
    const taskId = pack.message(thread,message,true,undefined,false,undefined,undefined,quote)
    trackConversationWork(pack,thread,taskId,message)
    const task = pack.claim()!
    const controller = new AbortController()
    let submitted = 0, received = 0, requests = 0, assembled = ''
    let replayRejected = false
    let phase: 'read' | 'guess' | 'revoked' | 'send' | 'repeat' = 'read'
    bindDiagnostics(async (operation,input) => {
      assert.equal(operation,'desktopApp')
      assert.equal(input.action,'send')
      submitted++
      if (delivered) received++
      throw Error('Fixture acknowledgement was lost.')
    })
    const engine = new Engine(new Set([pack]), async (operation,args) => {
      assert.equal(operation,'provider')
      const request = JSON.parse(args.body)
      const call = (id: string, input: object) => {
        const name = 'pack_'+id.replaceAll('.','_')
        return request.tools.some((tool: {function:{name:string}}) => tool.function.name===name)
          ? toolResponse(name,input) : toolResponse('pack_tools_call',{tool:id,input})
      }
      const last = request.messages.at(-1)
      if (++requests===1) {
        const input = JSON.stringify(last.content)
        assert.ok(Buffer.byteLength(input)<32_000)
        assert.ok(input.includes(message))
        assert.ok(input.includes('section=forwarded-message'))
        assert.ok(!input.includes(tail))
        return call('assignment.brief',{section:'forwarded-message',offset:0})
      }
      assert.equal(last.role,'tool')
      const result = JSON.parse(last.content)
      switch (phase) {
        case 'read':
          assert.equal(result.outcome,'ok',result.summary)
          if (!assembled) assert.equal(result.data.next,999,'a page ends before the emoji')
          assembled += result.data.text
          if (result.next!==null) return call('assignment.brief',{section:'forwarded-message',offset:result.next})
          assert.equal(assembled,'\n'+evidencePrefix+JSON.stringify({sender:'Archivist',text}))
          assert.ok(!assembled.includes('Red Poppy'))
          phase = 'guess'
          return call('assignment.brief',{section:'other-thread'})
        case 'guess':
          assert.equal(result.outcome,'denied')
          assert.equal(result.data,null)
          pack.run('insert into hidden_messages values(?)',source)
          phase = 'revoked'
          return call('assignment.brief',{section:'forwarded-message'})
        case 'revoked':
          assert.equal(result.outcome,'denied')
          assert.equal(result.data,null)
          phase = 'send'
          return call('desktop.app',send)
        case 'send':
          assert.equal(result.outcome,'unknown',result.summary)
          phase = 'repeat'
          return call('desktop.app',send)
        case 'repeat':
          assert.equal(result.outcome,'conflict',result.summary)
          replayRejected = true
          controller.abort(new Error('Restart fixture after the lost acknowledgement'))
          throw controller.signal.reason
      }
    })
    await engine.run(pack,task,controller)
    const row = () => pack.one('select operation,state from conversation_deliveries where task=?',taskId)
    assert.ok(replayRejected,'the resumed send attempt must be rejected before reaching the receiver')
    assert.equal(row().state,'unverified')
    const attempt = row().operation
    const segment = pack.one('select manifest from segments where task=?',taskId)
    const budget = JSON.parse(segment.manifest).inputBudget
    assert.equal(budget.recovery,'paged')
    assert.ok(budget.originalBytes>32_000)
    assert.ok(budget.actualBytes<=32_000)
    assert.equal(pack.one('select count(*) n from segments where task=?',taskId).n,1)
    assert.equal(pack.one("select count(*) n from events where task=? and author='owner' and kind='text'",taskId).n,1)
    const rootBefore = pack.one('select requests,budget_windows from roots where id=?',task.root)
    assert.equal(rootBefore.requests,requests)
    pack.db.close()
    pack = new Pack(dir,packId,'Fixture')
    assert.deepEqual({...row()},{operation:attempt,state:'unverified'})
    assert.deepEqual(pack.one('select requests,budget_windows from roots where id=?',task.root),rootBefore)
    assert.throws(()=>pack.retry(taskId),/Reconcile unconfirmed actions/)
    assert.equal(pack.one('select root from tasks where id=?',taskId).root,task.root)
    assert.equal(submitted,1)
    assert.equal(received,delivered?1:0)

    // Another live run in the same chat cannot request the first task's context.
    const unrelated = pack.message(thread,'Check the fixture status.',true)
    const nextTask = pack.claim()!
    assert.equal(nextTask.id,unrelated)
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,unrelated,'{}')
    const denied = await invoke(pack,agentPrincipal(pack,nextTask,run),'assignment.brief',{section:'forwarded-message'})
    assert.equal(denied.outcome,'denied')
    assert.equal(denied.data,null)
  })
}

test('paging an explicitly selected reply preserves its access restrictions',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'managed-context-reply-'))
  const pack = new Pack(dir,randomUUID(),'Fixture')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = pack.agent('Tally','Read the selected reply','T',binding)
  const prior = pack.message(thread,'Record the private fixture.',true)
  const priorTask = pack.claim()!
  const priorRun = randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',
    priorRun,thread,prior,JSON.stringify({privatePeerReply:true}))
  const quote = pack.event(thread,prior,priorTask.owner,'text',{
    segment:priorRun,text:'Protected source. '+'界'.repeat(12_000),
  })
  pack.finish(priorTask,'completed')
  const id = pack.message(thread,'Read the explicitly selected reply.',true,undefined,false,undefined,quote)
  let calls = 0
  const engine = new Engine(new Set([pack]),async (_op,{body})=>{
    const {messages,tools} = JSON.parse(body)
    const last = messages.at(-1)
    if (++calls===1) {
      assert.match(JSON.stringify(last.content),/section=selected-reply/)
      return tools.some((tool:{function:{name:string}})=>tool.function.name==='pack_assignment_brief')
        ? toolResponse('pack_assignment_brief',{section:'selected-reply'})
        : toolResponse('pack_tools_call',{tool:'assignment.brief',input:{section:'selected-reply'}})
    }
    const result = JSON.parse(last.content)
    assert.equal(result.outcome,'ok',result.summary)
    assert.match(result.data.text,/^Protected source\./)
    const delta = {role:'assistant',content:'Read the exact selected evidence.'}
    const part = (delta:object,finish_reason:string|null) => 'data: '+JSON.stringify({
      id:'fixture',object:'chat.completion.chunk',created:1,model:binding.model,
      choices:[{index:0,delta,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:part(delta,null)+part({},'stop')+'data: [DONE]\n\n'}
  })
  await engine.run(pack,pack.claim()!,new AbortController())
  assert.equal(pack.one('select state from tasks where id=?',id).state,'completed')
  assert.equal(pack.one("select json_extract(manifest,'$.privatePeerReply') hidden from segments where task=?",id).hidden,1)
  assert.equal(calls,2)
})

test('current direct owner directive is recoverable as a paginated assignment brief without a builder setup', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'assignment-brief-'))
  const p=new Pack(dir,randomUUID(),'Brief fixture')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=p.agent('Rivet','Support','R',binding)
  const member=p.one('select owner from threads where id=?',thread).owner
  const old=p.message(thread,'Unrelated previous private request',true)
  p.run("update tasks set state='completed' where id=?",old)
  const directive='Review the attached issue and report the exact finding. '+ 'a'.repeat(4100)
  const id=p.message(thread,directive,true), task=p.claim()!
  assert.equal(task.id,id)
  const run=randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,thread,id)
  const principal=agentPrincipal(p,task,run)
  const ownerEvent=p.one("select id from events where task=? and author='owner' and kind='text'",id).id
  p.event(thread,id,'system','text',{text:'Unrelated generated message'})
  const first=await invoke(p,principal,'assignment.brief',{})
  assert.equal(first.outcome,'ok',first.summary)
  assert.match(first.summary,/no Pack builder assignment brief/)
  const data=first.data as any
  assert.equal(data.next,4000)
  assert.deepEqual(data.origin,{task:id,thread,events:[{id:ownerEvent,author:'owner'}]})
  const next=await invoke(p,principal,'assignment.brief',{offset:data.next})
  assert.equal(next.outcome,'ok',next.summary)
  assert.equal(data.text+(next.data as any).text,directive)
  assert.equal((next.data as any).next,null)
  assert.doesNotMatch(data.text,/Unrelated previous|Unrelated generated/)
  p.run('insert into hidden_messages values(?)',ownerEvent)
  const hidden=await invoke(p,principal,'assignment.brief',{})
  assert.equal(hidden.outcome,'setup_required')
  assert.doesNotMatch(hidden.summary,/attached issue/)
  const newer=randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",newer,thread,id)
  const stale=await invoke(p,principal,'assignment.brief',{})
  assert.equal(stale.outcome,'stale')
})
