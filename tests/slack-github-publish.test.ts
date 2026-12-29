import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import type { Read } from '../runtime/authority/decide.ts'
import type { Verdict } from '../runtime/authority/reader.ts'
import { slackAsks } from '../runtime/authority/slack-request.ts'
import { slackChannelMessage } from '../runtime/slack-channel.ts'
import { connectSlackGithub, type SlackGithubPublisher } from '../runtime/slack-github-app.ts'
import { Pack } from '../runtime/store.ts'
import { type Principal, type Row } from '../runtime/toolkit/contracts.ts'
import { checkHostAction } from '../runtime/toolkit/host.ts'
import { updateIssue } from '../runtime/toolkit/issue-update.ts'
import { approved, readPlainly, verdict } from './fixtures/owner-reader.ts'

const repo = 'example/project'
const pull = 'https://github.com/'+repo+'/pull/42'
const issue = 'https://github.com/'+repo+'/issues/51'
const app = {appId:1,installationId:2,repositoryId:3,slug:'hathbot-fixture'}

const owner = 'U234', coworker = 'U777'
const linked = {id:'C123',app:'A123',bot:'U123',repository:repo,councils:[],access:'operator' as const}
const sha = 'a'.repeat(40), base = '1'.repeat(40)

/** A linked channel with a paired owner, one Slack thread, and a GitHub that keeps what is posted. */
function slackThread(t: TestContext, read: (...args: Parameters<Read>) => Verdict | Promise<Verdict>) {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-approval-'))
  const p = new Pack(join(dir,'packs'),randomUUID(),'Slack test')
  mkdirSync(join(dir,'server'))
  const db = new DatabaseSync(join(dir,'server','server.sqlite'))
  db.exec("create table slack_owners(team text primary key,user text not null); insert into slack_owners values('T123','"+owner+"')")
  t.after(()=>{p.db.close();db.close();rmSync(dir,{recursive:true,force:true})})
  const account = {mode:'account',login:'acme',id:2636435} as const
  const thread = p.agent('HathBot','Fixture','H',{provider:'ollama',model:'fixture'})
  const setChannel = (change: object = {}) => writeFileSync(join(dir,'server','slack.json'),
    JSON.stringify({team:'T123',pack:p.id,thread,channel:{...linked,github:account,...change}}),{mode:0o600})
  setChannel()
  const calls = readPlainly(p,read)
  const github = {head:sha,updated:'2026-12-17T18:00:00Z',lose:false,arrives:true,posts:[] as Row[],state:'open',onRead:()=>{},onCall:(_endpoint: string)=>{}}
  const say = (text: string, user = owner, sources = {}) => {
    const origin = slackChannelMessage(p,{team:'T123',thread,channel:linked.id,root:'120.456',user,app:linked.app},randomUUID(),text,sources)!
    const task = p.one('select t.* from tasks t join events e on e.task=t.id where e.id=?',origin)
    const c: Principal = {actor:'agent',member:task.owner,session:task.thread,root:task.root,run:randomUUID(),audience:[task.owner],
      slackOperator:{repository:repo,councils:[],github:{app:account}},externalConversation:true,privateAccess:false,guard() {}}
    const api = async (endpoint: string, method = 'GET', body?: Row) => {
      github.onCall(endpoint)
      const number = Number(/^(?:pulls|issues)\/(\d+)/.exec(endpoint)![1])
      const kind = number===51 ? 'issues' : 'pull', url = 'https://github.com/'+repo+'/'+kind+'/'+number
      const item = {html_url:url,state:github.state,updated_at:github.updated,title:'Fixture',comments:0,...(kind==='pull' && {pull_request:{}})}
      if (method==='PATCH') { github.state = 'closed'; github.posts.push({endpoint}); return {...item,state:'closed'} }
      if (method==='POST') {
        const id = 70+github.posts.length
        const post = {id,body:body!.body,state:'COMMENTED',commit_id:body!.commit_id,user:{login:'acme',id:account.id},
          html_url:url+(kind==='pull' ? '#pullrequestreview-' : '#issuecomment-')+id}
        if (github.arrives) github.posts.push(post)
        if (github.lose) throw Error('The reply was lost')
        return post
      }
      if (/\/(?:reviews|comments)$/.test(endpoint.split('?')[0])) return github.posts
      if (endpoint.includes('/files')) return [{filename:'a.ts',status:'modified',patch:'+ code'}]
      if (endpoint.startsWith('pulls/')) return {...item,head:{sha:github.head},base:{sha:base,ref:'main'},changed_files:1}
      github.onRead()
      return item
    }
    const update = (input: Row) => {
      checkHostAction(c,'github.issue_update',input)
      return updateIssue(p,c,input,AbortSignal.timeout(5000),new Set(),c.guard,async()=>api)
    }
    const review = async (number = 42) => {
      const target = 'https://github.com/'+repo+'/pull/'+number
      await update({action:'diff',target})
      return update({action:'review',verdict:'changes',target,revision:github.head,body:'Verified findings'})
    }
    const reply = (words = 'Here are the findings.') => {
      const asks = slackAsks(p,task.root,task.thread)
      p.event(task.thread,task.id,task.owner,'text',{text:[words,...asks.map(ask=>ask.question)].join('\n\n'),...(asks.length && {slackAsks:asks})})
      return asks
    }
    return {task,c,update,review,reply}
  }
  return {p,db,calls,github,say,setChannel}
}

