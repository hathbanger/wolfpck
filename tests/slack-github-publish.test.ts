import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { slackGithubTargets } from '../runtime/slack-channel.ts'
import { connectSlackGithub, type SlackGithubPublisher } from '../runtime/slack-github-app.ts'
import { Pack } from '../runtime/store.ts'
import { type Principal, type Row } from '../runtime/toolkit/contracts.ts'
import { checkHostAction } from '../runtime/toolkit/host.ts'
import { updateIssue } from '../runtime/toolkit/issue-update.ts'

const repo = 'example/project'
const pull = 'https://github.com/'+repo+'/pull/42'
const issue = 'https://github.com/'+repo+'/issues/51'
const app = {appId:1,installationId:2,repositoryId:3,slug:'hathbot-fixture'}

test('a Slack follow-up uses an explicitly referenced item from the same thread', () => {
  assert.deepEqual(slackGithubTargets(repo,['Please post the diagnosis there.','Can you investigate '+issue+'?']),[issue])
  assert.deepEqual(slackGithubTargets(repo,['Review PR #42']),[pull])
  assert.deepEqual(slackGithubTargets(repo,['Review https://github.com/elsewhere/project/pull/42','Review '+pull]),[])
  assert.deepEqual(slackGithubTargets(repo,['Review https://github.com/elsewhere/project/pull/42 (PR #42)']),[])
})

test('a Slack request names its item in everyday wording', () => {
  const named = (text:string) => slackGithubTargets(repo,[text]).map(url=>url.split(repo+'/')[1])
  for (const [text,expected] of [
    ['A  will u please post a review to this pr: 15513',['pull/15513']],
    ['is PR 15466 ready?',['pull/15466']],
    ['review 15513 plz',['pull/15513']],
    ['15513',['pull/15513']],
    ['PR no. 77.',['pull/77']],
    ['look at issue 51',['issues/51']],
    ['Example/Project#42',['pull/42']],
    ['PRs 15513, 15514 and #15515',['pull/15513','pull/15514','pull/15515']],
    ['PR #1 and 200 tests',['pull/1']],
    ['can u look at #15513?',['pull/15513','issues/15513']],
    ['review the PR 2 days old',[]],
    ['review 100% of the PR',[]],
    ['see https://gitlab.com/x/y/pull/42',[]],
    ['Review elsewhere/project#42 (PR #9)',[]],
  ] as const) assert.deepEqual(named(text),expected,text)
})

test('Slack publishes only on items a person named, and says how to fix a refusal', () => {
  const account = {mode:'account',login:'acme',id:2636435} as const
  const attempt = (text:string, target:string, several=false, action='review') => () => checkHostAction({
    slackOperator:{repository:repo,councils:[],github:{app:account,targets:slackGithubTargets(repo,[text]),several}},
  } as unknown as Principal,'github.issue_update',{action,target})
  assert.doesNotThrow(attempt('post a review to this pr: 42',pull))
  assert.doesNotThrow(attempt('can u look at #42?',pull))
  assert.throws(attempt('post a review to this pr: 43',pull),/does not name PR #42\. Ask the requester to reply/)
  assert.throws(attempt('review it',pull),/does not name PR #42/)
  assert.throws(attempt('review PRs 42 and 43',pull),/more than one item/)
  assert.doesNotThrow(attempt('review PRs 42 and 43',pull,true))
  assert.throws(attempt('review PRs 42 and 43','https://github.com/'+repo+'/pull/44',true),/does not name PR #44/)
  assert.throws(attempt('PR 42',pull,true,'comment'),/publish a review on a pull request/)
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
  const thread = p.agent('HathBot','Fixture','H',{provider:'ollama',model:'fixture'})
  const member = p.one('select owner from threads where id=?',thread).owner
  const c: Principal = {actor:'agent',member,session:thread,root:randomUUID(),run:randomUUID(),audience:[member],
    slackOperator:{repository:repo,councils:[],github:{app:publisher,targets:[pull,issue]}},
    externalConversation:true,privateAccess:false,guard() {}}
  const sha = 'a'.repeat(40), base = '1'.repeat(40), timestamp = '2026-12-17T18:00:00Z'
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
  const publish = {action:'review',target:pull,revision:sha,body:'Verified findings'}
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
    c.root = randomUUID()
    await assert.rejects(run(comment),/did not confirm the comment/)
    assert.equal(editions,2)
  }
})
}
