import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { checkEvidence } from '../runtime/apps/pr-observation.ts'
import { packTools, toolSpec } from '../runtime/toolkit/contracts.ts'
import { jobLogPage } from '../runtime/toolkit/github-job-log.ts'
import { agentPrincipal, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { runPrTool, type RunTool } from '../runtime/toolkit/pr-tool.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'

const url = 'https://github.com/example/demo/pull/7'
const head = 'a'.repeat(40)
const pushed = 'c'.repeat(40)
const target = 'b'.repeat(40)

const issue = (over: Row = {}): Row => ({
  number: 7,
  kind: 'pull_request',
  url,
  title: 'Add a thing',
  state: 'OPEN',
  baseBranch: 'main',
  tracking: {
    head,
    draft: false,
    ci: 'FAILURE',
    review: 'APPROVED',
    mergeable: 'MERGEABLE',
    coverage: 'Check details complete · Threads complete',
    failed: ['test'],
    threads: 1,
    threadExamples: [
      {
        path: 'src/a.ts',
        line: 3,
        url: url + '#discussion_r11',
        threadId: 'T_1',
        excerpt: 'This can be null',
        author: 'sam',
        outdated: false,
      },
    ],
    checks: [
      { name: 'lint', state: 'SUCCESS', required: true, url: 'https://github.com/example/demo/actions/runs/5/job/50' },
      { name: 'test', state: 'FAILURE', required: true, url: 'https://github.com/example/demo/actions/runs/5/job/51' },
      { name: 'preview', state: 'FAILURE', required: false, url: 'https://preview.example.com/1' },
    ],
    ...over,
  },
})

function setup(
  t: TestContext,
  replies: Partial<Record<string, (input: Row) => Row>> = {},
  { receipt = randomUUID as () => string } = {},
) {
  const base = mkdtempSync(join(tmpdir(), 'wp-pr-tool-'))
  const p = new Pack(join(base, 'packs'), randomUUID(), 'North')
  t.after(() => (p.db.close(), rmSync(base, { recursive: true, force: true })))
  const thread = p.agent('Alice', 'Engineer', 'W', { provider: 'ollama', model: 'fixture' })
  p.tx(() => p.message(thread, 'Fix the pull request'))
  const task = p.claim()!
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, thread, task.id)
  const c = agentPrincipal(p, task, run)
  const calls: [string, Row][] = []
  const save = (edits: Row[], revision = head) =>
    p.run(
      `insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) values(?,?,?,?,?,'',?)
        on conflict(task,repository,target,branch,revision,base_revision) do update set edits=excluded.edits`,
      task.id,
      'example/demo',
      url,
      'feature',
      revision,
      JSON.stringify(edits),
    )
  const defaults: Record<string, (input: Row) => Row> = {
    'github.issues': () => ({ issues: [issue()] }),
    'github.pr_check': () => ({ checks: ['Passed test'], text: '' }),
    'github.pr_update': () => ({ checks: ['Passed test'], revision: pushed }),
    'github.pr_inspect': () => ({ text: 'x', checks: [], revision: head, baseRevision: target }),
    'github.issue_update': (input) => ({
      comment: input.action === 'comment' ? url + '#discussion_r99' : null,
      url,
      text: '',
    }),
  }
  const run_: RunTool = async (tool, input) => {
    const accepted = toolSpec(tool).input.safeParse(input)
    assert.ok(accepted.success, `${tool} does not accept ${JSON.stringify(input)}`)
    calls.push([tool, input])
    const reply = (replies[tool] ?? defaults[tool])?.(input) ?? {}
    const outcome = (reply.outcome ?? 'ok') as 'ok'
    return {
      id: outcome === 'ok' ? randomUUID() : receipt(),
      outcome,
      summary: reply.summary ?? '',
      data: outcome === 'ok' ? reply : null,
      artifacts: [],
      provenance: [],
      next: null,
    }
  }
  const pr = (input: Row, who: Row = {}) => runPrTool(p, { ...c, ...who }, input, () => {}, run_)
  return {
    p,
    c,
    pr,
    calls,
    save,
    sent: (tool: string) => calls.filter(([id]) => id === tool).map(([, input]) => input),
  }
}
const edit = (after: string) => ({ path: 'src/a.ts', before: 'one', after })

test('PR log uses authorized job diagnostics in a restricted session, including searches', async (t) => {
  const { pr, sent } = setup(t, {
    'github.repository': () => ({
      items: [
        { step: 3, name: 'Build' },
        { path: 'check.ts', line: 9, message: 'type mismatch' },
      ],
    }),
  })
  const result = await pr({ action: 'log', pr: url, find: 'mismatch' }, { privateAccess: false })
  assert.equal(result.outcome, 'ok')
  assert.match(result.summary, /diagnostics/i)
  assert.match((result.data as Row).text, /type mismatch/)
  assert.doesNotMatch((result.data as Row).text, /Build/)
  assert.deepEqual(sent('github.repository'), [{ action: 'job_diagnostics', job: 51 }])
})

test('PR log in a restricted session keeps the note that the pull request moved, also in a search', async (t) => {
  const note = `Pull request #7 is now at ${pushed}. This read is from ${head}.`
  const { pr } = setup(t, { 'github.repository': () => ({ text: note, items: [{ step: 3, name: 'Build' }] }) })
  for (const find of [undefined, 'nothing like it']) {
    const result = await pr({ action: 'log', pr: url, ...(find && { find }) }, { privateAccess: false })
    assert.equal(result.outcome, 'ok')
    assert.ok((result.data as Row).text.includes(note))
  }
})

test('PR log passes through denied diagnostics without trying the raw log', async (t) => {
  const { pr, sent } = setup(t, {
    'github.repository': () => ({ outcome: 'denied', summary: 'Job unavailable' }),
  })
  const result = await pr({ action: 'log', pr: url }, { privateAccess: false })
  assert.equal(result.outcome, 'denied')
  assert.equal(result.summary, 'Job unavailable')
  assert.deepEqual(sent('github.repository'), [{ action: 'job_diagnostics', job: 51 }])
})

