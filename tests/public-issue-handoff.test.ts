import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { answerPublicIssue, publicIssueHandoffAllowed } from '../runtime/public-issue-handoff.ts'
import { workBrief } from '../runtime/work-handoffs.ts'
import { consultationBrief } from '../runtime/goal-consultation.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'

const url = 'https://github.com/example/demo/issues/42'
const command = `/delegate-public-issue ${url} Builder Verifier`
const privateText = 'Private operator context: CANARY_PRIVATE_SOURCE. Continue the public issue '+url
const provider: typeof fetch = async (target, init) => {
  assert.equal(target, 'https://api.github.com/repos/example/demo/issues/42')
  assert.equal(init?.redirect, 'error')
  assert.equal(new Headers(init?.headers).get('authorization'), null)
  return Response.json({ html_url: url, number: 42, repository_url: 'https://api.github.com/repos/example/demo', state: 'open', body: 'CANARY_EXTERNAL_BODY' })
}

function fixture(t: TestContext, text = privateText) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'public-issue-scope-'))), id = randomUUID()
  let p = new Pack(dir, id, 'Public issue proof')
  const agent = (name: string) => {
    const thread = p.agent(name, 'Fixture worker', 'W', { provider: 'ollama', model: 'qwen3:8b' })
    const id = p.one('select owner from threads where id=?', thread).owner as string
    p.run('update agents set peer=? where id=?', 'fixture/' + id, id)
    return { thread, id }
  }
  const alpha = agent('Alpha'), builder = agent('Builder'), qa = agent('Verifier')
  p.run('insert into pack_alpha values(?,1)', alpha.id)
  p.run("update pack_workspace set repository='example/demo' where id=1")
  const lead = p.tx(() => p.message(alpha.thread, text, true))
  p.run("update tasks set state='running',criteria='CANARY_PRIVATE_CRITERIA' where id=?", lead)
  const task = p.one('select * from tasks where id=?', lead)
  const card = p.tx(() => p.askOwner(task, 'What may be shared?'))
  p.run("update tasks set state='waiting_for_input' where id=?", lead)
  const { version } = p.one('select version from cards where id=?', card)
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  return { get p() { return p }, reopen() { p.db.close(); p = new Pack(dir, id) }, dir, alpha, builder, qa, lead, task, card, version }
}

test('one owner card hands off public-only engineering and QA through the same Alpha/root, with receiving receipts after restart', async t => {
  const f = fixture(t)
  assert.equal(consultationBrief(privateText, 'Alpha'), undefined, 'ordinary private consultation must stay unavailable')
  f.p.run("insert into kit_exposure values(?,?,?,0)", f.lead, f.alpha.id, 'CANARY_PRIVATE_SOURCE')
  const [submitted, raced] = await Promise.all([
    answerPublicIssue(f.p, f.card, f.version, command, provider),
    answerPublicIssue(f.p, f.card, f.version, command, provider),
  ])
  assert.deepEqual(submitted, raced)
  f.reopen()
  assert.deepEqual(await answerPublicIssue(f.p, f.card, f.version, command, async () => assert.fail('replayed lookup')), submitted)
  for (const { child, role } of submitted) {
    const worker = role === 'engineering' ? f.builder : f.qa
    const task = f.p.one('select * from tasks where id=?', child)
    assert.equal(task.root, f.task.root)
    assert.equal(task.parent, f.lead)
    assert.equal(task.owner, worker.id)
    assert.equal(f.p.rows('select 1 from kit_exposure where context=?',child).length, 0)
    const question = JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'", child).body)
    const peer = f.p.one('select peer from agents where id=?', f.alpha.id).peer
    assert.throws(() => f.p.receive(f.alpha.id, peer, question))
    f.p.receive(worker.id, peer, question)
    const ack = JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.kind')='receipt' and json_extract(body,'$.parent')=?", question.id).body)
    f.p.receive(f.alpha.id, 'fixture/' + worker.id, ack)
    assert.equal(f.p.one('select state from outbox where id=?', question.id).state, 'persisted')
    f.p.receive(worker.id, peer, question)
    assert.equal(f.p.rows('select 1 from inbox where id=?', question.id).length, 1)
    assert.equal(f.p.rows('select 1 from tasks where parent=? and owner=?', f.lead, worker.id).length, 1)
    assert.equal(f.p.one('select state from tasks where id=?', child).state, 'queued')
    const principal = agentPrincipal(f.p, task, randomUUID(), [], [])
    assert.equal(principal.publicIssueOnly, true)
    for (const tool of ['pack.query','work.artifact_read','team.ask_owner','team.consult'] as const)
      assert.equal(sessionAllows(principal, tool), false)
    const brief = workBrief(f.p, child)
    assert.ok(brief)
    assert.match(brief.question, /https:\/\/github\.com\/example\/demo\/issues\/42/)
    assert.doesNotMatch(JSON.stringify({ task, question, brief }), /CANARY/)
  }
  assert.equal(f.p.one('select criteria from tasks where id=?', f.lead).criteria, 'CANARY_PRIVATE_CRITERIA')
  assert.equal(f.p.one('select state from tasks where id=?', f.lead).state, 'waiting_for_teammate')
  assert.equal(f.p.rows('select id from cards where task=?', f.lead).length, 1)
  assert.equal(f.p.one('select state from cards where id=?', f.card).state, 'submitted')
})

