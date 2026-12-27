import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  branchAuthor,
  finishesPull,
  finishPolicy,
  rememberAuthor,
  sensitiveFiles,
  setFinishPolicy,
} from '../runtime/apps/pr-finish.ts'
import { finishPublished, finishRequested, sweepOpenPulls } from '../runtime/apps/pr-finish-watch.ts'
import { checkWatchMerge, readMergeEvidence } from '../runtime/apps/watch-merge.ts'
import { packPullRequestWatches, requestChatWatchMerge, setPullRequestWatchMerge } from '../runtime/github-watches.ts'
import { reportBuildReview } from '../runtime/issue-autonomy.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import type { Pack } from '../runtime/store.ts'
import { agentPrincipal, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { updateIssue } from '../runtime/toolkit/issue-update.ts'
import { ownerWantsLanded } from '../runtime/toolkit/owner-merge.ts'
import { tempDir, tempPack } from './fixtures/pack.ts'

const slug = 'org/repo',
  head = 'a'.repeat(40)
const url = (number: number) => 'https://github.com/' + slug + '/pull/' + number
const signal = () => AbortSignal.timeout(5000)

function fixture(t: TestContext, options: { on?: boolean } = {}) {
  const f = tempPack(t, { agents: ['Bolt', 'Tally'] })
  const { p } = f,
    homebase = join(tempDir(t), 'repo')
  mkdirSync(homebase)
  saveWorkspace(p, 'Test Pack', resolveWorkspace({ homebase }, f.dir).settings)
  if (options.on !== false)
    p.run(
      'insert into pr_finish_policy values(1,?,?,?)',
      randomUUID(),
      slug,
      resolveWorkspace({ homebase }, f.dir).settings.homebase,
    )
  const pr = {
    draft: false,
    files: ['src/colour.ts'],
    state: 'OPEN',
    number: 42,
    checks: [{ name: 'test', state: 'SUCCESS' }],
  }
  const lookup = (async (_p: Pack, _c: unknown, _tool: string, { number }: { number: number }) => ({
    configuredRepository: slug,
    issues: [
      {
        number,
        url: url(number),
        state: pr.state,
        kind: 'pull_request',
        baseBranch: 'main',
        title: 'Round the avatars',
        labels: [],
        tracking: {
          providerId: 'pr' + number,
          repositoryId: 'repo',
          head,
          draft: pr.draft,
          comments: 0,
          reviews: 0,
          linked: [],
          failed: [],
          assignees: [],
        },
      },
    ],
  })) as unknown as NonNullable<Parameters<typeof finishPublished>[6]>
  const ask = (text: string, extra: Record<string, unknown> = {}) => {
    const id = p.message(f.threads.Bolt, text)
    for (const [key, value] of Object.entries(extra))
      p.run("update events set body=json_set(body,'$.'||?,?) where task=? and author='owner'", key, value as string, id)
    p.run("update tasks set state='running' where id=?", id)
    return p.one('select * from tasks where id=?', id)
  }
  const run = (task: Record<string, any>) => {
    const id = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', id, task.thread, task.id, '{}')
    return agentPrincipal(p, task, id)
  }
  const member = p.one('select owner from threads where id=?', f.threads.Bolt).owner as string
  const open = (task: Record<string, any>, number = 42) => {
    p.run(
      'insert into consultation_pr_targets(task,url,head,opened,home_repo) values(?,?,?,1,1)',
      task.id,
      url(number),
      head,
    )
    return finishPublished(p, member, task, url(number), signal(), [], lookup)
  }
  const merges: string[] = []
  const poll = () => {
    const w = p.one('select * from github_watches')
    const evidence = {
      pr: {
        id: 'pr42',
        number: 42,
        state: 'OPEN',
        isDraft: pr.draft,
        headRefOid: head,
        baseRefName: 'main',
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        reviewDecision: null,
      },
      repo: { id: 'repo', nameWithOwner: slug, squashMergeAllowed: true },
      ci: 'SUCCESS',
      contexts: [],
      latestReviews: [],
      reviewThreads: [],
      comments: [],
      requiredChecks: {
        base: 'main',
        head,
        checkedAt: 0,
        complete: true,
        checks: pr.checks,
        workflows: [],
        workflowApprovals: { complete: true, runs: [] },
      },
    } as unknown as Awaited<ReturnType<typeof readMergeEvidence>>
    return checkWatchMerge(
      p,
      ownerPrincipal(p, w.member),
      w,
      JSON.parse(w.snapshot),
      signal(),
      async () => evidence,
      async () =>
        (async (path: string, method?: string) => {
          if (method === 'PUT') {
            merges.push(path)
            return { merged: true, sha: 'b'.repeat(40) }
          }
          if (path === 'pulls/42') return { head: { ref: 'wolfpack/avatars' } }
          assert.match(path, /^pulls\/42\/files\?/)
          return pr.files.map((filename) => ({ filename }))
        }) as never,
      async () => slug,
    )
  }
  // The agent in the owner's chat reads it again and says nothing asked to wait.
  const reread = async () => {
    assert.equal(await poll(), false)
    assert.match(detail(), /Bolt is rereading your chat before it merges/)
    const { listener } = p.one('select listener from pr_finish_watches')
    p.run("update tasks set state='running' where id=?", listener)
    assert.ok(finishRequested(p, run(p.one('select * from tasks where id=?', listener)), url(pr.number)))
    p.run("update tasks set state='completed' where id=?", listener)
  }
  const detail = () => p.one('select detail from watch_merge').detail as string
  return { ...f, reread, p, pr, ask, run, open, poll, merges, detail, lookup, member }
}

test('a pull request for work the owner asked for is watched and merges once its checks pass', async (t) => {
  const f = fixture(t)
  assert.equal((await f.open(f.ask('Please round the avatars in the sidebar.')))?.merging, true)
  assert.equal(f.p.rows('select 1 from watch_care').length, 1, 'a babysitter repairs it meanwhile')
  f.pr.checks = [{ name: 'test', state: 'FAILURE' }]
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /test · failure/)
  f.pr.checks = [{ name: 'test', state: 'SUCCESS' }]
  await f.reread()
  assert.equal(await f.poll(), true)
  assert.deepEqual(f.merges, ['pulls/42/merge'])
})

