import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { Pack } from '../runtime/store.ts'
import { githubRead, githubReadMark } from '../runtime/work-proof.ts'
import { taskTrace } from '../runtime/task-trace.ts'
import { agentPrincipal, bindDiagnostics, desktopImageStillShared, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

test('a later receiving-side read settles the same durable proof without repeating an uncertain action', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-proof-'))
  const id=randomUUID()
  let pack=new Pack(dir,id,'Verification proof')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=pack.agent('Patch','Release verification','P',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Check the receiving side for the release announcement.')
  let task=pack.claim()!
  const segment=()=>{
    const run=randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
    return agentPrincipal(pack,task,run)
  }
  const agent=segment()
  const before=await invoke(pack,agent,'pack.query',{sql:'select 0 as announcement_count'})
  const attempt=await invoke(pack,agent,'pack.query',{sql:'select 0 as simulated_transport_fixture'})
  pack.run("update kit_activity set outcome='unknown' where id=?",attempt.id)
  const args={target:'Release 12 announcement',attempt:attempt.id}
  const stale=await invoke(pack,agent,'work.proof',{...args,status:'confirmed',observation:'Delivered',evidence:[before.id]})
  assert.equal(stale.outcome,'failed')
  const pending=await invoke(pack,agent,'work.proof',{...args,status:'unconfirmed',observation:'Waiting on the receiving side'})
  assert.equal(pending.outcome,'ok',pending.summary)
  const proof=(pending.data as Row).proof
  pack.db.close()
  pack=new Pack(dir,id)
  pack.retry(task.id)
  task=pack.claim()!
  const next=segment()
  const recovered=await invoke(pack,next,'work.proof',{action:'list'})
  assert.equal((recovered.data as Row)?.proofs[0]?.status,'unconfirmed')
  const seen=await invoke(pack,next,'pack.query',{sql:'select 1 as announcement_count'})
  const result=await invoke(pack,next,'work.proof',{...args,status:'confirmed',observation:'Exactly one announcement is visible.',evidence:[seen.id]})
  assert.equal(result.outcome,'ok',result.summary)
  assert.equal((result.data as Row).proof,proof)
  const saved=pack.one('select body,revision from live_messages where id=?',proof)
  assert.equal(saved.revision,2)
  assert.equal(JSON.parse(saved.body).status,'succeeded')
  const recheck=await invoke(pack,next,'work.proof',{...args,status:'confirmed',observation:'Exactly one announcement is visible.',evidence:[seen.id]})
  assert.equal(recheck.outcome,'ok')
  assert.equal(pack.one('select revision from live_messages where id=?',proof).revision,2)
})

test('reading a pull request after a change proves it, and a GitHub write does not', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-proof-github-'))
  const pack=new Pack(dir,randomUUID(),'GitHub proof')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=pack.agent('Rook','Release verification','R',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Fix the title and prove it.')
  const task=pack.claim()!, run=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
  const agent=agentPrincipal(pack,task,run)
  const url='https://github.com/example/demo/pull/17'
  const github=async(tool:string,refs:string[])=>{
    const {id}=await invoke(pack,agent,'pack.query',{sql:'select 1 as fixture'})
    pack.run('update kit_activity set tool=? where id=?',tool,id)
    pack.run('update kit_provenance set refs=? where invocation=?',JSON.stringify(refs),id)
    return id
  }
  const attempt=await github('github.issue_update',[url])
  const prove=async(evidence:string)=>(await invoke(pack,agent,'work.proof',
    {target:url,attempt,evidence:[evidence],status:'confirmed',observation:'The new title is visible.'}))
  const write=await prove(await github('github.issue_update',[url]))
  assert.equal(write.outcome,'failed')
  assert.match(write.summary,/inspect the item/)
  for (const tool of ['github.issue_update','github.pull_request']) {
    const read=await prove(await github(tool,[url,githubReadMark]))
    assert.equal(read.outcome,'ok',read.summary)
  }
  const second=await github('github.issue_update',[url]), third=await github('github.issue_update',[url])
  const good=await github('github.issue_update',[url,githubReadMark])
  const mixed=await invoke(pack,agent,'work.proof',{target:'Mixed receipts',attempt:second,evidence:[randomUUID(),good],status:'confirmed',observation:'The new title is visible.'})
  assert.equal(mixed.outcome,'ok',mixed.summary)
  assert.equal((mixed.data as Row).notCounted.length,1)
  const none=await invoke(pack,agent,'work.proof',{target:'No receipts',attempt:third,evidence:[randomUUID()],status:'confirmed',observation:'The new title is visible.'})
  assert.equal(none.outcome,'failed')
  const fourth=await github('github.issue_update',[url])
  pack.run("update kit_activity set outcome='denied' where id=?",attempt)
  const refused=await prove(good)
  assert.match(refused.summary,/refused before it did anything/)
  pack.finish(task,'completed')
  const newJob=(at:string)=>{
    pack.message(at,'Check that the title change landed.')
    const claimed=pack.claim()!, segment=randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',segment,at,claimed.id,'{}')
    return {claimed,agent:agentPrincipal(pack,claimed,segment)}
  }
  const confirm=async(job:ReturnType<typeof newJob>,evidence:string[])=>invoke(pack,job.agent,'work.proof',
    {target:'Earlier title change',attempt:fourth,evidence,status:'confirmed',observation:'The new title is visible.'})
  const later=newJob(thread)
  assert.equal((await confirm(later,[good])).outcome,'failed','a read from the earlier job is not fresh proof')
  const fresh=await invoke(pack,later.agent,'pack.query',{sql:'select 1 as fixture'})
  const own=await confirm(later,[fresh.id])
  assert.equal(own.outcome,'ok',own.summary)
  pack.finish(later.claimed,'completed')
  const other=newJob(pack.agent('Robin','Release checks','B',{provider:'ollama',model:'fixture'}))
  const theirs=await confirm(other,[(await invoke(pack,other.agent,'pack.query',{sql:'select 1 as fixture'})).id])
  assert.equal(theirs.outcome,'failed')
  assert.match(theirs.summary,/leave out attempt/)
  assert.deepEqual([undefined,'inspect','diff','comment','close','check'].map(action=>githubRead('github.issue_update',action)),[true,true,true,false,false,false])
  assert.equal(githubRead('github.create_issue','inspect'),false)
})

test('Chrome proof requires fresh readback from the same tab after uncertain input', async t => {
  const browser = await chromium.launch({channel:'chrome'})
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-chrome-proof-'))
  const id = randomUUID()
  let pack = new Pack(dir,id,'Chrome proof')
  t.after(async () => {
    bindDiagnostics(async () => [])
    await browser.close()
    pack.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const context = await browser.newContext()
  const url = 'http://127.0.0.1:39124/private-form'
  await context.route(url, route=>route.fulfill({contentType:'text/html',body:`
    <form><label>Note <input value="fixture value"></label><button>Save</button></form><output data-count="0">Pending</output>
    <script>document.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const output = document.querySelector('output');
      output.dataset.count = Number(output.dataset.count) + 1;
      output.textContent = 'Saved';
    }</script>`}))
  const first = await context.newPage()
  const second = await context.newPage()
  await first.goto(url)
  await second.goto(url)
  const targets = new Map([first,second].map(page=>[page,createHash('sha256').update(randomUUID()).digest('hex')]))
  let page = first
  let actions = 0
  let legacy = false
  let loseResult = true
  bindDiagnostics(async (_operation,args) => {
    if (args.action === 'observe') {
      return {outcome:'ok',observation:{ref:randomUUID(),width:1280,height:720},
        ...(legacy ? {} : {target:targets.get(page)}), image:(await page.screenshot({type:'jpeg'})).toString('base64')}
    }
    assert.equal(args.target,legacy ? undefined : targets.get(page))
    ++actions
    await page.getByRole('button',{name:'Save'}).click()
    if (loseResult) throw Error('Fixture desktop connection dropped after input')
    return {outcome:'ok',performed:true}
  })
  const thread = pack.agent('Scout','Verify forms','S',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Save the open Chrome form and report its result.')
  let task = pack.claim()!
  const segment = () => {
    const run = randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
    return agentPrincipal(pack,task,run)
  }
  const observe = (agent:ReturnType<typeof segment>) => invoke(pack,agent,'computer.chrome',{action:'observe'})
  const click = (agent:ReturnType<typeof segment>,result:Awaited<ReturnType<typeof observe>>) =>
    invoke(pack,agent,'computer.chrome',{action:'click',ref:(result.data as Row).observation.ref,x:40,y:20})
  const agent = segment()
  const before = await observe(agent)
  assert.equal(before.outcome,'ok',before.summary)
  assert.equal((before.data as Row).observation.proofEligible,true)
  const attempt = await click(agent,before)
  assert.equal(attempt.outcome,'unknown',attempt.summary)
  assert.equal(await first.locator('output').textContent(),'Saved')
  assert.equal((await click(agent,before)).outcome,'stale')
  const args = {target:'Chrome form',attempt:attempt.id}
  const confirm = (principal:ReturnType<typeof segment>,evidence:string) =>
    invoke(pack,principal,'work.proof',{...args,status:'confirmed',observation:'Saved is visible.',evidence:[evidence]})
  assert.equal((await confirm(agent,before.id)).outcome,'failed')
  const earlierRead = await observe(agent)
  const pending = await invoke(pack,agent,'work.proof',{...args,status:'unconfirmed',observation:'Waiting on the page.'})
  assert.equal(pending.outcome,'ok',pending.summary)

  // Reopen the state a process leaves when input has posted but its call has not settled.
  pack.run("update kit_activity set outcome='running',finished=null where id=?",attempt.id)
  pack.db.close()
  pack = new Pack(dir,id)
  assert.equal(pack.one('select outcome from kit_activity where id=?',attempt.id).outcome,'unknown')
  pack.retry(task.id)
  task = pack.claim()!
  const next = segment()
  assert.equal((await confirm(next,earlierRead.id)).outcome,'failed')
  page = second
  assert.equal(page.url(),first.url())
  assert.equal(await page.locator('output').textContent(),'Pending')
  const wrongPage=await observe(next)
  assert.equal((await confirm(next,wrongPage.id)).outcome,'failed')
  const blocked=await click(next,wrongPage)
  assert.equal(blocked.outcome,'conflict',blocked.summary)
  assert.ok(blocked.summary.includes(attempt.id))
  assert.equal(actions,1)
  const unrelated = await invoke(pack,next,'pack.query',{sql:'select 1 as saved'})
  assert.equal((await confirm(next,unrelated.id)).outcome,'failed')

  page = first
  const readback = await observe(next)
  assert.equal(await page.locator('output').textContent(),'Saved')
  assert.equal((await click(next,readback)).outcome,'conflict')
  assert.equal(actions,1)
  assert.equal(await first.locator('output').getAttribute('data-count'),'1')
  assert.equal(await second.locator('output').getAttribute('data-count'),'0')
  const confirmed = await confirm(next,readback.id)
  assert.equal(confirmed.outcome,'ok',confirmed.summary)
  assert.equal((confirmed.data as Row).proof,(pending.data as Row).proof)
  assert.equal((await confirm(next,readback.id)).outcome,'ok')
  assert.equal(pack.one('select revision from live_messages where id=?',(confirmed.data as Row).proof).revision,2)
  assert.equal(actions,1)

  legacy = true
  loseResult = false
  const afterProof = segment()
  const oldObservation = await observe(afterProof)
  assert.equal((oldObservation.data as Row).observation.proofEligible,false)
  const oldAction = await click(afterProof,oldObservation)
  assert.equal(oldAction.outcome,'ok',oldAction.summary)
  const oldReadback = await observe(afterProof)
  const oldProof = await invoke(pack,afterProof,'work.proof',{...args,attempt:oldAction.id,
    status:'confirmed',observation:'Saved is visible.',evidence:[oldReadback.id]})
  assert.equal(oldProof.outcome,'failed')
  const stored = JSON.stringify(pack.rows('select * from kit_chrome_receipts'))
  for (const payload of [url,'fixture value',readback.visualImage!]) assert.ok(!stored.includes(payload))
})

test('Chrome action readback has a separate proof receipt and a one-use ref scoped to the current run', async t => {
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-chrome-readback-'))
  const pack=new Pack(dir,randomUUID(),'Chrome readback')
  t.after(()=>{bindDiagnostics(async()=>[]);pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const target='a'.repeat(64), otherTarget='b'.repeat(64)
  const image='/9j/AA=='
  const snapshot=()=>({ref:randomUUID(),width:120,height:90})
  const requests:Row[]=[]
  let after=snapshot()
  let readback:Row={target,image,after}
  let observationTarget:string|undefined=target
  let revoke=false
  bindDiagnostics(async (_operation,args)=>{
    requests.push(args)
    if (args.action==='observe') return {outcome:'ok',observation:snapshot(),target:observationTarget,image}
    if (args.action==='validate_image') {
      assert.equal(args.target,target)
      return {outcome:'ok'}
    }
    if (revoke) pack.run("insert into kit_disabled(tool) values('computer.chrome')")
    return {outcome:'ok',performed:true,...readback}
  })
  const thread=pack.agent('Scout','Verify forms','S',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Save the Chrome fixture and verify the result.')
  const task=pack.claim()!
  const segment=()=>{
    const run=randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
    return agentPrincipal(pack,task,run)
  }
  const first=segment()
  const observe=(agent=first)=>invoke(pack,agent,'computer.chrome',{action:'observe'})
  const click=(ref:string,agent=first)=>invoke(pack,agent,'computer.chrome',{action:'click',ref,x:40,y:20})
  const before=await observe()
  const originalRef=(before.data as Row).observation.ref
  const action=await click(originalRef)
  assert.equal(action.outcome,'ok',action.summary)
  assert.equal(action.visualImage,image)
  const receipt=(action.data as Row).after
  assert.deepEqual(receipt,{...after,id:receipt.id,proofEligible:true})
  assert.notEqual(receipt.id,action.id)
  assert.deepEqual(pack.rows('select invocation,kind,ref,target from kit_chrome_receipts where invocation in (?,?) order by kind',action.id,receipt.id).map(row=>({...row})),[
    {invocation:action.id,kind:'action',ref:originalRef,target},
    {invocation:receipt.id,kind:'observation',ref:after.ref,target},
  ])
  const proof=(attempt:string,evidence:string)=>invoke(pack,first,'work.proof',{target:'Fixture form',attempt,
    status:'confirmed',observation:'Saved was visible after input.',evidence:[evidence]})
  pack.run('update kit_settings set budget=3')
  assert.equal((await proof(action.id,receipt.id)).outcome,'ok')
  assert.deepEqual(taskTrace(pack,task.id).steps.map(step=>step.kind==='tool' && step.tool),
    ['computer.chrome','computer.chrome','work.proof'])
  assert.equal(taskTrace(pack,task.id).stats.tools,3)
  pack.run('update kit_settings set budget=64')
  assert.equal((await proof(action.id,action.id)).outcome,'failed')
  assert.equal((await proof(receipt.id,action.id)).outcome,'failed')
  assert.equal((await click(originalRef)).outcome,'stale')
  after=snapshot()
  readback={target,image,after}
  const chained=await invoke(pack,first,'computer.chrome',{action:'key',ref:receipt.ref,key:'Tab'})
  assert.equal(chained.outcome,'ok',chained.summary)
  assert.equal((chained.data as Row).after.ref,after.ref)
  assert.equal((chained.data as Row).keyboardDelivery,'unverified')
  assert.equal((await click(receipt.ref)).outcome,'stale')
  assert.deepEqual(requests.map(({action})=>action),['observe','click','key'])
  assert.ok(requests[0].origin)
  for (const request of requests) {
    assert.equal(request.origin,requests[0].origin)
    assert.equal(request.run,requests[0].run)
  }
  assert.deepEqual(requests.slice(1).map(request=>request.target),[target,target])

  const partialAfter=snapshot()
  readback={outcome:'unknown',performed:undefined,keyboardDelivery:'possibly_partial',target,image,after:partialAfter}
  const partialRef=after.ref
  const partial=await invoke(pack,first,'computer.chrome',{action:'type',ref:partialRef,text:'ÉlanZ'})
  assert.equal(partial.outcome,'unknown',partial.summary)
  assert.equal(partial.visualImage,image)
  const partialReceipt=(partial.data as Row).after
  assert.deepEqual(partial.data,{keyboardDelivery:'possibly_partial',after:{...partialAfter,id:partialReceipt.id,proofEligible:true}})
  const validate=(id:string)=>desktopImageStillShared(pack,first,{
    tool:'computer.chrome',invocation:id,ref:partialReceipt.ref,
  },new AbortController().signal)
  assert.equal(await validate(partial.id),false,'The uncertain input attempt cannot stand in for the receiving frame.')
  assert.equal(await validate(partialReceipt.id),true)
  assert.equal(requests.at(-1)?.ref,partialReceipt.ref)
  assert.equal(pack.one('select outcome from kit_activity where id=?',partial.id).outcome,'unknown')
  assert.equal((await click(partialRef)).outcome,'stale')
  const nextAfter=snapshot()
  readback={target,image,after:nextAfter}
  assert.equal((await click(partialReceipt.ref)).outcome,'conflict','A partial keyboard result needs a verified outcome before more input')
  assert.equal((await proof(partial.id,partialReceipt.id)).outcome,'ok','The distinct readback can attest to visible results, not dispatch alone')
  const fromPartial=await click(partialReceipt.ref)
  assert.equal(fromPartial.outcome,'ok','Proof resolves the uncertainty and leaves the observation available')
  assert.equal((fromPartial.data as Row).after.ref,nextAfter.ref)
  const next=segment()
  assert.equal((await click(nextAfter.ref,next)).outcome,'stale')

  const cases: {reply:Row; visual?:string; withoutTarget?:boolean; revoke?:boolean}[] = [
    {reply:{target,image},visual:image}, // Released broker: no after metadata.
    {reply:{target,image,after:receipt},visual:image}, // Replayed observation.
    {reply:{target:otherTarget,image,after:snapshot()}},
    {reply:{target,image:'not a screenshot',after:snapshot()}},
    {reply:{target,image,after:{...snapshot(),width:1501}},visual:image},
    {reply:{target,image,after:snapshot()},withoutTarget:true},
    {reply:{target,image,after:snapshot()},revoke:true},
  ]
  for (const fixture of cases) {
    readback=fixture.reply
    observationTarget=fixture.withoutTarget ? undefined : target
    revoke=!!fixture.revoke
    const observed=await observe(next)
    const attempt=await click((observed.data as Row).observation.ref,next)
    assert.equal(attempt.outcome,revoke ? 'unknown' : 'ok',attempt.summary)
    if (!revoke) assert.deepEqual(attempt.data,{performed:true})
    assert.equal(attempt.visualImage,fixture.visual)
    assert.equal(pack.rows("select 1 from kit_chrome_receipts where kind='observation' and ref=?",readback.after?.ref ?? '').length,
      readback.after?.ref===receipt.ref ? 1 : 0)
  }
  assert.doesNotMatch(JSON.stringify(pack.rows('select * from kit_chrome_receipts')),/\/9j\//)
})

test('native window proof binds a press to a fresh read of the approved window', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-window-proof-'))
  const id=randomUUID()
  let pack=new Pack(dir,id,'Window proof')
  t.after(()=>{bindDiagnostics(async()=>[]);pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const windowA=randomUUID(), windowB=randomUUID()
  let target=windowA
  let presses=0
  bindDiagnostics(async (_operation,args)=>{
    if (args.action==='observe') return {outcome:'ok',observation:randomUUID(),target,
      application:'TextEdit',window:'Fixture private title',buttons:['Save'],text:['Fixture private label']}
    presses++
    throw Error('Fixture interrupted after a press')
  })
  const thread=pack.agent('Scout','Verify forms','S',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Use TextEdit to save the fixture.')
  const task=pack.claim()!
  const run=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
  const agent=agentPrincipal(pack,task,run)
  const observe=()=>invoke(pack,agent,'computer.window',{action:'observe',app:'textedit'})
  const first=await observe()
  assert.equal(first.outcome,'ok',first.summary)
  const press={action:'press',observation:(first.data as Row).observation,label:'Save'}
  const attempt=await invoke(pack,agent,'computer.window',press)
  assert.equal(attempt.outcome,'unknown',attempt.summary)
  assert.equal((await invoke(pack,agent,'computer.window',press)).outcome,'stale')
  assert.equal(presses,1)
  const proof=(evidence:string)=>invoke(pack,agent,'work.proof',{
    target:'Fixture document',attempt:attempt.id,status:'confirmed',observation:'Saved is visible.',evidence:[evidence],
  })
  target=windowB
  const wrongWindow=await observe()
  assert.equal((await proof(wrongWindow.id)).outcome,'failed')
  const blocked=await invoke(pack,agent,'computer.window',{...press,observation:(wrongWindow.data as Row).observation})
  assert.equal(blocked.outcome,'conflict',blocked.summary)
  assert.ok(blocked.summary.includes(attempt.id))
  assert.equal(presses,1)
  target=windowA
  assert.equal((await proof(first.id)).outcome,'failed')
  const original=await observe()
  assert.equal((await invoke(pack,agent,'computer.window',{...press,observation:(original.data as Row).observation})).outcome,'conflict')
  assert.equal(presses,1)
  const confirmed=await proof(original.id)
  assert.equal(confirmed.outcome,'ok',confirmed.summary)
  assert.doesNotMatch(JSON.stringify(pack.rows('select * from kit_window_receipts')),/Fixture private|Save/)
  pack.run("update kit_activity set outcome='running',finished=null where id=?",attempt.id)
  pack.db.close()
  pack=new Pack(dir,id)
  assert.equal(pack.one('select outcome from kit_activity where id=?',attempt.id).outcome,'unknown')
})

test('native window review expiry and explicit Cancel have distinct receipts and no readback', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-window-review-receipt-'))
  const pack=new Pack(dir,randomUUID(),'Window review receipts')
  t.after(()=>{bindDiagnostics(async()=>[]);pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const target=randomUUID()
  let response={outcome:'',message:''}
  bindDiagnostics(async (_operation,args)=>args.action==='observe' ? {
    outcome:'ok',observation:randomUUID(),target,application:'TextEdit',window:'Fixture window',buttons:['Save'],text:[],
  } : response)
  const thread=pack.agent('Anvil','Verify forms','A',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Use TextEdit to save the fixture.')
  const task=pack.claim()!
  const run=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
  const agent=agentPrincipal(pack,task,run)
  for (const [outcome,message] of [
    ['review_expired','The native window review expired without a response.'],
    ['cancelled','The owner cancelled the native window review.'],
  ]) {
    const observed=await invoke(pack,agent,'computer.window',{action:'observe',app:'textedit'})
    response={outcome,message}
    const input={action:'press',observation:(observed.data as Row).observation,label:'Save'}
    const result=await invoke(pack,agent,'computer.window',input)
    assert.equal(result.outcome,outcome)
    assert.equal(result.summary,message)
    assert.equal(result.data,null)
    const receipt=pack.one(`select a.outcome,f.kind,f.detail from kit_activity a
      join toolkit_failures f on f.invocation=a.id where a.id=?`,result.id)
    assert.deepEqual({...receipt},{outcome,kind:'transient',detail:message})
    assert.equal((await invoke(pack,agent,'computer.window',input)).outcome,'stale')
  }
  assert.equal(pack.rows("select 1 from kit_window_receipts where kind='observation'").length,2)
})

test('a confirmed untargeted scroll refusal lets the same observation be corrected exactly once', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-window-scroll-'))
  const pack=new Pack(dir,randomUUID(),'Window scroll receipts')
  t.after(()=>{bindDiagnostics(async()=>[]);pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const target=randomUUID()
  const view=()=>({outcome:'ok',observation:randomUUID(),target,application:'AppKit',window:'Fixture window',
    buttons:[],text:['Right moved'],controls:[{number:4,role:'AXScrollArea',label:'Right pane',press:false,editor:false}]})
  const message='No scroll was sent. Retry with the same observation. Scroll areas: #2 Left pane, #4 Right pane.'
  let response: {outcome:string,message?:string,after?:ReturnType<typeof view>}={outcome:'scroll_target_required',message}
  let calls=0
  bindDiagnostics(async (_operation,args)=>{
    if (args.action==='observe') return view()
    calls++
    return response
  })
  const thread=pack.agent('Anvil','Verify scrolling','A',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Use TextEdit to scroll the right pane of the fixture.')
  const task=pack.claim()!
  const run=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
  const agent=agentPrincipal(pack,task,run)
  const observe=async ()=>(await invoke(pack,agent,'computer.window',{action:'observe'})).data as Row
  const scroll=(observation:string,control?:number)=>invoke(pack,agent,'computer.window',{action:'scroll',delta:420,observation,control})
  const {observation}=await observe()
  const refused=await scroll(observation)
  assert.equal(refused.outcome,'denied')
  assert.equal(refused.summary,message)
  assert.equal(pack.rows("select 1 from kit_window_receipts where kind='action'").length,0)
  response={outcome:'dispatched',after:view()}
  const corrected=await scroll(observation,4)
  assert.equal(corrected.outcome,'ok',corrected.summary)
  assert.equal((corrected.data as Row).after.observation,response.after!.observation)
  assert.equal((await scroll(observation,4)).outcome,'stale')
  assert.equal(calls,2)

  for (const outcome of ['denied','cancelled','review_expired','stale','setup_required','scroll_target_required','unknown']) {
    const next=await observe()
    response={outcome,message}
    // A targeting refusal from an explicitly targeted call is not a trusted retry signal.
    const received=await scroll(next.observation,outcome==='scroll_target_required' ? 4 : undefined)
    assert.equal(received.outcome,outcome==='scroll_target_required' ? 'failed' : outcome)
    assert.equal((await scroll(next.observation,4)).outcome,'stale')
  }
  const unresolved=await observe()
  assert.equal((await scroll(unresolved.observation,4)).outcome,'conflict')
  assert.equal(calls,9)
})

test('native input returns a separate evidence read only from its approved window', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-window-readback-'))
  const pack=new Pack(dir,randomUUID(),'Window readback')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const target=randomUUID()
  const view=(window=target)=>({outcome:'ok',observation:randomUUID(),target:window,
    application:'TextEdit',window:'Fixture window',buttons:['Save'],text:['Saved in the receiving window']})
  let after: ReturnType<typeof view> | undefined=view(randomUUID())
  let readbackStatus: 'expected_missing' | 'focus_changed' | undefined
  let inputWait: unknown
  let readWait: unknown
  let waitReply: Row = {...view(),outcome:'not_found'}
  let waits=0
  bindDiagnostics(async (_operation,args)=>{
    if (args.action==='observe') return view()
    if (args.action==='wait_for') {
      waits++
      readWait=args.waitMs
      return waitReply
    }
    inputWait=args.waitMs
    return {outcome:'dispatched',after,readback:readbackStatus}
  })
  const thread=pack.agent('Scout','Verify forms','S',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Use TextEdit to save the fixture.')
  const task=pack.claim()!
  const run=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
  const agent=agentPrincipal(pack,task,run)
  const press=async (waitMs?: number)=>{
    const observed=await invoke(pack,agent,'computer.window',{action:'observe'})
    return invoke(pack,agent,'computer.window',{
      action:'press',observation:(observed.data as Row).observation,label:'Save',expect:'Saved in the receiving window',waitMs,
    })
  }
  const wrongWindow=await press()
  assert.deepEqual(wrongWindow.data,{dispatched:true,readback:'unavailable'})
  assert.equal(pack.rows("select 1 from kit_window_receipts where kind='observation' and ref=?",after!.observation).length,0)
  after=undefined
  assert.deepEqual((await press()).data,{dispatched:true,readback:'unavailable'})
  after=view()
  const action=await press(7_000)
  assert.equal(inputWait,7_000)
  const read=(action.data as Row).after
  assert.equal(read.observation,after.observation)
  assert.notEqual(read.id,action.id)
  const proof=await invoke(pack,agent,'work.proof',{target:'Fixture form',attempt:action.id,status:'confirmed',
    observation:'Saved was visible after the press.',evidence:[read.id]})
  assert.equal(proof.outcome,'ok',proof.summary)
  assert.equal(taskTrace(pack,task.id).stats.tools,7)
  readbackStatus='expected_missing'
  after={...view(),text:['Still saving']}
  const delayed=await press()
  const pending=delayed.data as Row
  assert.equal(pending.readback,'expected_missing')
  assert.deepEqual(pending.after.text,['Still saving'])
  const miss=await invoke(pack,agent,'computer.window',{action:'wait_for',label:'Wrong screen',waitMs:250})
  assert.equal(readWait,250)
  assert.equal(miss.outcome,'failed')
  const readback=(miss.data as Row).after
  assert.deepEqual(readback.text,['Saved in the receiving window'])
  assert.equal((miss.data as Row).readback,'expected_missing')
  assert.equal(taskTrace(pack,task.id).stats.tools,10)
  const recovered=await invoke(pack,agent,'work.proof',{target:'Delayed save',attempt:delayed.id,status:'confirmed',
    observation:'Saved after the lookup miss.',evidence:[readback.id]})
  assert.equal(recovered.outcome,'ok',recovered.summary)
  for (const invalid of [waitReply,{...view(randomUUID()),outcome:'not_found'},{outcome:'not_found'}]) {
    waitReply=invalid
    const refused=await invoke(pack,agent,'computer.window',{action:'wait_for',label:'Wrong screen'})
    assert.equal(refused.outcome,'failed')
    assert.equal(refused.data,null)
  }
  const beforeInvalid=waits
  for (const fields of [{app:'textedit'},{observation:readback.observation}]) {
    const invalid=await invoke(pack,agent,'computer.window',{action:'wait_for',label:'Saved',...fields})
    assert.equal(invalid.outcome,'failed')
    assert.match(invalid.summary,/For wait_for, supply the exact label/)
  }
  for (const waitMs of [0, 10_001, 2.5])
    assert.equal((await invoke(pack,agent,'computer.window',{action:'wait_for',label:'Saved',waitMs})).outcome,'failed')
  const noExpectation=await invoke(pack,agent,'computer.window',{action:'observe',waitMs:500})
  assert.equal(noExpectation.outcome,'failed')
  assert.match(noExpectation.summary,/Set waitMs on wait_for or on an input with expect/)
  assert.equal(waits,beforeInvalid)

  readbackStatus='focus_changed'
  after=view()
  const changed=await press()
  assert.deepEqual(changed.data,{dispatched:true,readback:'focus_changed'})
  assert.match(changed.summary,/Bring the same approved Mac window to the front/)
  assert.equal(pack.rows("select 1 from kit_window_receipts where kind='observation' and ref=?",after.observation).length,0)
  assert.doesNotMatch(JSON.stringify(pack.rows('select * from kit_window_receipts')),/Fixture window|Saved in/)
})

test('a captured window must still be shared with the same live run before it can reach the model', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-window-visual-'))
  const pack=new Pack(dir,randomUUID(),'Window image share')
  t.after(()=>{bindDiagnostics(async()=>[]);pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const target=randomUUID()
  const ref=randomUUID()
  let active=true
  let checks=0
  bindDiagnostics(async (_operation,args)=>{
    if (args.action==='observe') return { outcome:'ok',observation:randomUUID(),target,application:'TextEdit',
      window:'Fixture',buttons:[],text:[] }
    if (args.action==='capture') return {outcome:'ok',frame:{ref,width:100,height:100},image:'/9j/YQ=='}
    assert.equal(args.action,'validate_image')
    assert.equal(args.imageRef,ref)
    checks++
    return {outcome:active ? 'ok' : 'stale'}
  })
  const thread=pack.agent('Scout','Verify forms','S',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Use the Mac window pilot to capture the fixture.')
  const task=pack.claim()!
  const run=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
  const agent=agentPrincipal(pack,task,run)
  const observed=await invoke(pack,agent,'computer.window',{action:'observe'})
  const captured=await invoke(pack,agent,'computer.window',{action:'capture',observation:(observed.data as Row).observation})
  assert.equal(captured.outcome,'ok',captured.summary)
  const signal=new AbortController().signal
  const validate=(id=captured.id, frame=ref)=>desktopImageStillShared(pack,agent,{tool:'computer.window',invocation:id,ref:frame},signal)
  assert.equal(await validate(),true)
  assert.equal(await validate(observed.id),false)
  assert.equal(await validate(captured.id,randomUUID()),false)
  active=false
  assert.equal(await validate(),false)
  pack.run("insert into kit_denials values(?,'computer.window')",agent.member)
  await assert.rejects(validate(),/lacks the computer.window grant/)
  pack.run("delete from kit_denials where member=? and resource='computer.window'",agent.member)
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',randomUUID(),thread,task.id,'{}')
  await assert.rejects(validate(),/newer run owns this task/)
  assert.equal(checks,2)
})

test('native keyboard focus survives observations and readback without weakening target or replay receipts', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-window-key-focus-'))
  const pack=new Pack(dir,randomUUID(),'Window keyboard focus')
  t.after(()=>{bindDiagnostics(async()=>[]);pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const target=randomUUID()
  const left={status:'focused',number:1,role:'AXTextField',label:'Left pane editor'}
  const right={...left,number:2,label:'Right pane editor'}
  const view=(focus:object)=>({outcome:'ok',observation:randomUUID(),target,focus,
    application:'AppKit',window:'Fixture window',buttons:[],text:[]})
  let calls=0
  let refuse=false
  const message='No keyboard input was sent. Focus in the approved window changed or is gone. Focus the intended control and get a fresh observation.'
  bindDiagnostics(async (_operation,args)=>{
    if (args.action==='observe') return view(left)
    if (args.action==='wait_for') return view(args.label==='Ready' ? left :
      {status:'protected',label:'must not cross boundary',value:'synthetic password'})
    calls++
    return refuse ? {outcome:'stale',message} : {outcome:'dispatched',after:view(right)}
  })
  const thread=pack.agent('Anvil','Verify keyboard focus','A',{provider:'ollama',model:'fixture'})
  pack.message(thread,'Use the Mac window pilot to Tab to the next editor.')
  const task=pack.claim()!
  const run=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
  const agent=agentPrincipal(pack,task,run)
  const observe=()=>invoke(pack,agent,'computer.window',{action:'observe'})
  const tab=(observation:string)=>invoke(pack,agent,'computer.window',{action:'key',observation,key:'Tab'})
  assert.deepEqual(((await observe()).data as Row).focus,left)
  const protectedFocus=await invoke(pack,agent,'computer.window',{action:'wait_for',label:'Protected'})
  assert.deepEqual((protectedFocus.data as Row).focus,{status:'protected'})
  const waited=await invoke(pack,agent,'computer.window',{action:'wait_for',label:'Ready'})
  const current=waited.data as Row
  assert.deepEqual(current.focus,left)
  const sent=await tab(current.observation)
  assert.equal(sent.outcome,'ok',sent.summary)
  const {after}=sent.data as Row
  assert.deepEqual(after.focus,right)
  assert.notEqual(after.observation,current.observation)
  assert.equal((await tab(current.observation)).outcome,'stale')
  refuse=true
  const stale=await tab(after.observation)
  assert.equal(stale.outcome,'stale')
  assert.equal(stale.summary,message)
  assert.equal(stale.data,null)
  assert.equal((await tab(after.observation)).outcome,'stale')
  assert.equal(calls,2)
})
