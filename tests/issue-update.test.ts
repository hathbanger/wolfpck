import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import {
  access,
  invoke,
  ownerPrincipal,
  toolkitCommand,
} from '../runtime/toolkit/host.ts'
import { createIssue } from '../runtime/toolkit/create-issue.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import { takeTurn, updateIssue } from '../runtime/toolkit/issue-update.ts'
import { GithubWriteRejected } from '../runtime/toolkit/github-repository.ts'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url.ts'
import { replyActions } from '../runtime/reply-actions.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

test('retiring a draft requires the owner’s exact request and a merged replacement for every closed issue', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wp-draft-retirement-')))
  const packs = join(dir, 'profile', 'packs')
  const homebase = join(dir, 'checkout')
  const p = new Pack(packs, randomUUID(), 'Draft retirement')
  try {
    await mkdir(homebase)
    execFileSync('/usr/bin/git', ['init', '-q', homebase])
    execFileSync('/usr/bin/git', ['-C', homebase, 'remote', 'add', 'origin', 'https://github.com/example/triage.git'])
    saveWorkspace(p, 'Draft retirement', resolveWorkspace({ homebase }, packs).settings)
    const thread = p.agent('Lead', 'Triage', 'L', {provider:'ollama',model:'fixture'})
    const repo = 'example/triage'
    const draftUrl = 'https://github.com/' + repo + '/pull/61'
    const replacementUrl = 'https://github.com/' + repo + '/pull/62'
    const issueUrl = 'https://github.com/' + repo + '/issues/60'
    const revision = 'a'.repeat(40)
    const updated = '2026-12-12T16:02:10Z'
    const args = {action:'retire_draft',target:draftUrl,replacement:replacementUrl,updated,revision}
    const linked = {url:issueUrl,state:'CLOSED'}
    const refs = {totalCount:1,nodes:[linked]}
    const draft = {url:draftUrl,baseRefName:'main',state:'OPEN',isDraft:true,updatedAt:updated,headRefOid:revision,closingIssuesReferences:refs}
    const replacement = {url:replacementUrl,baseRefName:'main',state:'MERGED',closingIssuesReferences:{totalCount:1,nodes:[{...linked}]}}
    const evidence = {nameWithOwner:repo,defaultBranchRef:{name:'main'},draft,replacement}
    let writes = 0
    let inspectedHead = revision
    const connect = async () => async (route: string, method = 'GET', body?:Row) => {
      assert.equal(route,'pulls/61')
      if (method === 'PATCH') {
        assert.deepEqual(body,{state:'closed'})
        writes++
        draft.state = 'CLOSED'
        throw Error('fixture dropped the closure response')
      }
      return {
        html_url:draftUrl,head:{sha:inspectedHead},updated_at:updated,
        state:draft.state.toLowerCase(),merged:false,draft:draft.isDraft,
        base:{ref:'main',repo:{full_name:repo}},
      }
    }
    const attempt = (input:Row,c:ReturnType<typeof agentPrincipal>) => updateIssue(p,c,input,AbortSignal.timeout(5000),new Set(),()=>{},connect,async()=>evidence)
    const start = (text:string) => {
      p.message(thread,text)
      const task = p.claim()!
      const segment = randomUUID()
      p.run('insert into segments values(?,?,?,?,?,?,NULL,?)',segment,thread,task.id,'{}',segment,null,'{}')
      return {task,c:agentPrincipal(p,task,segment)}
    }
    const readOnly = start('Compare whether we should close '+draftUrl+' after '+replacementUrl+'.')
    await assert.rejects(attempt(args,readOnly.c), e => (e as Row).outcome==='denied')
    p.finish(readOnly.task,'completed')
    const { c } = start('Close the superseded draft '+draftUrl+' using merged replacement '+replacementUrl+'.')
    replacement.state='OPEN'
    await assert.rejects(attempt(args,c), e => (e as Row).outcome==='conflict')
    replacement.state='MERGED'
    draft.isDraft=false
    await assert.rejects(attempt(args,c), e => (e as Row).outcome==='conflict')
    draft.isDraft=true
    linked.state='OPEN'
    await assert.rejects(attempt(args,c), e => (e as Row).outcome==='conflict')
    linked.state='CLOSED'
    replacement.closingIssuesReferences.nodes[0].url='https://github.com/'+repo+'/issues/59'
    await assert.rejects(attempt(args,c), e => (e as Row).outcome==='conflict')
    replacement.closingIssuesReferences.nodes[0].url=issueUrl
    inspectedHead='b'.repeat(40)
    await assert.rejects(attempt(args,c), e => (e as Row).outcome==='stale')
    inspectedHead=revision
    assert.equal(writes,0)
    const closed = await attempt(args,c)
    assert.equal(closed.status,'superseded draft closed')
    assert.equal(closed.replacement,replacementUrl)
    assert.equal(closed.url,draftUrl)
    assert.equal((await attempt(args,c)).status,'already closed')
    assert.equal(writes,1)
  } finally {
    p.db.close()
    await rm(dir,{recursive:true,force:true})
  }
})