test('status says what blocks the merge and numbers what the other actions take', async (t) => {
  const { pr } = setup(t)
  const { data, outcome } = await pr({ action: 'status', pr: url })
  assert.equal(outcome, 'ok')
  assert.match((data as Row).next, /failed/)
  assert.match((data as Row).text, /1\. test \(required\)\n2\. preview\n/)
  assert.match((data as Row).text, /1\. src\/a\.ts:3, sam: This can be null/)
})

test('the commit, saved edits and thread never pass through the agent', async (t) => {
  const { pr, save, sent } = setup(t)
  await pr({ action: 'status', pr: url })
  await pr({ action: 'try', edits: [edit('two')], tests: ['tests/a.test.ts'] })
  assert.deepEqual(sent('github.pr_check')[0], {
    target: url,
    revision: head,
    edits: [edit('two')],
    tests: ['tests/a.test.ts'],
  })
  save([edit('two')])
  await pr({ action: 'try', edits: [edit('two'), edit('three')] })
  assert.deepEqual(sent('github.pr_check')[1], {
    target: url,
    revision: head,
    reuseDraft: true,
    edits: [edit('three')],
  })
  const done = await pr({ action: 'push', title: 'Handle null' })
  assert.deepEqual(sent('github.pr_update')[0], { target: url, revision: head, reuseDraft: true, title: 'Handle null' })
  assert.match(done.summary, /^Pushed cccccccccccc/)
  await pr({ action: 'reply', comment: 1, body: 'Fixed', resolve: true })
  assert.deepEqual(sent('github.issue_update'), [
    { action: 'comment', target: url + '#discussion_r11', body: 'Fixed' },
    { action: 'resolve_thread', target: url + '#discussion_r11', revision: pushed, threadId: 'T_1' },
  ])
})

test('nothing is published for a pull request this job has not looked at', async (t) => {
  const { pr, sent } = setup(t)
  for (const action of ['try', 'push']) {
    const { p: _, ...fresh } = setup(t)
    const answer = await fresh.pr({ action, pr: url, title: 'x', edits: [edit('two')] })
    assert.equal(answer.outcome, 'stale')
    assert.match(answer.summary, /^Nothing was changed/)
    assert.equal(fresh.sent('github.pr_check').length + fresh.sent('github.pr_update').length, 0)
  }
  await pr({ action: 'status', pr: url })
  assert.match((await pr({ action: 'push', title: 'x' })).summary, /Nothing is saved to push/)
  assert.match((await pr({ action: 'push', edits: [edit('two')] })).summary, /title/)
  assert.equal(sent('github.pr_update').length, 0)
})

test('running checks come with a way to follow them, so nobody sits and waits', async (t) => {
  const running = {
    name: 'test',
    state: 'PENDING',
    required: true,
    url: 'https://github.com/example/demo/actions/runs/5/job/51',
  }
  const busy = setup(t, { 'github.issues': () => ({ issues: [issue({ failed: [], checks: [running] })] }) })
  assert.match(((await busy.pr({ action: 'status', pr: url })).data as Row).text, /github\.watch start/)
  const { pr } = setup(t)
  assert.doesNotMatch(((await pr({ action: 'status', pr: url })).data as Row).text, /github\.watch/)
  assert.match(
    ((await pr({ action: 'push', title: 'x', edits: [edit('two')] })).data as Row).text,
    /github\.watch start/,
  )
})

test('a refusal from the tool underneath reaches the agent unchanged', async (t) => {
  const { pr } = setup(t, {
    'github.pr_update': () => ({ outcome: 'stale', summary: 'The PR or target branch moved.' }),
  })
  await pr({ action: 'status', pr: url })
  const refused = await pr({ action: 'push', title: 'x', edits: [edit('two')] })
  assert.deepEqual([refused.outcome, refused.summary], ['stale', 'The PR or target branch moved.'])
})

test('a posted reply is reported even when the comment stays open', async (t) => {
  const { pr } = setup(t, {
    'github.issue_update': (input) =>
      input.action === 'comment' ? { comment: 'posted' } : { outcome: 'stale', summary: 'The PR head changed.' },
  })
  await pr({ action: 'status', pr: url })
  const half = await pr({ action: 'reply', comment: 1, body: 'Fixed', resolve: true })
  assert.equal(half.outcome, 'partial')
  assert.match(half.summary, /^Reply posted, but the comment is still open/)
})

test('log opens the failing check, continues where it ended and names checks it cannot open', async (t) => {
  const { pr, sent } = setup(t, {
    'github.repository': (input) => ({ text: '9: line', next: input.offset ? null : 200, items: [] }),
  })
  await pr({ action: 'status', pr: url })
  assert.match(((await pr({ action: 'log' })).data as Row).text, /line/)
  await pr({ action: 'log', more: true })
  assert.deepEqual(sent('github.repository').at(-1), { action: 'job_log', job: 51, offset: 200 })
  assert.match((await pr({ action: 'log', more: true })).summary, /That was the end of the log/)
  const outside = await pr({ action: 'log', check: '2' })
  assert.equal(outside.outcome, 'ok')
  assert.match(outside.summary, /preview: failure/)
  assert.match((outside.data as Row).text, /https:\/\/preview\.example\.com\/1/)
  const unknown = await pr({ action: 'log', check: 'nope' })
  assert.equal(unknown.outcome, 'ok')
  assert.match(unknown.summary, /No check is called “nope”/)
  assert.match((unknown.data as Row).text, /1\. test: failure\n2\. preview: failure\n3\. lint: success/)
  assert.equal((await pr({ action: 'log', check: 1 })).outcome, 'ok')
})

