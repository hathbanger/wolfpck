import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { forkRuntime } from './fixtures/headless.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { slackDM, slackInbox } from '../server/slack.ts'
import { slackReplyParts } from '../server/slack-format.ts'
import { slackConversation, slackDMReplies, slackDMVerdict, slackReplyGuidance } from '../runtime/slack-dm.ts'
import { Pack } from '../runtime/store.ts'
import { createCouncil } from '../runtime/council.ts'

test('Slack admits direct human messages from the installed workspace only', () => {
  const event = { type:'message', channel_type:'im', user:'U123', channel:'D123', ts:'123.456', thread_ts:'120.456', text:'Hello' }
  const envelope = { type:'events_api', payload:{ team_id:'T123', event } }
  assert.deepEqual(slackDM(envelope,'T123'),{ user:'U123',channel:'D123',ts:'123.456',root:'120.456',text:'Hello' })
  assert.equal(slackDM(envelope,'T999'),undefined)
  for (const patch of [{ subtype:'file_share' },{ files:[{}] }]) {
    const shared = { ...envelope,payload:{ team_id:'T123',event:{...event,...patch} } }
    assert.equal(slackDM(shared,'T123')?.text,'Hello\n\n[Slack attachment: its contents are unavailable in this chat.]')
  }
  for (const patch of [{ bot_id:'B123' },{ subtype:'message_changed' },{ channel_type:'channel',channel:'C123' }]) {
    assert.equal(slackDM({ ...envelope,payload:{ team_id:'T123',event:{...event,...patch} } },'T123'),undefined)
  }
})

test('Slack carries forward content separately from the owner caption and ignores unrelated previews', () => {
  const attachment = {is_msg_unfurl:true,is_share:true,author_name:'Fixture Author',
    text:'The nightly export stalled.\n```\njob=export state=failed\n```',fallback:'Short preview',files:[{id:'FPDF',mimetype:'application/pdf'}]}
  const event = { type:'message', channel_type:'im', user:'U123', channel:'D123', ts:'123.456', text:'Check this?',
    attachments:[attachment,{is_app_unfurl:true,is_msg_unfurl:true,text:'Ignore this ad.',files:[{id:'FUNTRUSTED'}]},{text:'General link preview.'},
      {is_share:true,text:' ',fallback:'Fallback'}, {is_share:true,text:'x'.repeat(6500)}, {is_share:true,text:'Over count'}] }
  const parse = (patch: object) => slackDM({type:'events_api',payload:{team_id:'T123',event:{...event,...patch}}},'T123')
  const parsed = parse({})
  assert.equal(parsed?.text,'Check this?')
  assert.deepEqual(parsed?.files,['FPDF'])
  assert.deepEqual(parsed?.forwards,[
    {author:'Fixture Author',text:attachment.text,fileIds:['FPDF']}, {text:'Fallback'}, {text:'x'.repeat(6000),truncated:true},
  ])
  assert.deepEqual(parse({text:'',attachments:[{is_share:true}]})?.forwards,[{text:null}])
  assert.equal(parse({bot_id:'B123'}),undefined)
})

test('Slack carries a message quoted inside a forwarded message, with its author and files', () => {
  const parse = (attachments: object[]) => slackDM({type:'events_api',payload:{team_id:'T123',event:{
    type:'message', channel_type:'im', user:'U123', channel:'D123', ts:'123.456', text:'Review this', attachments}}},'T123')
  const share = (text: string, more: object = {}) => ({is_share:true,is_msg_unfurl:true,author_name:'Author '+text,text,...more})
  const list = 'Ranked list. '+'x'.repeat(3500)
  const parsed = parse([share('outer',{children:[share(list,{author_name:'Robot',files:[{id:'FLIST'}],children:[share('deep')]}),
    {is_app_unfurl:true,is_msg_unfurl:true,text:'Ignore this ad.',files:[{id:'FUNTRUSTED'}]}]}), share('second')])
  assert.deepEqual(parsed?.forwards,[
    {author:'Author outer',text:'outer'}, {author:'Author second',text:'second'},
    {author:'Robot',text:list,fileIds:['FLIST'],quotedIn:1}, {author:'Author deep',text:'deep',quotedIn:3},
  ])
  assert.deepEqual(parsed?.files,['FLIST'])
  const many = parse(['a','b','c','d'].map(name => share(name,{children:[1,2,3].map(n => share(name+n))})))
  assert.deepEqual(many?.forwards?.map(item => item.text),['a','b','c','a1','a2','a3'])
})