test('nothing changes until the owner turns it on, and turning it off stops what it started', async (t) => {
  const off = fixture(t, { on: false })
  assert.equal(await off.open(off.ask('Round the avatars.')), undefined)
  assert.equal(off.p.rows('select 1 from github_watches').length, 0)
  const f = fixture(t)
  await f.open(f.ask('Round the avatars.'))
  await setFinishPolicy(f.p, false, signal())
  assert.equal(finishPolicy(f.p), undefined)
  assert.equal(f.p.rows('select 1 from watch_merge').length, 0)
  assert.equal(await f.poll(), false)
  assert.deepEqual(f.merges, [])
})

test('work nobody asked for, and work the owner wants to look at, is watched but not merged', async (t) => {
  for (const text of [
    'Round the avatars, but leave it for me to review.',
    'Round the avatars. Open it as a draft.',
    'Round the avatars. Do not merge it.',
    'Round the avatars and let me look before it goes in.',
    'Round the avatars. Ask me before you merge.',
    'Read-only task. How would you round the avatars?',
  ]) {
    const f = fixture(t)
    assert.equal((await f.open(f.ask(text)))?.merging, false, text)
    assert.equal(f.p.rows('select 1 from watch_care').length, 1, text)
  }
  const f = fixture(t),
    task = f.ask('Round the avatars.')
  f.p.run("update events set author='system' where task=?", task.id)
  assert.equal((await f.open(task))?.merging, false, 'a task Wolfpack started by itself')
  const composed = fixture(t)
  assert.equal(
    ownerWantsLanded(composed.p, composed.ask('Round the avatars.', { composed: 'x' }), { number: 42 }),
    undefined,
  )
  assert.ok(
    ownerWantsLanded(composed.p, composed.ask('Take over the avatars.', { ownerHandoff: 'x' }), { number: 42 }),
    'a hand-over the owner made',
  )
})

test('a later “hold” in the same chat stops the merge', async (t) => {
  const f = fixture(t)
  await f.open(f.ask('Round the avatars.'))
  f.p.event(f.threads.Bolt, null, 'owner', 'text', { text: "Don't merge #41" })
  f.p.event(f.threads.Bolt, null, 'owner', 'text', { text: 'hold #42' })
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /Merging this is your decision/)
  assert.deepEqual(f.merges, [])
})

test('a branch with no required check never merges by itself', async (t) => {
  const f = fixture(t)
  await f.open(f.ask('Round the avatars.'))
  f.pr.checks = []
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /no required check/)
})

test('sensitive code waits for a teammate who did not write it', async (t) => {
  const f = fixture(t)
  f.pr.files = ['src/colour.ts', 'server/viewer-auth/store.ts']
  await f.open(f.ask('Keep people signed in for longer.'))
  await f.reread()
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /Tally is verifying this commit/)
  const review = f.p.one('select r.*,t.input,t.owner from issue_batch_reviews r join tasks t on t.id=r.task')
  assert.notEqual(review.owner, f.member)
  assert.match(review.input, /server\/viewer-auth\/store\.ts/)
  assert.equal(await f.poll(), false, 'still waiting')
  assert.equal(f.p.rows('select 1 from issue_batch_reviews').length, 1, 'one review, not one per poll')
  f.p.run("update tasks set state='running' where id=?", review.task)
  const reviewer = f.run(f.p.one('select * from tasks where id=?', review.task))
  const report = (verdict: string) =>
    reportBuildReview(f.p, reviewer, { target: url(42), head, verdict, detail: 'Checked the session length.' })
  assert.throws(() => report('ready'), /Run a relevant isolated test/)
  f.p.run('update issue_batch_reviews set checked=\'["Passed tests/a.test.ts"]\'')
  report('ready')
  f.p.run("update tasks set state='completed' where id=?", review.task)
  assert.equal(await f.poll(), true)
})

