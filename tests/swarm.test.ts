import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerOwnerGoal, goalForTask } from '../runtime/durable-goals.ts'
import { Engine } from '../runtime/engine.ts'
import { IncompleteAccountTurn } from '../runtime/account-errors.ts'
import { Pack } from '../runtime/store.ts'
import { swarmStatus } from '../runtime/swarm-state.ts'
import { terminalChat } from '../runtime/terminal-chat.ts'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { consultationBrief } from '../runtime/goal-consultation.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { notebook, saveMemory } from '../runtime/private-memory.ts'
import { editWorking, workingHead } from '../runtime/working-note.ts'

test('explicit swarm coordination keeps output constraints shareable and preserves actual privacy instructions',()=>{
  const objective='Have each member work independently and return their result alone, then combine the findings.'
  assert.equal(consultationBrief('/goal swarm: '+objective,'Coordinator'),objective)
  for (const instruction of ['Keep this private.', 'Do not contact anyone.', 'Work alone.'])
    assert.equal(consultationBrief('/goal swarm: '+instruction+' '+objective,'Coordinator'),undefined)
})

for (const mentionBeforeFailure of [false,true])
test(`terminal swarm isolates private history and recovers a mention ${mentionBeforeFailure?'before':'after'} incomplete provider turn`, async t=>{
  const started = performance.now()
  const dir = mkdtempSync(join(tmpdir(),'pack-swarm-')), pack = randomUUID()
  let p = new Pack(dir,pack,'Swarm fixture')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const binding = {provider:'ollama',model:'fixture'} as const
  const thread = p.agent('Coordinator','Put together the result','C',binding)
  const first = p.agent('First','Find the first clue','F',binding)
  const second = p.agent('Second','Find the second clue','S',binding)
  const member = (id:string) => p.one('select owner from threads where id=?',id).owner
  const a = member(first), b = member(second), lead = member(thread)
  await toolkitCommand(p,'toolkitAccess',{member:lead,resource:'team.consult',enabled:true})
  const priorRequest = 'Earlier owner topic '+randomUUID()
  const priorReply = 'Earlier recipient-only reply '+randomUUID()
  const notebookText = 'Private notebook '+randomUUID(), workingText = 'Private working note '+randomUUID()
  const oldFile = join(dir,'private-provider-session'), oldNative = randomUUID()
  writeFileSync(oldFile, priorReply)
  saveMemory(p,lead,notebook(p,lead).id,notebookText)
  const privateEngine = (checking: boolean) => new Engine(new Set([p]),async ()=>({type:'application/json',content:'{}'}),async input=>{
    assert.ok(input.prompt.includes(notebookText))
    if (checking) for (const marker of [priorRequest,priorReply,workingText]) assert.ok(input.prompt.includes(marker),marker)
    input.opened?.(oldFile,oldNative)
    await input.request('{}')
    return {text:checking?'Private context is still available.':priorReply,leaf:'fixture',id:oldNative,file:oldFile,usage:undefined}
  })
  const priorTask = p.message(thread,priorRequest)
  await privateEngine(false).run(p,p.claim()!,new AbortController())
  p.run("update segments set manifest=json_set(manifest,'$.privatePeerReply',1) where task=?",priorTask)
  assert.equal(p.one('select file from threads where id=?',thread).file,oldFile)
  editWorking(p,lead,workingHead(p,lead).id,workingText)
  const text = '/goal swarm: Combine both exact worker clues into one verified answer.'
  const goal = await terminalChat(p,thread,{action:'send',text,key:randomUUID()},async (action,args)=>{
    assert.equal(action,'message')
    assert.equal(args.connectedOwner,true)
    return p.tx(()=>{
      const accepted = acceptConversationMessage(p,args.thread,args.key,args.text,{fresh:true,connectedOwner:true,teamMessages:true})
      assert.equal(accepted.worker,true)
      registerOwnerGoal(p,accepted.id,args.text)
      return accepted.id
    })
  })
  const root = p.one('select root from tasks where id=?',goal).root
  assert.notEqual(root,p.one('select root from tasks where id=?',priorTask).root)
  assert.equal(p.one('select lead from swarm_sessions where root=?',root).lead,goal)
  const clueA = 'A-'+randomUUID(), clueB = 'B-'+randomUUID()
  const token = randomUUID()
  const secondTask = ()=>p.one('select task from swarm_workers where member=?',b).task
  let task: ReturnType<Pack['claim']>, assessments=0, providerCalls=0, toolCalls=0, aTurns=0, bTurns=0, leadTurns=0
  let secondNote:string|undefined
  const engine = ()=>new Engine(new Set([p]),async op=>{
    assert.equal(op,'provider');providerCalls++
    return {type:'application/json',content:'{}'}
  },async input=>{
    const output = (text:string)=>({text,leaf:'fixture',id:'fixture',file:join(dir,'fixture-session'),usage:undefined})
    for (const marker of [priorRequest,priorReply,notebookText,workingText,oldNative,oldFile])
      assert.ok(!JSON.stringify([input.prompt,input.instructions,input.file]).includes(marker),marker)
    if (input.instructions.includes('You are an independent completion assessor')) {
      assessments++
      assert.ok(!input.tools?.length)
      const prompt = JSON.parse(input.prompt)
      assert.equal(prompt.criteria,'Combine both exact worker clues into one verified answer.')
      assert.deepEqual(prompt.receipts.find((r:{tool:string})=>r.tool==='work.swarm_read').data.notes.map((n:{body:string})=>n.body),[clueA,clueB])
      const received = prompt.receipts.find((r:{tool:string})=>r.tool==='work.swarm_read').data.replies
      assert.deepEqual(received.map((reply:{text:string})=>reply.text).sort(),[clueA,clueB].sort())
      assert.equal(new Set(received.map((reply:{id:string})=>reply.id)).size,2)
      assert.equal(prompt.deliverable,`${clueA} + ${clueB}`)
      await input.request('{}')
      return output(JSON.stringify({verdict:'met',evidence:prompt.receipts.map((r:{id:string})=>r.id)}))
    }
    input.opened?.(join(dir,'fixture-session'),randomUUID())
    await input.request('{}')
    const call = async (id:string,args:Record<string,unknown> = {},outcome='ok')=>{
      const direct = input.tools!.find(tool=>tool.name===id)
      assert.ok(direct,id+' missing from direct tools')
      toolCalls++
      const response = await direct.execute(randomUUID(),args,input.signal,undefined,{} as never)
      const packet = response.content[0]
      assert.equal(packet.type,'text')
      const result = JSON.parse(packet.type==='text'?packet.text:'')
      assert.equal(result.outcome,outcome,result.summary)
      return result.data
    }
    if (task!.owner===lead && ++leadTurns===1) {
      assert.equal(input.file,undefined)
      assert.equal(input.dir,join(p.dir,'native',goal))
      assert.ok(input.prompt.includes(text))
      await call('pack_team_consult',{member:a,useOwnerRequest:true,success:'Provide first exact clue',focus:'fact',tier:'light',additional:[{member:b,useOwnerRequest:true,success:'Provide second exact clue',focus:'fact'}]})
      return output('Delegated')
    }
    if (task!.owner===a && ++aTurns===1) {
      assert.equal(input.binding.model,binding.model)
      assert.equal(task!.criteria,'Provide first exact clue')
      assert.match(task!.input,/Your assigned swarm deliverable is: Provide first exact clue/)
      return output('I finished checking the clue.')
    }
    if (task!.owner===a && aTurns===2) {
      assert.equal(input.binding.model,binding.model)
      await call('pack_work_swarm_post',{key:'outsider',body:'not shared',mentions:[randomUUID()]},'denied')
      await call('pack_work_swarm_post',{key:'outsider',body:'é'.repeat(600)},'denied')
      assert.match(p.one('select f.detail from toolkit_failures f join kit_activity k on k.id=f.invocation order by k.rowid desc limit 1').detail,/body is 1200 bytes and the limit is 1000/)
      assert.equal(p.one('select count(*) n from swarm_notes').n,0)
      const posted = await call('pack_work_swarm_post',{key:'First',body:clueA,mentions:[b]})
      const retried = await call('pack_work_swarm_post',{key:'first',body:clueA,mentions:[b]})
      assert.deepEqual([retried.id,retried.reused],[posted.id,true])
      assert.deepEqual(posted.wakes,[{member:b,status:'skipped_other_wait'}])
      assert.equal(p.one('select state from tasks where id=?',secondTask()).state,'waiting_for_event')
      p.continueTaskFromEvent(secondTask(),token,'Exact unrelated event')
      assert.equal((await call('pack_work_swarm_wait')).waiting,true)
      if (mentionBeforeFailure) {
        const waitingWorker=task
        await run(b)
        task=waitingWorker
      }
      throw new IncompleteAccountTurn('Codex stopped before returning a complete reply. Retry the task.')
    }
    if (task!.owner===b && ++bTurns===1) {
      assert.equal(input.binding.model,binding.model)
      assert.equal(task!.criteria,'Provide second exact clue')
      assert.match(task!.input,/Your assigned swarm deliverable is: Provide second exact clue/)
      const read = await call('pack_work_swarm_read')
      assert.deepEqual(read.notes.map((n:{body:string})=>n.body),[clueA])
      const post = {key:'second',body:clueB,mentions:[a,a]}
      const posted=await call('pack_work_swarm_post',post)
      secondNote=posted.id
      assert.deepEqual(posted.wakes,[{member:a,status:'queued'}])
      assert.equal((await call('pack_work_swarm_post',post)).reused,true)
      await call('pack_work_swarm_post',{...post,body:'changed'},'denied')
      return output('')
    }
    if (task!.owner===b) {
      assert.match(input.prompt,/final reply was empty/)
      const read = await call('pack_work_swarm_read')
      assert.deepEqual(read.notes.map((n:{body:string})=>n.body),[clueA,clueB])
      return output(clueB)
    }
    const read = await call('pack_work_swarm_read',task!.owner===a?{after:1}:{})
    assert.deepEqual(read.notes.map((n:{body:string})=>n.body),task!.owner===a?[clueB]:[clueA,clueB])
    return output(task!.owner===a?clueA:`${clueA} + ${clueB}`)
  })
  const take = (owner:string)=>{
    task=p.claim()!
    assert.equal(task?.owner,owner,JSON.stringify(p.rows('select owner,state,input from tasks')))
    return task
  }
  const run = async (owner:string)=>{
    const current = take(owner)
    await engine().run(p,current,new AbortController())
    const errors = p.rows("select body from events where task=? and kind='error'",current.id)
    assert.deepEqual(errors,[])
    return current.id
  }
  const deliver = ()=>{
    const sent = new Set<string>()
    for (let i=0;i<16;i++) {
      const row = p.rows("select id,body from outbox where state='queued' order by rowid").find(row=>!sent.has(row.id))
      if (!row) return
      sent.add(row.id)
      const envelope = JSON.parse(row.body)
      const peer = 'fixture-'+envelope.from
      p.run('update agents set peer=? where id=?',peer,envelope.from)
      p.receive(envelope.to,peer,envelope)
    }
    assert.fail('Outbox did not settle')
  }
  await run(lead)
  deliver()
  p.waitForTaskEvent(secondTask(),token)
  const worker = await run(a)
  assert.equal(p.one('select state from tasks where id=?',worker).state,'queued')
  assert.equal(p.one('select count(*) n from swarm_notes').n,0)
  assert.equal(await run(a),worker)
  assert.equal(p.one('select state from tasks where id=?',worker).state,mentionBeforeFailure?'queued':'waiting_for_event')
  if (!mentionBeforeFailure) await run(b)
  assert.equal(p.one('select state from tasks where id=?',secondTask()).state,'queued')
  assert.equal(p.one('select count(*) n from swarm_notes').n,2)
  assert.equal(assessments,0)
  p.db.close();p=new Pack(dir,pack)
  take(a)
  assert.equal(p.one('select consumed from swarm_wakes').consumed,0)
  p.db.close();p=new Pack(dir,pack)
  await run(a)
  assert.deepEqual(p.rows('select task,note,consumed from swarm_wakes').map(wake=>({...wake})),[{task:worker,note:secondNote,consumed:1}])
  await run(b)
  assert.equal(p.one('select state from tasks where id=?',secondTask()).state,'completed')
  deliver()
  await run(lead)
  assert.equal(assessments,1)
  assert.equal(goalForTask(p,goal)?.state,'done')
  assert.equal(p.one('select count(*) n from swarm_workers').n,2)
  assert.equal(p.one('select count(*) n from swarm_notes').n,2)
  assert.equal(p.one('select count(*) n from swarm_wakes').n,1)
  assert.match(swarmStatus(p,thread,goal)!,/verified/)
  assert.equal(swarmStatus(p,first,goal),undefined)
  assert.equal(p.claim(),undefined)
  const ordinary = p.message(thread,'Recall what we discussed earlier in this chat.')
  await privateEngine(true).run(p,p.claim()!,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',ordinary).state,'completed')
  t.diagnostic(JSON.stringify({wallMs:Math.round(performance.now()-started),goal,workers:p.rows('select task,member from swarm_workers order by rowid'),notes:p.rows('select id,task,author from swarm_notes order by rowid'),providerCalls,toolCalls,wakes:1,assessments}))
})
