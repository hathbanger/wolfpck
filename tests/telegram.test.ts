import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { chiefChat, chiefConnectorMessage, chiefConnectorReplies, setupCommandCenter } from '../runtime/command-center.ts'
import { connectorImageInput, turnAttachments } from '../runtime/chat-uploads.ts'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { answerTelegramDM } from '../runtime/fast-conversation.ts'
import { Engine } from '../runtime/engine.ts'
import { telegramOwnerAnswer, telegramOwnerMessage, telegramOwnerReplies, telegramOwnerRepository } from '../runtime/telegram-owner.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import { Pack } from '../runtime/store.ts'
import { telegramBridge, telegramInbox, telegramUpdate } from '../server/telegram.ts'
import { telegramReply, telegramReplies } from '../runtime/telegram-format.ts'

const raw = (update_id: number, id: number, text: string, type = 'private') => ({
  update_id, message: { message_id:update_id, from:{ id,is_bot:false },chat:{ id,type },text },
})
const invite = '0123456789ABCDEF12345678'
const config = () => ({
  pack:randomUUID(),member:randomUUID(),users:['212'],
  invites:[{hash:createHash('sha256').update(invite).digest('hex'),expires:Date.now()+60_000}],
  brief:'The Widgets site is widgets.example.',
})

test('Telegram formats nested Markdown in UTF-16 and keeps code and untrusted links safe', () => {
  const { text, entities } = telegramReply('🐺 **Porter** verified **`5.0.0`**. [Details][site] and [unsafe](javascript:alert(1)).\n\n[site]: https://example.com/a_(b)?x=1&y=2')
  assert.equal(text, '🐺 Porter verified 5.0.0. Details and unsafe.')
  assert.deepEqual(entities?.map(({type,offset,length})=>[type,text.slice(offset,offset+length)]),[
    ['bold','Porter'], ['code','5.0.0'], ['text_link','Details'],
  ])
  assert.equal(entities?.[0]?.offset,3)
  assert.deepEqual(entities?.[2],{type:'text_link',url:'https://example.com/a_(b)?x=1&y=2',offset:26,length:7})
})

test('Telegram adapts lists, tables, quotes and code blocks to the platform limit', () => {
  const { text, entities } = telegramReply([
    '## Summary', '- [x] Tested', '> A **quoted** point.\n>\n> A second paragraph.',
    '| Tool | Version |\n| --- | --- |\n| cli | 5.0.0 |', '```js\nconst x = 1 < 2\n```',
  ].join('\n\n'))
  assert.match(text,/Summary\n\n• ☑ Tested\n\nA quoted point\.\n\nA second paragraph\./)
  assert.match(text,/Tool \| Version\ncli \| 5\.0\.0/)
  const quote = entities?.find(entity=>entity.type==='blockquote')
  assert.equal(quote && text.slice(quote.offset,quote.offset+quote.length),'A quoted point.\n\nA second paragraph.')
  assert.deepEqual(entities?.at(-1),{type:'pre',language:'js',offset:text.indexOf('const'),length:15})

  const long = telegramReply('```\n' + 'xx' + '🐺'.repeat(2200) + '\n```')
  assert.ok(long.text.length<=4096)
  assert.ok(long.text.endsWith('🐺…'))
  assert.equal(long.entities?.[0]?.length,long.text.length-1)
})

test('Telegram direct-message parser filters out groups, bots, mismatched identities and edits', () => {
  const valid = raw(12,101,'Hello')
  assert.deepEqual(telegramUpdate(valid),{id:12,dm:{update_id:12,user:'101',message_id:12,text:'Hello'}})
  assert.deepEqual(telegramUpdate(raw(12,101,'Hello','supergroup')),{id:12})
  assert.deepEqual(telegramUpdate({update_id:12,edited_message:valid.message}),{id:12})
  assert.deepEqual(telegramUpdate({...valid,message:{...valid.message,from:{id:101,is_bot:true}}}),{id:12})
  assert.deepEqual(telegramUpdate({...valid,message:{...valid.message,chat:{id:102,type:'private'}}}),{id:12})
})