test('a reviewer’s finding goes back to the agent watching the pull request', async (t) => {
  const f = fixture(t)
  f.pr.files = ['runtime/migrations.ts']
  await f.open(f.ask('Remember the sort order.'))
  await f.reread()
  await f.poll()
  const review = f.p.one('select task from issue_batch_reviews')
  f.p.run("update issue_batch_reviews set verdict='changes',detail='Existing rows lose their order.'")
  f.p.run("update tasks set state='completed' where id=?", review.task)
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /Sent Tally’s finding to the agent watching this pull request/)
  const repair = f.p.one('select t.owner,t.input from issue_batch_repairs r join tasks t on t.id=r.task')
  assert.equal(repair.owner, f.member)
  assert.match(repair.input, /Existing rows lose their order/)
  assert.deepEqual(f.merges, [])
})

test('sensitive code is recognised by where it lives, and tests and docs are not', () => {
  const sensitive = [
    'server/viewer-auth/routes.ts',
    'runtime/migrations.ts',
    'runtime/page-access.ts',
    'runtime/toolkit/session-policy.ts',
    '.github/workflows/ci.yml',
    'runtime/toolkit/owner-merge.ts',
    'runtime/apps/pr-finish.ts',
    'db/migrations/0042_add.sql',
    'server/secrets.ts',
    'runtime/toolkit/host.ts',
    'runtime/toolkit/contracts.ts',
    'runtime/toolkit/issue-update.ts',
    'runtime/read-only.ts',
    'runtime/command-surface.ts',
    'package.json',
    'private/fly-ci/run.ts',
    'runtime/apps/required-checks.ts',
    'runtime/toolkit/handlers/github.ts',
    'runtime/commands/pack.ts',
    'scripts/test.mjs',
    'src/permissions/index.ts',
  ]
  assert.deepEqual(sensitiveFiles(sensitive), sensitive)
  assert.deepEqual(
    sensitiveFiles([
      'ui/EditPack.tsx',
      'tests/page-access.test.ts',
      'docs/access.md',
      'src/author.ts',
      'ui/theme.css.ts',
      'src/accessible-name.ts',
    ]),
    [],
  )
})

test('the owner’s own choice about one pull request wins', async (t) => {
  const f = fixture(t),
    task = f.ask('Round the avatars.')
  await f.open(task)
  const w = f.p.one('select * from github_watches')
  const [shown] = packPullRequestWatches(f.p).watches
  assert.equal(setPullRequestWatchMerge(f.p, w.id, shown.mergeRevision!, false), true)
  assert.equal(
    (await finishPublished(f.p, f.member, task, url(42), signal(), [], f.lookup))?.merging,
    false,
    'stays off',
  )
  const named = f.ask('merge ' + url(42))
  f.pr.files = ['server/viewer-auth/store.ts']
  assert.ok(requestChatWatchMerge(f.p, named))
  assert.equal(await f.poll(), true, 'naming it is a direct approval')
})

test('the sweep picks up what was left behind, once, and leaves other people’s work alone', async (t) => {
  const f = fixture(t),
    now = Date.now(),
    task = f.ask('Round the avatars.')
  f.p.run("update tasks set state='completed' where id=?", task.id)
  f.p.run(
    'insert into consultation_pr_targets(task,url,head,opened,home_repo) values(?,?,?,1,1)',
    task.id,
    url(42),
    head,
  )
  const pr = (number: number, ref: string, hours = 0) => ({
    number,
    title: 'Round the avatars',
    html_url: url(number),
    draft: f.pr.draft,
    updated_at: new Date(now - hours * 3600000).toISOString(),
    head: { ref, sha: head, repo: { full_name: slug } },
  })
  let open = [pr(42, 'wolfpack/' + 'c'.repeat(20)), pr(43, 'wolfpack/' + 'd'.repeat(20)), pr(44, 'feat/mine')]
  const sweep = () => sweepOpenPulls(f.p, signal(), async () => async () => open, f.lookup, now)
  await sweep()
  assert.deepEqual(
    f.p.rows('select number from github_watches').map((w) => w.number),
    [42],
  )
  assert.equal(f.p.rows('select 1 from watch_merge').length, 1)
  const woken = () => f.p.rows("select input from tasks where input like 'Finish %'").map((row) => row.input as string)
  await sweep()
  assert.deepEqual(woken(), [], 'recent activity is left alone')
  f.p.run("update tasks set state='completed' where state in ('queued','running')")
  open = [pr(42, 'wolfpack/' + 'c'.repeat(20), 5)]
  await sweep()
  await sweep()
  assert.equal(woken().length, 1, 'one nudge for each commit')
  assert.match(woken()[0], /no activity for 5 hours/)
})