test('mismatched issue, forbidden recipients and unavailable public evidence leave the original card untouched', async t => {
  const f = fixture(t)
  const invalid = [command.replace('/42','/43'), command.replace('example/demo','example/other'),
    command.replace('Verifier','Alpha'), command.replace('Verifier','OtherPackMember'),
    command.replace('Verifier','Builder'), `${command} CANARY_PRIVATE_SOURCE`, command.replace('https://github.com','https://github.com@other.example')]
  for (const answer of invalid)
    await assert.rejects(answerPublicIssue(f.p, f.card, f.version, answer, async () => assert.fail('unauthorized lookup')), /not authorized/)
  for (const lookup of [async () => new Response('', { status: 404 }),
    async () => Response.json({html_url:url, number:42, state:'open', pull_request: {}, repository_url:'https://api.github.com/repos/example/demo'})])
    await assert.rejects(answerPublicIssue(f.p, f.card, f.version, command, lookup), /No assignment was sent/)
  f.p.run("insert into kit_denials values(?,'team.consult')", f.qa.id)
  await assert.rejects(answerPublicIssue(f.p, f.card, f.version, command, provider), /not authorized/)
  const other = new Pack(f.dir, randomUUID(), 'Different Pack')
  try { await assert.rejects(answerPublicIssue(other, f.card, f.version, command, provider), /not authorized/) }
  finally { other.db.close() }
  assert.equal(f.p.one('select state from cards where id=?', f.card).state, 'pending')
  assert.equal(f.p.rows('select id from tasks where parent=?', f.lead).length, 0)
})

test('revoked grant stops receiving and retries cannot send to a replacement recipient', async t => {
  const f = fixture(t)
  const [engineer] = await answerPublicIssue(f.p, f.card, f.version, command, provider)
  f.p.run("insert into kit_denials values(?,'team.consult')", f.builder.id)
  assert.equal(publicIssueHandoffAllowed(f.p, engineer.child), false)
  const q = JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.task')=?", engineer.child).body)
  assert.throws(() => f.p.receive(f.builder.id, f.p.one('select peer from agents where id=?', f.alpha.id).peer, q), /no longer authorized/)
  await assert.rejects(answerPublicIssue(f.p, f.card, f.version, command.replace('Builder Verifier','Verifier'), provider), /not authorized/)
  assert.equal(f.p.rows('select 1 from inbox where id=?', q.id).length, 0)
})

test('an owner prohibition is not replaced by a public issue or a card answer', async t => {
  const f = fixture(t, privateText+'\nDo not delegate this task.')
  await assert.rejects(answerPublicIssue(f.p, f.card, f.version, command, provider), /not authorized/)
  assert.equal(f.p.one('select state from cards where id=?', f.card).state, 'pending')
})