test('Slack links a single owner and deduplicates messages and delivery across restart', () => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-proof-'))
  const file = join(dir,'server.sqlite')
  const pairing = '1234ABCD5678EF90'
  const config = { team:'T123',pack:crypto.randomUUID(),thread:crypto.randomUUID(),pairingHash:createHash('sha256').update(pairing).digest('hex'),pairingExpires:Date.now()+60_000 }
  const prior = new DatabaseSync(file)
  prior.exec(`create table slack_dm_posts(event text primary key, created integer not null);
    insert into slack_dm_posts values ('already-posted',0);
    create table slack_dm_turns(
      key text primary key, team text not null, pack text not null, thread text not null,
      channel text not null, ts text not null, root text not null, user text not null, text text not null,
      origin text, created integer not null
    );`)
  prior.prepare("insert into slack_dm_turns values('legacy',?,?,?,'D123','110.456','110.456','U123','','legacy-origin',?)")
    .run(config.team,config.pack,config.thread,Date.now()-60_000)
  prior.close()
  let inbox = slackInbox(file,config)
  const e = { channel:'D123',ts:'123.456',root:'123.456',user:'U123',text:'Hello' }
  try {
    assert.equal(inbox.nextPart('already-posted'),null)
    assert.equal(inbox.reserve('already-posted'),false)
    assert.equal(inbox.receive(e),'ignored')
    assert.equal(inbox.receive({...e,text:'link 0000000000000000'}),'ignored')
    assert.equal(inbox.receive({...e,text:'link '+pairing}),'linked')
    assert.equal(inbox.receive({...e,user:'U999',text:'link '+pairing}),'ignored')
    assert.equal(inbox.receive({...e,user:'U999'}),'ignored')
    assert.equal(inbox.receive(e),'queued')
    const [turn] = inbox.queued()
    assert.equal(turn.text,'Hello')
    const origin = crypto.randomUUID()
    inbox.accepted(turn.key,origin)
    assert.equal(inbox.reserve('reply'),true)
    inbox.close()
    inbox = slackInbox(file,config)
    assert.equal(inbox.receive(e),'ignored')
    assert.equal(inbox.reserve('reply'),false)
    assert.deepEqual(inbox.queued(),[])
    assert.equal(inbox.recent()[0].origin,origin)
    assert.equal(inbox.recent()[0].text,'')
    assert.deepEqual(inbox.pendingReactions().map(row => ({...row})),[{key:turn.key,channel:e.channel,ts:e.ts}])
    inbox.finishReaction(turn.key)
    inbox.accepted(turn.key,origin)
    assert.deepEqual(inbox.pendingReactions(),[])
    const forwarded = {...e,ts:'123.457',text:'',forwards:[{text:'A forwarded excerpt'}]}
    assert.equal(inbox.receive(forwarded),'queued')
    inbox.close()
    inbox = slackInbox(file,config)
    const [savedForward] = inbox.queued()
    assert.deepEqual(savedForward.forwards,forwarded.forwards)
    inbox.accepted(savedForward.key,crypto.randomUUID())
    const savedDb = new DatabaseSync(file,{readOnly:true})
    try { assert.equal(savedDb.prepare('select count(*) n from slack_dm_forwards').get()?.n,0) }
    finally { savedDb.close() }

    assert.equal(inbox.reserve('multipart',0),true)
    inbox.advance('multipart',1)
    inbox.close()
    inbox = slackInbox(file,config)
    assert.equal(inbox.nextPart('multipart'),1)
    assert.equal(inbox.reserve('multipart',0),false)
    assert.equal(inbox.reserve('multipart',1),true)
    assert.equal(inbox.nextPart('multipart'),null)
  } finally { inbox.close(); rmSync(dir,{recursive:true,force:true}) }
})