test('Telegram grants one invite, keeps histories separate, and never retries an uncertain post after restart', () => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-telegram-proof-'))
  const file = join(dir,'server.sqlite'), settings = config()
  let inbox = telegramInbox(file,'123',settings)
  const recv = (id: number, user: number, text: string) => inbox.receive(telegramUpdate(raw(id,user,text))!)
  try {
    recv(1,111,'uninvited')
    assert.equal(inbox.next(),undefined)
    recv(2,101,'/start '+invite)
    recv(3,111,'/link '+invite)
    assert.equal(inbox.admit('101'),true)
    assert.equal(inbox.admit('111'),false)
    assert.equal(inbox.next()?.text,'')
    assert.equal(inbox.reserve(2),true)
    inbox.sent(2,'101')
    recv(4,101,'Private first thread')
    inbox.answer(4,'First reply')
    assert.equal(inbox.reserve(4),true)
    inbox.sent(4,'101')
    recv(5,212,'Second thread')
    assert.deepEqual(inbox.history('212',5),[])
    assert.deepEqual(inbox.history('101',5),[{question:'Private first thread',answer:'First reply'}])
    inbox.answer(5,'Second reply')
    assert.equal(inbox.reserve(5),true)
    inbox.close()
    inbox = telegramInbox(file,'123',settings)
    recv(5,212,'Repeated delivery')
    assert.equal(inbox.offset(),6)
    assert.equal(inbox.next(),undefined)
    assert.equal(inbox.reserve(5),false)
    inbox.close()
    inbox = telegramInbox(file,'123',{...settings,invites:[]})
    assert.equal(inbox.admit('101'),false)
  } finally { inbox.close(); rmSync(dir,{recursive:true,force:true}) }
})

test('Telegram bridge replies to the original message, including after model retries are exhausted', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-telegram-bridge-'))
  const settings = config()
  writeFileSync(join(dir,'telegram.json'),JSON.stringify(settings),{mode:0o600})
  writeFileSync(join(dir,'telegram-bot-token'),'123:fixtureTokenForTransportOnly',{mode:0o600})
  const calls: unknown[] = []
  const posts: Record<string, unknown>[] = []
  const results = [raw(1,101,'Denied'),raw(2,212,'Approved'),raw(3,212,'Ignored group','group')]
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit) => {
    const method = new URL(url).pathname.split('/').at(-1)
    const args = JSON.parse(String(init.body))
    if (method==='getMe') return Response.json({ok:true,result:{id:123,is_bot:true}})
    if (method==='getUpdates') return Response.json({ok:true,result:results.filter(x=>x.update_id >= args.offset)})
    if (method==='setMessageReaction') return Response.json({ok:true,result:true})
    assert.equal(method,'sendMessage')
    posts.push(args)
    return Response.json({ok:true,result:{message_id:88}})
  })
  let allowed = true
  const bridge = telegramBridge(dir,async (action,args) => {
    calls.push({action,args})
    return 'Here is the **Widgets** site.'
  },()=>allowed)
  try {
    const limit = Date.now()+5000
    while (!posts.length && Date.now()<limit) await delay(25)
    assert.deepEqual(calls,[{action:'telegramDMAnswer',args:{
      pack:settings.pack,member:settings.member,chat:'212',text:'Approved',brief:settings.brief,history:[],
    }}])
    assert.deepEqual(posts,[{
      chat_id:212,text:'Here is the Widgets site.',
      entities:[{type:'bold',offset:12,length:7}],
      reply_parameters:{message_id:2,allow_sending_without_reply:true},link_preview_options:{is_disabled:true},
    }])
    const inbox = telegramInbox(join(dir,'server.sqlite'),'123',settings)
    try {
      inbox.receive(telegramUpdate(raw(4,212,'Question without a model reply'))!)
      for (let attempt=0;attempt<3;attempt++) inbox.beginAnswer(4)
    } finally { inbox.close() }
    const failureDeadline = Date.now()+5000
    while (posts.length<2 && Date.now()<failureDeadline) await delay(25)
    assert.deepEqual(posts[1],{
      chat_id:212,text:'I could not complete that reply. Send the question again to retry.',
      reply_parameters:{message_id:4,allow_sending_without_reply:true},link_preview_options:{is_disabled:true},
    })
    allowed = false
    results.push(raw(5,212,'When locked down'))
    await delay(1100)
    assert.equal(calls.length,1)
  } finally { bridge.close(); rmSync(dir,{recursive:true,force:true}) }
})