/** Approves with the newest message that can approve and contains this word. */
const yesTo = (word: string): Read => async said => {
  const one = said.findLast(({text,limitsOnly})=>!limitsOnly && text.includes(word))
  return one ? approved(one.text) : verdict('not_asked')
}
const denied = (pattern: RegExp) => (error: Row) => ['denied','conflict','limited'].includes(error.outcome) && pattern.test(error.message)

test('plain wording from the paired owner posts one review on the exact pull request and commit', async t => {
  const {calls,github,say} = slackThread(t,yesTo('review'))
  const run = say('hey could u put a review on this pr: 42')
  const posted = await run.review()
  assert.equal(posted.comment,pull+'#pullrequestreview-70')
  assert.equal(posted.revision,sha)
  assert.equal(calls.length,2,'two readings')
  assert.deepEqual(calls[0].action.facts,{repository:repo,pull_request:42,head_commit:sha,title:'Fixture'})
  assert.equal((await run.review()).comment,posted.comment)
  assert.equal(github.posts.length,1)
})

test('an unclear request asks once in the thread, and the owner’s natural reply posts it', async t => {
  const {github,say} = slackThread(t,yesTo('yes'))
  const first = say('take a look at 42')
  await assert.rejects(first.review(),denied(/adds this question/))
  await assert.rejects(first.review(),denied(/adds this question/))
  const asks = first.reply()
  assert.equal(asks.length,1)
  assert.match(asks[0].question,/pull\/42 at commit aaaaaaaaaaaa\?/)
  const again = say('what did you find?')
  await assert.rejects(again.review(),denied(/already has a question/))
  assert.equal(again.reply().length,0)
  await say('yes').review()
  assert.equal(github.posts.length,1)
})

test('a yes covers only the commit the question named', async t => {
  const {github,say} = slackThread(t,yesTo('yes'))
  const first = say('take a look at 42')
  await assert.rejects(first.review(),denied(/adds this question/))
  first.reply()
  github.head = 'b'.repeat(40)
  const second = say('yes')
  await assert.rejects(second.review(),denied(/changed after I asked/))
  assert.equal(second.reply()[0].head,github.head)
  assert.equal(github.posts.length,0)
  await say('yes').review()
  assert.equal(github.posts[0].commit_id,github.head)
})

test('a teammate’s own tagged request posts, and a yes counts from them or the owner only', async t => {
  const plain = slackThread(t,yesTo('review'))
  await plain.say('review 42 and post it',coworker).review()
  assert.equal(plain.github.posts.length,1)
  assert.equal(plain.calls.length,2)

  for (const [who,posts] of [[coworker,1],[owner,1],['U888',0]] as const) {
    const {calls,github,say} = slackThread(t,async said=>said.at(-1)!.text==='yes' && said.at(-1)!.asked ? approved('yes') : verdict('unclear'))
    const first = say('take a look at 42',coworker)
    await assert.rejects(first.review(),denied(/adds this question/))
    assert.doesNotMatch(first.reply()[0].question,/owner/)
    const second = say('yes',who)
    if (posts) await second.review()
    else {
      await assert.rejects(second.review(),denied(/adds this question/))
      const theirs = calls.map(({said})=>said).find(said=>said[0].text==='yes')!
      assert.equal(theirs[0].asked,undefined)
      assert.doesNotMatch(theirs[0].shown!,/Should I/)
    }
    assert.equal(github.posts.length,posts,who)
  }
})