test('a name nobody has opens the closest check and says so, but never restarts one', async (t) => {
  const job = (id: number) => 'https://github.com/example/demo/actions/runs/5/job/' + id
  const { pr, sent } = setup(t, {
    'github.issues': () => ({
      issues: [
        issue({
          checks: [
            { name: 'Unit tests (web)', state: 'FAILURE', url: job(61) },
            { name: 'Unit tests (api)', state: 'SUCCESS', url: job(62) },
            { name: 'Lint', state: 'SUCCESS', url: job(63) },
          ],
        }),
      ],
    }),
    'github.repository': () => ({ text: '1: line', next: null, items: [] }),
  })
  await pr({ action: 'status', pr: url })
  const near = await pr({ action: 'log', check: 'CI / Unit tests web' })
  assert.match((near.data as Row).text, /closest: Unit tests \(web\)\n1: line/)
  assert.equal(sent('github.repository').at(-1)!.job, 61)
  const tie = await pr({ action: 'log', check: 'tests unit all' })
  assert.match((tie.data as Row).text, /1\. Unit tests \(web\): failure/)
  assert.equal(sent('github.repository').length, 1)
  const restart = await pr({ action: 'rerun', check: 'CI / Unit tests web', body: 'Not ours' }, { care: { url } })
  assert.equal(restart.outcome, 'failed')
  assert.match(restart.summary, /No such check/)
  assert.equal(sent('github.watch').length, 0)
})

test('more on another file or check starts that one instead of continuing the last', async (t) => {
  const { pr, sent } = setup(t, {
    'github.pr_inspect': (input) => ({
      text: 'x',
      checks: [],
      revision: head,
      nextOffset: input.path === 'long.ts' && !input.offset ? 100 : undefined,
    }),
  })
  await pr({ action: 'status', pr: url })
  await pr({ action: 'read', path: 'long.ts' })
  await pr({ action: 'read', path: 'other.ts', more: true })
  assert.deepEqual(sent('github.pr_inspect').at(-1), { target: url, path: 'other.ts' })
  assert.match((await pr({ action: 'read', more: true })).summary, /end of other\.ts/)
  assert.equal(sent('github.pr_inspect').length, 2)
})

test('a missing path and a running job are answers, a failed test is counted apart, and a real failure stays one', async (t) => {
  let id = ''
  const replies: Record<string, Row> = {
    'github.pr_inspect': { outcome: 'failed', summary: 'File src/b.ts is absent. Close to it: src/a.ts' },
    'github.repository': { outcome: 'failed', summary: 'This job is still in progress, at step 2 of 3: Test.' },
    'github.pr_check': { outcome: 'failed', summary: 'Isolated test failed: a.test.ts.' },
  }
  const { p, c, pr } = setup(t, Object.fromEntries(Object.keys(replies).map((tool) => [tool, () => replies[tool]])), {
    receipt: () => id,
  })
  const failed = (reason?: string) => {
    id = randomUUID()
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
        values(?,'agent',?,?,?,?,?,'github.pull_request','fixture',1,1,'failed')`,
      id,
      c.member,
      p.id,
      c.session,
      c.run,
      c.root,
    )
    if (reason) p.run('insert into toolkit_failure_reasons values(?,?)', id, reason)
  }
  await pr({ action: 'status', pr: url })
  failed('path-absent')
  const missing = await pr({ action: 'read', path: 'src/b.ts' })
  assert.equal(missing.outcome, 'ok')
  assert.match((missing.data as Row).text, /Close to it: src\/a\.ts/)
  failed()
  assert.equal((await pr({ action: 'read', path: 'src/b.ts' })).outcome, 'failed')
  failed('job-running')
  const running = await pr({ action: 'log', check: 'test' })
  assert.equal(running.outcome, 'ok')
  assert.match((running.data as Row).text, /step 2 of 3: Test/)
  for (const reason of ['test-failed', 'test-denied', 'test-port-blocked', undefined]) {
    failed(reason)
    assert.equal((await pr({ action: 'try', edits: [edit('two')], tests: ['a.test.ts'] })).outcome, 'failed')
  }
  assert.deepEqual(
    p.rows("select outcome from pr_tool_calls where action='try' order by id").map((row) => row.outcome),
    ['tests_failed', 'tests_blocked', 'tests_blocked', 'failed'],
  )
})

test('a number works on the first call, in the repository of this Pack', async (t) => {
  const { pr, sent } = setup(t)
  assert.equal((await pr({ action: 'status', pr: '#7' })).outcome, 'ok')
  assert.deepEqual(sent('github.issues')[0], { number: 7, evidence: true })
  assert.equal((sent('github.issues')[1] as Row).expectedRepository, 'example/demo')
  const other = setup(t, {
    'github.issues': () => ({ issues: [{ ...issue(), kind: 'issue' }], configuredRepository: 'example/demo' }),
  })
  assert.match((await other.pr({ action: 'status', pr: '#7' })).summary, /not a pull request in example\/demo/)
})

test('a push records what its tests showed, and what CI then said', async (t) => {
  let checks: Row[] = [{ name: 'test', state: 'IN_PROGRESS' }]
  let at = head
  const tests = { passed: 0, left: 1 }
  const { p, pr, save } = setup(t, {
    'github.issues': () => ({ issues: [issue({ head: at, checks })] }),
    'github.pr_check': () => ({ checks: [], text: '', tests }),
  })
  const rows = () => p.rows('select passed,left_to_ci,ci from pr_push_tests').map((row) => ({ ...row }))
  await pr({ action: 'status', pr: url })
  await pr({ action: 'try', edits: [edit('two')], tests: ['db.test.ts'] })
  save([edit('two')])
  await pr({ action: 'push', title: 'Fix it' })
  assert.deepEqual(rows(), [{ passed: 0, left_to_ci: 1, ci: null }])
  at = pushed
  await pr({ action: 'status' })
  assert.equal(rows()[0].ci, null, 'still running')
  checks = [{ name: 'test', state: 'FAILURE' }]
  await pr({ action: 'status' })
  checks = [{ name: 'test', state: 'SUCCESS' }]
  await pr({ action: 'status' })
  assert.equal(rows()[0].ci, 'failed', 'a rerun does not change the first result')
})

test('a check from another app gives its own report, and every call is counted once', async (t) => {
  const licence = { name: 'licence', state: 'FAILURE', run: 90, url: 'https://docs.example.com/licences' }
  const { p, pr, sent } = setup(t, {
    'github.issues': () => ({ issues: [issue({ checks: [licence] })] }),
    'github.repository': () => ({ text: '1: No licence policy is configured', next: null, items: [] }),
  })
  await pr({ action: 'status', pr: url })
  const log = await pr({ action: 'log' })
  assert.equal(log.outcome, 'ok')
  assert.match((log.data as Row).text, /No licence policy/)
  assert.deepEqual(sent('github.repository').at(-1), { action: 'job_log', job: 90 })
  await pr({ action: 'dance' })
  const counted = p.rows('select action,outcome,steps from pr_tool_calls order by id').map((row) => ({ ...row }))
  assert.deepEqual(counted, [
    { action: 'status', outcome: 'ok', steps: 1 },
    { action: 'log', outcome: 'ok', steps: 1 },
    { action: 'unknown', outcome: 'failed', steps: 0 },
  ])
})

test('log without a check covers every failing one, so a check that only reports another is not a dead end', async (t) => {
  const job = (name: string, id: number) => ({
    name,
    state: 'FAILURE',
    required: false,
    url: `https://github.com/example/demo/actions/runs/5/job/${id}`,
  })
  const { pr } = setup(t, {
    'github.issues': () => ({ issues: [issue({ checks: [job('gate', 60), job('unit', 61)] })] }),
    'github.repository': (input) => ({
      text: input.job === 60 ? '1: ##[error]unit failed' : '1: not ok 4 - adds\n2: ##[error]exit 1\n3: cleaning up',
      next: null,
    }),
  })
  await pr({ action: 'status', pr: url })
  const { text } = (await pr({ action: 'log' })).data as Row
  assert.equal(text, '1. gate\n1: ##[error]unit failed\n\n2. unit\n1: not ok 4 - adds\n2: ##[error]exit 1')
})