test('Telegram replies from its shared brief and rejects model requests to start work', async () => {
  assert.equal(runtimeCommands.has('telegramDMAnswer'),false)
  const root = mkdtempSync(join(tmpdir(),'wolfpack-telegram-answer-'))
  const p = new Pack(root,randomUUID(),'Private project')
  try {
    const thread = p.agent('Nova','private role details','Q',{provider:'ollama',model:'fixture'})
    const member = p.one('select owner from threads where id=?',thread).owner
    p.event(thread,null,'owner','text',{text:'Private app conversation'})
    const args = { member,chat:'212',text:'What is Widgets?',brief:'Widgets hosts software.',history:[] }
    const answerWith = (reply: object) => answerTelegramDM(p, async (op, call) => {
      assert.equal(op,'provider')
      const body = JSON.parse(call.body)
      assert.equal(body.tools,undefined)
      const input = JSON.stringify(body.messages)
      assert.match(input,/Widgets hosts software/)
      assert.doesNotMatch(input,/Private app conversation|private role details/)
      return {content:JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]})}
    },args)
    assert.equal(await answerWith({action:'reply',text:'Widgets hosts software.'}),'Widgets hosts software.')
    assert.match(await answerWith({action:'work'}),/I can answer questions/)
    assert.equal(p.rows('select id from tasks').length,0)
  } finally { p.db.close(); rmSync(root,{recursive:true,force:true}) }
})

test('Chief Telegram bot admits only the pinned owner and posts two results to the original message',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-chief-telegram-'))
  writeFileSync(join(dir,'chief-telegram.json'),JSON.stringify({user:'212'}),{mode:0o600})
  writeFileSync(join(dir,'chief-telegram-bot-token'),'123:fixtureTokenForTransportOnly',{mode:0o600})
  const posts: Record<string,any>[] = []
  const updates = [raw(1,111,'Outsider'),raw(2,212,'Group message','group'),raw(3,212,'Ask the Delivery Pack for evidence.')]
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit)=>{
    const method = new URL(url).pathname.split('/').at(-1)
    const args = JSON.parse(String(init.body))
    if (method==='getMe') return Response.json({ok:true,result:{id:123,is_bot:true}})
    if (method==='getUpdates') return Response.json({ok:true,result:updates.filter(update=>update.update_id>=args.offset)})
    if (method==='setMessageReaction') return Response.json({ok:true,result:true})
    assert.equal(method,'sendMessage')
    posts.push(args)
    return Response.json({ok:true,result:{message_id:12}})
  })
  const origin = randomUUID(), accepted = randomUUID(), finished = randomUUID()
  const requests: string[] = []
  let done = false
  const bridge = telegramBridge(dir,async (action,args)=>{
    assert.equal(args.source,'telegram:123:212')
    if (action==='chiefConnectorMessage') {
      requests.push(String(args.text))
      return origin
    }
    assert.equal(action,'chiefConnectorReplies')
    assert.deepEqual(args.origins,[origin])
    return [
      {id:accepted,origin,text:'**Assigned** to Delivery.'},
      ...(done ? [{id:finished,origin,text:'Delivery verified **`5.0.0`** with `pack_github_repository`.'}] : []),
    ]
  },()=>true,true)
  try {
    const until = Date.now()+6000
    while(posts.length===0 && Date.now()<until) await delay(30)
    assert.equal(posts[0]?.text,'Assigned to Delivery.')
    done = true
    while(posts.length<2 && Date.now()<until) await delay(30)
    assert.deepEqual(requests,['Ask the Delivery Pack for evidence.'])
    assert.deepEqual(posts.map(post=>[post.chat_id,post.reply_parameters.message_id,post.text]),[
      [212,3,'Assigned to Delivery.'],[212,3,'Delivery verified 5.0.0 with pack_github_repository.'],
    ])
    assert.deepEqual(posts.map(post=>post.entities),[
      [{type:'bold',offset:0,length:8}],
      [{type:'code',offset:18,length:5},{type:'code',offset:29,length:22}],
    ])
    assert.equal(runtimeCommands.has('chiefConnectorMessage'),false)
    assert.equal(runtimeCommands.has('chiefConnectorReplies'),false)
  } finally {bridge.close();rmSync(dir,{recursive:true,force:true})}
})

