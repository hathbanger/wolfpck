import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { conversationTasks, recordConversationDelivery, syncExistingConversationLiveMessages, trackConversationMerges, trackConversationWork } from '../runtime/conversation-work.ts'
import { Pack } from '../runtime/store.ts'
import { readPlainly, tryMerge } from './fixtures/owner-reader.ts'
import { agentPrincipal, bindDiagnostics, invoke } from '../runtime/toolkit/host.ts'

const binding={provider:'ollama',model:'fixture'} as const

test('a completed merge acknowledgment waits for the pinned revision and survives a restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-merge-delivery-')),id=randomUUID()
  let pack=new Pack(dir,id,'Fixture')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=pack.agent('Tally','Lead','T',binding)
  const owner=pack.one('select owner from threads where id=?',thread).owner
  const watch=randomUUID(),url='https://github.com/example/demo/pull/238'
  const head='a'.repeat(40),snapshot={kind:'pull_request',state:'OPEN',head,baseBranch:'main',providerId:'pr',repositoryId:'repo'}
  pack.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,?,?,?,'[]',?,'watching',?,?)`,watch,owner,thread,'example/demo',238,url,JSON.stringify(snapshot),100,1_000_000_000)
  const request=`Merge ${url} into main when ready at ${head}.`
  const idTask=pack.message(thread,request)
  trackConversationWork(pack,thread,idTask,request)
  readPlainly(pack)
  const task=pack.claim()!,run=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,idTask,'{}')
  const lookup=(async()=>({configuredRepository:'example/demo',issues:[{number:238,url,state:'OPEN',kind:'pull_request',baseBranch:'main',title:'Example',labels:[],
    tracking:{providerId:'pr',repositoryId:'repo',head,draft:false,comments:0,reviews:0,linked:[],failed:[],assignees:[]}}]})) as unknown as Parameters<typeof tryMerge>[3]
  const merge=await tryMerge(pack,agentPrincipal(pack,task,run),url,lookup)
  assert.ok(merge)
  trackConversationMerges(pack,idTask,merge.ids,'expectedHead' in merge ? merge.expectedHead : undefined)
  pack.tx(()=>{
    pack.event(thread,idTask,owner,'text',{text:merge.text})
    pack.finish(task,'completed')
  })
  const work=()=>conversationTasks(pack,thread).find(row=>row.id===idTask)!
  const card=()=>JSON.parse(pack.one('select body from live_messages where source=?','task/'+idTask).body)
  assert.equal(work().state,'completed')
  assert.ok(work().result,'The owner’s reply remains available')
  assert.equal(work().deliveryState,'waiting')
  assert.equal(card().status,'working')
  const generation=pack.one('select generation from github_watches where id=?',watch).generation
  pack.run('insert into watch_live values(?,?,?,?)',watch,generation+1,200,JSON.stringify({...snapshot,state:'MERGED'}))
  pack.db.close()
  pack=new Pack(dir,id,'Fixture')
  assert.equal(work().deliveryState,'waiting','Another generation cannot supply proof')
  pack.run('update watch_live set generation=?,snapshot=? where watch=?',generation,
    JSON.stringify({...snapshot,state:'MERGED',head:'b'.repeat(40)}),watch)
  syncExistingConversationLiveMessages(pack)
  assert.equal(work().deliveryState,'blocked','An external merge of a different head cannot supply proof')
  assert.equal(card().status,'blocked')
  pack.run('update watch_live set snapshot=? where watch=?',JSON.stringify({...snapshot,state:'MERGED'}),watch)
  syncExistingConversationLiveMessages(pack)
  assert.equal(work().deliveryState,'verified')
  assert.equal(card().status,'succeeded')
  const revision=pack.one('select revision from live_messages where source=?','task/'+idTask).revision
  syncExistingConversationLiveMessages(pack)
  assert.equal(pack.one('select revision from live_messages where source=?','task/'+idTask).revision,revision)
})

test('a Native X reply reports unknown delivery even when the conversation turn completed',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'native-x-delivery-'))
  const pack=new Pack(dir,randomUUID(),'Fixture')
  t.after(()=>{bindDiagnostics(async()=>[]);pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=pack.agent('Vox','Send an owner-approved DM','V',binding)
  const prompt='Use native X Chat to send one fixture message to @fixture_target.'
  const id=pack.message(thread,prompt)
  trackConversationWork(pack,thread,id,prompt)
  const task=pack.claim()!, run=randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,id,'{}')
  const principal=agentPrincipal(pack,task,run)
  bindDiagnostics(async()=>({outcome:'unknown',message:'The Send response was interrupted.'}))
  const result=await invoke(pack,principal,'desktop.app',{app:'x-browser',browser:'native',action:'send',
    account:'fixture_sender',target:'@fixture_target',ref:'a'.repeat(64),text:'Fixture DM body'})
  assert.equal(result.outcome,'unknown',result.summary)
  pack.tx(()=>{
    pack.event(thread,id,task.owner,'text',{text:'The outcome is uncertain.'})
    pack.finish(task,'completed')
  })
  assert.equal(conversationTasks(pack,thread)[0].deliveryState,'unverified')
  assert.equal(JSON.parse(pack.one('select body from live_messages where source=?','task/'+id).body).status,'blocked')
  assert.doesNotMatch(JSON.stringify(pack.rows('select * from conversation_deliveries')),/fixture_target|Fixture DM body/)
})

test('a later Native X readback settles the interrupted delivery and persists across Pack restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'native-x-recovered-delivery-')),id=randomUUID()
  let pack=new Pack(dir,id,'Fixture')
  t.after(()=>{bindDiagnostics(async()=>[]);pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=pack.agent('Vox','Send an owner-approved DM','V',binding)
  const prompt='Use native X Chat to send one fixture message to @fixture_target.'
  const work=pack.message(thread,prompt)
  trackConversationWork(pack,thread,work,prompt)
  const segment=(task:NonNullable<ReturnType<Pack['claim']>>)=>{
    const run=randomUUID()
    pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task.id,'{}')
    return agentPrincipal(pack,task,run)
  }
  const {nativeXDirectMessage}=createRequire(import.meta.url)('../desktop/native-x-dm.cjs')
  const tab='a'.repeat(64),conversation='b'.repeat(64),window={}
  let receivingThread='c'.repeat(64),sends=0,brokerSends=0
  const desktop=nativeXDirectMessage({windowFor:()=>window,ensureAccessibility:async()=>{},reserve:()=>true,
    nativeRequest:async ({action}:{action:string})=>{
      if (action==='stage') return {outcome:'ok',tab,conversation,count:0,authoredCount:0}
      if (action==='send') {
        sends++
        throw Error('The receiving app accepted the message, then the reply was interrupted.')
      }
      if (action==='readback') return {outcome:'ok',tab,conversation:receivingThread,count:1,authoredCount:1,empty:true}
      return {outcome:'ok',tab,conversation}
    }})
  bindDiagnostics(async (op,args,signal)=>{
    assert.equal(op,'desktopApp')
    if (args.action === 'send') brokerSends++
    return desktop(args,signal)
  })
  const task=pack.claim()!,principal=segment(task)
  const input={app:'x-browser',browser:'native',account:'fixture_sender'}
  const opened=await invoke(pack,principal,'desktop.app',{...input,action:'open_dm',target:'@fixture_target'})
  assert.equal(opened.outcome,'ok',opened.summary)
  const ref=(opened.data as {snapshot:{elements:{ref:string}[]}}).snapshot.elements[0].ref
  const sent=await invoke(pack,principal,'desktop.app',{...input,action:'send',target:'@fixture_target',ref,text:'Fixture DM body'})
  assert.equal(sent.outcome,'unknown',sent.summary)
  assert.equal(conversationTasks(pack,thread)[0].deliveryState,'unverified')
  const continued=segment(task)
  assert.equal(continued.root,task.root)
  const resend = (text: string) => invoke(pack,continued,'desktop.app',
    {...input,action:'send',target:'@fixture_target',ref,text})
  assert.match((await resend('A differently worded retry')).summary,/previous X DM still needs confirmation/)
  assert.equal(brokerSends,1)
  const observe=()=>invoke(pack,continued,'desktop.app',{...input,action:'observe'})
  const wrongThread=await observe()
  assert.equal(wrongThread.outcome,'unknown',wrongThread.summary)
  assert.equal(conversationTasks(pack,thread)[0].deliveryState,'unverified')
  receivingThread=conversation
  const recovered=await observe()
  assert.equal(recovered.outcome,'ok',recovered.summary)
  assert.deepEqual((recovered.data as {submitted?:boolean}).submitted,true)
  assert.equal(conversationTasks(pack,thread)[0].deliveryState,'verified')
  assert.equal(pack.one('select count(*) n from conversation_deliveries').n,1)
  assert.equal((await observe()).outcome,'ok')
  assert.match((await resend('Fixture DM body')).summary,/already verified this X DM/)
  assert.equal(brokerSends,1)
  assert.equal(sends,1)
  pack.finish(task,'completed')
  pack.db.close()
  pack=new Pack(dir,id,'Fixture')
  assert.equal(conversationTasks(pack,thread)[0].deliveryState,'verified')
  assert.doesNotMatch(JSON.stringify(pack.rows('select * from conversation_deliveries')),/fixture_target|Fixture DM body/)
})

test('opening a Pack with an in-flight Native X send reports an unconfirmed delivery',t=>{
  const dir=mkdtempSync(join(tmpdir(),'native-x-interrupted-delivery-')),id=randomUUID()
  let pack=new Pack(dir,id,'Fixture')
  t.after(()=>{pack.db.close();rmSync(dir,{recursive:true,force:true})})
  const thread=pack.agent('Vox','Send an owner-approved DM','V',binding)
  const request='Send a fixture X DM.'
  const task=pack.message(thread,request)
  trackConversationWork(pack,thread,task,request)
  assert.equal(pack.claim()!.id,task)
  recordConversationDelivery(pack,task,'x-dm/'+'a'.repeat(64),'waiting','Waiting for X conversation readback.')
  pack.db.close()
  pack=new Pack(dir,id,'Fixture')
  assert.equal(conversationTasks(pack,thread)[0].state,'interrupted')
  assert.equal(conversationTasks(pack,thread)[0].deliveryState,'unverified')
})

test('unverified delivery stays authoritative for work retries until receiving proof arrives', t => {
  const dir = mkdtempSync(join(tmpdir(), 'unverified-delivery-retry-'))
  const pack = new Pack(dir, randomUUID(), 'Fixture')
  t.after(() => { pack.db.close(); rmSync(dir, {recursive:true, force:true}) })
  const thread = pack.agent('Anvil', 'Check the destination before retrying', 'A', binding)
  const prompt = '/goal Verify a previously attempted synthetic delivery.'
  const task = pack.message(thread, prompt)
  trackConversationWork(pack, thread, task, prompt)
  const current = pack.claim()!
  const operation = 'x-dm/' + 'a'.repeat(64)
  recordConversationDelivery(pack, task, operation, 'unverified', 'Delivery is unconfirmed.')
  pack.finish(current, 'blocked')

  assert.equal(conversationTasks(pack, thread)[0].canRetry, 0)
  assert.throws(() => pack.retry(task), /Reconcile unconfirmed actions/)
  recordConversationDelivery(pack, task, operation, 'verified', 'Delivery confirmed in the destination.')
  assert.equal(conversationTasks(pack, thread)[0].canRetry, 1)
  assert.doesNotThrow(() => pack.retry(task))
  assert.equal(pack.one('select state from tasks where id=?',task).state,'queued')
})