test('authorized issue updates inspect, publish evidence once, and close only the freshly read issue', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wp-issue-update-')))
  const packs = join(dir, 'profile', 'packs'),
    homebase = join(dir, 'checkout'),
    id = randomUUID()
  let p = new Pack(packs, id, 'Review')
  try {
    await mkdir(homebase)
    execFileSync('/usr/bin/git', ['init', '-q', homebase])
    execFileSync('/usr/bin/git', [
      '-C',
      homebase,
      'remote',
      'add',
      'origin',
      'https://github.com/example/triage.git',
    ])
    saveWorkspace(p, 'Review', resolveWorkspace({ homebase }, packs).settings)
    const thread = p.agent('Reviewer', 'Engineer', 'R', {
      provider: 'ollama',
      model: 'fixture',
    })
    let c = ownerPrincipal(
      p,
      p.one('select owner from threads where id=?', thread).owner,
    )
    const target = 'https://github.com/example/triage/issues/37',
      initial = '2026-01-01T00:00:00Z'
    const issue: Row = {
      number: 37,
      html_url: target,
      title: 'Handbook',
      body: 'Does the handbook mention refunds?',
      updated_at: initial,
      state: 'open',
      comments: 0,
    }
    const comments: Row[] = [],
      writes: string[] = []
    let lost = true,
      reject = false
    const connect =
      async () =>
      async (
        route: string,
        method: 'GET' | 'POST' | 'PATCH' = 'GET',
        args?: Row,
      ) => {
        if (!route) return { has_issues: true }
        if (method === 'GET' && route === 'issues/37') return { ...issue }
        if (method === 'GET' && route === 'issues/comments/52')
          return {id:52,issue_url:'https://api.github.com/repos/example/triage/issues/37',body:'Release date was corrected.'}
        if (method === 'GET' && route === 'issues/comments/53')
          return {id:53,issue_url:'https://api.github.com/repos/example/triage/issues/39',body:'Other item'}
        if (method === 'GET' && route.startsWith('issues/37/comments?'))
          return comments
        if (reject) throw new GithubWriteRejected('403')
        writes.push(method)
        if (method === 'POST' && route === 'issues/37/comments') {
          const comment = {
            id: 413 + comments.length,
            body: args?.body,
            html_url: target + '#issuecomment-' + (413 + comments.length),
          }
          comments.push(comment)
          issue.comments++
          issue.updated_at = '2026-01-01T00:00:05Z'
          if (lost) {
            lost = false
            throw Error('fixture dropped the response after committing')
          }
          return comment
        }
        assert.equal(route, 'issues/37')
        assert.equal(method, 'PATCH')
        assert.deepEqual(args, { state: 'closed', state_reason: 'completed' })
        issue.state = 'closed'
        issue.updated_at = '2026-01-01T00:00:10Z'
        return { ...issue }
      }
    const call = (a: Row) =>
      updateIssue(
        p,
        c,
        a,
        new AbortController().signal,
        new Set(),
        () => access(p, c, 'github.issue_update'),
        connect,
      )
    const writer = await takeTurn(new URL(target).pathname.slice(1).replace('/issues/', '/'), AbortSignal.timeout(5000))
    const info = await call({ action: 'inspect', target }).finally(writer)
    assert.equal(info.updated, initial)
    assert.match((await call({action:'inspect',target:target+'#issuecomment-52'})).text!,/Release date was corrected/)
    await assert.rejects(call({action:'inspect',target:target+'#issuecomment-53'}))
    const note = {
      action: 'comment',
      target,
      updated: initial,
      body: 'The handbook documents refunds in the billing section.',
    }
    await assert.rejects(
      call({ ...note, target: 'https://github.com/other/repo/issues/37' }),
      /unavailable/,
    )
    await assert.rejects(call({ ...note, updated: 'old' }), /current issue/)
    issue.pull_request = {}
    await assert.rejects(call(note), /unavailable/)
    delete issue.pull_request
    assert.deepEqual(writes, [])
    await assert.rejects(call(note), /dropped/)
    p.db.close()
    p = new Pack(packs, id, 'Review')
    c = ownerPrincipal(p, c.member)
    const receipt = await call(note)
    assert.equal(receipt.comment, target + '#issuecomment-413')
    assert.equal((await call(note)).comment, receipt.comment)
    assert.equal(comments.length, 1)
    await assert.rejects(
      call({ action: 'close', target, updated: initial }),
      /current issue/,
    )
    const read = await call({ action: 'inspect', target })
    reject = true
    await assert.rejects(
      call({ action: 'close', target, updated: read.updated }),
      /GitHub rejected/,
    )
    assert.equal(issue.state, 'open')
    reject = false
    const close = { action: 'close', target, updated: read.updated }
    assert.equal((await call(close)).status, 'closed')
    assert.equal((await call(close)).status, 'already closed')
    assert.deepEqual(writes, ['POST', 'PATCH'])
    // A supplied PR URL also works in a different repository without a homebase.
    const pr = 'https://github.com/another/project/pull/37'
    const log: string[] = []
    const sendPR = (args: Row, principal = c) =>
      updateIssue(
        p,
        principal,
        args,
        new AbortController().signal,
        new Set(),
        () => access(p, c, 'github.issue_update'),
        async (repo) =>
          async (endpoint, method = 'GET', input) => {
            assert.equal(repo, 'another/project')
            log.push(method + ' ' + endpoint)
            if (endpoint === 'issues/37')
              return { ...issue, html_url: pr, pull_request: {}, state: 'open' }
            if (endpoint === 'pulls/37')
              return {
                html_url: pr,
                head: { sha: 'a'.repeat(40) },
                base: { ref: 'main' },
              }
            if (endpoint === 'pulls/37/reviews') {
              assert.equal(method, 'POST')
              assert.equal(input!.event, 'COMMENT')
              assert.equal(input!.commit_id, 'a'.repeat(40))
              return { id: 560, html_url: pr + '#pullrequestreview-560' }
            }
            if (endpoint === 'pulls/37/comments') {
              assert.equal(input!.commit_id, 'a'.repeat(40))
              assert.equal(input!.path, 'src/entry.ts')
              assert.equal(input!.line, 25)
              assert.equal(input!.side, 'RIGHT')
              return { id: 561, html_url: pr + '#discussion_r561' }
            }
            if (endpoint === 'pulls/comments/678')
              return {
                id: 678,
                in_reply_to_id: 432,
                pull_request_url:
                  'https://api.github.com/repos/another/project/pulls/37',
              }
            if (endpoint === 'pulls/comments/679')
              return {
                id: 679,
                pull_request_url:
                  'https://api.github.com/repos/another/project/pulls/9',
              }
            assert.equal(method, 'POST')
            assert.match(input!.body, /<!-- wolfpack:/)
            if (endpoint === 'issues/37/comments')
              return { id: 551, html_url: pr + '#issuecomment-551' }
            assert.equal(endpoint, 'pulls/37/comments/432/replies')
            return { id: 552, html_url: pr + '#discussion_r552' }
          },
      )
    const post = { action: 'comment', target: pr, body: 'Our review is ready.' }
    const managed = { ...c, care: {watch:'watch', task:'repair', url:pr} }
    const scheduled = await sendPR({...post, body:'@sentry review\nPlease review the latest commit.'}, managed)
    assert.equal(scheduled.comment, null)
    assert.match(scheduled.status, /managed by the watch/)
    assert.ok(!log.some(line => line.startsWith('POST')))
    assert.equal((await sendPR(post)).comment, pr + '#issuecomment-551')
    assert.equal((await sendPR(post)).comment, pr + '#issuecomment-551')
    assert.equal(
      (await sendPR({ ...post, target: pr + '#discussion_r678' })).comment,
      pr + '#discussion_r552',
    )
    await assert.rejects(
      sendPR({ ...post, target: pr + '#discussion_r679' }),
      /unavailable/,
    )
    await assert.rejects(sendPR({ action: 'close', target: pr }), /homebase/)
    assert.deepEqual(
      log.filter((line) => line.startsWith('POST')),
      ['POST issues/37/comments', 'POST pulls/37/comments/432/replies'],
    )
    assert.equal(
      (await sendPR({ ...post, action: 'review' })).comment,
      pr + '#pullrequestreview-560',
    )
    const inline = {
      ...post,
      action: 'line_comment',
      path: 'src/entry.ts',
      line: 25,
      revision: 'a'.repeat(40),
    }
    await assert.rejects(
      sendPR({ ...inline, revision: 'b'.repeat(40) }),
      /head changed/,
    )
    assert.equal((await sendPR(inline)).comment, pr + '#discussion_r561')
    // The agent tool supplies the exact choices persisted on the final chat event.
    const task = p.message(thread, 'Help us decide what to do next.')
    p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
    const segment = randomUUID()
    p.run(
      "insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",
      segment,
      thread,
      task,
    )
    const caller = agentPrincipal(
      p,
      p.one('select * from tasks where id=?', task),
      segment,
    )
    const options = ['Investigate CI', 'Fix the routing test']
    const choices = await invoke(p, caller, 'chat.suggest_actions', { options })
    assert.equal(choices.outcome, 'ok', choices.summary)
    assert.deepEqual(replyActions(p, task, thread, c.member, segment), {
      replyOptions: options,
    })
    assert.equal(
      (await invoke(p, c, 'chat.suggest_actions', { options })).outcome,
      'denied',
    )
    const claim = await invoke(p, caller, 'chat.suggest_actions', { options: ['I’ve mounted a current Widgets checkout with dependencies; resume #517.'], blocked: true })
    assert.equal(claim.outcome, 'failed')
    const retry = await invoke(p, caller, 'chat.suggest_actions', { options: ['Retry the regression check on main'], blocked: true })
    assert.equal(retry.outcome, 'ok')
    const blocker = await invoke(p, caller, 'chat.suggest_actions', { options, blocked: true })
    assert.equal(blocker.outcome, 'ok', blocker.summary)
    assert.deepEqual(replyActions(p, task, thread, c.member, segment), { replyOptions: options, replyBlocked: true })
    const labels = ['Investigate CI blockers', 'Fix routing test']
    assert.equal((await invoke(p, caller, 'chat.suggest_actions', { options, labels: labels.slice(1) })).outcome, 'failed')
    assert.equal((await invoke(p, caller, 'chat.suggest_actions', { options, labels })).outcome, 'ok')
    assert.deepEqual(replyActions(p, task, thread, c.member, segment), {
      replyOptions: options,
      replyLabels: Object.fromEntries(options.map((option, i) => [option, labels[i]])),
    })
    await invoke(p, caller, 'chat.suggest_actions', { options, blocked: false })
    const invocation = choices.id
    p.run(
      "update kit_activity set tool='github.issue_update' where id=?",
      invocation,
    )
    p.run(
      'update kit_provenance set refs=? where invocation=?',
      JSON.stringify([pr + '#issuecomment-551', pr]),
      invocation,
    )
    assert.deepEqual(replyActions(p, task, thread, c.member, segment), {
      githubComments: [pr + '#issuecomment-551'],
      replyOptions: options,
    })
    assert(externalEvidenceUrl(receipt.comment))
    assert(
      externalEvidenceUrl(
        'https://github.com/example/triage/actions/runs/7/job/9',
      ),
    )
    assert(!externalEvidenceUrl(target + '#issuecomment-123/other'))
    assert.equal(
      (
        await invoke(
          p,
          { ...c, privateAccess: false },
          'github.issue_update',
          close,
        )
      ).outcome,
      'denied',
    )
    await toolkitCommand(p, 'toolkitAccess', {
      member: c.member,
      resource: 'github.issue_update',
      enabled: false,
    })
    assert.equal(
      (await invoke(p, c, 'github.issue_update', close)).outcome,
      'denied',
    )
  } finally {
    p.db.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('editing a PR description changes one passage and preserves the tested head and draft status', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wp-pr-description-')))
  const packs = join(dir, 'profile', 'packs'), homebase = join(dir, 'checkout')
  const p = new Pack(packs, randomUUID(), 'PR description')
  try {
    await mkdir(homebase)
    execFileSync('/usr/bin/git', ['init', '-q', homebase])
    execFileSync('/usr/bin/git', ['-C', homebase, 'remote', 'add', 'origin', 'https://github.com/example/triage.git'])
    saveWorkspace(p, 'PR description', resolveWorkspace({homebase}, packs).settings)
    const thread = p.agent('Builder','Fix issues','B',{provider:'ollama',model:'fixture'})
    const c = ownerPrincipal(p,p.one('select owner from threads where id=?',thread).owner)
    const target = 'https://github.com/example/triage/pull/17'
    const revision = 'a'.repeat(40), updated = '2026-01-01T00:00:00Z'
    const beforeText = 'Refs #140.'
    const original = 'Summary\n\n' + beforeText + '\n\nVerified the native checks.'
    const pr: Row = {html_url:target, number:17, state:'open', head:{sha:revision}, base:{ref:'main'},
      draft:true, updated_at:updated, body:original, comments:0, pull_request:{}}
    const writes: Row[] = []
    const connect = async () => async (route: string, method='GET', body?: Row) => {
      if (method === 'GET' && ['issues/17','pulls/17'].includes(route)) return {...pr}
      assert.equal(route, 'pulls/17')
      assert.equal(method, 'PATCH')
      writes.push(body!)
      Object.assign(pr,body,{updated_at:'2026-01-01T00:00:01Z'})
      throw Error('Response lost after the description was saved')
    }
    const call = (input: Row) => updateIssue(p,c,input,AbortSignal.timeout(3000),new Set(),
      () => access(p,c,'github.issue_update'),connect)
    const read = await call({action:'inspect',target})
    assert.match(read.text!, /Refs #140\./)
    const edit = {action:'edit_pr_description',target,updated:read.updated,revision,beforeText,body:'Closes #140.'}
    await assert.rejects(call({...edit, target:'https://github.com/other/repo/pull/17'}),/Only Pack/)
    await assert.rejects(call({...edit, revision:'b'.repeat(40)}),/current PR description/)
    await assert.rejects(call({...edit, updated:'2025-01-01T00:00:00Z'}),/current PR description/)
    pr.body = beforeText + '\n' + original
    await assert.rejects(call(edit),/exactly once/)
    pr.body = original
    assert.equal(writes.length,0)
    const result = await call(edit)
    const expected = 'Summary\n\nCloses #140.\n\nVerified the native checks.'
    assert.deepEqual(writes,[{body:expected}])
    assert.equal(result.status,'description updated')
    assert.equal(result.revision,revision)
    assert.equal(pr.body,expected)
    assert.equal(pr.draft,true)
    await assert.rejects(call(edit),/current PR description/)
    assert.equal(writes.length,1)
  } finally {
    p.db.close()
    await rm(dir,{recursive:true,force:true})
  }
})

test('resolving a review thread matches the PR, comment and reviewed head, and verifies the receipt', async () => {
  const { resolveReviewThread } = await import('../runtime/toolkit/review-thread.ts')
  const url='https://github.com/example/repo/pull/4', target=url+'#discussion_r15', revision='a'.repeat(40)
  const a={target,revision,threadId:'PRRT_10'}
  const signal=new AbortController().signal
  const guard=async()=>{}
  const node={id:a.threadId,isResolved:false,viewerCanResolve:true,pullRequest:{url,headRefOid:revision},comments:{nodes:[{url:target}]}}
  let writes=0
  const provider=(initial:Row,after:Row={...node,isResolved:true},lost=false)=>{
    let state=initial
    return async (query:string)=>{
      if(query.startsWith('query'))return {node:state}
      writes++
      state=after
      if(lost)throw Error('Receipt interrupted')
      return {resolveReviewThread:{thread:{id:node.id}}}
    }
  }
  await resolveReviewThread(a,signal,guard,provider(node))
  await resolveReviewThread(a,signal,guard,provider({...node,isResolved:true}))
  await resolveReviewThread({...a,target:url},signal,guard,provider({...node,isResolved:true}))
  await assert.rejects(resolveReviewThread({...a,target:'https://github.com/example/repo/pull/5'},signal,guard,provider(node)),/does not belong/)
  await assert.rejects(resolveReviewThread({target:url,revision},signal,guard,provider(node)),/comment permalink/)
  await assert.rejects(resolveReviewThread({...a,revision:'b'.repeat(40)},signal,guard,provider(node)),/head changed/)
  await assert.rejects(resolveReviewThread({...a,target:url+'#discussion_r16'},signal,guard,provider(node)),/does not belong/)
  await assert.rejects(resolveReviewThread(a,signal,guard,provider({...node,viewerCanResolve:false})),/cannot resolve/)
  const lookup=async (query:string)=>query.includes('reviewThreads')
    ? {repository:{pullRequest:{reviewThreads:{nodes:[{id:'PRRT_9',comments:{nodes:[{url:url+'#discussion_r9'}]}},{id:node.id,comments:node.comments}]}}}}
    : {node:{...node,isResolved:true}}
  await resolveReviewThread({target,revision},signal,guard,lookup)
  await assert.rejects(resolveReviewThread({target:url+'#discussion_r16',revision},signal,guard,lookup),/No review thread starts/)
  await assert.rejects(resolveReviewThread({target,threadId:node.id},signal,guard,lookup),/head revision you reviewed/)
  assert.equal(writes,1)
  await assert.rejects(resolveReviewThread(a,signal,guard,provider(node,node)),/did not confirm/)
  await resolveReviewThread(a,signal,guard,provider(node,{...node,isResolved:true},true))
  await assert.rejects(resolveReviewThread(a,signal,guard,provider(node,{...node,isResolved:true,pullRequest:{url,headRefOid:'c'.repeat(40)}})),/head changed/)
})

test('issue filing returns a verified GitHub receipt and recovers an uncertain write after restart', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'wp-file-issue-')))
  const packs = join(base, 'profile', 'packs'), homebase = join(base, 'repo'), id = randomUUID()
  let p = new Pack(packs,id,'Intake')
  try {
    await mkdir(homebase)
    execFileSync('git',['init','-q',homebase])
    execFileSync('git',['-C',homebase,'remote','add','origin','https://github.com/example/intake.git'])
    saveWorkspace(p,'Intake',resolveWorkspace({homebase},packs).settings)
    const thread = p.agent('UI Scribe','File UI issues','S',{provider:'codex-account',model:'fixture'})
    const member = p.one('select owner from threads where id=?',thread).owner
    const draft = {action:'create',title:'Enlarge sidebar wolf icons',body:'Only the sidebar wolves grow.'}
    const url = 'https://github.com/example/intake/issues/19'
    let posts = 0, fail = true, wrong = false
    const items: Row[] = []
    const connect = async () => async (route:string, method = 'GET', data?:Row) => {
      if (!route) return {full_name:'example/intake',has_issues:true}
      if (route.startsWith('issues?')) return items
      if (route === 'issues/19') return items[0]
      assert.equal(route,'issues')
      assert.equal(method,'POST')
      posts++
      if (wrong) throw new GithubWriteRejected('403')
      items.push({...data,number:19,html_url:url,state:'open'})
      if (fail) { fail = false; throw Error('reply lost') }
      return items.at(-1)
    }
    let c = {...ownerPrincipal(p,member),session:thread}
    const call = (args:Row) => createIssue(p,c,args,AbortSignal.timeout(10000),new Set(),()=>access(p,c,'github.create_issue'),connect)
    assert.equal((await call({})).status,'tracker available')
    await assert.rejects(call(draft), /did not confirm/)
    assert.equal(posts,1)
    const posted = items.pop()!
    await assert.rejects(call(draft), /unconfirmed/)
    assert.equal(posts,1)
    items.push(posted)
    p.db.close()
    p = new Pack(packs,id,'Intake')
    c = {...ownerPrincipal(p,member),session:thread,root:randomUUID()}
    assert.equal((await call({...draft,body:'Rephrased description'})).url, url)
    assert.equal((await call(draft)).number,19)
    assert.equal(posts,1)
    wrong=true
    await assert.rejects(call({...draft,title:'A different issue'}), /HTTP 403/)
    wrong=false
    assert.equal((await call({...draft,title:'A different issue'})).status,'created')
    assert.equal(posts,3)
    for(const changed of [{privateAccess:false},{goalRecipient:true},{scheduled:true}])
      assert.equal(sessionAllows({...c,...changed},'github.create_issue'), false)
    await toolkitCommand(p,'toolkitAccess',{member,resource:'github.create_issue',enabled:false})
    assert.equal((await invoke(p,c,'github.create_issue',draft)).outcome,'denied')
    const prefill = 'https://github.com/example/intake/issues/new?' + new URLSearchParams({title:draft.title,body:draft.body.repeat(30)})
    assert(externalEvidenceUrl(prefill))
    for(const fake of [prefill+'&redirect=other',prefill.replace('github.com','github.com.example.org'),prefill.replace('example/intake','example/..'),prefill+'#other'])
      assert.equal(externalEvidenceUrl(fake),false)
  } finally {p.db.close(); await rm(base,{recursive:true,force:true})}
})