test('The Telegram owner agent accepts work only from the pinned owner’s private Telegram chat',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-telegram-owner-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const settings = {...config(),users:['101'],owner:{user:'212',repository:'example/widgets'}}
  writeFileSync(join(dir,'telegram.json'),JSON.stringify(settings),{mode:0o600})
  writeFileSync(join(dir,'chief-telegram.json'),JSON.stringify({user:'212'}),{mode:0o600})
  writeFileSync(join(dir,'telegram-bot-token'),'123:fixtureTokenForTransportOnly',{mode:0o600})
  const posts: Record<string,any>[] = []
  const updates = [raw(1,111,'Outsider'),raw(2,212,'Group message','group'),raw(3,212,'Check the release.'),raw(4,101,'What shipped?')]
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit)=>{
    const method = new URL(url).pathname.split('/').at(-1)
    const args = JSON.parse(String(init.body))
    if (method==='getMe') return Response.json({ok:true,result:{id:123,is_bot:true}})
    if (method==='getUpdates') return Response.json({ok:true,result:updates.filter(update=>update.update_id>=args.offset)})
    if (method==='setMessageReaction') return Response.json({ok:true,result:true})
    assert.equal(method,'sendMessage')
    posts.push(args)
    return Response.json({ok:true,result:{message_id:12,chat:{id:args.chat_id,type:'private'},reply_to_message:{message_id:args.reply_parameters.message_id}}})
  })
  const origin = randomUUID(), id = randomUUID()
  const requests: string[] = []
  const bridge = telegramBridge(dir,async (action,args)=>{
    assert.equal(args.pack,settings.pack)
    assert.equal(args.member,settings.member)
    if (action==='telegramDMAnswer') {
      assert.equal(args.chat,'101')
      assert.deepEqual(args.history,[])
      requests.push(String(args.text))
      return 'Shared brief.'
    }
    assert.equal(args.source,'telegram:123:212')
    assert.equal(args.repository,'example/widgets')
    if (action==='telegramOwnerMessage') {
      requests.push(String(args.text))
      return origin
    }
    assert.equal(action,'telegramOwnerReplies')
    assert.deepEqual(args.origins,[origin])
    return [{id,origin,text:'**Release verified.**'}]
  },()=>true)
  try {
    const until=Date.now()+6000
    while(posts.length<2 && Date.now()<until) await delay(30)
    assert.deepEqual(requests.sort(),['Check the release.','What shipped?'])
    assert.deepEqual(posts.map(post=>[post.chat_id,post.reply_parameters.message_id,post.text]).sort(),[
      [101,4,'Shared brief.'],[212,3,'Release verified.'],
    ])
    assert.deepEqual(posts.find(post=>post.chat_id===212)?.entities,[{type:'bold',offset:0,length:17}])
    assert.equal(posts.find(post=>post.chat_id===212)?.reply_parameters.allow_sending_without_reply,false)
    const receiptDb = new DatabaseSync(join(dir,'server.sqlite'),{readOnly:true})
    try {
      assert.deepEqual({...receiptDb.prepare('select user,original,message from telegram_chief_reply_receipts where event=?').get(id)},
        {user:'212',original:3,message:12})
    } finally {receiptDb.close()}

    for (const action of ['telegramOwnerMessage','telegramOwnerReplies','telegramOwnerAnswer'])
      assert.equal(runtimeCommands.has(action),false)
  } finally { bridge.close() }
})

