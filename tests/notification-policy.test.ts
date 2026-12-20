import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { notificationAlpha, ownerNotificationAllowed } from '../runtime/notification-policy.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'wp-notify-policy-'))
  const p = new Pack(dir,uuid(),'Team')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const binding = {provider:'ollama' as const,model:'fixture'}
  const alphaThread = p.agent('Anvil','Lead','A',binding)
  const wolfThread = p.agent('Gauge','Evaluator','G',binding)
  const owner = (thread: string) => p.one('select owner from threads where id=?',thread).owner as string
  const alpha = owner(alphaThread), wolf = owner(wolfThread)
  p.run('insert into pack_alpha(member,singleton) values(?,1)',alpha)
  const feed = desktopMessages()
  feed.watch(p)
  const ask = (thread: string, text: string) => {
    const id = p.message(thread,text)
    p.run("update events set body=json_set(body,'$.peopleOwner',1) where task=? and author='owner'",id)
    return id
  }
  const allowed = () => feed.collect(p).filter(n=>ownerNotificationAllowed(p,n)).map(n=>n.body)
  return {p,alphaThread,wolfThread,alpha,wolf,allowed,ask}
}

test('unprompted, only the Alpha notifies, and only for done or stuck; any wolf answers the owner', t=>{
  const {p,alphaThread,wolfThread,alpha,wolf,allowed,ask} = fixture(t)
  assert.equal(notificationAlpha(p),alpha)

  p.event(alphaThread,null,alpha,'text',{text:'PR #1173 merged.'})
  p.event(alphaThread,null,alpha,'text',{text:'The model optimizer goal is met and live.',ownerNotify:'done'})
  p.event(alphaThread,null,alpha,'text',{text:'I need your Apple ID approval to ship.',ownerNotify:'stuck'})
  p.event(wolfThread,null,wolf,'text',{text:'Gauge background evaluation finished.',ownerNotify:'done'})
  assert.deepEqual(allowed(),['The model optimizer goal is met and live.','I need your Apple ID approval to ship.'])

  const asked = ask(wolfThread,'Gauge, how did the DeepSeek run go?')
  p.event(wolfThread,asked,wolf,'text',{text:'DeepSeek was 2.5x faster.'})
  assert.deepEqual(allowed(),['DeepSeek was 2.5x faster.'])

  const operator = p.message(wolfThread,'Operator check-in')
  p.run("update events set body=json_set(body,'$.lane','operator') where task=? and author='owner'",operator)
  p.event(wolfThread,operator,wolf,'text',{text:'Reply to the owner from the command line.'})
  assert.deepEqual(allowed(),['Reply to the owner from the command line.'])

  const turn = p.event(wolfThread,null,'owner','text',{text:'Quick one: are you free?',peopleOwner:1})
  p.event(wolfThread,null,wolf,'text',{text:'Yes, free now.',conversationTurn:turn})
  assert.deepEqual(allowed(),['Yes, free now.'])

  const asked2 = ask(alphaThread,'Anvil, is the deploy finished?')
  p.event(alphaThread,asked2,alpha,'text',{text:'Yes, deployed.'})
  assert.deepEqual(allowed(),['Yes, deployed.'])

  const background = ask(alphaThread,'Anvil, ask Gauge to rerun the eval.')
  p.event(wolfThread,background,wolf,'text',{text:'Gauge is rerunning for Anvil.'})
  assert.deepEqual(allowed(),[])
})

test('a chat routine the owner set up with a wolf may notify; the Workshop’s Mason counts as its Alpha', t=>{
  const {p,wolfThread,wolf,allowed,ask} = fixture(t)
  const request = ask(wolfThread,'Every hour, report the model comparison.')
  const routine = uuid()
  p.run('insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at,next_at) values(?,?,?,?,?,?,?,?)',
    routine,wolf,wolfThread,request,'Report the model comparison.',60,Date.now(),Date.now())
  const root = p.one('select root from tasks where id=?',request).root
  const tick = p.task(root,wolf,wolfThread,'Hourly comparison','completed')
  p.run('insert into chat_routine_ticks(task,routine,slot) values(?,?,1)',tick,routine)
  p.event(wolfThread,tick,wolf,'text',{text:'Hourly: DeepSeek still ahead.'})
  assert.deepEqual(allowed(),['Hourly: DeepSeek still ahead.'])

  p.run('delete from pack_alpha')
  p.db.exec('create table if not exists workshop_alpha(id integer primary key check(id=1), member text not null references agents, thread text not null references threads)')
  p.run('insert into workshop_alpha values(1,?,?)',wolf,wolfThread)
  assert.equal(notificationAlpha(p),wolf)
})

test('owner.notify is the Alpha’s explicit done-or-stuck alert, deduplicated, and unavailable to other wolves', async t=>{
  const {p,alphaThread,wolfThread,allowed} = fixture(t)
  async function run(thread: string, input: unknown) {
    const id = p.message(thread,'Ship the release and tell me when it is live.')
    const row = p.one('select * from tasks where id=?',id)
    p.run("update tasks set state='running' where id=?",id)
    const segment = uuid()
    p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",segment,thread,id)
    try { return await invoke(p,agentPrincipal(p,row,segment),'owner.notify',input) }
    finally { p.run("update tasks set state='completed' where id=?",id) }
  }
  allowed()
  assert.equal((await run(wolfThread,{kind:'done',text:'Gauge finished.'})).outcome,'denied')
  const sent = await run(alphaThread,{kind:'done',text:'Release 0.3.0 is live.'})
  assert.equal(sent.outcome,'ok',sent.summary)
  assert.deepEqual(allowed(),['Release 0.3.0 is live.'])
  const again = await run(alphaThread,{kind:'done',text:'Release 0.3.0 is live.'})
  assert.equal((again.data as {duplicate:boolean}).duplicate,true)
  assert.deepEqual(allowed(),[])
})
