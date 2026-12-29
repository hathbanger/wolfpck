import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { packPullRequestWatches, packWatchList, setPullRequestWatchPaused } from '../runtime/github-watches.ts'
import { approvePullRequestRun, startPullRequestCare } from '../runtime/watch-controls.ts'

function pack(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'watch-controls-'))
  const p = new Pack(dir, randomUUID(), 'PR desk')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Tally', 'Watches pull requests', 'T', { provider: 'ollama', model: 'fixture' })
  const member: string = p.one('select owner from threads where id=?', thread).owner
  const watch = (number: number, snapshot: object = {}, status = 'watching') => {
    const id = randomUUID()
    p.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
        values(?,?,?,'example/repo',?,?,'[]',?,?,1,999)`,
      id,
      member,
      thread,
      number,
      'https://github.com/example/repo/pull/' + number,
      JSON.stringify({
        kind: 'pull_request',
        state: 'OPEN',
        head: 'a'.repeat(40),
        baseBranch: 'main',
        title: 'Review me',
        labels: [],
        assignees: [],
        linked: [],
        failed: [],
        comments: 0,
        reviews: 0,
        review: '',
        mergeable: 'MERGEABLE',
        ci: 'SUCCESS',
        ...snapshot,
      }),
      status,
    )
    return id
  }
  const revision = (id: string) => packWatchList(p).find((row) => row.id === id)!.controlRevision!
  return { p, member, thread, watch, revision }
}

test('an agent can start looking after a pull request it only followed, once, at the revision the owner saw', (t) => {
  const { p, member, watch, revision } = pack(t)
  const id = watch(21),
    closed = watch(22, { state: 'MERGED' }),
    issue = watch(23, { kind: 'issue' })
  const seen = revision(id)
  assert.equal(setPullRequestWatchPaused(p, id, seen, true), true)
  assert.equal(startPullRequestCare(p, id, revision(id)), false)
  assert.equal(setPullRequestWatchPaused(p, id, revision(id), false), true)
  assert.equal(startPullRequestCare(p, id, seen), false)
  p.run("insert into kit_denials values(?,'github.watch')", member)
  assert.throws(() => startPullRequestCare(p, id, revision(id)), /grant/)
  p.run("delete from kit_denials where member=? and resource='github.watch'", member)
  assert.equal(startPullRequestCare(p, id, revision(id)), true)
  assert.equal(startPullRequestCare(p, id, revision(id)), false)
  assert.deepEqual(
    packPullRequestWatches(p, id, true).watches.map((w) => [w.id, !!w.care, w.merge?.enabled]),
    [[id, true, false]],
  )
  assert.equal(revision(closed), undefined)
  assert.equal(startPullRequestCare(p, issue, revision(issue)), false)
})

test('an issue watch pauses and resumes from Routines', (t) => {
  const { p, watch, revision } = pack(t)
  const id = watch(30, { kind: 'issue' })
  assert.equal(setPullRequestWatchPaused(p, id, revision(id), true), true)
  assert.equal(packWatchList(p)[0].status, 'paused')
  assert.equal(setPullRequestWatchPaused(p, id, revision(id), false), true)
  assert.equal(packWatchList(p)[0].status, 'watching')
})

test('approving a held Sentinel run is refused when the run, commit or access differs from what the owner reviewed', async (t) => {
  const { p, member, watch } = pack(t)
  const head = 'a'.repeat(40),
    run = 'https://github.com/example/repo/actions/runs/103'
  const policy = (url: string) => ({
    head,
    base: 'main',
    complete: true,
    checkedAt: 0,
    checks: [],
    workflows: [],
    workflowApprovals: {
      complete: true,
      runs: [
        { name: 'Screens', url: run.replace('103', '102'), approval: true },
        { name: 'Review: Sentinel', url, approval: true, attempt: 2, sentinelReview: true },
      ],
    },
  })
  const id = watch(21, { reviewers: { Sentinel: { open: null } }, requiredChecks: policy(run) })
  p.run('insert into watch_care(watch) values(?)', id)
  const shown = () => packPullRequestWatches(p, id, true).watches[0]
  const first = shown()
  assert.deepEqual(first.observation!.approval, { url: run, attempt: 2, status: 'waiting' })
  assert.deepEqual(
    first.observation!.followUps!.map((link) => link.label),
    ['Workflow waiting · Screens'],
  )
  let calls = 0
  const api = (async () => {
    calls++
    throw Error('unexpected')
  }) as never
  const ask = { id, revision: first.mergeRevision!, url: run, attempt: 2 }
  await assert.rejects(approvePullRequestRun(p, { ...ask, attempt: 1 }, api), /approval changed/)
  await assert.rejects(approvePullRequestRun(p, { ...ask, url: run.replace('103', '102') }, api), /approval changed/)
  p.run("insert into kit_denials values(?,'github.issue_update')", member)
  await assert.rejects(approvePullRequestRun(p, ask, api), /grant/)
  p.run("delete from kit_denials where resource='github.issue_update'")
  p.run(
    'insert or replace into watch_live values(?,?,?,?)',
    id,
    1,
    2,
    JSON.stringify({
      kind: 'pull_request',
      state: 'OPEN',
      title: 'Review me',
      head: 'b'.repeat(40),
      baseBranch: 'main',
    }),
  )
  await assert.rejects(approvePullRequestRun(p, ask, api), /approval changed/)
  p.run('delete from watch_live')
  p.run(
    'insert into watch_events(watch,stamp,detail,at) values(?,?,?,1)',
    id,
    `sentinel-approval:${run}#2`,
    'GitHub accepted approval for workflow run #103.',
  )
  assert.deepEqual(await approvePullRequestRun(p, ask, api), {
    detail: 'GitHub accepted approval for workflow run #103.',
  })
  assert.equal(shown().observation!.approval!.status, 'sent')
  assert.equal(calls, 0)
})
