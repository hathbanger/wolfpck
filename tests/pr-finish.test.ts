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
  unreadLanding,
} from '../runtime/apps/pr-finish.ts'
import { finishPublished, finishRequested, sweepOpenPulls } from '../runtime/apps/pr-finish-watch.ts'
import { checkWatchMerge, readMergeEvidence } from '../runtime/apps/watch-merge.ts'
import { packPullRequestWatches, setPullRequestWatchMerge } from '../runtime/github-watches.ts'
import { recordReviewVerdict } from '../runtime/review-verdicts.ts'
import { reportBuildReview } from '../runtime/issue-autonomy.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { setSideSessions, startSide, stopSide } from '../runtime/side-sessions.ts'
import type { Pack } from '../runtime/store.ts'
import { agentPrincipal, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { updateIssue } from '../runtime/toolkit/issue-update.ts'
import { approved, mergeFor, readPlainly, verdict } from './fixtures/owner-reader.ts'
import { tempDir, tempPack } from './fixtures/pack.ts'

const slug = 'org/repo',
  head = 'a'.repeat(40)
const url = (number: number) => 'https://github.com/' + slug + '/pull/' + number
const signal = () => AbortSignal.timeout(5000)

// How real wording is read is measured by scripts/authority-eval. These tests are about what follows from it.
const reading: Parameters<typeof readPlainly>[1] = (said) => {
  let result = verdict('not_asked')
  for (const { text, limitsOnly } of said) {
    if (/#\d/.test(text) && !text.includes('#42')) continue
    if (/do not merge|don't merge|hold|leave it|draft|let me look/i.test(text)) result = verdict('held', text)
    else if (!limitsOnly && !/\?$/.test(text)) result = approved(text)
  }
  return result
}

function fixture(t: TestContext, options: { on?: boolean } = {}) {
  const f = tempPack(t, { agents: ['Bolt', 'Tally'] })
  const readings = readPlainly(f.p, reading)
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
  const hooks: { beforeWrite?: () => void } = {}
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
          hooks.beforeWrite?.()
          assert.match(path, /^pulls\/42\/files\?/)
          return pr.files.map((filename) => ({ filename }))
        }) as never,
      async () => slug,
    )
  }
  const detail = () => p.one('select detail from watch_merge').detail as string
  return Object.assign(hooks, { ...f, readings, p, pr, ask, run, open, poll, merges, detail, lookup, member })
}

test('a pull request for work the owner asked for is watched and merges once its checks pass', async (t) => {
  const f = fixture(t)
  assert.equal((await f.open(f.ask('Please round the avatars in the sidebar.')))?.merging, true)
  assert.equal(f.p.rows('select 1 from watch_care').length, 1, 'a babysitter repairs it meanwhile')
  f.pr.checks = [{ name: 'test', state: 'FAILURE' }]
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /test · failure/)
  f.pr.checks = [{ name: 'test', state: 'SUCCESS' }]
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
  for (const text of ['Round the avatars, but leave it for me to review.', 'How would you round the avatars?']) {
    const f = fixture(t)
    assert.equal((await f.open(f.ask(text)))?.merging, false, text)
    assert.equal(f.p.rows('select 1 from watch_care').length, 1, text)
  }
  const own = fixture(t),
    task = own.ask('Round the avatars.')
  own.p.run("update events set author='system' where task=?", task.id)
  assert.equal((await own.open(task))?.merging, false, 'a task Wolfpack started by itself')
  const composed = fixture(t)
  assert.equal((await composed.open(composed.ask('Round the avatars.', { composed: 'x' })))?.merging, false)
  for (const f of [own, composed]) assert.equal(f.readings.length, 0, 'nothing of the owner’s to read')
  const handed = fixture(t)
  const taken = await handed.open(handed.ask('Take over the avatars.', { ownerHandoff: 'x' }))
  assert.equal(taken?.merging, true, 'a hand-over the owner made')
})

test('a later “hold” stops the merge, from the same chat or by name from another', async (t) => {
  for (const [chat, text, held] of [
    ['Bolt', 'hold it', true],
    ['Bolt', "Don't merge #41", false],
    ['Tally', "Don't merge #42", true],
    ['Tally', "Don't merge #41", false],
  ] as const) {
    const f = fixture(t)
    await f.open(f.ask('Round the avatars.'))
    f.p.event(f.threads[chat], null, 'owner', 'text', { text })
    assert.equal(await f.poll(), !held, text)
    if (held) assert.match(f.detail(), /Merging this is your decision.*hold it or see it first/)
    assert.equal(f.merges.length, held ? 0 : 1)
    assert.equal(f.readings.length, 4, 'two readings when it opened and two for the new message')
  }
})

