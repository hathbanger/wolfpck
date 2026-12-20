import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { CodexRolloutMissing, CodexRpcTimeout, codexServer } from '../runtime/codex.ts'
import { chiefChat, chiefMessage, setupCommandCenter } from '../runtime/command-center.ts'
import { Engine } from '../runtime/engine.ts'
import { Pack } from '../runtime/store.ts'

type Codex = NonNullable<ConstructorParameters<typeof Engine>[3]>
const binding = {provider:'codex-account',model:'fixture'}
const ownerText = 'Could you go through these one by one and tell me what holds up?'
const allowedHistory = 'Private deck item: review the amber release.'
const forbiddenHistory = 'Unrelated chat fixture must not cross this boundary.'

for (const mode of ['legacy-other-home','recorded-other-home','same-home','missing-in-home','turn-timeout','missing-after-action','legacy-missing-after-action','replacement-start-timeout'] as const) {
  test(`Chief owner chat keeps task continuity (${mode})`, async t => {
    const dir = mkdtempSync(join(tmpdir(),'wp-chief-codex-scope-'))
    const packs = new Set<Pack>()
    let center = setupCommandCenter(dir,packs)
    t.after(() => {center.db.close(); rmSync(dir,{recursive:true,force:true})})
    const chief = chiefChat(center)!
    const unrelated = center.agent('Unrelated','Synthetic privacy control','U',{provider:'ollama',model:'fixture'})
    center.event(unrelated,null,'owner','text',{text:forbiddenHistory})
    center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
    const send = (text: string, key = randomUUID()) => center.tx(() => chiefMessage(center,chief.thread,key,text,{ownerComposer:true}))
    const earlier = send('Summarize what is pending.')
    const otherHome = mode.endsWith('other-home')
    if (otherHome) center.run('insert into chief_review_turns values(?,?,?)',earlier,earlier,'[]')
    const stored = randomUUID()
    const journal: { home: string; prior?: string; model: string; tools: string[]; prompt: string }[] = []
    let dispatches = 0
    const engine = () => new Engine(packs,async () => {throw Error('Unexpected broker call')},undefined,{
      available: () => true,
      turn: (async input => {
        journal.push({home:input.thread,prior:input.prior,model:input.model,tools:input.toolkit!.tools.map(t => t.id),prompt:input.prompt})
        if (input.prior && mode !== 'turn-timeout' && mode !== 'same-home') throw new CodexRolloutMissing(input.prior)
        if (journal.length > 1 && !input.prior && mode === 'replacement-start-timeout') throw new CodexRpcTimeout('thread/start')
        const id = journal.length === 1 ? stored : input.prior ?? randomUUID()
        input.opened(id)
        input.reserve()
        dispatches++
        if (input.prior && mode === 'turn-timeout') throw new CodexRpcTimeout('turn/start')
        return {id,text:journal.length === 1 ? allowedHistory : 'Chief reviewed the first item.',draft:undefined,usage:undefined,context:undefined,rateLimits:undefined}
      }) satisfies Codex['turn'],
    })
    let runner = engine()
    await runner.run(center,center.claim()!,new AbortController())
    assert.equal(center.one('select state from tasks where id=?',earlier).state,'completed')
    assert.equal(journal[0].home,otherHome ? earlier : chief.thread)
    if (otherHome) center.run(`update segments set manifest=json_set(manifest,'$.chiefDeckReview',1,'$.privatePeerReply',1) where task=?`,earlier)
    if (mode === 'legacy-other-home') center.run(`update segments set manifest=json_remove(manifest,'$.codexSessionScope') where task=?`,earlier)
    center.db.close()
    packs.delete(center)
    center = new Pack(dir,center.id)
    packs.add(center)
    runner = engine()
    const root = randomUUID(), task = send(ownerText,root)
    assert.equal(send(ownerText,root),task)
    const priorAction = mode === 'missing-after-action' || mode === 'legacy-missing-after-action'
    if (mode === 'legacy-other-home' || priorAction) {
      center.run("update tasks set state='blocked' where id=?",task)
      if (mode === 'legacy-other-home') center.event(chief.thread,task,'system','error',{text:'Codex: no rollout found for thread id '+stored})
      else {
        center.run('update segments set task=? where task=?',task,earlier)
        if (mode === 'legacy-missing-after-action') center.run(`update segments set manifest=json_remove(manifest,'$.codexSessionScope') where task=?`,task)
      }
      center.retry(task)
    }
    const claim = center.claim()!
    assert.deepEqual([claim.id,claim.root,claim.thread,claim.input],[task,root,chief.thread,ownerText])
    await runner.run(center,claim,new AbortController())
    const replacement = mode === 'missing-in-home' || mode === 'replacement-start-timeout'
    assert.deepEqual(journal.slice(1).map(call => call.prior), otherHome ? [undefined] : replacement ? [stored,undefined] : [stored])
    for (const call of journal.slice(1)) {
      assert.equal(call.home,chief.thread)
      assert.equal(call.model,binding.model)
      assert.ok(call.tools.includes('chief.staff'))
      assert.ok(call.prompt.includes(ownerText))
      assert.ok(call.prompt.includes(allowedHistory))
      assert.ok(!call.prompt.includes(forbiddenHistory))
    }
    if (mode === 'missing-in-home') assert.deepEqual(journal[1],{...journal[2],prior:stored})
    const blocked = mode === 'turn-timeout' || priorAction || mode === 'replacement-start-timeout'
    assert.equal(dispatches,priorAction || mode === 'replacement-start-timeout' ? 1 : 2)
    assert.equal(center.one('select state from tasks where id=?',task).state,blocked ? 'blocked' : 'completed')
    assert.equal(center.one("select count(*) n from events where task=? and json_extract(body,'$.codexRolloutReplacement')=1",task).n, Number(replacement))
    if (mode === 'turn-timeout' || mode === 'replacement-start-timeout') {
      center.db.close()
      packs.delete(center)
      center = new Pack(dir,center.id)
      packs.add(center)
      runner = engine()
      if (mode === 'turn-timeout') {
        const uncertain = randomUUID()
        center.run("insert into operations(id,task,kind,args,state) values(?,?,'fixture','{}','unknown')",uncertain,task)
        assert.throws(() => center.retry(task), /Reconcile unconfirmed actions/)
        center.run("update operations set state='completed' where id=?",uncertain)
      }
      center.retry(task)
      await runner.run(center,center.claim()!,new AbortController())
      assert.deepEqual(journal.slice(1).map(call => call.prior), mode === 'turn-timeout' ? [stored,stored] : [stored,undefined,stored])
      assert.equal(dispatches,mode === 'turn-timeout' ? 3 : 1)
      assert.equal(center.one('select state from tasks where id=?',task).state,'blocked')
    }
    const received = center.rows("select thread,task,json_extract(body,'$.text') text from events where task=? and author=? and kind='text'",task,chief.member)
    assert.deepEqual(received.map(row => ({...row})),blocked ? [] : [{thread:chief.thread,task,text:'Chief reviewed the first item.'}])
  })
}