test('a quiet draft can be finished by the agent that was woken for it, within the owner’s request', async (t) => {
  for (const [text, lands] of [
    ['Round the avatars.', true],
    ['Round the avatars. Leave it for me to review.', false],
  ] as const) {
    const f = fixture(t),
      now = Date.now(),
      task = f.ask(text)
    f.pr.draft = true
    assert.equal((await f.open(task))?.merging, false)
    f.p.run("update tasks set state='completed'")
    await sweepOpenPulls(
      f.p,
      signal(),
      async () => async () => [
        {
          number: 42,
          title: 'Round the avatars',
          html_url: url(42),
          draft: true,
          updated_at: new Date(now - 6 * 3600000).toISOString(),
          head: { ref: 'wolfpack/' + 'c'.repeat(20), sha: head, repo: { full_name: slug } },
        },
      ],
      f.lookup,
      now,
    )
    const woken = f.p.one("select * from tasks where input like 'Finish %'")
    f.p.run("update tasks set state='running' where id=?", woken.id)
    assert.equal(!!finishRequested(f.p, f.run(woken), url(42)), lands, text)
    assert.equal(f.p.rows('select 1 from watch_merge').length, lands ? 1 : 0, text)
    assert.equal(finishRequested(f.p, f.run(woken), url(43)), undefined)
  }
})

const holding = [
  'Leave it for me to review',
  'Ask me before you merge',
  'Let me look at it first',
  'I want to review #42 first',
  'Wait for my ok before merging',
  'Not yet',
  'Open it as a draft',
  'hold that PR',
  'hold the avatar PR',
  'Leave the PR open',
  'Keep it unmerged',
  'Hold it until I have seen it',
  "I'll take it from the PR",
  'hold off',
  'wait',
  "I'd like to check it before it goes in",
  'Show me first',
  'leave #42 open please',
  "don't merge it",
  'Keep it as a draft for now',
  'I need to test this myself',
  'needs my review',
  'pause #42',
  "that's my call",
  'Only once I approve',
  'Let me look at the invite email first',
  'Leave the merge to me',
  "don't let it go live yet",
  'then wait for me',
  'Wait for #41 before merging',
  "Don't merge until #41 is in",
  '#42 can wait',
  '#42 is not ready',
  '#42 stays open',
  "Fix #12, but don't merge it",
  'leave the merging to me',
  'PR 42 needs to wait',
]

test('any later word that keeps the last step with the owner stops the merge', async (t) => {
  for (const text of holding) {
    const f = fixture(t),
      task = f.ask('Round the avatars.')
    f.p.event(f.threads.Bolt, null, 'owner', 'text', { text })
    assert.equal(ownerWantsLanded(f.p, task, { number: 42 }), undefined, text)
  }
})

test('a short cautious reply holds the work under way, whatever words it uses', async (t) => {
  for (const text of [
    'hang on',
    'not so fast',
    'sit on it',
    'not ready',
    "let's hold",
    'send it to me first',
    'stop the avatar work',
    'cancel the avatar work',
    'park the avatar work',
    'Stop, #41 broke main',
    'whoa, easy',
    'hmm no',
    'undo that',
    'later please',
  ]) {
    const f = fixture(t),
      task = f.ask('Round the avatars.')
    f.p.event(f.threads.Bolt, null, 'owner', 'text', { text })
    assert.equal(ownerWantsLanded(f.p, task, { number: 42 }), undefined, text)
  }
})

test('from another chat, a hold counts when it names the pull request in any form', async (t) => {
  for (const [text, held] of [
    ['#42 - do not merge', true],
    ['#42 should not merge yet', true],
    ["don't merge PR 42", true],
    ["don't merge pull request 42", true],
    ['#42 can wait', true],
    ['I have concerns about #42', true],
    ['PR 42 is wrong', true],
    ['#42 needs work', true],
    ["how's #42 going?", false],
    ['is #42 merged yet?', false],
    ['Let me see ' + url(42) + ' first', true],
    ['hold #41', false],
    ['hang on', false],
    ['Leave PR 420 open', false],
    ['Wait 42 seconds first', false],
  ] as const) {
    const f = fixture(t),
      task = f.ask('Round the avatars.')
    f.p.event(f.threads.Tally, null, 'owner', 'text', { text })
    assert.equal(ownerWantsLanded(f.p, task, { repo: slug, number: 42 }) === undefined, held, text)
  }
})

test('the same words in the request itself never start a merge', async (t) => {
  for (const text of [...holding, 'Just open a PR', 'Only put up a pull request', 'Make a quick prototype']) {
    const f = fixture(t)
    assert.equal(ownerWantsLanded(f.p, f.ask('Round the avatars. ' + text + '.'), { number: 42 }), undefined, text)
  }
})