test('the diff continues from its own page and commit', async (t) => {
  const { pr, sent } = setup(t, {
    'github.issue_update': (input) => ({
      text: 'patch',
      revision: head,
      ...(input.page ? {} : { nextPage: 2, nextOffset: 0 }),
    }),
  })
  await pr({ action: 'diff', pr: url })
  await pr({ action: 'diff', more: true })
  assert.deepEqual(sent('github.issue_update')[1], { action: 'diff', target: url, revision: head, page: 2, offset: 0 })
  assert.match((await pr({ action: 'diff', more: true })).summary, /That was the end of the diff/)
  assert.equal(sent('github.issue_update').length, 2)
})

test('reading . or / lists the files instead of failing', async (t) => {
  const { pr, sent } = setup(t)
  for (const path of ['.', './', '/']) await pr({ action: 'read', pr: url, path })
  assert.deepEqual(sent('github.pr_inspect'), [{ target: url }, { target: url }, { target: url }])
})

test('a rerun needs a reason and uses the failed attempt GitHub reports', async (t) => {
  const { pr, sent } = setup(t, {
    'github.repository': () => ({ items: [{ run: { runId: 5, attempt: 2 } }] }),
    'github.watch': () => ({ confirmation: 'Actions confirmed attempt 3.' }),
  })
  await pr({ action: 'status', pr: url })
  assert.match((await pr({ action: 'rerun', check: 'test' })).summary, /Read the log first/)
  await pr({ action: 'rerun', check: 'test', body: 'The registry timed out' })
  assert.deepEqual(sent('github.watch')[0], {
    action: 'rerun_failed',
    target: url,
    revision: head,
    runId: 5,
    attempt: 2,
    note: 'The registry timed out',
  })
})

test('the tool has the grant of the pull request tools and stops with them', async (t) => {
  const { p, c } = setup(t)
  p.run('insert into kit_denials(member,resource) values(?,?)', c.member, 'github.pull_request')
  assert.equal((await invoke(p, c, 'github.pr' as never, { action: 'status', pr: url })).outcome, 'denied')
  const recorded = () =>
    p
      .rows('select k.tool,k.outcome,f.kind from kit_activity k join toolkit_failures f on f.invocation=k.id')
      .map((row) => ({ ...row }))
  assert.deepEqual(recorded(), [{ tool: 'github.pull_request', outcome: 'denied', kind: 'grant' }])
  p.run('delete from kit_denials')
  assert.equal((await invoke(p, c, 'github.pr' as never, { action: 'status' })).outcome, 'failed')
  assert.deepEqual(recorded().at(-1), { tool: 'github.pr', outcome: 'failed', kind: 'input' })
})

test('the owner switches it with the pull request tools, not on its own', async (t) => {
  const { p, c } = setup(t)
  assert.ok(!packTools(p).some(([id]) => (id as string) === 'github.pr'))
  assert.ok(packTools(p, true).some(([id]) => (id as string) === 'github.pr'))
  await assert.rejects(
    async () => toolkitCommand(p, 'toolkitAccess', { resource: 'github.pr', member: c.member, enabled: false }),
    /github\.pull_request grant/,
  )
})

const other = { path: 'src/b.ts', before: 'x', after: 'y' }

test('starting over drops the saved edits for good', async (t) => {
  const { p, pr, sent, save } = setup(t)
  await pr({ action: 'status', pr: url })
  save([edit('two')])
  const ran = await pr({ action: 'try', startOver: true, tests: ['tests/a.test.ts'] })
  assert.match(ran.summary, /as it is/)
  assert.equal(p.rows('select 1 from pr_job_drafts').length, 0)
  await pr({ action: 'push', title: 'New', edits: [other] })
  assert.deepEqual(sent('github.pr_update')[0].edits, [other])
  assert.equal(sent('github.pr_update')[0].reuseDraft, undefined)
})

test('edits saved for an earlier commit are named, tried again and never pushed untested', async (t) => {
  const moved = 'd'.repeat(40)
  let now = head
  const { p, pr, sent, save } = setup(t, {
    'github.issues': () => ({ issues: [issue({ head: now })] }),
    'github.pr_check': () => (save([edit('two'), other], moved), { checks: [], text: '' }),
  })
  await pr({ action: 'status', pr: url })
  save([edit('two')])
  now = moved
  assert.match(((await pr({ action: 'status' })).data as Row).text, /1 edit saved for an earlier commit/)
  assert.match((await pr({ action: 'push', title: 'Fix', edits: [other] })).summary, /Nothing was pushed/)
  assert.equal(sent('github.pr_update').length, 0)
  await pr({ action: 'try', edits: [other] })
  assert.deepEqual(sent('github.pr_check')[0].edits, [edit('two'), other])
  assert.equal(sent('github.pr_check')[0].revision, moved)
  assert.deepEqual(
    p.rows('select revision from pr_job_drafts').map((row) => row.revision),
    [moved],
  )
  await pr({ action: 'push', title: 'Fix' })
  assert.equal(sent('github.pr_update')[0].reuseDraft, true)
})

