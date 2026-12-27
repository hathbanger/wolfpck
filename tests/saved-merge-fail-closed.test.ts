import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkWatchMerge } from '../runtime/apps/watch-merge.ts'
import {
  manageWatches,
  packPullRequestWatches,
  requestChatWatchMerge,
  requestDelegatedMerge,
  setPullRequestWatchMerge,
} from '../runtime/github-watches.ts'
import { savedMergeApprovalHold } from '../runtime/apps/saved-merge-approval.ts'
import { agentPrincipal, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { tempPack } from './fixtures/pack.ts'
import {
  mergeApprovalQuestion,
  mergeTarget,
  ownerMerge,
  ownerMergeClarification,
} from '../runtime/toolkit/owner-merge.ts'

const repo = 'acme/wolfpack'
const url = `https://github.com/${repo}/pull/351`
const head = 'a'.repeat(40)
const lookup = async () => ({
  configuredRepository: repo,
  issues: [
    {
      number: 351,
      url,
      state: 'OPEN',
      kind: 'pull_request',
      baseBranch: 'main',
      title: 'Change',
      labels: [],
      tracking: {
        providerId: 'pr351',
        repositoryId: 'repo',
        head,
        draft: false,
        comments: 0,
        reviews: 0,
        linked: [],
        failed: [],
        assignees: [],
      },
    },
  ],
})

const cases = [
  ['please fix and merge 41', [41]],
  ['fix #41 and merge it', [41]],
  ['review and merge #41', [41]],
  ['go ahead and merge #41', [41]],
  ['Yes, merge PR #41 into main and turn on automatic deploys', [41], 'main'],
  ['Yes, merge PR #41 into main. No deploy.', [41], 'main'],
  ['Yes: fix the conflict on #41 and merge it, and merge #42, both into staging', [41, 42], 'staging'],
  ['please resolve convos on 41 and then merge it to staging.', [41], 'staging'],
  [
    'Merge release PR #41 (v0.4.0) once its checks pass, then verify the published download',
    [41],
    undefined,
    'checks-pass',
  ],
  ['Merge PR #41 now. Proof: review PR #42.', [41]],
  ['Yes, merge PRs #41, #42 and #43 into main once green.', [41, 42, 43], 'main', 'checks-pass'],
  ['merge it all!', [41, 42, 43]],
  ['Please merge everything ya got.', [41, 42, 43]],
  ['Merge #41 into main once the checks pass. Sam must sign off first.', 'ask'],
  ['Sam still needs to look at this. Merge #41.', 'ask'],
  ['Merge #41 once the checks pass, and Sam signs off.', 'ask'],
  ['Merge #41 tomorrow morning.', 'ask'],
  ['Merge #41 after #42.', 'ask'],
  ['Merge #41 into main once its checks pass. Legal clearance is required.', 'ask'],
  ['Merge #41 into main, but only with written permission from Legal.', 'ask'],
  ['Merge all of the PRs after Sam signs off.', 'ask all'],
  ['Will you give me a page on 10 PRs we should merge asap', 'no order'],
  ['Merge #41 once it is approved on GitHub.', [41], undefined, 'reviewed'],
  ['Merge #41 once checks pass and it is approved on GitHub.', [41], undefined, 'checks-pass-and-reviewed'],
] as const

// A Pack that works from a local folder has no saved repository.
for (const [message, wanted, base, gate, repository] of cases.flatMap(([a, b, c, d]) =>
  [repo, ''].map((saved) => [a, b, c, d, saved] as const),
)) {
  test(`saved owner merge approval${repository ? '' : ' in a local folder'}: ${message}`, (t) => {
    const { p } = tempPack(t)
    p.run('update pack_workspace set repository=? where id=1', repository)
    const thread = p.agent('Tally', 'Watches pull requests', 'T', { provider: 'ollama', model: 'fixture' })
    p.message(thread, message)
    const task = p.claim()!
    const approval = ownerMerge(p, task)
    assert.equal(
      ownerMergeClarification(p, task, mergeApprovalQuestion),
      {
        ask: 'What must happen before I merge #41?',
        'ask all': 'What must happen before I merge those pull requests?',
      }[String(wanted)],
    )
    if (typeof wanted === 'string') return assert.equal(approval, undefined)
    assert.ok(approval?.saved)
    assert.equal(approval.scope.base, base)
    assert.equal(approval.saved.gate, gate ?? 'required-checks-and-reviews')
    assert.deepEqual(
      [41, 42, 43].filter((number) => mergeTarget(approval.scope, { repo, number })),
      wanted,
    )
    if (repository) assert.equal(mergeTarget(approval.scope, { repo: 'other/repo', number: 41 }), undefined)
  })
}

for (const suffix of [
  '. Sam must sign off first.',
  ', and Sam signs off.',
  '. Only after Sam signs off.',
  '.\nOnly after Sam signs off.',
  ', and the release window is clear.',
]) {
  test(`ambiguous named approval writes no merge: ${JSON.stringify(suffix)}`, async (t) => {
    const { p } = tempPack(t)
    p.run('update pack_workspace set repository=? where id=1', repo)
    const thread = p.agent('Tally', 'Watches pull requests', 'T', { provider: 'ollama', model: 'fixture' })
    const two = suffix.includes('Only after Sam')
    const targets = two ? '#351 and #352' : '#351'
    p.message(thread, `Merge ${targets} into main once the checks pass` + suffix)
    const task = p.claim()!
    assert.equal(ownerMergeClarification(p, task, mergeApprovalQuestion), `What must happen before I merge ${targets}?`)
    const run = crypto.randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
    const c = agentPrincipal(p, task, run)
    const signal = AbortSignal.timeout(5000)
    await manageWatches(p, c, { action: 'start', target: url }, lookup as any, () => {})
    assert.equal(requestChatWatchMerge(p, task), undefined)
    assert.equal(await requestDelegatedMerge(p, c, url, signal), undefined)
    assert.equal(p.one('select count(*) n from saved_merge_approvals').n, 0)
    assert.equal(p.one('select count(*) n from watch_merge').n, 0)

    const watch = p.one('select * from github_watches')
    p.run(
      'insert into watch_merge(watch,consent,base,detail,needs_saved_approval) values(?,?,?,?,1)',
      watch.id,
      crypto.randomUUID(),
      'main',
      'Queued before upgrade',
    )
    let writes = 0
    const state = JSON.parse(watch.snapshot)
    const merged = await checkWatchMerge(
      p,
      ownerPrincipal(p, watch.member),
      watch,
      state,
      signal,
      async () => assert.fail('legacy consent must not reach GitHub'),
      async () =>
        (async () => {
          writes++
          return { merged: true, sha: head }
        }) as any,
      async () => repo,
    )
    assert.equal(merged, false)
    assert.equal(writes, 0)
    assert.match(p.one('select detail from watch_merge').detail, /approval is missing/)
  })
}

test('a Pack without a saved repository honours a withdrawal and lets the newest order replace an older one', async (t) => {
  const { p } = tempPack(t)
  const thread = p.agent('Tally', 'Watches pull requests', 'T', { provider: 'ollama', model: 'fixture' })
  const start = (text: string) => {
    const id = p.message(thread, text)
    const run = crypto.randomUUID()
    p.run("update tasks set state='running' where id=?", id)
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
    return { task: p.one('select * from tasks where id=?', id), run }
  }
  const first = start('Merge #351 into main once its checks pass.')
  const c = agentPrincipal(p, first.task, first.run)
  await manageWatches(p, c, { action: 'start', target: url }, lookup as any, () => {})
  assert.ok(requestChatWatchMerge(p, first.task))
  const saved = () => p.rows('select task,gate from saved_merge_approvals').map((row) => ({ ...row }))
  assert.deepEqual(saved(), [{ task: first.task.id, gate: 'checks-pass' }])
  const second = start('Merge #351 into main.')
  assert.ok(requestChatWatchMerge(p, second.task))
  assert.deepEqual(saved(), [{ task: second.task.id, gate: 'required-checks-and-reviews' }])
  requestChatWatchMerge(p, first.task)
  assert.deepEqual(saved(), [{ task: second.task.id, gate: 'required-checks-and-reviews' }])
  p.run('delete from saved_merge_approvals')
  p.run('update watch_merge set needs_saved_approval=0')
  const third = start('Merge #351 into main once its checks pass.')
  assert.ok(requestChatWatchMerge(p, third.task))
  // A new order applies its condition to a merge that was already on.
  assert.deepEqual(saved(), [{ task: third.task.id, gate: 'checks-pass' }])
  p.message(thread, 'I withdraw my approval for the budget.')
  assert.ok(mergeTarget(ownerMerge(p, second.task)!.scope, { repo, number: 351 }))
  p.message(thread, 'I withdraw my approval for #351.')
  for (const { task } of [second, third]) {
    const scope = ownerMerge(p, task)?.scope
    assert.equal(scope && mergeTarget(scope, { repo, number: 351 }), undefined)
  }
})

test('an older order that arrives late does not revive a merge the owner has since cancelled', async (t) => {
  const { p } = tempPack(t)
  const thread = p.agent('Tally', 'Watches pull requests', 'T', { provider: 'ollama', model: 'fixture' })
  const start = (text: string) => {
    const id = p.message(thread, text)
    const run = crypto.randomUUID()
    p.run("update tasks set state='running' where id=?", id)
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
    return { task: p.one('select * from tasks where id=?', id), run }
  }
  const older = start('Merge #351 into main.')
  const c = agentPrincipal(p, older.task, older.run)
  await manageWatches(p, c, { action: 'start', target: url }, lookup as any, () => {})
  const newer = start('Merge #351 into main once its checks pass.')
  assert.ok(requestChatWatchMerge(p, newer.task))
  p.run("update tasks set state='cancelled' where id=?", newer.task.id)
  assert.throws(() => requestChatWatchMerge(p, older.task), /newer decision/)
  assert.deepEqual(
    p.rows('select task from saved_merge_approvals').map((row) => row.task),
    [newer.task.id],
  )
})

for (const way of ['turned off', 'given a condition nobody can check'] as const) {
  test(`an armed merge that is later ${way} stays off`, async (t) => {
    const { p } = tempPack(t)
    const thread = p.agent('Tally', 'Watches pull requests', 'T', { provider: 'ollama', model: 'fixture' })
    const start = (text: string) => {
      const id = p.message(thread, text)
      const run = crypto.randomUUID()
      p.run("update tasks set state='running' where id=?", id)
      p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
      return { task: p.one('select * from tasks where id=?', id), run }
    }
    const older = start('Merge #351 into main.')
    const c = agentPrincipal(p, older.task, older.run)
    await manageWatches(p, c, { action: 'start', target: url }, lookup as any, () => {})
    const newer = start('Merge #351 into main once its checks pass.')
    assert.ok(requestChatWatchMerge(p, newer.task))
    const watch = p.one('select * from github_watches')
    const approval = p.one('select * from saved_merge_approvals')
    assert.equal(savedMergeApprovalHold(p, watch, 'main', approval), undefined)
    if (way === 'turned off') {
      const queued = start('Merge #351 into main please.')
      const revision = packPullRequestWatches(p).watches[0].mergeRevision!
      assert.equal(setPullRequestWatchMerge(p, watch.id, revision, false), true)
      // The queued order is the most recent message, and it was sent before the switch was turned off.
      for (const { task } of [queued, older]) assert.throws(() => requestChatWatchMerge(p, task), /newer decision/)
      assert.match(requestChatWatchMerge(p, newer.task)!.text, /turned off/)
      assert.equal(p.rows('select 1 from watch_merge').length, 0)
      assert.ok(requestChatWatchMerge(p, start('Merge #351 into main now.').task))
      assert.equal(p.rows('select 1 from watch_merge').length, 1)
    } else {
      p.message(thread, 'Merge #351 into main once its checks pass. Legal clearance is required.')
      assert.match(savedMergeApprovalHold(p, watch, 'main', approval)!, /withdrawn or changed/)
      assert.ok(requestChatWatchMerge(p, start('Legal cleared it. Merge #351 into main.').task))
      const current = p.one('select * from saved_merge_approvals')
      assert.equal(savedMergeApprovalHold(p, watch, 'main', current), undefined)
    }
  })
}