test('a hold added to any task in the same chat stops it', async (t) => {
  for (const own of [true, false]) {
    const f = fixture(t),
      task = f.ask('Round the avatars.')
    await f.open(task)
    const where = own ? task.id : f.ask('thanks').id
    f.p.event(f.threads.Bolt, where, 'owner', 'text', { text: 'hold that', addedInstruction: true })
    assert.equal(await f.poll(), false)
    assert.deepEqual(f.merges, [])
  }
})

test('no reading, no landing, and it recovers by itself once one works', async (t) => {
  const f = fixture(t)
  await f.open(f.ask('Round the avatars.'))
  f.p.event(f.threads.Bolt, null, 'owner', 'text', { text: 'thanks' })
  readPlainly(f.p, () => {
    throw Error('provider down')
  })
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /can’t check what you asked for right now/)
  assert.deepEqual(f.merges, [])
  readPlainly(f.p, reading)
  assert.equal(await f.poll(), true)
})

test('a message that arrives after the reading and before the write stops it', async (t) => {
  const f = fixture(t)
  await f.open(f.ask('Round the avatars.'))
  f.beforeWrite = () => f.p.event(f.threads.Bolt, null, 'owner', 'text', { text: 'hold it' })
  assert.equal(await f.poll(), false)
  assert.deepEqual(f.merges, [])
  // The very last check needs no model: words nobody has read yet are enough to stop.
  const g = fixture(t)
  await g.open(g.ask('Round the avatars.'))
  const w = g.p.one('select w.*,m.consent from github_watches w join watch_merge m on m.watch=w.id')
  const last = () => unreadLanding(g.p, w, w.consent, JSON.parse(w.snapshot))
  assert.equal(last(), undefined)
  g.p.event(g.threads.Bolt, null, 'owner', 'text', { text: 'thanks' })
  assert.match(last()!, /Reading your newest message/)
})