test('pushing only the formatting keeps the saved edits in view', async (t) => {
  const { pr, save } = setup(t)
  await pr({ action: 'status', pr: url })
  save([edit('two')])
  assert.match((await pr({ action: 'try', format: true })).summary, /Push with format=true/)
  const done = await pr({ action: 'push', format: true, title: 'Format' })
  assert.match((done.data as Row).text, /1 edit saved for an earlier commit/)
  assert.match((await pr({ action: 'push', title: 'Fix' })).summary, /1 edit saved for an earlier commit has not/)
})

test('a new job picks up the edits its agent saved for the same commit', async (t) => {
  const { p, c, pr, sent } = setup(t)
  const now = p.one('select t.* from tasks t join segments s on s.task=t.id where s.id=?', c.run)
  const root = randomUUID(),
    earlier = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Earlier repair')
  p.run(
    "insert into tasks(id,root,owner,thread,input,state) values(?,?,?,?,'Earlier repair','completed')",
    earlier,
    root,
    now.owner,
    now.thread,
  )
  p.run(
    "insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) values(?,'example/demo',?,'feature',?,'',?)",
    earlier,
    url,
    head,
    JSON.stringify([edit('two')]),
  )
  assert.match(((await pr({ action: 'status', pr: url })).data as Row).text, /saved by your earlier job/)
  assert.match((await pr({ action: 'push', title: 'Fix' })).summary, /Nothing was pushed/)
  await pr({ action: 'try' })
  assert.equal(sent('github.pr_check')[0].reuseDraft, true)
  await pr({ action: 'try', startOver: true, tests: ['tests/a.test.ts'] })
  await pr({ action: 'try', tests: ['tests/a.test.ts'] })
  assert.equal(sent('github.pr_check').at(-1)!.reuseDraft, undefined)
})

test('an edit that was undone can be made again', async (t) => {
  const { pr, sent, save } = setup(t)
  await pr({ action: 'status', pr: url })
  save([edit('two'), { path: 'src/a.ts', before: 'two', after: 'one' }])
  await pr({ action: 'try', edits: [edit('two'), other] })
  assert.deepEqual(sent('github.pr_check')[0].edits, [edit('two'), other])
})

test('every conflicted file can be read to its end, and the merge keeps its test', async (t) => {
  const { p, c, pr, sent } = setup(t, {
    'github.pull_request': (input) => ({
      checks: [],
      text: 'Unresolved files',
      path: input.path ?? 'src/a.ts',
      nextOffset: input.offset ? undefined : 7000,
    }),
  })
  await pr({ action: 'status', pr: url })
  assert.match((await pr({ action: 'try', mergeTarget: true })).summary, /src\/a\.ts · more=true/)
  await pr({ action: 'try', mergeTarget: true, more: true })
  await pr({ action: 'try', mergeTarget: true, path: 'src/b.ts' })
  assert.deepEqual(
    sent('github.pull_request').map((input) => [input.path, input.offset]),
    [
      [undefined, undefined],
      ['src/a.ts', 7000],
      ['src/b.ts', undefined],
    ],
  )
  await pr({ action: 'try', mergeTarget: true, edits: [edit('two')], tests: ['tests/a.test.ts'] })
  p.run(
    "insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) select task,'example/demo',?,'feature',?,?,? from segments where id=?",
    url,
    head,
    target,
    JSON.stringify([edit('two')]),
    c.run,
  )
  await pr({ action: 'push', mergeTarget: true, title: 'Merge main' })
  assert.deepEqual(sent('github.pr_update')[0].tests, ['tests/a.test.ts'])
  assert.equal(sent('github.pr_update')[0].reuseDraft, true)
})

test('a plain push publishes the merge that was prepared', async (t) => {
  const { p, c, pr, sent } = setup(t)
  const save = (baseRevision: string) =>
    p.run(
      "insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) select task,'example/demo',?,'feature',?,?,? from segments where id=?",
      url,
      head,
      baseRevision,
      JSON.stringify([edit('two')]),
      c.run,
    )
  await pr({ action: 'status', pr: url })
  assert.match((await pr({ action: 'push', title: 'Nothing yet' })).summary, /Nothing is saved to push/)
  save(target)
  assert.match(
    (await pr({ action: 'push', mergeTarget: false, title: 'No merge' })).summary,
    /Nothing is saved to push/,
  )
  await pr({ action: 'push', title: 'Merge main' })
  assert.equal(sent('github.pr_update')[0].baseRevision, target)
  assert.equal(sent('github.pr_update')[0].reuseDraft, true)
})

test('a plain push still means the ordinary edits when both are saved', async (t) => {
  const { p, c, pr, sent, save } = setup(t)
  await pr({ action: 'status', pr: url })
  save([edit('two')])
  p.run(
    "insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) select task,'example/demo',?,'feature',?,?,? from segments where id=?",
    url,
    head,
    target,
    JSON.stringify([other]),
    c.run,
  )
  await pr({ action: 'push', title: 'Fix it' })
  assert.equal(sent('github.pr_update')[0].baseRevision, undefined)
  assert.equal(sent('github.pr_update')[0].reuseDraft, true)
})

test('a failed try explains saved edits in words this tool understands', async (t) => {
  const { pr } = setup(t, {
    'github.pr_check': () => ({
      outcome: 'failed',
      summary: 'A test failed. Staged edits are saved for this job. Use reuseDraft with the same revision.',
    }),
  })
  await pr({ action: 'status', pr: url })
  const failed = await pr({ action: 'try', edits: [edit('two')] })
  assert.match(failed.summary, /startOver=true/)
  assert.doesNotMatch(failed.summary, /reuseDraft/)
})