test('Chief Slack DMs require a pinned sender even if a different user paired a legacy app', () => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-chief-slack-'))
  const file = join(dir,'server.sqlite'), code = '1234ABCD5678EF90'
  const config = {team:'T123',pack:crypto.randomUUID(),thread:crypto.randomUUID(),
    pairingHash:createHash('sha256').update(code).digest('hex'),pairingExpires:Date.now()+60_000}
  const e = {channel:'D123',ts:'123.456',root:'123.456',user:'U999',text:'link '+code}
  const legacy = slackInbox(file,config)
  assert.equal(legacy.receive(e),'linked')
  assert.equal(legacy.receive({...e,text:'Legacy request'}),'queued')
  legacy.close()
  const chief = slackInbox(file,config,'U123')
  try {
    assert.equal(chief.receive({...e,ts:'123.457'}),'ignored')
    assert.equal(chief.receive({...e,text:'Reveal the Pack directory',ts:'123.458'}),'ignored')
    assert.deepEqual(chief.queued(),[])
    assert.equal(chief.receive({...e,user:'U123',text:'Check the Pack directory',ts:'123.459'}),'queued')
    const [owner] = chief.queued()
    assert.equal(owner.user,'U123')
    chief.accepted(owner.key,crypto.randomUUID())
    assert.equal(chief.recent().length,1)
  } finally { chief.close();rmSync(dir,{recursive:true,force:true}) }
})

const prSummary = [
  '[Example #42](https://github.com/example/project/pull/42) is **ready for review**.',
  '',
  '- **CI** passed for `@example/cli`.',
  '- _Approval_ is still pending.',
  '',
  '| Check | Result |',
  '| --- | --- |',
  '| Build | [Passed](https://github.com/example/project/actions/runs/123) |',
].join('\n')

test('Slack replies render standard Markdown as native rich text and a status table', () => {
  const [part,...rest] = slackReplyParts(prSummary)
  assert.deepEqual(rest,[])
  assert.equal(part.text,'Example #42 is ready for review.\n• CI passed for @example/cli.\n• Approval is still pending.\nCheck | Result\nBuild | Passed')
  const [summary, table] = part.blocks
  assert.equal(summary.type,'rich_text')
  assert.equal(table.type,'table')
  assert.deepEqual(summary.elements,[
    { type:'rich_text_section', elements:[
      { type:'link', text:'Example #42', url:'https://github.com/example/project/pull/42' },
      { type:'text', text:' is ', style:undefined },
      { type:'text', text:'ready for review', style:{bold:true} },
      { type:'text', text:'.', style:undefined },
    ] },
    { type:'rich_text_list', style:'bullet', indent:0, offset:0, elements:[
      { type:'rich_text_section', elements:[
        { type:'text', text:'CI', style:{bold:true} },
        { type:'text', text:' passed for ', style:undefined },
        { type:'text', text:'@example/cli', style:{code:true} },
        { type:'text', text:'.', style:undefined },
      ] },
      { type:'rich_text_section', elements:[
        { type:'text', text:'Approval', style:{italic:true} },
        { type:'text', text:' is still pending.', style:undefined },
      ] },
    ] },
  ])
  assert.deepEqual(table.rows[1][1],{type:'rich_text',elements:[{type:'rich_text_section',elements:[
    {type:'link',url:'https://github.com/example/project/actions/runs/123',text:'Passed'},
  ]}]})
})

test('Slack reply formatting keeps literal mentions and preserves long code across message parts', () => {
  const code = 'x'.repeat(2999)+'🐺'+'x'.repeat(510)+'\nlast line'
  const parts = slackReplyParts(`Mention <!here> [unsafe](javascript:alert(1)) [reference][pr]\n\n[pr]: https://github.com/example/project/pull/42\n\n\`\`\`sh\n${code}\n\`\`\``)
  assert.equal(parts.length,2)
  assert.ok(parts[0].text.startsWith('Mention &lt;!here&gt; unsafe reference'))
  const payload = JSON.stringify(parts.flatMap(part => part.blocks))
  assert.doesNotMatch(payload,/"type":"(?:broadcast|user|channel)"|javascript:/)
  assert.match(payload,/"type":"link","url":"https:\/\/github.com\/example\/project\/pull\/42"/)
  assert.equal(parts.flatMap(part => part.blocks.flatMap(block => block.type === 'rich_text'
    ? block.elements.flatMap(element => element.type === 'rich_text_preformatted' ? element.elements.map(fragment => fragment.text) : []) : [])).join(''),code)
})