test('a question is not a request to land the change an agent made while answering it', async (t) => {
  for (const text of [
    'Why are the avatars square?',
    'What would it take to round the avatars?',
    'Look into the square avatars',
    'Can you check why the avatars changed?',
    'Should we round the avatars?',
    'Is the sidebar update live?',
    'How do we fix this?',
    'Explain the change to the avatars.',
    'I wonder if we should add dark mode',
    'Draft a plan to add dark mode',
    "Don't change anything, just tell me how to round them",
    'Write a proposal for dark mode',
  ]) {
    const f = fixture(t)
    assert.equal(ownerWantsLanded(f.p, f.ask(text), { number: 42 }), undefined, text)
  }
})

test('ordinary requests for a change still land', async (t) => {
  for (const text of [
    'Round the avatars',
    'yo can you fix the avatars',
    'Can we make it not as big and red?',
    'lets do it!',
    'yes please',
    'please do so',
    'Check why the avatars are square, then fix it',
    'I want to see the avatars in the sidebar',
    'help me fix this slack capability',
    'can we please have the avatars on the left',
    'We need to add a dark mode',
    'Fix the avatars and open a PR',
    'Fix it and let me know when it is live',
    'Why are these square? Round them.',
    'Fix the avatars. Ask me before you send the email.',
    'Round the avatars and merge it once CI is green',
    'Fix #12 and merge #42',
    "Round the avatars. Don't merge #41.",
  ]) {
    const f = fixture(t)
    assert.ok(ownerWantsLanded(f.p, f.ask(text), { number: 42 }), text)
  }
})

test('later messages about other work leave this one alone, and naming it counts from any chat', async (t) => {
  const f = fixture(t),
    task = f.ask('Round the avatars.')
  f.p.run(
    'insert into consultation_pr_targets(task,url,head,opened,home_repo) values(?,?,?,1,1)',
    task.id,
    url(42),
    head,
  )
  const wanted = () => !!ownerWantsLanded(f.p, task, { repo: slug, number: 42 })
  f.p.event(f.threads.Bolt, null, 'owner', 'text', { text: 'Leave #41 open. Ask me before you send the newsletter.' })
  const other = f.ask('Darken the header. Open it as a draft.')
  assert.equal(wanted(), false, 'no pull request yet, so this could be about either')
  f.p.run(
    'insert into consultation_pr_targets(task,url,head,opened,home_repo) values(?,?,?,1,1)',
    other.id,
    url(50),
    head,
  )
  assert.equal(wanted(), true)
  assert.ok(
    ownerWantsLanded(f.p, task, { repo: slug, number: 42 })!.unclear > 0,
    'the agent in the chat reads it first',
  )
  f.p.event(f.threads.Tally, null, 'owner', 'text', { text: "Don't merge it" })
  assert.equal(wanted(), true, 'another chat has to name it')
  f.p.event(f.threads.Tally, null, 'owner', 'text', { text: 'Let me look at #420 first' })
  assert.equal(wanted(), true)
  f.p.event(f.threads.Tally, null, 'owner', 'text', { text: "Don't merge #42" })
  assert.equal(wanted(), false)
})

test('merge turned off for one pull request stays off when the Pack setting is turned off and on', async (t) => {
  const f = fixture(t),
    task = f.ask('Round the avatars.')
  await f.open(task)
  const w = f.p.one('select * from github_watches')
  const [shown] = packPullRequestWatches(f.p).watches
  setPullRequestWatchMerge(f.p, w.id, shown.mergeRevision!, false)
  const { homebase } = finishPolicy(f.p)!
  await setFinishPolicy(f.p, false, signal())
  f.p.run('insert into pr_finish_policy values(1,?,?,?)', randomUUID(), slug, homebase)
  assert.equal((await finishPublished(f.p, f.member, task, url(42), signal(), [], f.lookup))?.merging, false)
  assert.equal(f.p.rows('select 1 from watch_merge').length, 0)
})

test('nobody who pushed to a pull request reviews it, whichever tool they pushed with', async (t) => {
  for (const pushed of [url(42), branchAuthor(slug, 'wolfpack/avatars')]) {
    const f = fixture(t)
    f.pr.files = ['package.json']
    await f.open(f.ask('Update the icons package.'))
    rememberAuthor(f.p, pushed, f.p.one('select owner from threads where id=?', f.threads.Tally).owner)
    f.p.run(
      "insert into kit_denials(member,resource) select id,'github.issues' from agents where name not in ('Bolt','Tally')",
    )
    await f.reread()
    assert.equal(await f.poll(), false)
    assert.match(f.detail(), /Needs a teammate who can review package\.json/)
    assert.equal(f.p.rows('select 1 from issue_batch_reviews').length, 0)
  }
})