test('a hidden consent or grant epoch change cannot recover an old handoff', async t => {
  const f = fixture(t)
  const [engineer, qa] = await answerPublicIssue(f.p, f.card, f.version, command, provider)
  f.p.run("insert into kit_epoch values(?,'team.consult',2)", f.builder.id)
  assert.equal(publicIssueHandoffAllowed(f.p, engineer.child), false)
  assert.equal(publicIssueHandoffAllowed(f.p, qa.child), true)
  f.p.run('insert into hidden_messages select consent from public_issue_handoffs where child=?', qa.child)
  assert.equal(publicIssueHandoffAllowed(f.p, qa.child), false)
  await assert.rejects(answerPublicIssue(f.p, f.card, f.version, command, provider), /not authorized/)
})

const scopeAnswer = `Continue ${url}. Assign Builder to engineering and Verifier to independent QA. Share only the issue and disposable fixtures.`
const resume = '/resume-scoped-issue'
const neverAnonymous: typeof fetch = async () => assert.fail('private issue used anonymous access')
const { verifyScopedIssue } = await import('../runtime/scoped-issue-access.ts')
const { access } = await import('../runtime/toolkit/host.ts')
const { checkPullRequestScope } = await import('../runtime/toolkit/pull-request.ts')

function issueWorkspace(t: TestContext, p: Pack) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'issue-homebase-')))
  const source = randomUUID()
  t.after(() => rmSync(path, { recursive: true, force: true }))
  p.run("update pack_workspace set homebase=?,location='local' where id=1", path)
  const stat=statSync(path)
  p.run("insert into kit_sources(id,kind,label,location,state,device,inode) values(?,'disk','Fixture homebase',?,'ready',?,?)", source, path,stat.dev,stat.ino)
  p.run('insert into kit_homebase_index(id,path,source,automatic) values(1,?,?,1)',path,source)
  return { path, source }
}

const fixtureIssue: typeof verifyScopedIssue = (p, issue, home) => verifyScopedIssue(p, issue, home, async repo => {
  assert.equal(repo, 'example/demo')
  return async (endpoint, method) => {
    assert.equal(endpoint, 'issues/42')
    assert.equal(method, 'GET')
    return { html_url: url, number: 42, repository_url: 'https://api.github.com/repos/example/demo', state: 'open', body: 'CANARY_BROKER_BODY' }
  }
}, async () => [{ name: 'origin', github: 'example/demo', url: 'https://github.com/example/demo.git' }])

