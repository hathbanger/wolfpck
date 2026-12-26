import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { checkWatchMerge, readMergeEvidence } from '../runtime/apps/watch-merge.ts'
import { chatMergeStatuses, dispatchWatch, manageWatches, runWatchCheck } from '../runtime/github-watches.ts'

const head = 'a'.repeat(40),
  slug = 'example/demo'
const url = 'https://github.com/' + slug + '/pull/17'

function fixture(t: { after: (f: () => void) => void }, reviewBots = false) {
  const dir = mkdtempSync(join(tmpdir(), 'watch-merge-status-'))
  const p = new Pack(dir, randomUUID(), 'Merge status')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Tally', 'Review', 'T', { provider: 'ollama', model: 'fixture' })
  const owner = p.one('select owner from threads where id=?', thread).owner
  const watch = randomUUID()
  const state = {
    kind: 'pull_request',
    state: 'OPEN',
    title: 'Change',
    head,
    baseBranch: 'main',
    providerId: 'p',
    repositoryId: 'r',
    draft: false,
    labels: [],
    assignees: [],
    linked: [],
    failed: [],
    comments: 0,
    reviews: 0,
    ci: '',
    review: '',
    mergeable: 'MERGEABLE',
  }
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,?,?,?,'[]',?,'watching',0,0)`,
    watch,
    owner,
    thread,
    slug,
    17,
    url,
    JSON.stringify(state),
  )
  p.run('insert into watch_care(watch) values(?)', watch)
  p.run('insert into watch_merge(watch,consent,base,detail) values(?,?,?,?)', watch, randomUUID(), 'main', 'Checking')
  if (reviewBots) p.run('insert into repository_merge_reviewers values(?,?)', slug, '["Sentinel","Sentry"]')
  const evidence: Awaited<ReturnType<typeof readMergeEvidence>> = {
    pr: {
      id: 'p',
      number: 17,
      state: 'OPEN',
      isDraft: false,
      headRefOid: head,
      baseRefName: 'main',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: null,
    },
    repo: { id: 'r', squashMergeAllowed: true },
    ci: 'SUCCESS',
    requiredChecks: { base: 'main', head, checkedAt: 0, complete: true, checks: [], workflows: [] },
    contexts: [],
    latestReviews: [],
    reviewThreads: [],
    comments: [],
  }
  let writes = 0
  const poll = () =>
    checkWatchMerge(
      p,
      ownerPrincipal(p, owner),
      p.one('select * from github_watches where id=?', watch),
      state,
      new AbortController().signal,
      async () => evidence,
      async () => async () => {
        writes++
        return { merged: true, sha: 'b'.repeat(40) }
      },
      async () => slug,
    )
  const status = async () =>
    (
      (await manageWatches(
        p,
        ownerPrincipal(p, owner),
        { action: 'list' },
        async () => {
          throw Error('not read')
        },
        () => {},
      )) as any
    ).watches[0]
  return { p, thread, watch, evidence, poll, status, writes: () => writes }
}

test('the watch status names a required check that is still running', async (t) => {
  const f = fixture(t)
  f.evidence.pr.mergeStateStatus = 'BLOCKED'
  f.evidence.requiredChecks!.checks = [{ name: 'Build', state: 'IN_PROGRESS' }]
  assert.equal(await f.poll(), false)
  assert.match((await f.status()).mergeWhenReady?.waitingFor ?? '', /Build · in progress/)
  assert.equal(f.writes(), 0)
})

test('the watch status names a missing approval and does not claim success', async (t) => {
  const f = fixture(t)
  f.evidence.pr.mergeStateStatus = 'BLOCKED'
  f.evidence.pr.reviewDecision = 'REVIEW_REQUIRED'
  assert.equal(await f.poll(), false)
  const status = await f.status()
  assert.match(status.mergeWhenReady?.waitingFor ?? '', /Approval required/)
  assert.doesNotMatch(status.mergeWhenReady.waitingFor, /Merged/)
  assert.equal(f.writes(), 0)
})

test('a repository with no saved review bots never waits for Sentinel or Sentry', async (t) => {
  const f = fixture(t)
  f.evidence.pr.mergeStateStatus = 'BLOCKED'
  await f.poll()
  const waiting = (await f.status()).mergeWhenReady?.waitingFor ?? ''
  assert.match(waiting, /GitHub merge status/)
  assert.doesNotMatch(waiting, /Sentinel|Sentry/)
})

test('the watch status names review bots that the merge policy still requires', async (t) => {
  const f = fixture(t, true)
  assert.equal(await f.poll(), false)
  const waiting = (await f.status()).mergeWhenReady?.waitingFor ?? ''
  assert.match(waiting, /^Sentinel clearance pending · No Sentinel review has started/)
  assert.match(waiting, /install it/)
  assert.match(waiting, /no Issue queue/)
  assert.doesNotMatch(waiting, /Sentry/)
  assert.equal(f.writes(), 0)
})

test('a mergeable pull request with no required reviewers merges on one check', async (t) => {
  const f = fixture(t)
  assert.equal(await f.poll(), true)
  assert.equal(f.writes(), 1)
  assert.equal(f.p.one('select detail from watch_merge').detail, 'Merged into main')
})

test('a wait reason from an older commit is not shown', async (t) => {
  const f = fixture(t)
  f.p.run('update watch_merge set detail=?,head=?', 'Approval required', 'c'.repeat(40))
  assert.equal((await f.status()).mergeWhenReady.waitingFor, undefined)
})

test('a watch that stops itself says why in the chat status', async (t) => {
  const f = fixture(t)
  f.p.message(f.thread, 'merge #17 when ready')
  const asked = f.p.one("select id,task from events where thread=? and author='owner'", f.thread)
  f.p.finish(f.p.claim()!, 'completed')
  f.p.run(
    'insert into watch_events(watch,stamp,detail,at) values(?,?,?,?)',
    f.watch,
    'owner-merge:' + asked.id,
    'on',
    1,
  )
  dispatchWatch(f.p, Date.now(), f.watch)
  await runWatchCheck(f.p, f.p.claim()!, new AbortController().signal, (async () => ({
    id: 'read',
    outcome: 'stale',
    summary: 'The repository or item moved.',
  })) as any)
  assert.equal(f.p.one('select status from github_watches').status, 'stopped')
  const [row] = chatMergeStatuses(f.p, f.watch)[f.thread]
  assert.equal(row.descriptions.at(-1)!.text, 'Babysitting is stopped. The repository or item moved.')
})