test('only the task woken for a pull request may close it, and never one the owner wants to see', async (t) => {
  for (const [text, allowed] of [
    ['Round the avatars.', true],
    ['Round the avatars. Leave it for me to review.', false],
    ['Why are the avatars square?', false],
  ] as const) {
    const f = fixture(t),
      now = Date.now()
    await f.open(f.ask(text))
    f.p.run("update tasks set state='completed'")
    await sweepOpenPulls(
      f.p,
      signal(),
      async () => async () => [
        {
          number: 42,
          title: 'Round the avatars',
          html_url: url(42),
          draft: false,
          updated_at: new Date(now - 6 * 3600000).toISOString(),
          head: { ref: 'wolfpack/' + 'c'.repeat(20), sha: head, repo: { full_name: slug } },
        },
      ],
      f.lookup,
      now,
    )
    const woken = f.p.one("select * from tasks where input like 'Finish %'")
    assert.equal(/Leave it open/.test(woken.input), !allowed, text)
    f.p.run("update tasks set state='running' where id=?", woken.id)
    const c = f.run(woken)
    assert.equal(finishesPull(f.p, c.run, c.member, url(42)), allowed, text)
    assert.equal(finishesPull(f.p, c.run, c.member, url(43)), false)
    const other = f.ask('Darken the header.')
    assert.equal(finishesPull(f.p, f.run(other).run, c.member, url(42)), false)
  }
})

test('a replaced pull request closes only when the merged one covers every file it changes', async (t) => {
  const f = fixture(t),
    now = Date.now(),
    updated = new Date(now - 6 * 3600000).toISOString()
  const { homebase } = finishPolicy(f.p)!
  execFileSync('/usr/bin/git', ['init', '-q', homebase])
  execFileSync('/usr/bin/git', ['-C', homebase, 'remote', 'add', 'origin', 'https://github.com/' + slug + '.git'])
  await f.open(f.ask('Round the avatars.'))
  f.p.run("update tasks set state='completed'")
  await sweepOpenPulls(
    f.p,
    signal(),
    async () => async () => [
      {
        number: 42,
        title: 'Round the avatars',
        html_url: url(42),
        draft: false,
        updated_at: updated,
        head: { ref: 'wolfpack/' + 'c'.repeat(20), sha: head, repo: { full_name: slug } },
      },
    ],
    f.lookup,
    now,
  )
  const woken = f.p.one("select * from tasks where input like 'Finish %'")
  f.p.run("update tasks set state='running' where id=?", woken.id)
  const c = f.run(woken),
    none = { totalCount: 0, nodes: [] }
  let theirs = ['src/other.ts'],
    mergedAt = new Date(now).toISOString(),
    state = 'open',
    linked: unknown = none
  const connect =
    async () =>
    async (route: string, method = 'GET') => {
      if (route.startsWith('pulls/42/files'))
        return ['src/avatar.ts', '.changeset/a.md'].map((filename) => ({ filename }))
      if (route.startsWith('pulls/43/files')) return theirs.map((filename) => ({ filename }))
      if (route === 'pulls/43') return { merged_at: mergedAt }
      if (method === 'PATCH') state = 'closed'
      return {
        html_url: url(42),
        head: { sha: head },
        updated_at: updated,
        created_at: updated,
        state,
        merged: false,
        draft: false,
        base: { ref: 'main', repo: { full_name: slug } },
      }
    }
  const evidence = async () => ({
    nameWithOwner: slug,
    defaultBranchRef: { name: 'main' },
    draft: {
      url: url(42),
      baseRefName: 'main',
      state: 'OPEN',
      isDraft: false,
      updatedAt: updated,
      headRefOid: head,
      closingIssuesReferences: linked,
    },
    replacement: { url: url(43), baseRefName: 'main', state: 'MERGED', closingIssuesReferences: none },
  })
  const close = () =>
    updateIssue(
      f.p,
      c,
      { action: 'retire_draft', target: url(42), replacement: url(43), updated, revision: head },
      signal(),
      new Set(),
      () => {},
      connect as never,
      evidence as never,
    )
  await assert.rejects(close(), /does not cover every file/)
  theirs = ['src/avatar.ts', 'src/other.ts']
  mergedAt = new Date(now - 9 * 3600000).toISOString()
  await assert.rejects(close(), /does not cover every file/, 'merged before this one was opened')
  mergedAt = new Date(now).toISOString()
  linked = { totalCount: 1, nodes: [{ url: 'https://github.com/' + slug + '/issues/7', state: 'CLOSED' }] }
  await assert.rejects(close(), /cover every linked issue|confirm all linked issues/)
  linked = none
  assert.equal(state, 'open')
  assert.equal((await close()).status, 'superseded draft closed')
  assert.equal(state, 'closed')
})