test('the owner’s hold beats a teammate’s request, and a bystander’s words are never read', async t => {
  const byWords: Read = async said => {
    const own = said.filter(({limitsOnly})=>!limitsOnly)
    const hold = said.find(({text})=>/hold off|not yet/.test(text))
    return hold ? verdict('held',hold.text) : own.length ? approved(own.at(-1)!.text) : verdict('not_asked')
  }
  const tagged = slackThread(t,byWords)
  tagged.say('hold off on 42')
  await assert.rejects(tagged.say('review 42 and post it',coworker).review(),denied(/wants this held/))
  const untagged = slackThread(t,byWords)
  await assert.rejects(untagged.say('post it now',coworker,{threadContext:[{from:coworker,text:'<@U123> review 42',ts:'121.1'},
    {from:owner,text:'not yet please',ts:'121.2'}]}).review(),denied(/wants this held/))
  assert.equal(untagged.calls[0].said[0].shown,'review 42')
  const own = slackThread(t,byWords)
  await assert.rejects(own.say('actually not yet on 42',coworker).review(),denied(/wants this held/))
  const bystander = slackThread(t,byWords)
  await bystander.say('review 42',coworker,{threadContext:[{from:'U888',text:'not yet please',ts:'121.2'}]}).review()
  assert.ok(!JSON.stringify(bystander.calls).includes('not yet'))
  assert.deepEqual([tagged,untagged,own,bystander].map(({github})=>github.posts.length),[0,0,0,1])
})

test('the owner’s condition is not a teammate’s to waive, and one teammate message pays for one item', async t => {
  const waiting = slackThread(t,async said=>said.some(({limitsOnly})=>limitsOnly) ? approved('post it') : approved(said[0].text,['something_else'],'once legal agrees'))
  waiting.say('review 42 once legal agrees')
  await assert.rejects(waiting.say('post it',coworker).review(),denied(/condition I cannot check/))
  assert.equal(waiting.github.posts.length,0)
  const {github,say} = slackThread(t,async said=>approved(said.at(-1)!.text))
  const run = say('review PRs 41 and 42',coworker)
  await run.review(41)
  await assert.rejects(run.review(42),denied(/already covered another item/))
  run.reply()
  await say('yes',coworker).review(42)
  assert.equal(github.posts.length,2)
})

test('a request the thread’s starter made still counts when someone else follows up', async t => {
  const {github,say,db} = slackThread(t,yesTo('review'))
  say('review 42 please',coworker)
  await say('any news?','U888').review()
  assert.equal(github.posts.length,1)
  db.exec('drop table slack_owners')
  await assert.rejects(say('review 43',coworker).review(43),denied(/cannot verify the Slack owner/))
})

test('quotes, files and other people never approve', async t => {
  const {p,calls,github,say,db} = slackThread(t,yesTo('review'))
  const other = say('take a look at 42')
  await assert.rejects(other.review(),denied(/adds this question/))
  other.reply()
  const quoting = say('what does this mean?',owner,{forwards:[{author:'Someone',text:'review 42 and post it'}],
    files:[{name:'note.txt',text:'review 42 and post it'}],
    threadContext:[{from:coworker,text:'review 42 please',ts:'121.1'},{from:owner,text:'wait, do not review yet',ts:'121.2'}]})
  await assert.rejects(quoting.review(),denied(/already has a question/))
  const said = calls.at(-1)!.said
  assert.deepEqual(said.map(({text,limitsOnly})=>[text,limitsOnly]),
    [['take a look at 42',undefined],['wait, do not review yet','in this chat, to other people'],['what does this mean?',undefined]])
  assert.equal(said[2].attachments,2)
  assert.match(said[2].asked!.question,/Should I post my review/)
  db.exec("update slack_owners set user='U999'")
  p.run("update events set body=json_set(body,'$.slackRequester.app','A999')")
  await assert.rejects(say('morning').review(),denied(/Nothing was posted/))
  assert.equal(github.posts.length,0)
})