test('Chief runtime command resumes the original task and returns its reply in the chat snapshot', {timeout: 10000}, async t => {
  const {startRuntime} = await import('../runtime/service.ts')
  const {Server} = await import('node:net')
  t.mock.method(Server.prototype, 'listen', function (this: InstanceType<typeof Server>, socket: string) {
    assert.match(socket,/^\/tmp\/wolfpack-.*\.sock$/)
    return this
  })
  const {setTimeout: delay} = await import('node:timers/promises')
  const dir = mkdtempSync(join(tmpdir(),'wp-chief-codex-command-'))
  const base = join(dir,'packs')
  const stored = randomUUID()
  let engine!: Engine
  let command!: (action: string, args: Record<string, unknown>) => Promise<any>
  let shutdown: () => void | Promise<void> = () => {}
  const journal: (string | undefined)[] = []
  t.after(async () => {
    await shutdown()
    for (const pack of engine?.packs ?? []) pack.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  await startRuntime(base,{
    onCommand: handle => { command = handle },
    onShutdown: handle => { shutdown = handle },
    onResume: () => {}, ready: () => {}, notice: () => {}, changed: () => {},
    broker: async () => { throw Error('Unexpected broker call') },
  }, undefined, (packs,broker) => engine = new Engine(packs,broker,undefined,{
    available: () => true,
    turn: async input => {
      journal.push(input.prior)
      if (input.prior) throw new CodexRolloutMissing(input.prior)
      const id = journal.length === 1 ? stored : randomUUID()
      input.opened(id)
      input.reserve()
      return {id,text:journal.length === 1 ? allowedHistory : 'Chief reviewed the first item.',draft:undefined,usage:undefined,context:undefined,rateLimits:undefined}
    },
  }))
  const {pack,thread} = await command('commandCenterSetup',{})
  const center = [...engine.packs].find(p => p.id===pack)!
  const chief = chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',thread),JSON.stringify(binding))
  const earlier = await command('chiefMessage',{pack,thread,key:randomUUID(),text:'Summarize what is pending.'})
  center.run('insert into chief_review_turns values(?,?,?)',earlier,earlier,'[]')
  const finished = async (id: string) => {
    for (let i=0; i<120; i++) {
      const state = center.one('select state from tasks where id=?',id).state
      if (state==='completed' || state==='blocked') return state
      await delay(50)
    }
    assert.fail('Chief did not finish in the disposable runtime')
  }
  assert.equal(await finished(earlier),'completed')
  center.run(`update segments set manifest=json_set(json_remove(manifest,'$.codexSessionScope'),'$.chiefDeckReview',1,'$.privatePeerReply',1) where task=?`,earlier)
  const root = randomUUID()
  const task = await command('chiefMessage',{pack,thread,key:root,text:ownerText})
  center.run("update tasks set state='blocked' where id=?",task)
  center.event(thread,task,'system','error',{text:'Codex: no rollout found for thread id '+stored})
  const {epoch} = center.one('select epoch from tasks where id=?',task)
  assert.equal(await command('retry',{pack,thread,id:task,attempt:epoch}),true)
  const state = await finished(task)
  const error = center.rows("select json_extract(body,'$.text') text from events where task=? and kind='error' order by rowid desc limit 1",task)[0]?.text
  assert.equal(state,'completed',error)
  assert.deepEqual(journal,[undefined,undefined])
  const snapshot = await command('snapshot',{pack})
  const result = snapshot.events.filter((row: Record<string, unknown>) => row.task===task && row.thread===thread && row.author===chief.member && row.kind==='text')
  assert.equal(result.length,1)
  assert.match(JSON.stringify(result[0].body),/Chief reviewed the first item/)
  assert.equal(snapshot.tasks.find((row: {id:string}) => row.id===task).root,root)
})

test('only the exact missing-rollout response to the matching thread resume proves pre-dispatch failure', async () => {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout }) as unknown as ChildProcess
  const thread = '01a00000-0000-7000-8000-000000000001'
  let id = 0
  stdin.on('data', chunk => { id = JSON.parse(chunk.toString()).id })
  const app = codexServer('unused', '.', '.', [], undefined, '.', undefined, () => ({
    child,
    stop: () => { stdout.end(); child.emit('exit', 0); child.emit('close', 0) },
  }))
  const missing = 'no rollout found for thread id ' + thread
  try {
    for (const [method, message, safe] of [
      ['thread/resume', missing, true],
      ['thread/resume', missing + '-other', false],
      ['thread/resume', 'permission denied: ' + missing, false],
      ['thread/start', missing, false],
      ['turn/start', missing, false],
    ] as const) {
      const rejected = assert.rejects(app.rpc(method,{threadId:thread}), error =>
        error instanceof Error && error.message === 'Codex: ' + message &&
        (safe ? error instanceof CodexRolloutMissing && error.thread === thread : !(error instanceof CodexRolloutMissing)))
      stdout.write(JSON.stringify({id,error:{code:-32600,message}}) + '\n')
      await rejected
    }
  } finally { await app.close() }
})