test('reading continues where the page ended', async (t) => {
  const { pr, sent } = setup(t, {
    'github.pr_inspect': (input) => ({ text: 'names', checks: [], nextOffset: input.offset ? undefined : 100 }),
  })
  await pr({ action: 'status', pr: url })
  assert.match((await pr({ action: 'read', path: 'src' })).summary, /more=true/)
  assert.doesNotMatch((await pr({ action: 'read', more: true })).summary, /more=true/)
  assert.equal(sent('github.pr_inspect')[1].offset, 100)
})

const green = (over: Row = {}) => ({
  ci: 'SUCCESS',
  failed: [],
  threads: 0,
  threadExamples: [],
  coverage: 'Check details complete',
  checks: [
    { name: 'test', state: 'SUCCESS', required: true, url: 'https://github.com/example/demo/actions/runs/5/job/51' },
  ],
  ...over,
})

test('a green pull request is not reported as still being read', async (t) => {
  const { pr } = setup(t, { 'github.issues': () => ({ issues: [issue(green())] }) })
  assert.match((await pr({ action: 'status', pr: url })).summary, /^Every check that reported has passed, but/)
})

test('PR status shares workflow locations for the observed PR head and base without replaying old results', async (t) => {
  let live = issue(green())
  const { p, pr } = setup(t, { 'github.issues': () => ({ issues: [live] }) })
  const { owner, thread } = p.one('select owner,thread from tasks')
  const workflow = {
    path: '.github/workflows/policy.yml',
    source: 7,
    ref: 'refs/heads/main',
    state: 'SUCCESS',
    url: 'https://github.com/example/demo/actions/runs/99',
  }
  const requiredChecks = {
    head,
    base: 'main',
    checkedAt: 0,
    complete: true,
    checks: [],
    workflows: [
      { ...workflow, location: 'external' },
      { ...workflow, source: 8, repository: 'example/policies' },
      { ...workflow, source: 9, location: 'local' },
      { ...workflow, source: 10 },
    ],
  }
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,'example/demo',7,?,'[]',?,'watching',0,0)`,
    randomUUID(),
    owner,
    thread,
    url,
    JSON.stringify({ requiredChecks }),
  )
  const status = await pr({ action: 'status', pr: url })
  const text = (status.data as Row).text
  assert.match(status.summary, /branch rules were not read/)
  assert.match(text, /"location":"external","source":7/)
  assert.match(text, /example\/policies/)
  assert.match(text, /refs\/heads\/main/)
  assert.match(text, /listing \.github\/workflows/)
  assert.match(text, /verify the source repository/)
  assert.doesNotMatch(text, /runs\/99|"SUCCESS"/)
  for (live of [issue(green({ head: pushed })), { ...issue(green()), baseBranch: 'release' }]) {
    assert.doesNotMatch(((await pr({ action: 'status' })).data as Row).text, /policy\.yml|example\/policies/)
  }
})

test('an incomplete check list never reads as all clear', async (t) => {
  const { pr } = setup(t, {
    'github.issues': () => ({ issues: [issue(green({ ci: 'FAILURE', coverage: 'Check details incomplete' }))] }),
  })
  const status = await pr({ action: 'status', pr: url })
  assert.match((status.data as Row).text, /At least one check failed/)
  assert.doesNotMatch((status.data as Row).text, /No failing checks|has passed/)
})

test('log asks GitHub again before saying nothing failed', async (t) => {
  let checks = green().checks
  const { pr, sent } = setup(t, {
    'github.issues': () => ({ issues: [issue(green({ checks }))] }),
    'github.repository': () => ({ text: '1: ##[error]boom', next: null }),
  })
  await pr({ action: 'status', pr: url })
  checks = [{ ...checks[0], state: 'FAILURE' }]
  assert.match(((await pr({ action: 'log' })).data as Row).text, /boom/)
  assert.equal(sent('github.issues').length, 2)
})

test('one missing log does not hide the others, and an outside check does not block them', async (t) => {
  const failing = (name: string, job?: number) => ({
    name,
    state: 'FAILURE',
    required: true,
    url: job ? 'https://github.com/example/demo/actions/runs/5/job/' + job : 'https://preview.example.com/1',
  })
  let checks = [failing('preview'), failing('unit', 1), failing('build', 2)]
  const { pr } = setup(t, {
    'github.issues': () => ({ issues: [issue({ checks })] }),
    'github.repository': (input) =>
      input.job === 1
        ? { outcome: 'failed', summary: 'It may have expired.' }
        : { text: '9: ##[error]boom', next: null },
  })
  await pr({ action: 'status', pr: url })
  const both = await pr({ action: 'log' })
  assert.match((both.data as Row).text, /unit\nIt may have expired\.[^]*build\n9: ##\[error\]boom/)
  checks = [failing('preview'), failing('build', 2)]
  await pr({ action: 'status' })
  assert.match(((await pr({ action: 'log' })).data as Row).text, /boom/)
})

test('the first page of a log always reaches the error, however long its lines are', () => {
  const lines = [
    ...Array.from({ length: 200 }, (_, i) => i + 'x'.repeat(400)),
    '##[error]boom',
    ...Array(40).fill('cleanup'),
  ]
  const page = jobLogPage(lines.join('\n'), {})
  assert.match(page.text, /##\[error\]boom/)
  assert.ok(page.text.length <= 6000)
})

test('a followed pull request uses the branch rules on record', async (t) => {
  const required = { name: 'test', state: 'SUCCESS' }
  const { p, c, pr } = setup(t, {
    'github.issues': () => ({
      issues: [
        issue(
          green({
            ci: 'FAILURE',
            failed: ['preview'],
            checks: [
              ...green().checks,
              { name: 'preview', state: 'FAILURE', required: false, url: 'https://preview.example.com/1' },
            ],
          }),
        ),
      ],
    }),
  })
  const policy = { base: 'main', head, checks: [required], complete: true, workflows: [], checkedAt: 1 }
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      select ?,?,thread,'example/demo',7,?,'[]',?,'watching',1,1 from segments where id=?`,
    randomUUID(),
    c.member,
    url,
    JSON.stringify({ requiredChecks: policy }),
    c.run,
  )
  assert.equal((await pr({ action: 'status', pr: url })).summary, 'Everything has passed')
})