test('anything the rules don’t plainly understand is read by the agent in that chat before it lands', async (t) => {
  const unclear = [
    'gimme a sec',
    'I have concerns',
    'needs more work',
    'this looks wrong',
    'I hate it',
    'let me think',
    'gonna look tonight',
    'can I see it?',
    'is it safe to merge?',
    '👎',
    '❌',
    'table this',
    'on second thought keep them square',
    'remove the shadow',
    'write tests',
    'swap the colors',
    'Are you sure this should go live?',
    'Is this safe to have live?',
    'Is it a good idea to have this merged?',
    "What's the rollback plan if this goes live and breaks?",
    'Hold #41 and the avatar change',
    "Don't merge #41 and the avatar one",
    'Skip #41 along with mine',
    'Hold #41 and ours',
    'Also remove the avatar rounding',
    'Now make the avatars square',
    'Next, delete the avatar change',
    'fix the login page too',
    '??',
    'cool it',
    '> wait',
    '“not yet”',
    '"not yet"',
    "'not yet'",
    'Andrew will merge',
    'have Tally look',
    'use squircles',
    'close the PR',
    'merge after lunch',
    'I will tell you when to merge',
    'land it monday',
    'what is this even for',
  ]
  for (const text of unclear) {
    const f = fixture(t),
      task = f.ask('Round the avatars.')
    f.p.event(f.threads.Bolt, null, 'owner', 'text', { text })
    const wants = ownerWantsLanded(f.p, task, { number: 42 })
    assert.ok(!wants || wants.unclear > wants.asked, text)
  }
  for (const text of [
    'But I want to eyeball it',
    'I want to take a peek',
    'Just show me a screenshot',
    '🛑',
    'Hold your horses',
    'PR only',
    'then hand it to me',
    'stage it for me',
    'but not on main yet',
    'I am the only one who merges',
    'open a PR for review',
    'merging is mine',
  ]) {
    const f = fixture(t),
      wants = ownerWantsLanded(f.p, f.ask('Round the avatars. ' + text + '.'), { number: 42 })
    assert.ok(!wants || wants.unclear > 0, text)
  }
  for (const text of [
    'Thanks!',
    'love it',
    'looks great 🎉',
    'whats the status?',
    'is it live yet?',
    'is it merged yet?',
    'yes please',
    "how's #42 going?",
    'merge #42',
    'merge it',
    'no worries',
    'yes',
  ]) {
    const f = fixture(t),
      task = f.ask('Round the avatars and open a PR.')
    f.p.event(f.threads.Bolt, null, 'owner', 'text', { text })
    const wants = ownerWantsLanded(f.p, task, { number: 42 })!
    assert.equal(wants.unclear, wants.asked, text)
  }
})

test('the agent in the chat can clear unclear words once, and a newer message asks again', async (t) => {
  const f = fixture(t)
  await f.open(f.ask('Round the avatars.'))
  const say = (text: string) => f.p.event(f.threads.Bolt, null, 'owner', 'text', { text })
  const listener = () => f.p.one('select t.* from pr_finish_watches x join tasks t on t.id=x.listener')
  const start = (id: string) => {
    f.p.run("update tasks set state='running' where id=?", id)
    return f.run(f.p.one('select * from tasks where id=?', id))
  }
  say('I have concerns')
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /Bolt is rereading your chat before it merges/)
  const first = listener()
  assert.equal(first.thread, f.threads.Bolt, 'asked in the same chat')
  assert.doesNotMatch(first.input, /concerns/)
  f.p.run("update tasks set state='completed' where id=?", first.id)
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /Merging this is your decision/)
  assert.equal(listener().id, first.id, 'asked once')
  assert.equal(finishRequested(f.p, f.run(f.ask('Darken the header.')), url(43)), undefined)
  say('what is this even for')
  assert.equal(await f.poll(), false)
  const second = listener()
  assert.notEqual(second.id, first.id)
  assert.ok(finishRequested(f.p, start(second.id), url(42)))
  assert.equal(await f.poll(), true)
})

test('a clear hold sent while the agent is reading wins over its answer', async (t) => {
  const f = fixture(t)
  await f.open(f.ask('Round the avatars.'))
  f.p.event(f.threads.Bolt, null, 'owner', 'text', { text: 'this looks wrong' })
  await f.poll()
  const listener = f.p.one('select t.* from pr_finish_watches x join tasks t on t.id=x.listener')
  f.p.run("update tasks set state='running' where id=?", listener.id)
  const c = f.run(listener)
  f.p.event(f.threads.Bolt, null, 'owner', 'text', { text: "don't merge it" })
  assert.equal(finishRequested(f.p, c, url(42)), undefined)
  assert.equal(await f.poll(), false)
  assert.deepEqual(f.merges, [])
})

test('doubts beside a new request still reach the agent in the chat', async (t) => {
  const f = fixture(t),
    task = f.ask('Round the avatars.')
  const next = f.ask('The avatars look broken. Darken the header.')
  f.p.run(
    'insert into consultation_pr_targets(task,url,head,opened,home_repo) values(?,?,?,1,1)',
    next.id,
    url(43),
    head,
  )
  const wants = ownerWantsLanded(f.p, task, { repo: slug, number: 42 })!
  assert.ok(wants.unclear > wants.asked)
})