test('Chief replies to the exact selected message outside the resumed native history', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wp-chief-quoted-reply-'))
  const packs = new Set<Pack>()
  let center = setupCommandCenter(dir,packs)
  t.after(() => {center.db.close(); rmSync(dir,{recursive:true,force:true})})
  const chief = chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const selected = 'Anvil approved the pin. '+ 'Evidence in the selected original message. '.repeat(5)+'0/5 receipts. Claude integration unverified.'
  const request = 'Rewrite this message to 20% of its length.'
  const rewrite = 'Anvil approved. 0/5 receipts; Claude integration unverified.'
  const session = randomUUID()
  let calls = 0
  let hideDuring: string | undefined
  const engine = () => new Engine(packs,async () => {throw Error('Unexpected broker call')},undefined,{
    available: () => true,
    turn: async input => {
      if (++calls === 2) {
        assert.equal(input.prior,session)
        assert.ok(input.prompt.includes(selected),'The full pinned source must survive native resume and history eviction')
        assert.match(input.prompt,/owner selected the following exact chat message/i)
        assert.ok(input.prompt.includes(request))
      }
      input.opened(session)
      input.reserve()
      if (hideDuring) center.run('insert into hidden_messages(event) values(?)',hideDuring)
      return {id:session,text:calls===1 ? selected : rewrite,draft:undefined,usage:undefined,context:undefined,rateLimits:undefined}
    },
  })
  const first = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Summarize the evidence.',{ownerComposer:true}))
  await engine().run(center,center.claim()!,new AbortController())
  const target = center.one("select id from events where task=? and author=? and kind='text'",first,chief.member).id
  for (let i=0;i<20;i++) center.event(chief.thread,null,chief.member,'text',{text:'Unrelated deployment status '+i})
  center.db.close()
  packs.delete(center)
  center = new Pack(dir,center.id)
  packs.add(center)
  const key = randomUUID()
  const send = () => center.tx(()=>chiefMessage(center,chief.thread,key,request,{ownerComposer:true,replyTo:target}))
  const task = send()
  assert.equal(send(),task)
  const owner = center.one("select id,body from events where task=? and author='owner'",task)
  assert.equal(JSON.parse(owner.body).quote.text.length,160)
  await engine().run(center,center.claim()!,new AbortController())
  assert.equal(center.one('select state from tasks where id=?',task).state,'completed')
  const replies = center.rows("select body from events where task=? and author=? and kind='text'",task,chief.member)
  assert.equal(replies.length,1)
  assert.deepEqual(JSON.parse(replies[0].body).quote,{id:owner.id,author:'owner',text:request})
  assert.equal(JSON.parse(replies[0].body).text,rewrite)
  assert.equal(calls,2)
  const correction = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Reply directly to my earlier request.',{replyTo:owner.id}))
  await engine().run(center,center.claim()!,new AbortController())
  const corrected = JSON.parse(center.one("select body from events where task=? and author=? and kind='text'",correction,chief.member).body)
  assert.deepEqual(corrected.quote,{id:owner.id,author:'owner',text:request})
  assert.equal(calls,3)
  const unrelated = center.agent('Other','Private source','O',{provider:'ollama',model:'fixture'})
  const wrongThread = center.event(unrelated,null,'owner','text',{text:'Unrelated private message'})
  assert.throws(()=>center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),request,{replyTo:wrongThread})),/selected message is no longer available/)
  const revoked = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),request,{replyTo:target}))
  center.run('insert into hidden_messages(event) values(?)',target)
  await engine().run(center,center.claim()!,new AbortController())
  assert.equal(center.one('select state from tasks where id=?',revoked).state,'blocked')
  assert.match(JSON.parse(center.one("select body from events where task=? and kind='error'",revoked).body).text,/selected message is no longer available/)
  assert.equal(calls,3)
  assert.throws(()=>center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),request,{replyTo:target})),/selected message is no longer available/)
  hideDuring = center.event(chief.thread,null,chief.member,'text',{text:'Selected evidence revoked while the provider runs.'})
  const inFlight = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),request,{replyTo:hideDuring}))
  await engine().run(center,center.claim()!,new AbortController())
  assert.equal(center.one('select state from tasks where id=?',inFlight).state,'blocked')
  assert.equal(center.rows("select 1 from events where task=? and author=? and kind='text'",inFlight,chief.member).length,0)
  assert.equal(calls,4)
  const expiredOwnerTarget = center.tx(()=>chiefMessage(center,chief.thread,randomUUID(),'Summarize my earlier request.',{replyTo:owner.id}))
  center.run('insert into source_context(context,doc,version,name) values(?,?,?,?)',task,randomUUID(),randomUUID(),'unavailable.txt')
  assert.ok(center.rows('select 1 from expired_source_tasks where task=?',task).length)
  await engine().run(center,center.claim()!,new AbortController())
  assert.equal(center.one('select state from tasks where id=?',expiredOwnerTarget).state,'blocked')
  assert.match(JSON.parse(center.one("select body from events where task=? and kind='error'",expiredOwnerTarget).body).text,/selected message is no longer available/)
  assert.equal(center.rows("select 1 from events where task=? and author=? and kind='text'",expiredOwnerTarget,chief.member).length,0)
  assert.equal(calls,4)
})

