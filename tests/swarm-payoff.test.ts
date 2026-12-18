import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { goalForTask, registerOwnerGoal } from '../runtime/durable-goals.ts'
import { Engine } from '../runtime/engine.ts'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { terminalChat } from '../runtime/terminal-chat.ts'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { mount, tick } from '../runtime/toolkit/sources.ts'

const binding = {provider:'ollama',model:'fixture'} as const
const revision = 'release-' + randomUUID()
const status = 'passed-' + randomUUID()
const targetTask = 'Follow the linked release-target evidence and report its exact revision.'
const dependentTask = 'Look up the check result for the release target revision and report its exact status.'
const independentTask = 'Read the independent check result and report its exact status.'

// Both routes use the same deterministic provider behavior and granted evidence.
// A source read represents an actual indexed read, not an artificial sleep or token cost.
async function scenario(swarm: boolean, dependent: boolean, discoveryReads = 1, artifacts = false, targetFirst = false) {
  const base = realpathSync(mkdtempSync(join(tmpdir(),'swarm-payoff-')))
  const packs = join(base,'profile','packs'), workspace = join(base,'workspace')
  mkdirSync(packs,{recursive:true});mkdirSync(workspace)
  const targetPath = (index:number)=>index===0?'target.md':`target-${index}.md`
  for(let i=0;i<discoveryReads;i++) {
    writeFileSync(join(workspace,targetPath(i)),i+1<discoveryReads?`NEXT=${targetPath(i+1)}\n`:`TARGET=${revision}\n`)
  }
  writeFileSync(join(workspace,`${revision}.md`),`STATUS=${status}\n`)
  writeFileSync(join(workspace,'independent.md'),`STATUS=${status}\n`)
  const p = new Pack(packs,randomUUID(),'Release evidence fixture')
  try {
    saveWorkspace(p,'Release evidence fixture',resolveWorkspace({homebase:workspace},packs).settings)
    const source = await mount(p,workspace)
    await tick(p)
    const ref = (path:string) => ({source,path,hash:p.one('select hash from kit_files where source=? and path=?',source,path).hash})
    const leadThread = p.agent('Coordinator','Coordinate release evidence','C',binding)
    const targetThread = p.agent('Target','Find target revision','T',binding)
    const checkThread = p.agent('Check','Find check result','V',binding)
    const owner = (thread:string) => p.one('select owner from threads where id=?',thread).owner
    const lead = owner(leadThread), finder = owner(targetThread), checker = owner(checkThread)
    await toolkitCommand(p,'toolkitAccess',{member:lead,resource:'team.consult',enabled:true})
    const checkTask = dependent ? dependentTask : independentTask
    const criteria = `${targetTask} ${checkTask} Combine the two verified results and their worker attribution.`
    const text = `/goal ${swarm?'swarm: ':''}${criteria}`
    const goal = await terminalChat(p,leadThread,{action:'send',text,key:randomUUID()},async (action,args)=>{
      assert.equal(action,'message')
      return p.tx(()=>{
        const accepted=acceptConversationMessage(p,args.thread,args.key,args.text,{fresh:true,connectedOwner:true,teamMessages:true})
        assert.equal(accepted.worker,true)
        registerOwnerGoal(p,accepted.id,args.text)
        return accepted.id
      })
    })
    const root=p.one('select root from tasks where id=?',goal).root
    const measure = {sourceReads:0,targetReads:0,boardReads:0,boardPosts:0,boardWaits:0,artifactReads:0,artifactPosts:0,workerTurns:0,leadTurns:0,providerCalls:0,toolCalls:0,assessments:0,peerUsed:false}
    let task:ReturnType<Pack['claim']>, checkTurns=0
    let finderNote:string|undefined, consumedPeer:{task:string;note:string}|undefined
    const engine = ()=>new Engine(new Set([p]),async op=>{
      assert.equal(op,'provider');measure.providerCalls++
      return {type:'application/json',content:'{}'}
    },async input=>{
      const output=(text:string)=>({text,leaf:'fixture',id:'fixture',file:join(base,'fixture-session'),usage:undefined})
      if(input.instructions.includes('You are an independent completion assessor')) {
        measure.assessments++
        const assessment=JSON.parse(input.prompt)
        assert.equal(assessment.deliverable,`Target: ${revision}; Check: ${status}`)
        if(swarm) {
          const board=assessment.receipts.find((receipt:{tool:string})=>receipt.tool==='work.swarm_read')
          assert.equal(board.data.notes.length,2)
          assert.equal(board.data.replies.length,2)
        }
        await input.request('{}')
        return output(JSON.stringify({verdict:'met',evidence:assessment.receipts.map((receipt:{id:string})=>receipt.id)}))
      }
      input.opened?.(join(base,'fixture-session'),randomUUID())
      await input.request('{}')
      const call=async (tool:string,args:Record<string,unknown>={})=>{
        const native='pack_'+tool.replaceAll('.','_')
        const direct=input.tools!.find(candidate=>candidate.name===native)
        const selected=direct ?? input.tools!.find(candidate=>candidate.name==='pack_tools_call')
        assert.ok(selected,native)
        measure.toolCalls++
        const response=await selected.execute(randomUUID(),direct?args:{tool,input:args},input.signal,undefined,{} as never)
        const packet=response.content[0]
        assert.equal(packet.type,'text')
        const result=JSON.parse(packet.type==='text'?packet.text:'')
        assert.equal(result.outcome,'ok',result.summary)
        return result.data
      }
      const read=async(path:string)=>{
        measure.sourceReads++
        if(path==='target.md'||/^target-\d+\.md$/.test(path))measure.targetReads++
        return String((await call('source.read',ref(path))).text)
      }
      const discoverTarget=async()=>{
        let path='target.md'
        for(let i=0;i<discoveryReads;i++) {
          const evidence=await read(path)
          const target=evidence.match(/TARGET=([^\s]+)/)?.[1]
          if(target)return target
          const next=evidence.match(/NEXT=([^\s]+)/)?.[1]
          assert.ok(next,`No next reference in ${path}`)
          path=next
        }
        assert.fail('Evidence chain did not reach its target')
      }
      const readBoard=async()=>{measure.boardReads++;return call('work.swarm_read')}
      if(task!.owner===lead) {
        if(++measure.leadTurns===1) {
          const targetAssignment={member:finder,useOwnerRequest:true,success:targetTask,focus:'fact'}
          const checkAssignment={member:checker,useOwnerRequest:true,success:checkTask,focus:'fact'}
          const [primary,secondary]=targetFirst?[targetAssignment,checkAssignment]:[checkAssignment,targetAssignment]
          await call('team.consult',{...primary,additional:[secondary]})
          return output('Investigating both lanes')
        }
        let targetAnswer:string|undefined, checkAnswer:string|undefined
        if(swarm) {
          const board=await readBoard()
          assert.equal(board.replies.length,2)
          assert.deepEqual(board.notes.map((note:{body:string})=>note.body).sort(),[revision,status].sort())
          targetAnswer=board.replies.find((reply:{author:string})=>reply.author===finder)?.text
          checkAnswer=board.replies.find((reply:{author:string})=>reply.author===checker)?.text
        } else {
          const packed=input.prompt.match(/Specialist replies \(quoted evidence in assignment order\): (\[.*?\])\nContinue/s)?.[1]
          assert.ok(packed,'Ordinary lead received attributed specialist replies')
          const replies=JSON.parse(packed) as {specialist:string;answer:string}[]
          targetAnswer=replies.find(reply=>reply.specialist==='Target')?.answer
          checkAnswer=replies.find(reply=>reply.specialist==='Check')?.answer
        }
        assert.equal(targetAnswer,revision)
        assert.equal(checkAnswer,status)
        return output(`Target: ${targetAnswer}; Check: ${checkAnswer}`)
      }
      measure.workerTurns++
      if(task!.owner===finder) {
        const found=await discoverTarget()
        assert.equal(found,revision)
        if(swarm) {
          measure.boardPosts++
          const posted=await call('work.swarm_post',{key:'target',body:found,mentions:dependent?[checker]:[]})
          finderNote=posted.id
        } else if(artifacts) {
          measure.artifactPosts++
          await call('work.artifact_publish',{key:'target',title:'Release target evidence',body:found})
        }
        return output(found!)
      }
      checkTurns++
      let path='independent.md'
      if(dependent) {
        let target:string|undefined
        if(swarm) {
          const board=await readBoard()
          const finding=board.notes.find((note:{author:string})=>note.author===finder)
          if(!finding) {
            assert.equal(checkTurns,1)
            measure.boardWaits++
            assert.equal((await call('work.swarm_wait')).waiting,true)
            return output('Waiting for exact target revision')
          }
          assert.equal(finding.id,finderNote)
          assert.equal(finding.body,revision)
          consumedPeer={task:task!.id,note:finding.id}
          target=finding.body
          measure.peerUsed=true
        } else if(artifacts) {
          measure.artifactReads++
          const list=await call('work.artifact_read')
          const finding=list.artifacts.find((artifact:{author:string})=>artifact.author===finder)
          if(finding) {
            measure.artifactReads++
            target=(await call('work.artifact_read',{id:finding.id})).body
            measure.peerUsed=true
          } else target=await discoverTarget()
        } else target=await discoverTarget()
        assert.equal(target,revision)
        path=`${target}.md`
      }
      const found=(await read(path)).match(/STATUS=([^\s]+)/)?.[1]
      assert.equal(found,status)
      if(swarm){measure.boardPosts++;await call('work.swarm_post',{key:'check',body:found})}
      return output(found!)
    })
    const deliver=()=>{
      const sent=new Set<string>()
      for(let i=0;i<16;i++) {
        const row=p.rows("select id,body from outbox where state='queued' order by rowid").find(row=>!sent.has(row.id))
        if(!row)return
        sent.add(row.id)
        const envelope=JSON.parse(row.body), peer='fixture-'+envelope.from
        p.run('update agents set peer=? where id=?',peer,envelope.from)
        p.receive(envelope.to,peer,envelope)
      }
      assert.fail('Outbox did not settle')
    }
    for(let turns=0;(task=p.claim());turns++) {
      assert.ok(turns<12,'Fixture did not settle')
      await engine().run(p,task,new AbortController())
      assert.deepEqual(p.rows("select body from events where task=? and kind='error'",task.id),[])
      deliver()
    }
    assert.equal(p.one('select state from tasks where id=?',goal).state,'completed')
    assert.equal(goalForTask(p,goal)?.state,'done')
    assert.equal(p.one('select count(*) n from tasks where root=? and parent=? and state=\'completed\'',root,goal).n,2)
    const receipts=p.rows('select w.task,w.note from swarm_wakes w join swarm_workers s on s.task=w.task where s.root=? and w.consumed=1',root)
    if(swarm && dependent) {
      assert.ok(consumedPeer)
      assert.equal(p.one('select member from swarm_workers where task=?',consumedPeer.task).member,checker)
      assert.deepEqual(receipts.map(receipt=>({...receipt})),[consumedPeer])
    }
    return {...measure,wakes:receipts.length}
  } finally {p.db.close();rmSync(base,{recursive:true,force:true})}
}