test('an instruction added to any task in the same chat is read', async (t) => {
  for (const [text, held] of [
    ['do not merge #42', true],
    ['hold that PR', true],
    ['wait, do not merge the avatar one', true],
    ['stop', true],
    ['this looks wrong', false],
    ['> wait', false],
    ['"not yet"', false],
  ] as const) {
    const f = fixture(t),
      task = f.ask('Round the avatars.'),
      other = f.ask('thanks')
    const instruct = (id: string) => {
      f.p.event(f.threads.Bolt, id, 'owner', 'text', { text, addedInstruction: true })
    }
    instruct(other.id)
    const wants = ownerWantsLanded(f.p, task, { repo: slug, number: 42 })
    assert.equal(!wants, held, text)
    assert.ok(!wants || wants.unclear > wants.asked, text)
    const own = fixture(t),
      mine = own.ask('Round the avatars.')
    const event = own.p.event(own.threads.Bolt, mine.id, 'owner', 'text', { text, addedInstruction: true })
    own.p.run(
      `insert into conversation_work(task,thread,origin,title,request,binding,created)
        select t.id,t.thread,e.id,'Avatars',t.input,'{}',0 from tasks t join events e on e.task=t.id and e.author='owner' where t.id=? order by e.rowid limit 1`,
      mine.id,
    )
    own.p.run('insert into conversation_instructions(task,event,text,revision) values(?,?,?,1)', mine.id, event, text)
    const heard = ownerWantsLanded(own.p, mine, { repo: slug, number: 42 })
    assert.ok(!heard || heard.unclear > heard.asked, 'own task: ' + text)
  }
})

test('no wording of the request lands a pull request without the second reading', async (t) => {
  for (const text of [
    'Round the avatars',
    'Round the avatars and merge it once CI is green',
    'Fix #42 and merge it. Not until Monday.',
    'Fix #42 and merge it. Draft only.',
    'Fix #42 and merge it. Check with Sam.',
    'Fix #42 and merge it. 🛑',
    'Round the avatars and ship it to the beta branch',
  ]) {
    const f = fixture(t)
    await f.open(f.ask(text))
    assert.equal(await f.poll(), false, text)
    assert.deepEqual(f.merges, [], text)
    const wants = ownerWantsLanded(f.p, f.p.one('select t.* from pr_finish_watches x join tasks t on t.id=x.task'), {
      repo: slug,
      number: 42,
    })
    assert.ok(!wants || wants.unclear >= wants.asked, text)
  }
})

test('a pull request for another branch than the owner named is held', async (t) => {
  for (const [branch, lands] of [
    ['staging', false],
    ['main', true],
  ] as const) {
    const f = fixture(t)
    assert.equal((await f.open(f.ask('Round the avatars and merge it into ' + branch)))?.merging, lands, branch)
  }
})

test('a reading cut short by a restart starts again, and one that ends without an answer does not', async (t) => {
  const f = fixture(t)
  await f.open(f.ask('Round the avatars.'))
  await f.poll()
  const { listener } = f.p.one('select listener from pr_finish_watches')
  const state = () => f.p.one('select state from tasks where id=?', listener).state
  f.p.run("update tasks set state='interrupted' where id=?", listener)
  await f.poll()
  assert.equal(state(), 'queued')
  f.p.run("update tasks set state='completed' where id=?", listener)
  await f.poll()
  assert.equal(state(), 'completed')
  assert.match(f.detail(), /Merging this is your decision/)
  assert.deepEqual(f.merges, [])
})

test('words that only hint at a fix are left to the agent in the chat, and questions never count', async (t) => {
  for (const text of [
    'Thiiid button',
    'Dude I click this and it brings me here',
    'the avatars look broken',
    'The avatars look odd.',
    'UGH the third one',
  ]) {
    const f = fixture(t)
    assert.equal((await f.open(f.ask(text)))?.merging, true, text)
    await f.reread()
    assert.deepEqual(f.merges, [], text)
    const wants = ownerWantsLanded(f.p, f.p.one('select t.* from pr_finish_watches x join tasks t on t.id=x.task'), {
      repo: slug,
      number: 42,
    })
    assert.equal(wants?.plain, false, text)
  }
  for (const text of [
    'How do the avatars work?',
    'why are the avatars square',
    'Thanks!',
    'nice',
    'is it live yet?',
    "Third button. Don't change anything.",
    'Just look at the third button',
    'I wonder if the avatars should be round',
  ]) {
    const f = fixture(t)
    assert.ok(!ownerWantsLanded(f.p, f.ask(text), { repo: slug, number: 42 }), text)
  }
})

test('“ship it to production” is not a branch, and a named branch still is', async (t) => {
  for (const [words, lands] of [
    ['ship it to production', true],
    ['merge it to prod', true],
    ['merge it into the release branch', false],
    ['merge it into the production branch', false],
    ['merge it into the live branch', false],
    ['merge it to the production branch', false],
    ['merge it into `production`', false],
  ] as const) {
    const f = fixture(t)
    assert.equal((await f.open(f.ask('Round the avatars and ' + words)))?.merging, lands, words)
  }
})