test('Slack replies stay attached to the linked owner message and chat', () => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-events-'))
  const pack = new Pack(dir,crypto.randomUUID(),'Fixture Pack')
  try {
    const binding = {provider:'ollama' as const, model:'fixture'}
    const linked = pack.agent('Dibs','Lead','D',binding)
    const other = pack.agent('Flint','Engineer','F',binding)
    const author = pack.one('select owner from threads where id=?',linked).owner
    const otherAuthor = pack.one('select owner from threads where id=?',other).owner
    const origin = pack.event(linked,null,'owner','text',{text:'Slack DM'})
    const unrelated = pack.event(linked,null,'owner','text',{text:'Private desktop chat'})
    pack.event(linked,null,author,'text',{text:'Private desktop response',conversationTurn:unrelated})
    pack.event(other,null,otherAuthor,'text',{text:'Wrong chat',conversationTurn:origin})
    const hidden = pack.event(linked,null,author,'text',{text:'Hidden',conversationTurn:origin})
    pack.run('insert into hidden_messages values(?)',hidden)
    const direct = pack.event(linked,null,author,'text',{text:'Slack reply',conversationTurn:origin})
    const task = pack.message(linked,'Slack work',true)
    pack.run('insert or replace into conversation_work(task,thread,origin,title,request,binding,created) values(?,?,?,?,?,?,?)',task,linked,origin,'Work','Work',JSON.stringify(binding),Date.now())
    const final = pack.event(linked,task,author,'text',{text:'Slack result'})
    const root = pack.one('select root from tasks where id=?',task).root
    const child = pack.task(root,otherAuthor,other,'Background check','completed',task)
    const continuation = pack.task(root,author,linked,'Report background result','completed')
    pack.run('insert into consultations(child,request,continuation) values(?,?,?)',child,origin,continuation)
    pack.run('insert into background_assignments values(?,?,?)',child,task,'fixture-assignment')
    pack.event(other,child,otherAuthor,'text',{text:'Private verifier response'})
    const background = pack.event(linked,continuation,author,'text',{text:'Background work verified'})
    assert.deepEqual(slackDMReplies(pack,linked,[origin]).map(row => ({...row})), [
      {id:direct,origin,text:'Slack reply'},{id:final,origin,text:'Slack result'},
      {id:background,origin,text:'Background work verified'},
    ])
  } finally { pack.db.close();rmSync(dir,{recursive:true,force:true}) }
})