test('swarm collaboration reuses one peer discovery while independent work incurs board overhead',async t=>{
  const ordinary=await scenario(false,true)
  const swarm=await scenario(true,true)
  const ordinaryDeep=await scenario(false,true,8)
  const swarmDeep=await scenario(true,true,8)
  const artifactOverlap=await scenario(false,true,8,true)
  const artifactReady=await scenario(false,true,8,true,true)
  const ordinaryControl=await scenario(false,false)
  const swarmControl=await scenario(true,false)
  assert.equal(ordinary.targetReads,2)
  assert.equal(swarm.targetReads,1)
  assert.equal(ordinary.sourceReads-swarm.sourceReads,1)
  assert.equal(swarm.peerUsed,true)
  assert.equal(swarm.wakes,1)
  assert.equal(swarm.boardWaits,1)
  assert.equal(swarm.workerTurns,ordinary.workerTurns+1)
  assert.equal(ordinaryDeep.targetReads,16)
  assert.equal(swarmDeep.targetReads,8)
  assert.equal(ordinaryDeep.sourceReads-swarmDeep.sourceReads,8)
  assert.equal(ordinaryDeep.toolCalls-swarmDeep.toolCalls,2)
  assert.equal(swarmDeep.peerUsed,true)
  assert.equal(swarmDeep.wakes,1)
  assert.equal(artifactOverlap.sourceReads,ordinaryDeep.sourceReads)
  assert.equal(artifactOverlap.peerUsed,false)
  assert.equal(artifactReady.sourceReads,swarmDeep.sourceReads)
  assert.equal(artifactReady.peerUsed,true)
  assert.ok(artifactReady.toolCalls<swarmDeep.toolCalls)
  assert.equal(ordinaryControl.sourceReads,swarmControl.sourceReads)
  assert.equal(swarmControl.peerUsed,false)
  assert.equal(swarmControl.wakes,0)
  assert.ok(swarmControl.toolCalls>ordinaryControl.toolCalls)
  t.diagnostic(JSON.stringify({ordinary,swarm,ordinaryDeep,swarmDeep,artifactOverlap,artifactReady,ordinaryControl,swarmControl}))
})