test('an input budget checkpoint is recorded on the task and the turn still completes', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wp-budget-checkpoint-'))
  const packs = new Set<Pack>()
  const center = setupCommandCenter(dir,packs)
  t.after(() => {center.db.close(); rmSync(dir,{recursive:true,force:true})})
  const chief = chiefChat(center)!
  center.applySwitch(center.one('select * from threads where id=?',chief.thread),JSON.stringify(binding))
  const task = center.tx(() => chiefMessage(center,chief.thread,randomUUID(),'Summarize what is pending.',{ownerComposer:true}))
  const engine = new Engine(packs,async () => {throw Error('Unexpected broker call')},undefined,{
    available: () => true,
    turn: (async input => {
      const id = randomUUID()
      input.opened(id)
      input.reserve()
      input.checkpoint!({thread:id,checkpoint:1,input:1_620_000,budget:1_500_000,operations:2})
      return {id,text:'Nothing is pending.',draft:undefined,usage:undefined,context:undefined,rateLimits:undefined}
    }) satisfies Codex['turn'],
  })
  await engine.run(center,center.claim()!,new AbortController())
  assert.equal(center.one('select state from tasks where id=?',task).state,'completed')
  const [event] = center.rows("select kind,json_extract(body,'$.text') text,json_extract(body,'$.inputBudgetCheckpoint.input') input from events where task=? and json_extract(body,'$.inputBudgetCheckpoint') is not null",task)
  assert.deepEqual({...event},{kind:'status',text:'This turn read 1620K input tokens, past its 1500K budget. Wolfpack compacted the Codex session and is continuing from a checkpoint.',input:1_620_000})
})
