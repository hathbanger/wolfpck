import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { stopSide } from '../runtime/side-sessions.ts'
import { wakeSides } from '../runtime/side-work.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { pullRequest } from '../runtime/toolkit/pull-request.ts'
import { runPrTool, type RunTool } from '../runtime/toolkit/pr-tool.ts'
import { many, mergeRemote, url } from './fixtures/merge-remote.ts'
import { tempDir } from './fixtures/pack.ts'
import { sideFixture, type Call } from './fixtures/side-session.ts'

// The engine, the side sessions, the consultations and github.pr are the real ones. Only gh and the remote are local.
function setup(t: TestContext) {
  const f = sideFixture(t, ['Proof', 'Ridge'])
  const remote = mergeRemote(tempDir(t, 'pr-shared-'))
  saveWorkspace(f.p, 'Test Pack', resolveWorkspace({ homebase: remote.repo }, f.pack.dir).settings)
  const check = (c: Principal, input: Row) =>
    pullRequest(f.p, c, input, AbortSignal.timeout(60_000), () => {}, remote.commands)
  /** github.pr as the agent calls it. */
  const pr = async (c: Principal, input: Row) => {
    const run: RunTool = async (tool, args) => {
      const receipt = { id: crypto.randomUUID(), artifacts: [], provenance: [], next: null }
      const actions: Record<string, string> = {
        'github.pr_check': 'check',
        'github.pr_update': 'update',
        'github.pr_inspect': 'inspect',
      }
      try {
        const data =
          tool === 'github.issues'
            ? {
                issues: [
                  {
                    number: 17,
                    kind: 'pull_request',
                    url,
                    title: 'Mine',
                    state: 'OPEN',
                    baseBranch: 'staging',
                    tracking: { head: remote.tip('feature'), mergeable: 'CONFLICTING', threads: 0, checks: [] },
                  },
                ],
              }
            : await check(c, { action: actions[tool] ?? args.action, ...args })
        return { ...receipt, outcome: 'ok', summary: '', data }
      } catch (error) {
        return { ...receipt, outcome: 'failed', summary: (error as Error).message, data: null }
      }
    }
    await runPrTool(f.p, c, { action: 'status', pr: url }, () => {}, run)
    return runPrTool(f.p, c, { pr: url, ...input }, () => {}, run)
  }
  /** The teammate's own turn: it prepares the change on staging and cannot publish it. */
  const prepare = async () => {
    f.deliver()
    const job = await f.run(async (_, __, c) => {
      const saved = await check(c, {
        action: 'check',
        base: 'staging',
        revision: remote.target,
        edits: [
          { path: 'a.mjs', before: "'theirs'", after: "'proof'" },
          { path: 'new.mjs', before: '', after: 'export const n = 1\n' },
        ],
      })
      assert.equal(saved.draftSaved, true)
      return 'It is ready, but I cannot publish it.'
    })
    f.deliver()
    return job.id as string
  }
  const assign = async (call: Call) => {
    const sent = await call('team.consult', { member: 'Proof', focus: 'implement', mode: 'assign', note: 'Prepare it' })
    assert.equal(sent.outcome, 'ok', sent.summary)
  }
  const sleep = (call: Call) =>
    call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 600 }], missing: 'The change' })
  /** A side session that had the change prepared. It is still open. */
  const session = async () => {
    const id = await f.start('Pull request 17 is ready')
    await f.run(async (call) => {
      await assign(call)
      await sleep(call)
      return ''
    })
    const draft = await prepare()
    wakeSides(f.p)
    return { id, draft }
  }
  const use = (draft: string) => ({
    action: 'try',
    mergeTarget: true,
    fromDraft: draft,
    takeTarget: [...many, '.npmrc', 'extra.mjs'],
    tests: ['check.test.mjs'],
  })
  /** What the next job in this chat gets when it tries the draft. */
  const next = async (draft: string, side = false) => {
    let result: Awaited<ReturnType<typeof pr>> | undefined
    await f.run(async (call, _, c) => {
      result = await pr(c, use(draft))
      if (side) await sleep(call)
      return 'Tried.'
    })
    return result!
  }
  return { f, remote, pr, use, session, next, assign, prepare, sleep }
}
const none = /No finished work that you assigned from this chat/