test('a hold, an outage, disagreement or a new message never posts', async t => {
  const ways: Record<string,Read> = {
    hold:async said=>verdict('held',said[0].text),
    outage:async()=>{throw Error('No model')},
    invented:async()=>verdict('unclear'),
    condition:async said=>approved(said[0].text,['something_else'],'once legal agrees'),
    checks:async said=>approved(said[0].text,['checks'],'when CI is green'),
  }
  for (const [name,read] of Object.entries(ways)) {
    const {github,say} = slackThread(t,read)
    await assert.rejects(say('post a review on 42').review(),denied(/Nothing was posted/),name)
    assert.equal(github.posts.length,0,name)
  }
  let turn = 0
  const split = slackThread(t,async said=>turn++ % 2 ? approved(said[0].text) : verdict('held',said[0].text))
  await assert.rejects(split.say('post a review on 42').review(),denied(/could not tell/))
  const moving = slackThread(t,async said=>{
    if (said.length===1) moving.say('actually stop')
    return approved(said[0].text)
  })
  await assert.rejects(moving.say('post a review on 42').review(),denied(/wrote again/))
  assert.equal(split.github.posts.length+moving.github.posts.length,0)
})

test('an old yes is asked again, and the same words never pay for a second post', async t => {
  const old = slackThread(t,yesTo('review'))
  const late = old.say('review 42')
  old.p.run('update events set at=at-25*3600000 where task=?',late.task.id)
  await assert.rejects(late.review(),denied(/more than a day ago/))
  assert.equal(old.github.posts.length,0)

  const {github,say} = slackThread(t,yesTo('review'))
  await say('review 42').review()
  await assert.rejects(say('thanks! what does the second point mean?').review(),denied(/already did this/))
  assert.equal(github.posts.length,1)
  github.head = 'b'.repeat(40)
  await assert.rejects(say('ok').review(),denied(/already did this/))
  await say('please review the new commit too').review()
  assert.equal(github.posts.length,2)
})

test('a post whose reply was lost is found by a later request instead of being sent twice', async t => {
  const {github,say} = slackThread(t,yesTo('review'))
  github.lose = true
  await assert.rejects(say('review 42').review(),/lost/)
  github.lose = false
  assert.equal((await say('did the review go through? review it if not').review()).comment,pull+'#pullrequestreview-70')
  assert.equal(github.posts.length,1)
})

