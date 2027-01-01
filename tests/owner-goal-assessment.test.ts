import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { continueOwnerGoal, goalForTask, registerOwnerGoal } from '../runtime/durable-goals.ts'
import { Engine } from '../runtime/engine.ts'
import { Pack } from '../runtime/store.ts'
import { packQuery, packSchema } from '../runtime/pack-query.ts'

test('Engine goal turn rejects a worker claim, goes back for its own evidence without a watch and closes on new scoped evidence after reopen', async t=>{
  const dir = mkdtempSync(join(tmpdir(),'owner-goal-assessment-')), packId = randomUUID()
  let p = new Pack(dir,packId,'Goal assessment')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread = p.agent('Verifier','Verify task evidence. Use dry humor at 30%.','V',{provider:'ollama',model:'fixture'})
  const request = '/goal Verify this Pack has exactly one running task.'
  const goal = p.tx(()=>{
    const id = p.message(thread,request)
    registerOwnerGoal(p,id,request)
    return id
  })
  let turn = 0, workers = 0, assessments = 0
  let readId = ''
  const run = async()=>{
    const engine = new Engine(new Set([p]),async (op)=>{
      assert.equal(op,'provider')
      return {type:'application/json',content:'{}'}
    },async input=>{
      const output = (text:string)=>({text,leaf:'fixture-leaf',id:'fixture',file:join(dir,'fixture-session'),usage:undefined})
      if (input.instructions.includes('You are an independent completion assessor')) {
        assessments++
        assert.ok(!input.tools?.length)
        const prompt = JSON.parse(input.prompt)
        await assert.rejects(packQuery(p,'select hex(bytes) from durable_goal_receipts'),/authorized read-only query/)
        assert.throws(()=>packSchema(p,'durable_goal_receipts'),/unavailable/)
        assert.equal(prompt.criteria,'Verify this Pack has exactly one running task.')
        assert.doesNotMatch(input.prompt,/WORKER-CLAIM/)
        assert.equal(prompt.receipts[0].id,readId)
        if (turn===2) assert.equal(prompt.deliverable,'I submitted the fixture evidence.')
        assert.match(prompt.receipts[0].input.sql,turn===1 ? /select 1 as n/ : /select count\(\*\) as n from tasks/)
        assert.equal(prompt.receipts[0].data.rows.length,1)
        await new Promise(resolve=>setTimeout(resolve,10))
        input.signal?.throwIfAborted()
        await input.request('{}')
        return output(JSON.stringify({verdict:turn===1?'waiting':'met',evidence:[readId],
          ...(turn===1 && {missing:'The query selected a literal.',check:'Count the running rows.'})}))
      }
      assert.match(input.instructions,/Use dry humor at 30%/)
      assert.doesNotMatch(input.instructions,/Outcome: \.\.\.|identify any unconfirmed actions|Otherwise report what remains|what remains unchanged/)
      workers++
      input.opened?.(join(dir,'fixture-session'),randomUUID())
      await input.request('{}')
      const query = input.tools!.find(tool=>tool.name==='pack_pack_query')!
      await query.execute('query-'+turn,{sql:turn===1?'select 1 as n':"select count(*) as n from tasks where state='running'"},input.signal,undefined,{} as never)
      readId = p.one("select id from kit_activity where tool='pack.query' and outcome='ok' order by rowid desc limit 1").id
      const proof = input.tools!.find(tool=>tool.name==='pack_work_proof')!
      if (turn===1) await proof.execute('proof-'+turn,{goalCompletion:true,status:'confirmed',target:'Count tasks',observation:'WORKER-CLAIM',evidence:[readId]},input.signal,undefined,{} as never)
      assert.notEqual(goalForTask(p,goal)?.state,'done')
      return output('I submitted the fixture evidence.')
    })
    const task = p.claim()!
    assert.equal(task.id,goal)
    await engine.run(p,task,new AbortController())
    const reply = p.one("select body from events where task=? and author=? and kind='text' order by rowid desc limit 1",goal,task.owner)
    assert.equal(JSON.parse(reply.body).text,'I submitted the fixture evidence.')
    assert.equal(p.rows("select body from events where task=? and kind='error' and json_extract(body,'$.text') not like 'Goal not yet verified,%'",goal).length,0,
      JSON.stringify(p.rows("select body from events where task=? and kind='error'",goal)))
  }
  turn++
  await run()
  assert.equal(assessments,1)
  assert.equal(p.one('select state from tasks where id=?',goal).state,'queued')
  assert.equal(goalForTask(p,goal)?.state,'waiting')
  assert.equal(p.one("select json_extract(body,'$.missing') gap from events where task=? and kind='goal_assessment'",goal).gap,'The query selected a literal.')
  p.db.close();p = new Pack(dir,packId)
  const key = randomUUID()
  assert.equal(continueOwnerGoal(p,thread,goal,key,'Use a read of actual task rows, not a literal.'),goal)
  assert.equal(continueOwnerGoal(p,thread,goal,key,'Use a read of actual task rows, not a literal.'),goal)
  turn++
  await run()
  assert.equal(assessments,2)
  assert.equal(workers,2)
  assert.equal(p.one('select count(*) n from durable_goal_wakes where task=?',goal).n,2)
  assert.equal(goalForTask(p,goal)?.state,'done')
  assert.equal(p.one('select state from tasks where id=?',goal).state,'completed')
  assert.equal(p.claim(),undefined)
})

