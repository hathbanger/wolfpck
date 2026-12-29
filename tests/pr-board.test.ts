import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { finishBehaviorDecision, setCare } from '../runtime/apps/watch-care.ts'
import { repairAbilities, restartLimits } from '../runtime/apps/repair-restarts.ts'
import { approvalStamp } from '../runtime/apps/workflow-approval.ts'
import { setPullRequestWatchMerge } from '../runtime/github-watches.ts'
import { explained, explainRefusal } from '../runtime/pr-refusals.ts'
import { pullRequestBoard, pullRequestDetail } from '../runtime/pr-board.ts'
import {
  advancePullRequests,
  retryPullRequestCare,
  startPullRequestCare,
  stopPullRequestCare,
  unfollowPullRequest,
} from '../runtime/watch-controls.ts'

const head = 'a'.repeat(40)
const required = (state: string, extra = {}) => ({
  complete: true,
  head,
  base: 'main',
  checkedAt: 1,
  checks: [{ name: 'test', state, failedSteps: state === 'FAILURE' ? ['Run unit tests'] : undefined }],
  workflows: [],
  ...extra,
})
const passing = {
  ci: 'SUCCESS',
  review: 'APPROVED',
  threads: 0,
  checks: [{ name: 'test', state: 'SUCCESS' }],
  requiredChecks: required('SUCCESS'),
}
const failing = {
  ...passing,
  ci: 'FAILURE',
  failed: ['test'],
  checks: [
    { name: 'docs', state: 'SUCCESS' },
    { name: 'test', state: 'FAILURE' },
  ],
  requiredChecks: required('FAILURE'),
}