test('an invite cannot substitute for the pinned Telegram owner identity',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-telegram-owner-mismatch-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const settings = {...config(),users:['212'],owner:{user:'212',repository:'example/widgets'}}
  writeFileSync(join(dir,'telegram.json'),JSON.stringify(settings),{mode:0o600})
  writeFileSync(join(dir,'chief-telegram.json'),JSON.stringify({user:'101'}),{mode:0o600})
  writeFileSync(join(dir,'telegram-bot-token'),'123:fixtureTokenForTransportOnly',{mode:0o600})
  const requests: string[] = []
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit)=>{
    const method = new URL(url).pathname.split('/').at(-1)
    if (method==='getMe') return Response.json({ok:true,result:{id:123,is_bot:true}})
    if (method==='getUpdates') return Response.json({ok:true,
      result:JSON.parse(String(init.body)).offset===0 ? [raw(1,212,'Please start work.')] : [],
    })
    return Response.json({ok:true,result:{message_id:12}})
  })
  const bridge = telegramBridge(dir,async action=>{
    requests.push(action)
    return 'Shared brief.'
  },()=>true)
  try {
    const until=Date.now()+4000
    while(!requests.length && Date.now()<until) await delay(30)
    assert.deepEqual(requests,['telegramDMAnswer'])
  } finally { bridge.close() }
})

test('Telegram owner answers resume the exact pending assignment',t=>{
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-telegram-owner-answer-'))
  const p = new Pack(dir,randomUUID(),'Widgets')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const home = p.agent('Nova','Coordinate Pack work','N',{provider:'ollama',model:'fixture'})
  const scope = {source:'telegram:123:212',repository:'example/widgets',member:p.one('select owner from threads where id=?',home).owner}
  const origin = telegramOwnerMessage(p,scope,randomUUID(),'Check the release.')
  const task = p.claim()!
  const card = p.tx(()=>{
    const id = p.askOwner(task,'Which release tag?')
    p.finish(task,'waiting_for_input')
    return id
  })
  const reference = card.slice(0,8)+'-1', key = randomUUID()
  assert.match(telegramOwnerReplies(p,scope,[origin])[0]?.text,/Which release tag\?/)
  assert.equal(telegramOwnerAnswer(p,scope,[],key,reference,'v1.2.3'),false)
  assert.equal(telegramOwnerAnswer(p,scope,[origin],key,reference,'v1.2.3'),true)
  assert.equal(telegramOwnerAnswer(p,scope,[origin],key,reference,'v1.2.3'),true)
  assert.equal(p.one('select state from tasks where id=?',task.id).state,'queued')
  assert.equal(p.one('select state from cards where id=?',card).state,'submitted')
  assert.deepEqual(telegramOwnerReplies(p,scope,[origin]),[])
})