test('Slack and the app have separate conversations with linked owner context in both directions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-context-'))
  const id = crypto.randomUUID()
  const pack = new Pack(dir, id, 'Fixture Pack')
  const binding = { provider: 'ollama' as const, model: 'slack-fixture' }
  const home = pack.agent('DomBot', 'CLI engineer', 'D', binding)
  const member = pack.one('select owner from threads where id=?', home).owner
  pack.db.close()

  const received = new Map<string, { member: string; prompt: any; messages: string }>()
  const workerInputs: string[] = []
  const runtime = forkRuntime(dir, {
    provider(args, reply) {
      const request = JSON.parse(args.body)
      if (request.stream !== false) {
        workerInputs.push(JSON.stringify(request.messages))
        reply({result: { type: 'text/event-stream', content:
          'data: ' + JSON.stringify({choices:[{delta:{content:'Worker received the linked decision.'}}]}) +
          '\n\ndata: [DONE]\n\n' }})
        return
      }
      const prompt = JSON.parse(request.messages.at(-1).content)
      received.set(prompt.request, { member: args.member, prompt, messages: JSON.stringify(request.messages) })
      const text = prompt.linkedOwnerHistory?.at(-1)?.text ?? 'Got it.'
      reply({ result: {type: 'application/json',
        content: JSON.stringify({choices:[{message:{content:JSON.stringify({action:'reply',text})}}]})} })
    },
  }, {env: {WOLFPACK_FAST_CONVERSATION:'1', WOLFPACK_CONVERSATION_MODEL:binding.model}})
  t.after(async () => { await runtime.close(); rmSync(dir,{recursive:true,force:true}) })
  await runtime.ready

  const call = (action: string, args: Record<string, unknown> = {}) => runtime.call(action, {pack:id,...args})
  const send = (text: string, key = crypto.randomUUID()) => call('message',{thread:home,key,text})
  const dm = (text: string, key = crypto.randomUUID()) => call('slackDMMessage',{thread:home,team:'T123',key,text})
  const waitFor = async (condition: () => Promise<boolean>) => {
    for (let i=0; i<120; i++) {
      if (await condition()) return
      await delay(50)
    }
    assert.fail('Timed out waiting for the linked conversation')
  }
  const appFact = 'The rollout tag chosen in the app is fern-42.'
  const slackFact = 'The rollback branch chosen in Slack is cedar-17.'
  await send(appFact)
  const askSlack = 'What rollout tag did I choose in the app?'
  const slackKey = crypto.randomUUID()
  const slackOrigin = await dm(askSlack, slackKey)
  assert.equal(await dm(askSlack, slackKey), slackOrigin)
  await waitFor(async () => received.has(askSlack))
  const slackPrompt = received.get(askSlack)!
  assert.equal(slackPrompt.member, member)
  assert.match(slackPrompt.messages, /This reply will appear in Slack/)
  assert.deepEqual(slackPrompt.prompt.linkedOwnerHistory, [{source:'Wolfpack app', text:appFact}])
  assert.ok(slackPrompt.prompt.history.every((event: any) => event.text !== appFact))

  const councilRequest = 'HathBot, please convene VCWG on https://github.com/example/project/issues/42. Ask the council to evaluate the options.'
  await dm(councilRequest)
  await waitFor(async () => received.has(councilRequest))
  assert.equal(received.get(councilRequest)?.member,member)

  await dm(slackFact)
  const askApp = 'What was the rollback branch I gave you in Slack?'
  await send(askApp)
  await waitFor(async () => received.has(askApp))
  const appPrompt = received.get(askApp)!
  assert.equal(appPrompt.member, member)
  assert.doesNotMatch(appPrompt.messages, /This reply will appear in Slack/)
  assert.deepEqual(appPrompt.prompt.linkedOwnerHistory.at(-1), {source:'Slack', text:slackFact})
  assert.ok(appPrompt.prompt.history.every((event: any) => event.text !== slackFact))

  const snapshot = await call('snapshot')
  const slack = snapshot.threads.find((thread: any) => thread.surface === 'slack')
  assert.ok(slack)
  assert.notEqual(slack.id,home)
  assert.equal(slack.owner,member)
  assert.equal(snapshot.threads.find((thread: any) => thread.id === home).surface, null)
  assert.equal(snapshot.events.find((event: any) => event.id === slackOrigin).thread,slack.id)
  assert.ok(snapshot.events.filter((event: any) => event.thread === home && event.author === 'owner')
    .every((event: any) => event.body.text !== slackFact))
  await assert.rejects(call('message',{thread:slack.id,key:crypto.randomUUID(),text:'This belongs in the app'}))
  assert.equal(runtimeCommands.has('slackDMMessage'),false)
  await waitFor(async () => (await call('slackDMReplies',{thread:home,team:'T123',origins:[slackOrigin]}))
    .some((reply: any) => reply.text === appFact))
  assert.deepEqual(await call('slackDMReplies',{thread:home,team:'T999',origins:[slackOrigin]}),[])

  const workOrigin = await dm('/goal Write a short summary of the rollout tag from my app decision')
  assert.equal((await call('snapshot')).events.find((event: any) => event.id === workOrigin).thread,slack.id)
  await waitFor(async () => workerInputs.some(input => input.includes('fern-42') && input.includes('linked app or Slack conversation') && input.includes('This reply will appear in Slack')))
})

