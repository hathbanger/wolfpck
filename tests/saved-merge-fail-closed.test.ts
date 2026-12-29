import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkWatchMerge } from '../runtime/apps/watch-merge.ts'
import { manageWatches, packPullRequestWatches, setPullRequestWatchMerge } from '../runtime/github-watches.ts'
import { rereadMergeApproval, savedMergeApprovalHold } from '../runtime/apps/saved-merge-approval.ts'
import { agentPrincipal, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { tempPack } from './fixtures/pack.ts'
import { approved, mergeFor, plainReading, readPlainly, tryMerge } from './fixtures/owner-reader.ts'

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

for (const suffix of [
  '. Sam must sign off first.',
  ', and Sam signs off.',
  '. Only after Sam signs off.',
  '.\nOnly after Sam signs off.',
  ', and the release window is clear.',
]) {
  test(`ambiguous named approval writes no merge: ${JSON.stringify(suffix)}`, async (t) => {
    const { p } = tempPack(t)
    readPlainly(p, (said) => approved(said[0].text, ['checks', 'something_else'], suffix))
    p.run('update pack_workspace set repository=? where id=1', repo)
    const thread = p.agent('Tally', 'Watches pull requests', 'T', { provider: 'ollama', model: 'fixture' })
    const two = suffix.includes('Only after Sam')
    const targets = two ? '#351 and #352' : '#351'
    p.message(thread, `Merge ${targets} into main once the checks pass` + suffix)
    const task = p.claim()!
    const run = crypto.randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
    const c = agentPrincipal(p, task, run)
    const signal = AbortSignal.timeout(5000)
    await manageWatches(p, c, { action: 'start', target: url }, lookup as any, () => {})
    assert.equal(await tryMerge(p, c, url), undefined)
    assert.match(
      JSON.parse(p.one("select scope from cards where kind='input'").scope).context,
      /with a condition Wolfpack cannot check/,
    )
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
  readPlainly(p)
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
  assert.ok(await mergeFor(p, first.task, url))
  const saved = () => p.rows('select task,gate from saved_merge_approvals').map((row) => ({ ...row }))
  assert.deepEqual(saved(), [{ task: first.task.id, gate: 'checks-pass' }])
  const second = start('Merge #351 into main.')
  assert.ok(await mergeFor(p, second.task, url))
  assert.deepEqual(saved(), [{ task: second.task.id, gate: 'required-checks-and-reviews' }])
  await mergeFor(p, first.task, url)
  assert.deepEqual(saved(), [{ task: second.task.id, gate: 'required-checks-and-reviews' }])
  p.run('delete from saved_merge_approvals')
  p.run('update watch_merge set needs_saved_approval=0')
  const third = start('Merge #351 into main once its checks pass.')
  assert.ok(await mergeFor(p, third.task, url))
  // A new order applies its condition to a merge that was already on.
  assert.deepEqual(saved(), [{ task: third.task.id, gate: 'checks-pass' }])
  p.message(thread, 'I withdraw my approval for #351.')
  for (const { task } of [second, third]) assert.equal(await mergeFor(p, task, url), undefined)
})

test('an older order that arrives late does not revive a merge the owner has since cancelled', async (t) => {
  const { p } = tempPack(t)
  readPlainly(p)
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
  assert.ok(await mergeFor(p, newer.task, url))
  p.run("update tasks set state='cancelled' where id=?", newer.task.id)
  await assert.rejects(mergeFor(p, older.task, url), /newer decision/)
  assert.deepEqual(
    p.rows('select task from saved_merge_approvals').map((row) => row.task),
    [newer.task.id],
  )
})

for (const way of ['turned off', 'given a condition nobody can check'] as const) {
  test(`an armed merge that is later ${way} stays off`, async (t) => {
    const { p } = tempPack(t)
    readPlainly(p, (said, action) =>
      said.some((one) => one.text.includes('Legal clearance')) &&
      !said.some((one) => one.text.includes('Legal cleared'))
        ? approved(said[0].text, ['something_else'], 'Legal clearance')
        : plainReading(said, action),
    )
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
    assert.ok(await mergeFor(p, newer.task, url))
    const watch = p.one('select * from github_watches')
    const approval = p.one('select * from saved_merge_approvals')
    assert.equal(savedMergeApprovalHold(p, watch, 'main', approval), undefined)
    if (way === 'turned off') {
      const queued = start('Merge #351 into main please.')
      const revision = packPullRequestWatches(p).watches[0].mergeRevision!
      assert.equal(setPullRequestWatchMerge(p, watch.id, revision, false), true)
      // The queued order is the most recent message, and it was sent before the switch was turned off.
      for (const { task } of [queued, older]) await assert.rejects(mergeFor(p, task, url), /newer decision/)
      assert.match((await mergeFor(p, newer.task, url))!.text, /turned off/)
      assert.equal(p.rows('select 1 from watch_merge').length, 0)
      assert.ok(await mergeFor(p, start('Merge #351 into main now.').task, url))
      assert.equal(p.rows('select 1 from watch_merge').length, 1)
    } else {
      p.message(thread, 'Merge #351 into main once its checks pass. Legal clearance is required.')
      const state = JSON.parse(watch.snapshot)
      const why = await rereadMergeApproval(p, watch, 'main', state, approval, AbortSignal.timeout(5000))
      assert.match(why!, /condition Wolfpack cannot check.*on hold/)
      assert.ok(await mergeFor(p, start('Legal cleared it. Merge #351 into main.').task, url))
      const current = p.one('select * from saved_merge_approvals')
      assert.equal(savedMergeApprovalHold(p, watch, 'main', current), undefined)
    }
  })
}