test('Chief receives a pinned Telegram owner’s caption and screenshot on the same tracked task',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-chief-telegram-photo-'))
  const packs=new Set<Pack>()
  const p=setupCommandCenter(dir,packs)
  const {thread,member}=chiefChat(p)!
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  writeFileSync(join(dir,'chief-telegram.json'),JSON.stringify({user:'212'}),{mode:0o600})
  writeFileSync(join(dir,'chief-telegram-bot-token'),'123:fixtureTokenForTransportOnly',{mode:0o600})
  const photo=(id:number, user:number, chatType:string)=>({
    update_id:id,message:{...raw(id,user,'',chatType).message,text:undefined,
      caption:'Help me enable Nova.',photo:[{file_id:'thumbnail',width:80,height:100},
        {file_id:'original',width:800,height:1000,file_size:1000}]},
  })
  const updates=[photo(1,111,'private'),photo(2,212,'group'),photo(3,212,'private')]
  const expectedBytes=Buffer.from('89504e470d0a1a0a0000000d49484452','hex')
  const downloaded:string[]=[]
  const receipts:Record<string,unknown>[]=[]
  const posts:Record<string,any>[]=[]
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit)=>{
    const method=new URL(url).pathname.split('/').at(-1)
    if (method==='fixture.png') return new Response(new Uint8Array(expectedBytes))
    const args=JSON.parse(String(init.body))
    if (method==='getMe') return Response.json({ok:true,result:{id:123,is_bot:true}})
    if (method==='getUpdates') return Response.json({ok:true,result:updates.filter(update=>update.update_id>=args.offset)})
    if (method==='getFile') {
      assert.equal(receipts.length,1)
      downloaded.push(args.file_id)
      return Response.json({ok:true,result:{file_path:'photos/fixture.png'}})
    }
    if (method==='setMessageReaction') {
      receipts.push(args)
      // A rejected reaction must not prevent the agent from receiving the photo.
      return Response.json({ok:false,error_code:400},{status:400})
    }
    assert.equal(method,'sendMessage')
    posts.push(args)
    return Response.json({ok:true,result:{message_id:12}})
  })
  const bridge=telegramBridge(dir,async (action,args)=>{
    const source=String(args.source)
    if (action==='chiefConnectorMessage') {
      const image=connectorImageInput.parse(args.image)
      const id=chiefConnectorMessage(p,source,String(args.key),String(args.text),undefined,[image])
      const task=p.one('select task from events where id=?',id).task
      assert.equal(p.one('select input from tasks where id=?',task).input,'Help me enable Nova.')
      assert.deepEqual(turnAttachments(p,thread,task).images,[{
        type:'image',mimeType:'image/png',data:expectedBytes.toString('base64'),
      }])
      p.event(thread,task,member,'text',{text:'I received your screenshot.'})
      return id
    }
    assert.equal(action,'chiefConnectorReplies')
    return chiefConnectorReplies(p,source,args.origins as string[])
  },()=>true,true)
  try {
    const until=Date.now()+5000
    while(!posts.length && Date.now()<until) await delay(30)
    assert.deepEqual(receipts,[{chat_id:212,message_id:3,reaction:[{type:'emoji',emoji:'👀'}]}])
    assert.deepEqual(downloaded,['original'])
    assert.equal(p.rows('select id from tasks').length,1)
    assert.equal(posts[0]?.reply_parameters.message_id,3)
    assert.equal(posts[0]?.text,'I received your screenshot.')
  } finally { bridge.close() }
})

test('long managed Telegram replies keep every character and rebase rich-text entities in each part',()=>{
  const text='🐺 '+('abc '.repeat(1300))+'last sentence.'
  const pieces=telegramReplies('**'+text+'**')
  assert.ok(pieces.length>1)
  assert.equal(pieces.map(piece=>piece.text).join(''),text)
  assert.ok(pieces.every(piece=>piece.text.length<=4096))
  assert.ok(pieces.every(piece=>piece.entities?.some(entity=>entity.type==='bold'&&entity.offset===0)))
})

