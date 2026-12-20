import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { notificationAlpha, ownerNotificationAllowed } from '../runtime/notification-policy.ts'
import { Pack } from '../runtime/store.ts'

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

test('only the Alpha notifies on its own; another wolf notifies only when the owner asked it', t=>{
  const {p,alphaThread,wolfThread,alpha,wolf,allowed,ask} = fixture(t)
  assert.equal(notificationAlpha(p),alpha)

  p.event(alphaThread,null,alpha,'text',{text:'Alpha status: the deploy finished.'})
  p.event(wolfThread,null,wolf,'text',{text:'Gauge background evaluation finished.'})
  assert.deepEqual(allowed(),['Alpha status: the deploy finished.'])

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