test('already submitted owner consent recovers on the original card with one authenticated receiving receipt per worker after restart', async t => {
  const f = fixture(t), { source } = issueWorkspace(t, f.p)
  f.p.tx(() => f.p.answerAssignmentQuestion({ ...f.p.one('select * from cards where id=?', f.card), thread: f.alpha.thread }, scopeAnswer))
  const ownerCount = () => f.p.rows("select id from events where task=? and author='owner'", f.lead).length
  const before = ownerCount()
  f.reopen()
  let arrivals = 0
  let release!: () => void
  const both = new Promise<void>(resolve => { release = resolve })
  const verify: typeof verifyScopedIssue = async (...args) => {
    if (++arrivals === 2) release()
    await both
    return fixtureIssue(...args)
  }
  const resumeIt = () => answerPublicIssue(f.p, f.card, f.version, resume, neverAnonymous, verify)
  const [results, raced] = await Promise.all([resumeIt(), resumeIt()])
  assert.deepEqual(results, raced)
  assert.equal(ownerCount(), before)
  assert.equal(f.p.rows('select id from cards where task=?', f.lead).length, 1)
  assert.equal(f.p.one('select criteria from tasks where id=?', f.lead).criteria, 'CANARY_PRIVATE_CRITERIA')
  f.reopen()
  assert.deepEqual(await answerPublicIssue(f.p, f.card, f.version, resume, neverAnonymous, async () => assert.fail('retry redid broker read')), results)
  for (const { child, role } of results) {
    const worker = role === 'engineering' ? f.builder : f.qa
    const task = f.p.one('select * from tasks where id=?', child)
    const q = JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
    const peer = 'fixture/' + f.alpha.id
    assert.equal(task.root, f.task.root)
    assert.equal(task.parent, f.lead)
    assert.equal(task.owner, worker.id)
    assert.throws(() => f.p.receive(worker.id, 'different-peer', q), /membership/)
    assert.throws(() => f.p.receive(f.alpha.id, peer, q), /membership/)
    f.p.receive(worker.id, peer, q)
    f.p.receive(worker.id, peer, q)
    const ack = JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.kind')='receipt' and json_extract(body,'$.parent')=?", q.id).body)
    f.p.receive(f.alpha.id, 'fixture/' + worker.id, ack)
    assert.equal(f.p.one('select state from outbox where id=?', q.id).state, 'persisted')
    assert.equal(f.p.rows('select id from inbox where id=?', q.id).length, 1)
    assert.doesNotMatch(JSON.stringify({ task, q, brief: workBrief(f.p, child) }), /CANARY/)
    const run = randomUUID()
    f.p.run("update tasks set state='running' where id=?", child)
    f.p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, task.thread, child)
    const principal = agentPrincipal(f.p, task, run, [], [])
    assert.deepEqual(principal.authenticatedIssue, { child, url, role })
    for (const tool of ['source.read','github.issues','computer.run','team.consult','pack.query'] as const)
      assert.equal(sessionAllows(principal, tool), false)
    assert.equal(sessionAllows(principal,'github.repository'),true)
    assert.equal(sessionAllows(principal,'github.pull_request'),true)
    if(role==='engineering') {
      assert.doesNotThrow(()=>checkPullRequestScope(f.p,principal,{action:'open',draft:true,body:'Closes #42'}))
      assert.throws(()=>checkPullRequestScope(f.p,principal,{action:'open',draft:false,body:'Closes #42'}),/draft PR/)
      assert.throws(()=>checkPullRequestScope(f.p,principal,{action:'open',draft:true,body:'Closes #43'}),/assigned issue/)
      assert.throws(()=>checkPullRequestScope(f.p,principal,{action:'update',target:'https://github.com/example/demo/pull/12'}),/draft PR created/)
    } else {
      assert.throws(()=>checkPullRequestScope(f.p,principal,{action:'open',draft:true,body:'Closes #42'}),/independent QA/)
    }
    assert.doesNotThrow(() => access(f.p, principal, 'github.issue_update', { target: url }))
    assert.throws(() => access(f.p, principal, 'github.issue_update', { target: url.replace('/42','/43') }), /exact GitHub issue/)
    assert.throws(() => access(f.p, principal, 'github.issue_update', { target: url, action: 'comment' }), /exact GitHub issue/)
  }
  f.p.run("insert into kit_denials values(?,?)", f.builder.id, source)
  assert.equal(publicIssueHandoffAllowed(f.p, results.find(r => r.role === 'engineering')!.child), false)
  await assert.rejects(resumeIt(), /not authorized/)
})

test('an exact original owner directive can resolve the existing pending card without another owner answer', async t => {
  const f = fixture(t, scopeAnswer)
  issueWorkspace(t, f.p)
  const before = f.p.rows("select id from events where task=? and author='owner'", f.lead).length
  await assert.rejects(answerPublicIssue(f.p, f.card, f.version, scopeAnswer.replace('Verifier', 'Other'), neverAnonymous, fixtureIssue), /not authorized/)
  const result = await answerPublicIssue(f.p, f.card, f.version, resume, neverAnonymous, fixtureIssue)
  assert.equal(result.length, 2)
  assert.equal(f.p.one('select state from cards where id=?', f.card).state, 'submitted')
  assert.equal(f.p.rows("select id from events where task=? and author='owner'", f.lead).length, before)
  for (const { child } of result) assert.equal(publicIssueHandoffAllowed(f.p, child), true)
})