test('Chief enables Nova’s guest tool and the Telegram inbox immediately admits the approved guest',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-chief-telegram-guest-'))
  const packsDir=join(dir,'packs'), server=join(dir,'server')
  mkdirSync(packsDir)
  mkdirSync(server)
  const packs=new Set<Pack>()
  const p=setupCommandCenter(packsDir,packs)
  const {thread,member}=chiefChat(p)!
  p.applySwitch(p.one('select * from threads where id=?',thread),JSON.stringify({provider:'ollama',model:'fixture'}))
  const configRow={...config(),owner:{user:'212',repository:'example/widgets'}}
  writeFileSync(join(server,'telegram.json'),JSON.stringify(configRow),{mode:0o600})
  writeFileSync(join(server,'chief-telegram.json'),JSON.stringify({user:'212'}),{mode:0o600})
  writeFileSync(join(server,'telegram-bot-token'),'123:fixtureTokenForTransportOnly',{mode:0o600})
  const inbox=telegramInbox(join(server,'server.sqlite'),'123',configRow)
  t.after(()=>{inbox.close();p.db.close();rmSync(dir,{recursive:true,force:true})})
  const origin=chiefConnectorMessage(p,'telegram:222:212',randomUUID(),
    'Enable the Telegram guest tool for Nova. Add Telegram user ID 101 at the Brief level for Nova and verify the setting.')
  assert.equal(inbox.admit('101'),false)
  let calls=0
  const engine=new Engine(packs,async (op,args)=>{
    assert.equal(op,'provider')
    assert.equal(args.member,member)
    const request=JSON.parse(args.body)
    assert.ok(request.tools.some((tool:any)=>tool.function.name==='pack_telegram_guest_access'))
    const action=['enable','allow','status'][calls++]
    if (action==='status') {
      const update = raw(1,101,'Guest question')
      inbox.receive(telegramUpdate({...update,message:{...update.message,from:{...update.message.from,username:'0xSector'}}})!)
    }
    if (!action) {
      const transcript = JSON.stringify(request.messages)
      assert.match(transcript,/handleKnown.*true/)
      assert.match(transcript,/queued.*1/)
      assert.doesNotMatch(transcript,/Guest question/)
    }
    const delta=action ? {role:'assistant',tool_calls:[{index:0,id:'telegram-guest-'+action,type:'function',
      function:{name:'pack_telegram_guest_access',arguments:JSON.stringify({action,...(action==='allow'?{user:'101',level:'brief'}:{}),...(action==='status'?{handle:'@0xSector'}:{})})}}]} :
      {role:'assistant',content:'I enabled guest access to Nova and verified that the guest is approved.'}
    const chunk=(packet:object,finish_reason:string|null)=>'data: '+JSON.stringify({
      id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta:packet,finish_reason}],
    })+'\n\n'
    return {type:'text/event-stream',content:chunk(delta,null)+chunk({},action?'tool_calls':'stop')+'data: [DONE]\n\n'}
  })
  const task=p.claim()!
  await engine.run(p,task,new AbortController())
  assert.deepEqual(p.rows("select outcome from kit_activity where tool='telegram.guest_access' order by rowid").map(row=>row.outcome),['ok','ok','ok'])
  assert.match(chiefConnectorReplies(p,'telegram:222:212',[origin])[0]?.text,/verified/)
  assert.equal(inbox.admit('101'),true)
  assert.equal(inbox.next()?.text,'Guest question')
  const ownerInbox=telegramInbox(join(server,'server.sqlite'),'123',{...configRow,users:['212'],invites:[]},'212:example/widgets',true)
  try {
    assert.equal(ownerInbox.admit('101'),false)
    assert.equal(ownerInbox.admit('212'),true)
  } finally { ownerInbox.close() }
})