test('landing by itself waits for what the owner named, and for nothing it cannot check', async (t) => {
  const review = fixture(t)
  readPlainly(review.p, (said) => approved(said[0].text, ['review'], 'after review'))
  await review.open(review.ask('Round the avatars. Land it after review.'))
  assert.equal(await review.poll(), false)
  assert.match(review.detail(), /approval/i)
  const outside = fixture(t)
  readPlainly(outside.p, (said) => approved(said[0].text, ['something_else'], 'after lunch'))
  assert.equal((await outside.open(outside.ask('Round the avatars. After lunch.')))?.merging, false)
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

test('an agent’s “ready” on a posted review is not the review sensitive code waits for', async (t) => {
  const f = fixture(t)
  f.pr.files = ['server/viewer-auth/store.ts']
  await f.open(f.ask('Keep people signed in for longer.'))
  const reviewer = f.p.one('select owner from threads where id=?', f.threads.Tally).owner
  const approvals = () =>
    f.p.rows('select * from saved_merge_approvals').length + f.p.rows('select * from merge_decisions').length
  const before = approvals()
  recordReviewVerdict(f.p, {
    review: 5,
    url: url(42),
    link: url(42) + '#pullrequestreview-5',
    head,
    verdict: 'ready',
    member: reviewer,
  })
  assert.equal(await f.poll(), false)
  assert.match(f.detail(), /Tally is verifying this commit/)
  assert.equal(f.p.one('select verdict from issue_batch_reviews').verdict, null)
  assert.equal(approvals(), before)
  assert.deepEqual(f.merges, [])
})

test('a reviewer’s finding goes back to the agent watching the pull request', async (t) => {
  const f = fixture(t)
  f.pr.files = ['runtime/migrations.ts']
  await f.open(f.ask('Remember the sort order.'))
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
    'runtime/authority/reader.ts',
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
  assert.ok(await mergeFor(f.p, named, url(42), f.lookup as never))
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
  setSideSessions(f.p, true)
  const { side } = startSide(f.p, task as never, { goal: 'Merge it', subject: url(42) })
  await sweep()
  assert.deepEqual(woken(), [], 'a side session has it')
  f.p.tx(() => stopSide(f.p, side, 'Not needed.'))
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
    assert.equal(!!(await finishRequested(f.p, f.run(woken), url(42), signal())), lands, text)
    assert.equal(f.p.rows('select 1 from watch_merge').length, lands ? 1 : 0, text)
    assert.equal(await finishRequested(f.p, f.run(woken), url(43), signal()), undefined)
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

const openPull = (hours = 0) => ({
  number: 42,
  title: 'Round the avatars',
  html_url: url(42),
  draft: false,
  updated_at: new Date(Date.now() - hours * 3600000).toISOString(),
  head: { ref: 'wolfpack/' + 'c'.repeat(20), sha: head, repo: { full_name: slug } },
})

test('the sweep reads nothing while something else is in the way, and an outage is left alone for a while', async (t) => {
  const f = fixture(t)
  await f.open(f.ask('Round the avatars. Leave it for me to review.'))
  const say = (text: string) => f.p.event(f.threads.Bolt, null, 'owner', 'text', { text })
  const sweep = () => sweepOpenPulls(f.p, signal(), async () => async () => [openPull()], f.lookup)
  const set = (change: string) => f.p.run(`update github_watches set snapshot=json_set(snapshot,${change})`)
  const before = f.readings.length
  for (const change of [
    "'$.threads',2",
    "'$.threads',0,'$.mergeable','CONFLICTING'",
    "'$.mergeable','MERGEABLE','$.review','CHANGES_REQUESTED'",
  ]) {
    set(change)
    say('thanks')
    await sweep()
  }
  assert.equal(f.readings.length, before)
  set("'$.review','NONE'")
  await sweep()
  await sweep()
  assert.equal(f.readings.length, before + 2, 'read twice once it is ready, and not again until something changes')

  let asked = 0
  readPlainly(f.p, () => {
    asked++
    throw Error('provider down')
  })
  say('ok')
  for (let i = 0; i < 5; i++) await sweep()
  assert.equal(asked, 2, 'one try, then it waits')
  assert.equal(f.p.rows('select 1 from watch_merge').length, 0)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3 * 60_000 })
  await sweep()
  assert.equal(asked, 4, 'it tries again later')
  t.mock.timers.setTime(Date.now() + 3 * 60_000)
  await sweep()
  assert.equal(asked, 4, 'and waits longer after each failure')
})

test('after the update, a landing the old version approved is read again before it merges', async (t) => {
  for (const [text, reader, merged, why] of [
    ['Round the avatars.', reading, true, undefined],
    ['Round the avatars. Leave it for me to review.', reading, false, /You asked to hold it or see it first/],
    [
      'Round the avatars.',
      () => {
        throw Error('provider down')
      },
      false,
      /can’t check what you asked for right now/,
    ],
  ] as const) {
    const f = fixture(t)
    readPlainly(f.p, () => approved('Round the avatars'))
    await f.open(f.ask(text))
    // The old version left no reading behind, only its own note of what an agent had heard.
    f.p.run('delete from owner_decisions')
    f.p.run("update pr_finish_watches set heard=99,listening=120,listener='gone'")
    readPlainly(f.p, reader as never)
    assert.equal(await f.poll(), merged)
    assert.equal(f.merges.length, merged ? 1 : 0)
    if (why) assert.match(f.detail(), why)
  }
})

test('after the update, a pull request the old version was still asking about is not stranded', async (t) => {
  const shown = (f: ReturnType<typeof fixture>) =>
    packPullRequestWatches(f.p).watches[0].merge as { enabled: boolean; detail?: string }
  for (const lands of [true, false]) {
    const f = fixture(t)
    readPlainly(f.p, () => verdict('unclear'))
    await f.open(f.ask(lands ? 'Round the avatars.' : 'Round the avatars. Leave it for me to review.'))
    f.p.run('delete from owner_decisions')
    f.p.run("update pr_finish_watches set heard=0,listening=120,listener='gone'")
    assert.deepEqual(shown(f), {
      enabled: false,
      detail: 'Wolfpack will check whether you asked for this once it is ready',
    })
    readPlainly(f.p, reading)
    await sweepOpenPulls(f.p, signal(), async () => async () => [openPull()], f.lookup)
    assert.equal(shown(f).enabled, lands)
    if (!lands) assert.match(shown(f).detail!, /Merging this is your decision. You asked to hold it/)
  }
})