function desk(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-board-'))
  const p = new Pack(dir, randomUUID(), 'PR desk')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const agent = (name: string) =>
    p.agent(name, 'Watches pull requests', name[0], { provider: 'ollama', model: 'fixture' })
  const thread = agent('Tally')
  let number = 20
  const watch = (snapshot: object, status = 'watching', checked = Date.now()) => {
    const id = randomUUID()
    const state = {
      kind: 'pull_request',
      state: 'OPEN',
      head,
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
      draft: false,
      ...snapshot,
    }
    number++
    p.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
        values(?,?,?,'example/repo',?,?,'[]',?,?,?,?)`,
      id,
      p.one('select owner from threads where id=?', thread).owner,
      thread,
      number,
      'https://github.com/example/repo/pull/' + number,
      JSON.stringify(state),
      status,
      checked,
      Date.now() + 1e7,
    )
    const care = () => p.tx(() => setCare(p, p.one('select * from github_watches where id=?', id), state, true))
    return { id, care }
  }
  const row = (id: string) => pullRequestBoard(p).rows.find((item) => item.id === id)!
  return { p, agent, watch, row }
}

test('a press on Merge works from the row alone, even before anyone looks after the pull request', (t) => {
  const { p, watch, row } = desk(t)
  const { id } = watch(passing)
  const seen = row(id)
  assert.deepEqual([seen.next.group, seen.next.action, seen.followed], ['ready', 'merge', false])
  assert.equal(startPullRequestCare(p, id, seen.controlRevision!), true)
  assert.equal(setPullRequestWatchMerge(p, id, seen.mergeRevision!, true), true)
  assert.deepEqual([row(id).next.group, row(id).next.action, row(id).merging], ['ready', undefined, true])
})

test('trying again starts one repair, and refuses a second press, a paused Pack, a stale row and a lost grant', (t) => {
  const { p, watch, row } = desk(t)
  const { id } = watch(failing)
  p.run(
    "insert into watch_care(watch,disposition,note,next_work,signature,attempts) values(?,'waiting','Same failure',?,'seen',3)",
    id,
    Date.now() + 1e7,
  )
  const { next, controlRevision } = row(id)
  assert.deepEqual([next.group, next.action], ['waiting', 'retry'])
  assert.equal(retryPullRequestCare(p, id, 'other'), false)
  p.run('update pack set paused=1')
  assert.throws(() => retryPullRequestCare(p, id, controlRevision!), /Pack is paused/)
  p.run('update pack set paused=0')
  const member = p.one('select member from github_watches where id=?', id).member
  p.run("insert into kit_denials values(?,'github.watch')", member)
  assert.throws(() => retryPullRequestCare(p, id, controlRevision!), /grant/)
  p.run("delete from kit_denials where member=? and resource='github.watch'", member)
  const jobs = () => p.one('select count(*) n from watch_care_jobs where watch=?', id).n
  assert.equal(jobs(), 0)
  assert.equal(retryPullRequestCare(p, id, controlRevision!), true)
  assert.throws(() => retryPullRequestCare(p, id, controlRevision!), /Tally is already working/)
  assert.equal(jobs(), 1)
  assert.equal(row(id).next.group, 'fixing')
})

test('a question reaches the row with the card to answer, and stops being a retry', (t) => {
  const { p, watch, row } = desk(t)
  const { id, care } = watch(failing)
  care()
  const { task } = p.one('select task from watch_care where watch=?', id)
  p.run("update watch_care set disposition='needs_decision',note='Keep the old rounding?' where watch=?", id)
  p.tx(() => finishBehaviorDecision(p, p.one('select * from tasks where id=?', task)))
  const seen = row(id)
  assert.deepEqual([seen.next.group, seen.next.action], ['you', 'answer'])
  assert.match(seen.question!.text, /Keep the old rounding\?/)
  assert.equal(
    p.one('select state from cards where id=? and version=?', seen.question!.id, seen.question!.version).state,
    'pending',
  )
  assert.equal(retryPullRequestCare(p, id, seen.controlRevision!), false)
})

test('an approved Sentinel run is not asked for twice', (t) => {
  const { p, watch, row } = desk(t)
  const url = 'https://github.com/example/repo/actions/runs/103'
  const { id } = watch({
    ...passing,
    reviewers: { Sentinel: { open: null, links: [] } },
    requiredChecks: required('SUCCESS', {
      workflowApprovals: {
        complete: true,
        runs: [{ name: 'Review: Sentinel', url, approval: true, sentinelReview: true }],
      },
    }),
  })
  p.run('insert into watch_care(watch) values(?)', id)
  assert.deepEqual([row(id).next.action, row(id).approval], ['approve_run', { url, attempt: 1 }])
  p.run("insert into watch_events(watch,stamp,detail,at) values(?,?,'Approved',1)", id, approvalStamp(url, 1))
  assert.equal(row(id).approval, undefined)
  assert.notEqual(row(id).next.action, 'approve_run')
})

test('only the last week of landed work is listed, and stopped watches are not', (t) => {
  const { p, watch } = desk(t)
  const recent = watch({ ...passing, state: 'MERGED' }, 'finished')
  watch({ ...passing, state: 'MERGED' }, 'finished', Date.now() - 8 * 86400_000)
  watch({ ...passing, state: 'CLOSED' }, 'finished')
  watch(passing, 'stopped')
  assert.deepEqual(
    pullRequestBoard(p).rows.map((row) => [row.id, row.next.group]),
    [[recent.id, 'done']],
  )
})

test('an open row lists failing checks first with their step, what was tried, and who else follows', (t) => {
  const { p, agent, watch } = desk(t)
  const { id, care } = watch({
    ...failing,
    threads: 1,
    openThreads: [
      {
        id: 'T1',
        path: 'src/a.ts',
        url: 'https://github.com/example/repo/pull/21#discussion_r1',
        activity: 'x',
        reviewer: false,
      },
    ],
  })
  care()
  const other = agent('Scout')
  p.run('insert into watch_subscribers values(?,?)', id, other)
  const detail = pullRequestDetail(p, id)!
  assert.deepEqual(
    detail.checks.map((check) => [check.name, check.result, check.required, check.steps]),
    [
      ['test', 'failed', true, ['Run unit tests']],
      ['docs', 'passed', false, []],
    ],
  )
  assert.deepEqual(
    detail.threads.map((thread) => thread.path),
    ['src/a.ts'],
  )
  assert.deepEqual(
    detail.attempts.map((attempt) => [attempt.strategy, attempt.state, attempt.agent]),
    [['repair', 'queued', 'Tally']],
  )
  assert.deepEqual(
    detail.followers.map((follower) => follower.name),
    ['Scout'],
  )
  assert.equal(unfollowPullRequest(p, id, other), true)
  assert.equal(unfollowPullRequest(p, id, other), false)
  assert.equal(p.one('select status from github_watches where id=?', id).status, 'watching')
})

test('fixing many together queues one repair each, names the ones that could not start, and says who is next', (t) => {
  const { p, watch, row } = desk(t)
  const ids = [1, 2, 3, 4].map(() => watch({ ...passing, mergeable: 'CONFLICTING' }).id)
  for (const id of ids) p.run("insert into watch_care(watch,disposition,signature) values(?,'waiting','seen')", id)
  const items = ids.map((id) => ({ id, revision: row(id).controlRevision! }))
  items[1].revision = 'stale'
  p.run('update pack set paused=1')
  assert.throws(() => advancePullRequests(p, 'retry', items), /Pack is paused/)
  p.run('update pack set paused=0')
  const result = advancePullRequests(p, 'retry', items)
  assert.deepEqual([result.started, result.failed.map((item) => item.id)], [3, [ids[1]]])
  assert.deepEqual(
    ids.map((id) => row(id).repair),
    ['queued', undefined, 'queued', 'queued'],
  )
  assert.deepEqual(
    [ids[0], ids[2], ids[3]].map((id) => row(id).next.line),
    [
      'Conflicts with main. Tally is on it next',
      'Conflicts with main. Tally gets to it after one other',
      'Conflicts with main. Tally gets to it after 2 others',
    ],
  )
  assert.equal(advancePullRequests(p, 'retry', items).started, 0)
  assert.equal(p.one('select count(*) n from watch_care_jobs').n, 3)
})

test('work only a maintainer or admin can do says so and links to the page', (t) => {
  const { p, watch, row } = desk(t)
  const comment = 'https://github.com/example/repo/pull/21#discussion_r1'
  const thread = watch({
    ...passing,
    threads: 1,
    openThreads: [
      { id: 'T1', path: 'ci/release.yml', url: comment, activity: 'x', reviewer: false, disposition: 'access' },
    ],
  })
  const run = 'https://github.com/example/repo/actions/runs/7'
  const held = watch({
    ...passing,
    requiredChecks: required('SUCCESS', {
      workflowApprovals: {
        complete: true,
        runs: [{ name: 'Screens', url: run, approval: true, status: 'admin-needed' }],
      },
    }),
  })
  for (const { id } of [thread, held]) p.run('insert into watch_care(watch) values(?)', id)
  assert.deepEqual([row(thread.id).next.group, row(thread.id).link?.url], ['you', comment])
  assert.match(row(thread.id).next.line, /maintainer has to change ci\/release\.yml/)
  assert.deepEqual([row(held.id).next.group, row(held.id).link?.url], ['you', run])
  assert.match(row(held.id).next.line, /admin has to approve the “Screens” run/)
})

test('turning fixing off stops the repair and merging, and the watch keeps reporting', (t) => {
  const { p, watch, row } = desk(t)
  const { id, care } = watch(failing)
  care()
  assert.equal(setPullRequestWatchMerge(p, id, row(id).mergeRevision!, true), true)
  assert.equal(stopPullRequestCare(p, id, 'stale'), false)
  assert.deepEqual(stopPullRequestCare(p, id, row(id).controlRevision!), { stopped: 'queued', merging: true })
  assert.deepEqual(
    [row(id).followed, row(id).merging, row(id).status, row(id).next.action],
    [false, false, 'watching', 'fix'],
  )
  assert.equal(p.rows("select 1 from tasks where state in ('queued','running')").length, 0)
  assert.equal(startPullRequestCare(p, id, row(id).controlRevision!), true)
  assert.equal(row(id).merging, false)
  assert.equal(p.one('select held from pr_finish_watches where watch=?', id).held, 1)
})

test('rows with one problem and different retry times share that problem', (t) => {
  const { p, watch, row } = desk(t)
  const ids = [1, 2, 3].map((hours) => {
    const { id } = watch(failing)
    p.run(
      "insert into watch_care(watch,disposition,signature,next_work) values(?,'waiting','seen',?)",
      id,
      Date.now() + hours * 3600_000,
    )
    return id
  })
  assert.equal(new Set(ids.map((id) => row(id).next.line)).size, 3)
  assert.deepEqual([...new Set(ids.map((id) => row(id).problem))], ['The test check failed'])
  assert.deepEqual([...new Set(ids.map((id) => row(id).next.action))], ['retry'])
})

test('a switched-off agent is named in plain words with the exact switches one press turns on', async (t) => {
  const { p, watch, row } = desk(t)
  const { id } = watch(passing)
  const member = p.one('select member from github_watches where id=?', id).member
  p.run('insert into watch_care(watch) values(?)', id)
  p.run("insert into kit_denials values(?,'github.watch')", member)
  const press = () => setPullRequestWatchMerge(p, id, row(id).mergeRevision!, true)
  assert.deepEqual(await explained(p, id, 'merge', press), {
    refused: {
      reason: 'Tally isn’t allowed to follow pull requests yet',
      fix: { kind: 'allow', agent: 'Tally', switches: [{ resource: 'github.watch', member }] },
    },
  })
  p.run('delete from kit_denials')
  p.run("insert into kit_disabled values('github.pull_request')")
  assert.deepEqual(explainRefusal(p, id, 'merge', Error('off')).fix, {
    kind: 'allow',
    agent: 'Tally',
    switches: [{ resource: 'github.pull_request' }],
  })
  p.run('delete from kit_disabled')
  assert.deepEqual(await explained(p, id, 'merge', press), { result: true })
  assert.deepEqual(explainRefusal(p, id, 'approve_run', Error('x')).fix, { kind: 'homebase' })
  assert.deepEqual(explainRefusal(p, id, 'retry', Error('GitHub is down.')), { reason: 'GitHub is down.' })
})

const stoppedRepair = (
  { p, watch }: ReturnType<typeof desk>,
  round: Record<string, string | number | null>,
  state: object = { ...passing, mergeable: 'CONFLICTING' },
) => {
  const w = watch(state)
  w.care()
  const { task } = p.one('select task from watch_care where watch=?', w.id)
  p.run("update tasks set state='completed' where id=?", task)
  p.run("update watch_care set disposition='waiting',note='Not merged.' where watch=?", w.id)
  for (const [column, value] of Object.entries(round))
    p.run(`update watch_repair_rounds set ${column}=? where task=?`, value, task)
  const row = () => pullRequestBoard(p).rows.find((row) => row.id === w.id)!
  return { ...w, task, row, item: () => ({ id: w.id, revision: row().controlRevision! }) }
}

test('a stopped repair reaches the owner only when nothing will start it again', (t) => {
  const d = desk(t)
  const dependency = 'A merge by hand'
  const usedUp = (id: string) => {
    const { root, owner, thread } = d.p.one(
      'select t.* from tasks t join watch_care c on c.task=t.id where c.watch=?',
      id,
    )
    for (let n = 0; n < restartLimits.perHead; n++) {
      const task = d.p.task(root, owner, thread, 'Earlier try')
      d.p.run("update tasks set state='completed' where id=?", task)
      d.p.run("insert into watch_care_jobs values(?,?,'')", task, id)
      d.p.run(
        "insert into watch_repair_rounds(task,head,strategy,restart) values(?,?,'repair',?)",
        task,
        head,
        'target:' + n,
      )
    }
  }
  const untyped = stoppedRepair(d, { dependency })
  assert.equal(untyped.row().next.group, 'waiting', 'the job that reads why has not run')
  const typed = stoppedRepair(d, { missing: 'edit', dependency })
  assert.equal(typed.row().next.group, 'waiting', 'it still has tries')
  const elsewhere = { missing: 'edit', dependency }
  assert.equal(
    stoppedRepair(d, { ...elsewhere, ability: 0 }, failing).row().next.group,
    'waiting',
    'a newer ability restarts it',
  )
  assert.equal(
    stoppedRepair(d, { ...elsewhere, ability: repairAbilities.edit! }, failing).row().next.group,
    'you',
    'no branch move can restart a repair that has no conflict',
  )
  const backoff = stoppedRepair(d, { missing: 'edit' })
  usedUp(backoff.id)
  assert.equal(backoff.row().next.group, 'waiting', 'the ordinary retry is still scheduled')
  usedUp(typed.id)
  assert.deepEqual(typed.row().next, {
    group: 'you',
    line: 'Conflicts with main. Needs a change to a file the agent may not edit',
    action: 'retry',
  })
})

test('fixing many together skips a pull request a person holds, and only a press on it goes past the hold', (t) => {
  const d = desk(t)
  const { p } = d
  const held = stoppedRepair(d, { missing: 'person', dependency: 'Design review by Sam' })
  const other = stoppedRepair(d, { missing: 'edit', dependency: 'A merge by hand' })
  assert.deepEqual(held.row().next, {
    group: 'you',
    line: 'Conflicts with main. On hold: Design review by Sam',
    action: 'override',
  })
  const { started, failed } = advancePullRequests(p, 'retry', [held.item(), other.item()])
  assert.equal(started, 1)
  assert.equal(failed[0].id, held.id)
  assert.match(failed[0].reason, /On hold: Design review by Sam/)
  assert.equal(held.row().next.group, 'you')
  assert.throws(() => advancePullRequests(p, 'override', [held.item(), other.item()]), /one pull request at a time/)
  assert.deepEqual(advancePullRequests(p, 'override', [held.item()]), { started: 1, failed: [] })
  assert.equal(held.row().next.group, 'fixing')
  assert.match(
    p.one('select t.input from tasks t join watch_care c on c.task=t.id where c.watch=?', held.id).input,
    /chose to continue with this repair now/,
  )
})