test('the main chat finishes a pull request with the draft its returned side session had prepared', async (t) => {
  const { f, remote, pr, session, next } = setup(t)
  const { draft } = await session()
  await f.run(async (call, prompt) => {
    assert.match(prompt, new RegExp(`"savedDrafts":\\[\\{"fromDraft":"${draft}"`))
    const back = await call('work.side', { action: 'return', report: { outcome: 'Prepared, not published.' } })
    assert.equal(back.outcome, 'ok', back.summary)
    return 'Prepared, not published.'
  })
  f.ask('Now finish it')
  let head = ''
  await f.run(async (_, __, c) => {
    const straight = await pr(c, { action: 'push', mergeTarget: true, fromDraft: draft, title: 'Skip the check' })
    assert.match(straight.summary, /Nothing was pushed/)
    const tried = await pr(c, {
      action: 'try',
      mergeTarget: true,
      fromDraft: draft,
      takeTarget: [...many, '.npmrc', 'extra.mjs'],
      tests: ['check.test.mjs'],
    })
    assert.equal(tried.outcome, 'ok', tried.summary)
    assert.match((tried.data as Row).text, /Passed check\.test\.mjs/)
    assert.equal(remote.seen.pushes, 0)
    assert.equal(f.p.rows('select 1 from owner_decisions').length, 0, 'a draft approves nothing')
    const pushed = await pr(c, { action: 'push', mergeTarget: true, title: 'Use the prepared change' })
    assert.match(pushed.summary, /^Pushed/)
    head = remote.tip('feature')
    return 'Published.'
  })
  assert.deepEqual(remote.git(remote.remote, 'diff', '--name-only', remote.target, head).trim().split('\n'), [
    'a.mjs',
    'new.mjs',
  ])
  f.ask('Look again')
  assert.ok(await next(draft))
})

test('a new side session of that chat may use it, whether the chat or an earlier session assigned it', async (t) => {
  const { f, session, next, assign, prepare } = setup(t)
  const { draft } = await session()
  await f.run(async (call) => {
    await call('work.side', { action: 'return', report: { outcome: 'Prepared.' } })
    return 'Prepared.'
  })
  await f.start('Pull request 17 is published')
  assert.equal((await next(draft, true)).outcome, 'ok')

  f.ask('Have it prepared here')
  await f.run(async (call) => (await assign(call), 'Asked.'))
  const direct = await prepare()
  if (f.p.rows("select 1 from tasks where state='queued'").length) await f.run(() => 'Read it.')
  f.ask('And now try it')
  assert.equal((await next(direct)).outcome, 'ok', 'a later request in the same chat')
  await f.start('Pull request 17 is published too')
  assert.equal((await next(direct, true)).outcome, 'ok', 'a session of the chat that assigned it')
})

test('a stopped session leaves its drafts behind, and an open one keeps them', async (t) => {
  const { f, session, next } = setup(t)
  const { id, draft } = await session()
  f.p.run("update tasks set state='waiting_for_event' where thread=?", f.side(id).thread)
  f.ask('Finish it')
  assert.match((await next(draft)).summary, none, 'it has not returned')
  f.p.tx(() => stopSide(f.p, f.side(id), 'Stopped.'))
  f.ask('Finish it anyway')
  assert.match((await next(draft)).summary, none)
})

test('other agents, other chats and chats that were shared cannot use it', async (t) => {
  const { f, session, next, pr, use } = setup(t)
  const { id, draft } = await session()
  await f.run(async (call) => {
    await call('work.side', { action: 'return', report: { outcome: 'Prepared.' } })
    return 'Prepared.'
  })
  const { p } = f
  p.message(f.pack.threads.Ridge, 'Publish it')
  assert.match((await next(draft)).summary, none, 'another agent')
  p.message(f.pack.threads.Proof, 'Publish it')
  assert.match((await next(draft)).summary, none, 'the teammate itself, in its own chat')

  f.ask('Finish it')
  await f.run(async (_, __, c) => {
    p.run('update side_sessions set parent=? where id=?', f.pack.threads.Ridge, id)
    assert.match((await pr(c, use(draft))).summary, none, 'a session of another chat')
    p.run('update side_sessions set parent=? where id=?', f.thread, id)
    assert.notEqual((await pr({ ...c, privateAccess: false }, use(draft))).outcome, 'ok')
    assert.notEqual((await pr({ ...c, externalConversation: true } as Principal, use(draft))).outcome, 'ok')
    p.run("update side_sessions set kind='idea' where id=?", id)
    assert.match((await pr(c, use(draft))).summary, none, 'an idea, which has no work to hand over')
    p.run("update side_sessions set kind='work' where id=?", id)
    p.run("insert into slack_conversations(team,home,thread) values('T1',?,?)", f.thread, f.thread)
    assert.match((await pr(c, use(draft))).summary, none, 'a chat connected to Slack since')
    p.run('delete from slack_conversations')
    p.run('insert into groups values(?,?)', f.thread, '[]')
    assert.match((await pr(c, use(draft))).summary, none, 'a chat with more people since')
    p.run('delete from groups')
    assert.equal((await pr(c, use(draft))).outcome, 'ok', 'and only those changes were in the way')
    return 'Done.'
  })
})

test('a draft for another branch, pull request or repository is refused', async (t) => {
  const { f, pr, use, session } = setup(t)
  const { draft } = await session()
  await f.run(async (_, __, c) => {
    const change = (field: string, value: string) =>
      f.p.run(`update pr_job_drafts set ${field}=? where task=?`, value, draft)
    change('branch', 'main')
    assert.match((await pr(c, use(draft))).summary, /made for a new pull request into main/)
    change('branch', 'staging')
    change('target', url.replace('17', '18'))
    assert.match((await pr(c, use(draft))).summary, /made for .*pull\/18/)
    change('target', '')
    change('repository', 'fixture/other')
    assert.match((await pr(c, use(draft))).summary, none)
    return 'Done.'
  })
})