test('edits carried to a new commit leave nothing behind, even when their first test fails', async (t) => {
  const moved = 'd'.repeat(40)
  let now = head
  let failing = true
  const { p, pr, save } = setup(t, {
    'github.issues': () => ({ issues: [issue({ head: now })] }),
    'github.pr_check': () => {
      save([edit('two')], moved)
      return failing ? { outcome: 'failed', summary: 'A test failed.' } : { checks: [], text: '' }
    },
  })
  await pr({ action: 'status', pr: url })
  save([edit('two')])
  now = moved
  await pr({ action: 'status' })
  assert.equal((await pr({ action: 'try' })).outcome, 'failed')
  failing = false
  await pr({ action: 'try', tests: ['tests/a.test.ts'] })
  assert.deepEqual(
    p.rows('select revision from pr_job_drafts').map((row) => row.revision),
    [moved],
  )
})

test('more edits than one call takes still move to a new commit, or stay where they were', async (t) => {
  const moved = 'd'.repeat(40)
  const many = Array.from({ length: 18 }, (_, i) => ({ path: `src/${i}.ts`, before: 'a', after: 'b' }))
  let now = head
  let refuse = true
  const { p, pr, save, sent } = setup(t, {
    'github.issues': () => ({ issues: [issue({ head: now })] }),
    'github.pr_check': (input) => {
      if (input.reuseDraft && refuse) return { outcome: 'failed', summary: 'src/17.ts changed.' }
      save(input.reuseDraft ? many : input.edits, moved)
      return { checks: [], text: '' }
    },
  })
  const kept = () =>
    p.rows('select revision,edits from pr_job_drafts').map((row) => [row.revision, JSON.parse(row.edits).length])
  await pr({ action: 'status', pr: url })
  save(many)
  now = moved
  await pr({ action: 'status' })
  assert.equal((await pr({ action: 'try' })).outcome, 'failed')
  assert.deepEqual(kept(), [[head, 18]])
  refuse = false
  assert.match((await pr({ action: 'try' })).summary, /Tried 18 edits/)
  assert.deepEqual(kept(), [[moved, 18]])
  assert.deepEqual(
    sent('github.pr_check').map((input) => input.edits.length),
    [16, 2, 16, 2],
  )
})

test('a push that changes nothing does not say it pushed', async (t) => {
  const { pr } = setup(t, { 'github.pr_update': () => ({ checks: [], revision: head }) })
  await pr({ action: 'status', pr: url })
  const done = await pr({ action: 'push', format: true, title: 'Format' })
  assert.match(done.summary, /^Nothing was pushed/)
  assert.match((done.data as Row).text, /No new checks/)
})

test('sending one of two saved edits to a file again does not apply it twice', async (t) => {
  const { pr, sent, save } = setup(t)
  await pr({ action: 'status', pr: url })
  save([edit('two'), { path: 'src/a.ts', before: 'nine', after: 'ten' }])
  await pr({ action: 'try', edits: [edit('two'), other] })
  assert.deepEqual(sent('github.pr_check')[0].edits, [other])
})

test('restarting a merge keeps the ordinary saved edits, and a path never hides edits', async (t) => {
  const { p, pr, save } = setup(t, { 'github.pull_request': () => ({ checks: [], text: 'x', path: 'src/a.ts' }) })
  await pr({ action: 'status', pr: url })
  save([edit('two')])
  await pr({ action: 'try', mergeTarget: true, startOver: true })
  assert.equal(p.rows('select 1 from pr_job_drafts').length, 1)
  assert.match(
    (await pr({ action: 'try', mergeTarget: true, path: 'src/a.ts', edits: [edit('two')] })).summary,
    /Nothing was tried/,
  )
})

test('edits saved after starting over are found again when the job continues', async (t) => {
  const { p, c, pr, sent, save } = setup(t)
  await pr({ action: 'status', pr: url })
  await pr({ action: 'try', startOver: true, tests: ['tests/a.test.ts'] })
  save([edit('two')])
  const task = p.one('select t.* from tasks t join segments s on s.task=t.id where s.id=?', c.run)
  p.run("update tasks set state='completed' where id=?", task.id)
  const next = randomUUID()
  const run = randomUUID()
  p.run(
    "insert into tasks(id,root,owner,thread,input,state) values(?,?,?,?,'Continue','running')",
    next,
    task.root,
    task.owner,
    task.thread,
  )
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, task.thread, next)
  assert.match(
    ((await pr({ action: 'status', pr: url }, { run })).data as Row).text,
    /1 edit saved by your earlier job/,
  )
  await pr({ action: 'try' }, { run })
  assert.equal(sent('github.pr_check').at(-1)!.reuseDraft, true)
})

test('status never claims a pass it cannot see', async (t) => {
  for (const over of [
    { coverage: 'Head changed', checks: [] },
    { ci: 'FAILURE', checks: [{ ...green().checks[0], state: 'STALE' }] },
  ]) {
    const { pr } = setup(t, { 'github.issues': () => ({ issues: [issue(green(over))] }) })
    const status = await pr({ action: 'status', pr: url })
    assert.doesNotMatch(
      status.summary + (status.data as Row).text,
      /has passed|No failing checks|No checks have reported/,
    )
  }
})

test('an owner test without a running job answers instead of crashing', async (t) => {
  const { pr } = setup(t)
  assert.equal((await pr({ action: 'status', pr: url }, { actor: 'owner', run: null })).outcome, 'ok')
})

test('a commit without any checks says so instead of asking for status again', async (t) => {
  const none = checkEvidence({
    headRefOid: head,
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: null } }] },
  })
  const { pr } = setup(t, { 'github.issues': () => ({ issues: [issue(green({ ...none, threads: 0 }))] }) })
  const status = await pr({ action: 'status', pr: url })
  assert.match(status.summary, /^No checks have reported/)
  assert.doesNotMatch((status.data as Row).text, /Ask for status again/)
  assert.match(
    checkEvidence({ headRefOid: head, commits: { nodes: [{ commit: { oid: head } }] } }).coverage,
    /incomplete/,
  )
})