test('exact issue criterion uses the host result; scope loss during qualitative review cannot close the goal', async t=>{
  const { assessOwnerGoal,captureGoalReceipt } = await import('../runtime/owner-goal-assessment.ts')
  const { submitOwnerGoalEvidence } = await import('../runtime/durable-goals.ts')
  const url = 'https://github.com/example/project/issues/42'
  for (const exact of [true,false]) {
    const dir = mkdtempSync(join(tmpdir(),'goal-assessment-guard-'))
    const p = new Pack(dir,randomUUID(),'Goal guard')
    t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
    const thread = p.agent('Verifier','Verify scoped evidence','V',{provider:'ollama',model:'fixture'})
    const text = exact ? `/goal Verify ${url} is closed.` : `/goal Check that the release follow-up at ${url} is resolved.`
    const id = p.tx(()=>{const id=p.message(thread,text);registerOwnerGoal(p,id,text);return id})
    const task = p.claim()!, run = randomUUID(), receipt = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,id,'{}')
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,'unified',?,?,?,'github.issue_update','GitHub',0,?,?,'ok')`,
      receipt,task.owner,thread,run,task.root,Date.now(),Date.now())
    captureGoalReceipt(p,id,thread,run,receipt,task.owner,Date.now()+60_000,'github.issue_update',
      {target:url},{url,status:'closed'})
    submitOwnerGoalEvidence(p,id,thread,run,randomUUID(),[receipt])
    let allowed = true, calls = 0
    const evaluate = async()=>{calls++;allowed=false;return JSON.stringify({verdict:'met',evidence:[receipt]})}
    assert.equal(await assessOwnerGoal(p,task,run,()=>allowed,evaluate),exact?'met':'waiting')
    assert.equal(goalForTask(p,id)?.state,exact?'done':'waiting')
    // Even if access returns, the uncertain evaluation is not sent again.
    allowed = true
    if (!exact) assert.equal(await assessOwnerGoal(p,task,run,()=>allowed,evaluate),'waiting')
    assert.equal(calls,exact?0:1)
  }
})


for (const mode of ['chat','private report','summary','link only','hidden request','legacy verdict']) test(`recovery after a committed goal assessment respects the destination (${mode})`, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-goal-text-')), packId=randomUUID()
  let p=new Pack(dir,packId)
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=p.agent('Verifier','Verify task evidence','V',{provider:'ollama',model:'fixture'})
  const summary=mode==='summary' || mode==='link only'
  const report=summary || mode==='private report'
  const criteria=report ? 'Write a short report on an authenticated Wolfpack Page about Cedar Lantern.' +
    (summary?' Send just a short summary here.':'') : 'Write one sentence containing the exact phrase Cedar Lantern.'
  const request='/goal '+criteria
  const taskId=p.tx(()=>{const id=p.message(thread,request);registerOwnerGoal(p,id,request);return id})
  const task=p.claim()!,run=randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
  const {assessOwnerGoal}=await import('../runtime/owner-goal-assessment.ts')
  if (mode==='summary') p.event(thread,taskId,'owner','text',{text:'Don’t send just the link; send only a short summary here.'})
  if (mode==='link only') p.event(thread,taskId,'owner','text',{text:'Actually, just the link.'})
  if (summary) p.event(thread,taskId,'owner','text',{text:'Include the location too.'})
  const answer='The Cedar Lantern glowed in the dusk.'+(summary?'\n\nIt was by the gate.':'')
  assert.equal(await assessOwnerGoal(p,task,run,()=>false,async prompt=>{
    const input=JSON.parse(prompt)
    assert.deepEqual(input,{criteria,receipts:[],deliverable:answer})
    return JSON.stringify({verdict:'met',evidence:[]})
  },answer),'met')
  assert.equal(goalForTask(p,taskId)?.state,'done')
  if (mode==='legacy verdict') {
    p.run("update events set body=json_set(json_remove(body,'$.run'),'$.finalText',?) where task=? and kind='goal_assessment'",answer+' Bearer example.invalidValue',taskId)
  }
  p.db.close();p=new Pack(dir,packId)
  if (p.one('select state from tasks where id=?',taskId).state==='interrupted') p.retry(taskId)
  const resumed=p.claim()!
  assert.equal(resumed.id,taskId)
  if (mode==='hidden request') p.run("insert into hidden_messages select id from events where task=? and author='owner' and kind='text'",taskId)
  const engine=new Engine(new Set([p]),async()=>{throw Error('A confirmed goal should not make another model call.')})
  engine.active.set(resumed,{p,t:resumed,abort:new AbortController()})
  await engine.run(p,resumed,new AbortController())
  assert.equal(engine.active.size,0)
  const replies=p.rows("select body from events where task=? and author=? and kind='text'",taskId,task.owner).map(row=>JSON.parse(row.body))
  assert.equal(p.one('select state from tasks where id=?',taskId).state,mode==='hidden request'?'blocked':'completed')
  if (mode==='hidden request') assert.deepEqual(replies,[])
  else if (report) {
    assert.equal(replies.length,1)
    assert.match(replies[0].text,/#owner-page\//)
    assert.equal(replies[0].text.startsWith('The Cedar Lantern glowed in the dusk.'),mode==='summary')
    assert.ok(!replies[0].text.includes(answer))
    assert.equal(p.one('select result from owner_report_pages where id=? and task=? and segment=?',replies[0].ownerPage,taskId,run).result,answer)
  } else assert.deepEqual(replies.map(row=>row.text),[mode==='legacy verdict'?answer+' [redacted]':answer])
})