test('Telegram guests use the explicitly granted work level without gaining owner administration',t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-telegram-levels-'))
  const packs=join(dir,'packs'), server=join(dir,'server')
  mkdirSync(packs)
  mkdirSync(server)
  const p=new Pack(packs,randomUUID(),'Widgets')
  const home=p.agent('Nova','Coordinate Pack work','N',{provider:'ollama',model:'fixture'})
  const member=p.one('select owner from threads where id=?',home).owner
  const settings={...config(),pack:p.id,member}
  const inbox=telegramInbox(join(server,'server.sqlite'),'123',settings)
  const db=new DatabaseSync(join(server,'server.sqlite'))
  t.after(()=>{db.close();inbox.close();p.db.close();rmSync(dir,{recursive:true,force:true})})
  db.prepare('insert into telegram_guest_access values(?,?,1,?)').run(['123',p.id,member].join(':'),'101','read')
  assert.deepEqual(inbox.scopedGuests().map(guest=>({...guest})),[{user:'101',level:'read'}])
  const scope={source:'telegram:123:101',repository:'example/widgets',member,level:'read' as const}
  const readOrigin=telegramOwnerMessage(p,scope,randomUUID(),'Check the repository.')
  const readTask=p.claim()!
  const read=agentPrincipal(p,readTask,randomUUID(),[{id:randomUUID(),name:'Vox'}])
  assert.equal(read.telegramGuestLevel,'read')
  assert.equal(read.readOnlyTask,true)
  assert.equal(sessionAllows(read,'github.repository'),true)
  assert.equal(sessionAllows(read,'team.consult'),false)
  assert.equal(sessionAllows(read,'pack.query'),false)
  assert.equal(sessionAllows(read,'telegram.guest_access'),false)
  db.prepare("update telegram_guest_access set level='work' where user='101'").run()
  assert.throws(()=>read.guard(),/access level changed/)
  p.finish(readTask,'completed')
  const workScope={...scope,level:'work' as const}
  const workOrigin=telegramOwnerMessage(p,workScope,randomUUID(),'Ask Vox to check the release.')
  const workTask=p.claim()!
  assert.equal(p.one('select task from events where id=?',workOrigin).task,workTask.id)
  const work=agentPrincipal(p,workTask,randomUUID(),[{id:randomUUID(),name:'Vox'}])
  assert.notEqual(workTask.thread,readTask.thread)
  assert.notEqual(workOrigin,readOrigin)
  assert.equal(sessionAllows(work,'team.consult'),true)
  assert.equal(sessionAllows(work,'github.create_issue'),true)
  assert.equal(sessionAllows(work,'telegram.guest_access'),false)
  assert.equal(sessionAllows(work,'chief.staff'),false)
  assert.equal(work.connectorOperator,false)
})

test('old verified-owner origins and uncertain reply reservations survive a restart',t=>{
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-telegram-owner-receipt-'))
  const settings={...config(),users:['212'],invites:[]}
  const file=join(dir,'server.sqlite'),scope='212:example/widgets'
  let inbox=telegramInbox(file,'123',settings,scope,true)
  const origin=randomUUID(),event=randomUUID()
  try {
    assert.equal(inbox.receive(telegramUpdate(raw(31,212,'Verify the release'))!),true)
    inbox.acceptChief(inbox.next()!,origin)
    const db=new DatabaseSync(file)
    try {db.prepare('update telegram_chief_origins set at=? where origin=?').run(Date.now()-4*86_400_000,origin)} finally {db.close()}
    assert.deepEqual(inbox.chiefOrigins('212'),[])
    assert.equal(inbox.chiefOrigins('212',0)[0].origin,origin)
    assert.equal(inbox.chiefOrigins('101',0).length,0)
    assert.equal(inbox.reserveChiefReply(event),true)
    inbox.close()
    inbox=telegramInbox(file,'123',settings,scope,true)
    assert.equal(inbox.reserveChiefReply(event),false)
    const receiptDb=new DatabaseSync(file,{readOnly:true})
    try {assert.equal(receiptDb.prepare('select count(*) n from telegram_chief_reply_receipts').get()?.n,0)} finally {receiptDb.close()}
  } finally {inbox.close();rmSync(dir,{recursive:true,force:true})}
})