test('edits for a merge someone else finished do not block the next push', async (t) => {
  const { p, c, pr } = setup(t)
  await pr({ action: 'status', pr: url })
  p.run(
    "insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) select task,'example/demo',?,'feature',?,?,? from segments where id=?",
    url,
    pushed,
    target,
    JSON.stringify([edit('two')]),
    c.run,
  )
  assert.match((await pr({ action: 'push', mergeTarget: true, title: 'Merge' })).summary, /Nothing was pushed/)
  assert.equal((await pr({ action: 'try', mergeTarget: true })).outcome, 'ok')
  assert.equal(p.rows('select 1 from pr_job_drafts').length, 0)
  assert.match((await pr({ action: 'push', mergeTarget: true, title: 'Merge' })).summary, /^Pushed/)
})

test('an interrupted move to a new commit keeps the whole list and only one copy', async (t) => {
  for (const [here, kept] of [
    [1, head],
    [2, 'd'.repeat(40)],
  ] as const) {
    const moved = 'd'.repeat(40)
    const { p, pr, save } = setup(t, { 'github.issues': () => ({ issues: [issue({ head: moved })] }) })
    save([edit('two'), other])
    save([edit('two'), other].slice(0, here), moved)
    await pr({ action: 'status', pr: url })
    await pr({ action: 'push', title: 'Fix' })
    assert.deepEqual(
      p.rows('select revision from pr_job_drafts').map((row) => row.revision),
      [kept],
    )
  }
})

test('a merge is settled in parts: sides and a teammate draft go to try, never straight to push', async (t) => {
  let left: string[] | undefined = ['src/b.ts']
  const { p, c, pr, sent } = setup(t, {
    'github.pr_check': () => ({ checks: [], text: 'left', unresolved: left }),
  })
  await pr({ action: 'status', pr: url })
  const draft = randomUUID()
  const push = await pr({ action: 'push', mergeTarget: true, title: 'Merge', takeTarget: ['src/a.ts'] })
  assert.match(push.summary, /Nothing was pushed. Use try first/)
  assert.match((await pr({ action: 'try', takeTarget: ['src/a.ts'] })).summary, /add mergeTarget=true/)
  assert.equal(sent('github.pr_check').length, 0)
  const part = await pr({ action: 'try', mergeTarget: true, takeTarget: ['src/a.ts'], fromDraft: draft })
  assert.match(part.summary, /^1 conflict left/)
  assert.deepEqual(sent('github.pr_check')[0].takeTarget, ['src/a.ts'])
  assert.equal(sent('github.pr_check')[0].fromDraft, draft)

  // The target moved, so the saved choices are carried to its new commit with the new one.
  p.run(
    "insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) select task,'example/demo',?,'feature',?,?,? from segments where id=?",
    url,
    head,
    'd'.repeat(40),
    JSON.stringify([{ path: 'src/a.ts', take: 'target' }, edit('two')]),
    c.run,
  )
  assert.match((await pr({ action: 'push', mergeTarget: true, title: 'Merge' })).summary, /not been tested here/)
  const moved = await pr({ action: 'try', mergeTarget: true, takePr: ['src/b.ts'] })
  assert.match(moved.summary, /1 conflict left. What you sent with this call was not tried: send it again/)
  const [, again] = sent('github.pr_check')
  assert.deepEqual([again.reuseDraft, again.takePr, again.edits], [true, undefined, undefined])
})

test('an unfinished merge from an earlier job is checked first, and never reaches a push untested', async (t) => {
  let keep = true
  const { p, c, pr, sent } = setup(t, {
    'github.pr_check': () => {
      if (keep)
        p.run(
          "insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) select task,'example/demo',?,'feature',?,?,? from segments where id=?",
          url,
          head,
          target,
          JSON.stringify([{ path: 'src/a.ts', take: 'target' }]),
          run,
        )
      return { checks: ['Carried over, tests not run yet: src/a.ts'], text: 'src/b.ts', unresolved: ['src/b.ts'] }
    },
  })
  const task = p.one('select t.* from tasks t join segments s on s.task=t.id where s.id=?', c.run)
  p.run(
    "insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) values(?,'example/demo',?,'feature',?,?,?)",
    task.id,
    url,
    head,
    'd'.repeat(40),
    JSON.stringify([{ path: 'src/a.ts', take: 'target' }]),
  )
  p.run("update tasks set state='completed' where id=?", task.id)
  const next = randomUUID()
  const run = randomUUID()
  p.run(
    "insert into tasks(id,root,owner,thread,input,state) values(?,?,?,?,'Continue','running')",
    next,
    task.root,
    task.owner,
    task.thread,
  )
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, task.thread, next)
  const text = ((await pr({ action: 'status', pr: url }, { run })).data as Row).text
  assert.match(text, /Your earlier job left an unfinished merge/)
  const push = await pr({ action: 'push', mergeTarget: true, title: 'Merge' }, { run })
  assert.match(push.summary, /1 file taken from one side/)
  assert.equal(sent('github.pr_update').length, 0)
  const tried = await pr({ action: 'try', mergeTarget: true, tests: ['tests/a.test.ts'] }, { run })
  assert.match(tried.summary, /Kept 1 file taken from one side from your earlier merge. 1 conflict left/)
  assert.match(tried.summary, /was not tried/)
  assert.match((tried.data as Row).text, /tests not run yet: src\/a\.ts/)
  keep = false
  // Dropping it keeps the earlier job's copy from coming back.
  await pr({ action: 'try', mergeTarget: true, startOver: true }, { run })
  await pr({ action: 'try', mergeTarget: true, edits: [edit('two')] }, { run })
  assert.deepEqual(
    sent('github.pr_check').map((input) => [!!input.reuseDraft, input.edits?.length ?? 0]),
    [
      [true, 0],
      [false, 1],
    ],
  )
})