test('an approved post that was cut off is looked for before anything is sent again', async t => {
  for (const arrives of [true,false]) {
    const {p,github,say} = slackThread(t,yesTo('review'))
    const run = say('review 42')
    Object.assign(github,{lose:true,arrives})
    await assert.rejects(run.review(),/lost/)
    Object.assign(github,{lose:false,arrives:true})
    if (!arrives) {
      await assert.rejects(run.review(),/confirm the previous submission/)
      assert.equal(github.posts.length,0,'too soon to know that it never arrived')
      p.run('update write_attempts set at=at-120000')
    }
    assert.match((await run.review()).comment,/#pullrequestreview-70$/)
    assert.equal(github.posts.length,1)
    assert.equal(p.rows('select 1 from write_attempts where settled is null').length,0)
  }
})

test('an approval withdrawn just before the write stops it, and leaves no trace of a send', async t => {
  for (const moment of ['the last read of the pull request','the search for an earlier send']) {
    let armed = false
    const slack = slackThread(t,async said=>{
      armed = true
      return approved(said[0].text)
    })
    const {p,github,say} = slack
    const run = say('review 42')
    const earlier = moment==='the search for an earlier send'
    if (earlier)
      p.run('insert into write_attempts(invocation,root,tool,at,place,list,marker) values(?,?,?,?,?,?,?)',
        randomUUID(),run.task.root,'github.issue_update',Date.now()-120000,pull,'pulls/42/reviews?','<!-- wolfpack:earlier -->')
    github.onCall = endpoint=>{
      if (!armed || !(earlier ? /reviews/ : /^pulls\/42$/).test(endpoint)) return
      armed = false
      say('stop, do not post that')
    }
    await assert.rejects(run.review(),denied(/messages in the thread changed/),moment)
    assert.equal(armed,false,moment)
    assert.equal(github.posts.length,0,moment)
    assert.equal(p.rows('select 1 from write_attempts where settled is null').length,0,moment)
    assert.equal(p.rows("select 1 from kit_receipts where kind='github.issue_update' and root=?",run.task.root).length,0,moment)
  }
})

test('several items need their own reading, and the action and repository stay fixed', async t => {
  const {calls,github,say} = slackThread(t,async (said,action)=>[41,42].includes(Number(action.facts.pull_request)) ? approved(said[0].text) : verdict('not_asked'))
  const run = say('review PRs 41 and 42')
  await run.review(41)
  await run.review(42)
  await assert.rejects(run.review(44),denied(/adds this question/))
  assert.equal(github.posts.length,2)
  assert.equal(new Set(calls.map(({action})=>action.facts.pull_request)).size,3)
  await assert.rejects(async()=>run.update({action:'review',target:'https://github.com/elsewhere/project/pull/42'}),denied(/linked to this Slack channel/))
  await assert.rejects(async()=>run.update({action:'comment',target:pull}),denied(/publish a review on a pull request/))
  await assert.rejects(async()=>run.update({action:'close',target:issue}),denied(/publish a review on a pull request/))
})

test('reading an item nobody named needs no permission', async t => {
  const {calls,say} = slackThread(t,yesTo('review'))
  const run = say('morning',coworker)
  assert.equal((await run.update({action:'diff',target:'https://github.com/'+repo+'/pull/77'})).revision,sha)
  assert.equal((await run.update({action:'inspect',target:issue})).status,'open')
  assert.equal(calls.length,0)
})

for (const mode of ['app','account'] as const) {
test('Slack publishes one exact-head GitHub review and issue comment as the bound '+mode, async t => {
  const account = {mode:'account',login:'acme',id:2636435} as const
  const publisher: SlackGithubPublisher = mode==='app' ? app : account
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-slack-github-'))
  const p = new Pack(join(dir,'packs'),randomUUID(),'Slack test')
  t.after(()=>{p.db.close();rmSync(dir,{recursive:true,force:true})})
  const {privateKey, publicKey} = generateKeyPairSync('rsa',{modulusLength:2048})
  mkdirSync(join(dir,'server'))
  const keyFile = join(dir,'server','slack-github-app.pem')
  writeFileSync(keyFile,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600})
  const db = new DatabaseSync(join(dir,'server','server.sqlite'))
  db.exec("create table slack_owners(team text primary key,user text not null); insert into slack_owners values('T123','"+owner+"')")
  db.close()
  const home = p.agent('HathBot','Fixture','H',{provider:'ollama',model:'fixture'})
  writeFileSync(join(dir,'server','slack.json'),JSON.stringify({team:'T123',pack:p.id,thread:home,channel:{...linked,github:publisher}}),{mode:0o600})
  readPlainly(p,yesTo('post'))
  const say = () => {
    const root = randomUUID()
    slackChannelMessage(p,{team:'T123',thread:home,channel:linked.id,root:'120.456',user:owner,app:linked.app},root,'post on 42 and 51')
    return root
  }
  const root = say()
  const {thread,owner:member} = p.one('select thread,owner from tasks where root=?',root)
  const c: Principal = {actor:'agent',member,session:thread,root,run:randomUUID(),audience:[member],
    slackOperator:{repository:repo,councils:[],github:{app:publisher}},
    externalConversation:true,privateAccess:false,guard() {}}
  const timestamp = '2026-12-17T18:00:00Z'
  let head = sha, writes = 0, editions = 0
  const pullUrl = 'https://github.com/Example/Project/pull/42'
  const issueUrl = 'https://github.com/Example/Project/issues/51'
  let review: Row | undefined
  let actualSlug = app.slug
  const user = mode==='app' ? {login:app.slug+'[bot]'} : {login:account.login,id:account.id}
  const scopedToken = mode==='app' ? 'fixture-installation-token' : 'fixture-signed-in-token'
  let identityMatches = false
  let receiptMatches = true
  t.mock.method(globalThis,'fetch',async (url:URL, init:RequestInit)=>{
    assert.equal(url.origin,'https://api.github.com')
    const token = new Headers(init.headers).get('authorization')!.replace(/^Bearer /,'')
    const payload = init.body ? JSON.parse(String(init.body)) : undefined
    if (url.pathname==='/user') {
      assert.equal(token,scopedToken)
      return Response.json({login:account.login,id:identityMatches ? account.id : 999})
    }
    if (url.pathname==='/app') return Response.json({id:app.appId,slug:actualSlug})
    if (url.pathname==='/app/installations/2/access_tokens') {
      const [alg,claims,signature] = token.split('.')
      assert.equal(JSON.parse(Buffer.from(claims,'base64url').toString()).iss,'1')
      assert.ok(verify('RSA-SHA256',Buffer.from(alg+'.'+claims),publicKey,Buffer.from(signature,'base64url')))
      assert.deepEqual(payload,{repository_ids:[3],permissions:{issues:'write',pull_requests:'write'}})
      return Response.json({token:'fixture-installation-token',repositories:[{id:3,full_name:'Example/Project'}],
        permissions:{issues:'write',pull_requests:'write'}})
    }
    assert.equal(token,scopedToken)
    assert.ok(url.pathname.startsWith('/repos/'+repo+'/'))
    const endpoint = url.pathname.slice(('/repos/'+repo+'/').length)
    if (endpoint==='pulls/42/reviews' && init.method==='POST') {
      assert.equal(payload.event,'COMMENT')
      assert.equal(payload.commit_id,sha)
      writes++
      review = {id:70,body:payload.body,html_url:pullUrl+'#pullrequestreview-70',user,state:'COMMENTED',commit_id:sha}
      throw Error('Fixture GitHub accepted the review and lost the reply')
    }
    if (endpoint==='pulls/42/reviews') return Response.json(review ? [review] : [])
    if (endpoint==='pulls/42') return Response.json({
      html_url:pullUrl,state:'open',updated_at:timestamp,head:{sha:head},base:{sha:base,ref:'main'},changed_files:11,
    })
    if (endpoint==='pulls/42/files') return Response.json([{filename:'test.ts',status:'modified',patch:'+ code'}])
    if (endpoint==='issues/42') return Response.json({html_url:pullUrl,state:'open',updated_at:timestamp,pull_request:{}})
    if (endpoint==='issues/51') return Response.json({html_url:issueUrl,state:'open',updated_at:timestamp,comments:0})
    if (endpoint==='issues/51/comments' && init.method==='POST') {
      editions++
      return Response.json({id:71,body:payload.body,html_url:issueUrl+'#issuecomment-71',user:receiptMatches ? user : {login:account.login,id:999}})
    }
    throw Error('Unexpected GitHub fixture request')
  })
  const connect = (repository:string,signal:AbortSignal) => connectSlackGithub(p,repository,publisher,signal,async login=>{
    assert.equal(mode,'account')
    assert.equal(login,account.login)
    return scopedToken
  })
  const run = (input: Row) => updateIssue(p,c,input,AbortSignal.timeout(5000),new Set(),c.guard,connect)
  const publish = {action:'review',verdict:'changes',target:pull,revision:sha,body:'Verified findings'}
  actualSlug = 'different-app'
  await assert.rejects(run(publish),e=>(e as Row).outcome==='denied')
  assert.equal(writes,0)
  actualSlug = app.slug
  identityMatches = true
  await assert.rejects(run(publish),/through its last page/)
  const first = await run({action:'diff',target:pull})
  assert.equal(first.nextPage,2)
  await run({action:'diff',target:pull,revision:sha,page:2})
  head = 'b'.repeat(40)
  await assert.rejects(run(publish),e=>(e as Row).outcome==='stale')
  assert.equal(writes,0)
  head = sha
  await assert.rejects(run(publish),e=>(e as Row).outcome==='unknown')
  const confirmed = await run({...publish,body:'Reworded by a retried model'})
  assert.equal(confirmed.comment,pullUrl+'#pullrequestreview-70')
  assert.equal(confirmed.revision,sha)
  assert.equal(writes,1)
  const comment = {action:'comment',target:issue,body:'Verified issue diagnosis'}
  assert.equal((await run(comment)).comment,issueUrl+'#issuecomment-71')
  assert.equal((await run({...comment,body:'Repeated issue diagnosis'})).comment,issueUrl+'#issuecomment-71')
  assert.equal(editions,1)
  if (mode==='account') {
    receiptMatches = false
    c.root = say()
    await assert.rejects(run(comment),/did not confirm the comment/)
    assert.equal(editions,2)
  }
})
}