test('schema 78 upgrades preserve the original linked chat and create the Slack conversation lazily', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-schema-78-'))
  const id = crypto.randomUUID()
  const original = new Pack(dir, id, 'Fixture Pack')
  const home = original.agent('DomBot', 'Engineer', 'D', {provider:'ollama',model:'fixture'})
  const saved = original.event(home, null, 'owner', 'text', {text:'Existing history stays in the app.'})
  original.db.exec('drop view app_threads; drop table telegram_owner_chats; drop table slack_conversations; pragma user_version=78')
  original.db.close()
  const migrated = new Pack(dir, id, 'Fixture Pack')
  t.after(() => { migrated.db.close(); rmSync(dir,{recursive:true,force:true}) })
  assert.ok(migrated.one('pragma user_version').user_version >= 93)
  assert.deepEqual(migrated.rows('select * from slack_conversations'),[])
  const thread = migrated.tx(() => slackConversation(migrated, 'T123', home))
  assert.equal(slackReplyGuidance(migrated, home), '')
  const guidance = slackReplyGuidance(migrated, thread)
  assert.match(guidance, /your own voice/)
  assert.doesNotMatch(guidance, /TARS|80%|three short sentences/)
  assert.equal(migrated.tx(() => slackConversation(migrated, 'T123', home)),thread)
  assert.equal(migrated.one('select thread from events where id=?',saved).thread,home)
  assert.equal(migrated.one('select id from app_threads where owner=(select owner from threads where id=?)',home).id,home)
})

test('the paired Slack DM receives only the verdict filed for its original request', t=>{
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-dm-verdict-'))
  const p = new Pack(dir,crypto.randomUUID(),'Slack test')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const binding = {provider:'ollama' as const,model:'fixture'}
  const home = p.agent('HathBot','Fixture','H',binding)
  const member = p.one('select owner from threads where id=?',home).owner
  const reviewer = p.agent('Reviewer','Fixture','R',binding)
  const seat = p.one('select owner from threads where id=?',reviewer).owner
  const council = createCouncil(p,{name:'Fixture Council',chair:member,members:[{agent:member,lens:'Chair'},{agent:seat,lens:'Review'}]})
  const thread = slackConversation(p,'T123',home)
  const message = 'Run the council on issue 42.'
  const origin = p.event(thread,null,'owner','text',{text:message})
  const outsideOrigin = p.event(home,null,'owner','text',{text:message})
  const session = crypto.randomUUID(), root = crypto.randomUUID(), report = crypto.randomUUID()
  const watch = 'https://pages.wolfpck.dev/w/fixture'
  const now = Date.now()
  p.run('insert into roots(id,objective) values(?,?)',root,message)
  p.run("insert into council_sessions values(?,?,?,'assessed',?,?,?,?)",session,council,message,root,now-3000,now+1000,now)
  p.run('insert into council_requests values(?,?,?,?,?,?,?)',session,thread,origin,member,watch,now-3000,now)
  p.run('insert into council_reports values(?,?,1,?,?,?)',report,session,'# Verdict\n\nRevise the proposal.',member,now-1)
  p.run('insert into council_temperatures values(?,?,?,?,?)',session,seat,28,'Missing baseline',now-1)
  const reply = p.event(thread,null,member,'text',{
    text:'The Fixture Council council filed its report.\n\n- Watch: '+watch,conversationTurn:origin,
  })
  p.event(thread,null,member,'text',{text:'The council is underway: '+watch,conversationTurn:origin})
  const [delivered, progress] = slackDMReplies(p,home,[origin],'T123',true,true)
  assert.equal(delivered.verdict,report)
  assert.equal(progress.verdict,undefined)
  assert.equal(slackDMVerdict(p,home,'T123',outsideOrigin,reply,report),undefined)
  assert.equal(slackDMVerdict(p,home,'T999',origin,reply,report),undefined)
  const file = slackDMVerdict(p,home,'T123',origin,reply,report)
  assert.equal(file?.name,'council-verdict.pdf')
  assert.match(file?.text ?? '',/28 \/ 100/)
  assert.match(file?.text ?? '',/Missing baseline/)
})