test('scoped issue authorization rejects substituted owner evidence, disallowed sharing, inaccessible issues, and a different origin', async t => {
  const f = fixture(t), { path, source } = issueWorkspace(t, f.p)
  const noLookup: typeof verifyScopedIssue = async () => assert.fail('unauthorized broker lookup')
  for (const answer of [resume, `${scopeAnswer} CANARY_PRIVATE_SOURCE`, scopeAnswer.replace('/42','/43'), scopeAnswer.replace('Verifier','OtherPackMember')])
    await assert.rejects(answerPublicIssue(f.p, f.card, f.version, answer, neverAnonymous, noLookup), /not authorized/)
  f.p.run('insert into kit_denials values(?,?)', f.qa.id, source)
  await assert.rejects(answerPublicIssue(f.p, f.card, f.version, scopeAnswer, neverAnonymous, noLookup), /not authorized/)
  f.p.run('delete from kit_denials where member=? and resource=?', f.qa.id, source)
  await assert.rejects(answerPublicIssue(f.p, f.card, f.version, scopeAnswer, neverAnonymous, async () => false), /No assignment was sent/)
  assert.equal(await verifyScopedIssue(f.p, { url, number: 42, repo: 'example/demo' }, path,
    async () => assert.fail('wrong origin reached broker'),
    async () => [{ name: 'origin', github: 'example/other', url: 'https://github.com/example/other.git' }]), false)
  assert.equal(f.p.one('select state from cards where id=?', f.card).state, 'pending')
  assert.equal(f.p.rows('select id from tasks where parent=?', f.lead).length, 0)
  f.p.run("update cards set state='submitted',answer=? where id=?", JSON.stringify({ answer: scopeAnswer }), f.card)
  f.p.event(f.alpha.thread, f.lead, f.alpha.id, 'text', { text: scopeAnswer, request: f.card })
  await assert.rejects(answerPublicIssue(f.p, f.card, f.version, resume, neverAnonymous, noLookup), /not authorized/)
})

test('completed original private-context task recovers the submitted numbered-issue authorization against its local homebase', async t => {
  const f=fixture(t,'Continue the earlier private assignment and tracked issue #42. Coordinate #42 fixes. Use disposable fixtures, avoid disclosing private project contents. CANARY_PRIVATE_SOURCE')
  const {source}=issueWorkspace(t,f.p)
  f.p.run("update pack_workspace set repository='' where id=1")
  const earlier=randomUUID()
  f.p.run('insert into roots(id,objective) values(?,?)',earlier,'Earlier private task')
  f.p.run('update roots set context_root=? where id=?',earlier,f.task.root)
  const answer='The owner approved the scoped #42 implementation and independent QA. Route to Builder and Verifier using the public issue and disposable fixtures only. Do not share the private transcript.'
  f.p.tx(()=>f.p.answerAssignmentQuestion({...f.p.one('select * from cards where id=?',f.card),thread:f.alpha.thread},answer))
  f.p.run("update tasks set state='completed' where id=?",f.lead)
  await assert.rejects(answerPublicIssue(f.p,f.card,f.version,resume+' '+url.replace('/42','/43'),neverAnonymous,fixtureIssue),/not authorized/)
  const result=await answerPublicIssue(f.p,f.card,f.version,resume+' '+url,neverAnonymous,fixtureIssue)
  assert.equal(result.length,2)
  assert.equal(f.p.one('select state from tasks where id=?',f.lead).state,'waiting_for_teammate')
  for(const {child,role} of result) {
    const recipient=role==='engineering'?f.builder:f.qa
    const row=f.p.one("select owner,parent,root,input from tasks where id=?",child)
    assert.equal(row.owner,recipient.id)
    assert.equal(row.parent,f.lead)
    assert.equal(row.root,f.task.root)
    const message=JSON.parse(f.p.one("select body from outbox where json_extract(body,'$.task')=?",child).body)
    f.p.receive(recipient.id,'fixture/'+f.alpha.id,message)
    f.p.receive(recipient.id,'fixture/'+f.alpha.id,message)
    assert.equal(f.p.rows('select id from inbox where id=?',message.id).length,1)
    assert.doesNotMatch(JSON.stringify({row,message,brief:workBrief(f.p,child)}),/CANARY|private assignment|private transcript/)
    assert.equal(publicIssueHandoffAllowed(f.p,child),true)
  }
  assert.deepEqual(await answerPublicIssue(f.p,f.card,f.version,resume+' '+url,neverAnonymous,async()=>assert.fail('duplicate broker read')),result)
  f.p.run('insert into kit_denials values(?,?)',f.builder.id,source)
  assert.equal(publicIssueHandoffAllowed(f.p,result[0].child),false)
})
