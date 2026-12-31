import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { keepRequired, requiredEntries, requirementMet, type RequiredCheck } from '../runtime/apps/required-checks.ts'
import { careRecord, observeCare } from '../runtime/apps/watch-care.ts'
import { dispatchWatch, manageWatches, packPullRequestWatches, runWatchCheck } from '../runtime/github-watches.ts'
import { Pack } from '../runtime/store.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { invoke, ownerPrincipal } from '../runtime/toolkit/host.ts'

const url = 'https://github.com/org/repo/pull/1'
const job = 'https://github.com/org/repo/actions/runs/1/job/2'
const passed: RequiredCheck = { name: 'Lint', appId: 15368, state: 'SUCCESS' }
const failed: RequiredCheck = { name: 'Unit', appId: 15368, state: 'FAILURE', url: job }
const fresh: RequiredCheck = { name: 'Policy', appId: 15368, state: 'EXPECTED' }

async function setup(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-unstarted-')))
  const p = new Pack(dir, randomUUID(), 'Checks')
  t.after(() => (p.db.close(), rmSync(dir, { recursive: true, force: true })))
  const thread = p.agent('Ada', 'Watches PRs', 'A', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner as string
  const state: Row = {
    state: 'OPEN',
    head: 'a'.repeat(40),
    baseBranch: 'main',
    ci: 'SUCCESS',
    draft: false,
    linked: [],
    assignees: [],
    failed: [],
    threads: 0,
    reviews: 0,
    comments: 0,
    review: '',
    mergeable: 'MERGEABLE',
    checks: [],
    latestInline: null,
    coverage: 'Check details complete · Threads complete',
  }
  const lookup = async () => ({
    configuredRepository: 'org/repo',
    issues: [
      {
        number: 1,
        url,
        kind: 'pull_request',
        title: 'PR',
        labels: [],
        state: 'OPEN',
        baseBranch: 'main',
        tracking: state,
      },
    ],
  })
  const c = ownerPrincipal(p, member)
  await manageWatches(p, c, { action: 'start', target: url, care: true }, lookup, c.guard)
  const watch = p.one('select id from github_watches').id as string
  const jobs = () => p.one('select count(*) n from watch_care_jobs').n as number
  const care = () => careRecord(p, watch)!
  /** One poll that sees these required checks. */
  const see = (checks: RequiredCheck[], change: Row = {}, expire = true) => {
    Object.assign(state, change)
    const list = checks.toSorted((a, b) => a.name.localeCompare(b.name))
    state.requiredChecks = { base: 'main', head: state.head, checkedAt: 0, complete: true, checks: list, workflows: [] }
    if (change.requiredChecks) Object.assign(state.requiredChecks, change.requiredChecks)
    if (expire) p.run('update watch_care set next_work=0')
    const w = p.one('select * from github_watches where id=?', watch)
    const saved = JSON.parse(w.snapshot)
    const now = { ...saved, ...state, requiredChecks: keepRequired(state.requiredChecks, saved.requiredChecks, state) }
    p.run('update github_watches set snapshot=?', JSON.stringify(now))
    return observeCare(p, w, now, undefined, undefined, change.policy)
  }
  const report = async (disposition = 'waiting', missing?: string, dependency?: string) => {
    const { task: id, root } = care()
    p.run("update tasks set state='running',epoch=epoch+1 where id=?", id)
    const input = { action: 'report', target: url, disposition, note: 'Report.', missing, dependency }
    await manageWatches(p, { ...c, root, care: { task: id, watch, url } }, input, lookup, c.guard)
    p.run("update tasks set state='completed' where id=?", id)
  }
  /** A whole poll in which the pull request can be read, but its reviews and rules can't. */
  const poll = async () => {
    p.run('update watch_care set next_work=0')
    const id = dispatchWatch(p, Date.now(), watch)
    assert.ok(id)
    p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), id)
    const read: typeof invoke = async (_p, principal) => {
      principal.guard()
      const data = await lookup()
      return { id: randomUUID(), outcome: 'ok', summary: 'OK', data, provenance: [], artifacts: [], next: null }
    }
    await runWatchCheck(
      p,
      p.one('select * from tasks where id=?', id),
      new AbortController().signal,
      read,
      async () => {
        throw Error('GitHub request limit')
      },
    )
  }
  const summary = () => packPullRequestWatches(p).watches.find((row) => row.id === watch)!.care!.summary
  const input = () => p.one('select input from tasks where id=?', care().task).input as string
  return { p, see, poll, jobs, care, report, summary, input, state, watch }
}
type Held = 'repair' | 'older repair' | 'behavior review'
/** A repair that stopped at something outside its reach. Older ones did not record what kind of thing that was. */
async function held(t: TestContext, kind: Held = 'older repair') {
  const f = await setup(t)
  if (kind === 'behavior review')
    f.state.recurringReviewFiles = [{ path: 'a.ts', revisions: ['c'.repeat(40), 'd'.repeat(40)], findings: [] }]
  f.see([passed, failed])
  assert.equal(f.jobs(), 1)
  assert.equal(f.care().strategy, kind === 'behavior review' ? 'behavior_review' : 'repair')
  await f.report('waiting', 'tests', 'A database for the unit tests')
  if (kind === 'older repair') f.p.run('update watch_repair_rounds set missing=null,given=null')
  f.see([passed, failed])
  assert.equal(f.jobs(), 1, 'nothing changed')
  return f
}

for (const kind of ['repair', 'older repair', 'behavior review'] as const)
  test(`a check that the branch starts to require does not release a held repair (${kind})`, async (t) => {
    const f = await held(t, kind)
    const { task, signature } = f.care()
    f.see([passed, failed, fresh])
    assert.equal(f.jobs(), 1)
    assert.deepEqual([f.care().task, f.care().signature, f.care().disposition], [task, signature, 'waiting'])
    assert.match(f.summary(), /Required check Policy has not started on this commit/)
    assert.equal(f.p.rows('select 1 from cards').length, 0)

    f.see([passed, failed, { ...fresh, state: 'IN_PROGRESS' }])
    assert.equal(f.jobs(), 1, 'running is no news yet')
    assert.doesNotMatch(f.summary(), /not started/)
    f.see([passed, failed, { ...fresh, state: 'FAILURE', url: job + '3' }])
    assert.equal(f.jobs(), 2, 'a failure is')
    assert.match(f.input(), /"name":"Policy"/)
  })

test('it does not start a repair on a finished pull request, whatever the kind of requirement', async (t) => {
  const f = await setup(t)
  f.see([passed])
  assert.equal(f.jobs(), 0)
  f.see([passed, fresh, { name: 'Outside', state: 'EXPECTED' }])
  assert.equal(f.jobs(), 0)
  assert.match(f.summary(), /Required checks Outside, Policy have not started on this commit/)
  assert.equal(
    f.p.rows("select 1 from watch_events where detail like '%not started%'").length,
    0,
    'no message for each pull request',
  )
  // It never ran here, so a new commit where it still has no run says no more than the old one.
  f.see([passed, fresh], { head: 'b'.repeat(40) })
  assert.equal(f.jobs(), 0)
  f.see([passed, { ...fresh, state: 'ACTION_REQUIRED', url: job }])
  assert.equal(f.jobs(), 1)
})

test('a run that GitHub holds for approval is news', async (t) => {
  const f = await setup(t)
  f.see([passed])
  f.see([passed, fresh])
  const run = { name: 'Policy', url: job, approval: true }
  const sentinel = { ...run, name: 'Review', sentinelReview: true }
  f.see([passed, fresh], { requiredChecks: { workflowApprovals: { complete: true, runs: [sentinel] } } })
  assert.equal(f.jobs(), 0, 'a held review run says nothing about it')
  f.see([passed, fresh], { requiredChecks: { workflowApprovals: { complete: true, runs: [run] } } })
  assert.equal(f.jobs(), 1)
})

test('a check that ran before and has no run now is still looked into', async (t) => {
  for (const head of ['a', 'b']) {
    const f = await setup(t)
    f.see([passed, { ...fresh, state: 'SUCCESS' }])
    f.see([passed, fresh], { head: head.repeat(40) })
    assert.equal(f.jobs(), 1, head === 'a' ? 'it vanished from this commit' : 'the new commit may have stopped it')
    assert.match(f.input(), /determine why the configured job has not reported/)
  }
})

test('the first check that a branch requires is new too', async (t) => {
  const f = await setup(t)
  f.see([])
  f.see([fresh])
  assert.equal(f.jobs(), 0)
})

test('a check that the watch left for after the review is looked into when its time comes', async (t) => {
  const f = await setup(t)
  const all = {
    base: 'main',
    head: 'a'.repeat(40),
    checkedAt: 0,
    complete: true,
    checks: [passed, fresh],
    workflows: [],
  }
  f.see([passed], { policy: all })
  assert.equal(f.jobs(), 0)
  f.see([passed, fresh])
  assert.equal(f.jobs(), 1)
})

test('a check that was still registering for the last repair is looked into', async (t) => {
  const f = await setup(t)
  const started = Date.now()
  const pending: RequiredCheck = { ...passed, state: 'IN_PROGRESS' }
  f.see([pending, failed, fresh], { headObservedAt: started })
  assert.doesNotMatch(f.input(), /Policy/)
  await f.report('waiting', 'tests', 'A database for the unit tests')
  f.p.run('update watch_repair_rounds set missing=null,given=null')
  for (const reset of [false, true]) {
    if (reset) f.p.run('delete from watch_required_checks')
    f.see([passed, failed, fresh], { headObservedAt: started - 11 * 60_000 })
    assert.equal(f.jobs(), 2)
  }
})

test('a check that was required and missing from the first look keeps its repair', async (t) => {
  const f = await setup(t)
  f.see([passed, fresh])
  assert.equal(f.jobs(), 1)
  assert.match(f.input(), /required check Policy/)
})

test('a repair with other work hears that the check is not its job', async (t) => {
  const f = await setup(t)
  f.see([passed])
  f.see([passed, failed, fresh])
  assert.equal(f.jobs(), 1)
  const [, told] = f.input().split('These required checks have not started on this commit')
  assert.match(told, /\["Policy"\]\. They still block merging, but .* waiting for them is not part of this job/)
  assert.doesNotMatch(f.input(), /"name":"Policy"/)
})

/** The state older versions left: the check itself had queued a repair, and nothing recorded that it was new. */
async function queued(t: TestContext, change: Row = {}) {
  const f = await held(t)
  const first = { ...f.care() }
  f.p.run('delete from watch_required_checks')
  f.see([passed, failed, { ...fresh, state: 'FAILURE' }], change)
  assert.equal(f.jobs(), 2)
  f.p.run('delete from watch_required_checks')
  return { ...f, first, second: f.care().task as string }
}
const stateOf = (p: Pack, task: string) => p.one('select state from tasks where id=?', task).state

test('a queued repair that only this check started leaves the line with a reason', async (t) => {
  const f = await queued(t)
  f.see([passed, failed, fresh])
  assert.equal(stateOf(f.p, f.second), 'cancelled')
  assert.deepEqual(
    [f.care().task, f.care().signature, f.care().disposition],
    [f.first.task, f.first.signature, 'waiting'],
  )
  const [event] = f.p.rows('select detail from watch_events where stamp=?', 'withdrawn:' + f.second)
  assert.match(event.detail, /only change since the last one is a required check that has not started/)
  f.see([passed, failed, fresh])
  assert.equal(f.jobs(), 2, 'it does not come back')
  f.see([passed, failed, { ...fresh, state: 'FAILURE', url: job }])
  assert.equal(f.jobs(), 3)
})

test('a queued repair stays when anything else changed or the records do not prove it', async (t) => {
  const cases: [string, (f: Awaited<ReturnType<typeof queued>>) => void][] = [
    ['a new thread', (f) => f.see([passed, failed, fresh], { threads: 1 })],
    ['a conflict', (f) => f.see([passed, failed, fresh], { mergeable: 'CONFLICTING' })],
    ['another failure', (f) => f.see([passed, failed, { ...failed, name: 'Types' }, fresh])],
    ['a review', (f) => f.see([passed, failed, fresh], { review: 'CHANGES_REQUESTED' })],
    [
      'no named dependency',
      (f) => {
        f.p.run('update watch_repair_rounds set dependency=null')
        f.see([passed, failed, fresh])
      },
    ],
    [
      'a repair from the first minutes of the commit',
      (f) => f.see([passed, failed, fresh], { headObservedAt: Date.now() - 60_000 }),
    ],
    [
      'no record of the last state',
      (f) => {
        f.p.run('update watch_repair_evidence set signature=? where task=?', '', f.first.task)
        f.see([passed, failed, fresh])
      },
    ],
    [
      'a job that has started',
      (f) => {
        f.p.run('update tasks set epoch=1 where id=?', f.second)
        f.see([passed, failed, fresh])
      },
    ],
  ]
  for (const [name, change] of cases) {
    const f = await queued(t)
    change(f)
    assert.equal(stateOf(f.p, f.second), 'queued', name)
    assert.equal(f.care().task, f.second, name)
  }
})

test('the check still counts as an unmet requirement for merging', async (t) => {
  const f = await setup(t)
  f.see([passed])
  f.see([passed, fresh])
  const { requiredChecks } = JSON.parse(f.p.one('select snapshot from github_watches').snapshot)
  assert.deepEqual(
    requiredEntries(requiredChecks)
      .filter((check) => !requirementMet(check))
      .map((check) => check.name),
    ['Policy'],
  )
})

/** What the watch gets when GitHub refuses to show the rules: only the checks that reported. */
const limited = { requiredChecks: { complete: false } }
const reported = (checks: RequiredCheck[]) => checks.filter((check) => check.state !== 'EXPECTED')

for (const kind of ['repair', 'older repair', 'behavior review'] as const)
  test(`a refused reading of the rules does not release a held repair (${kind})`, async (t) => {
    const f = await setup(t)
    if (kind === 'behavior review')
      f.state.recurringReviewFiles = [{ path: 'a.ts', revisions: ['c'.repeat(40), 'd'.repeat(40)], findings: [] }]
    const all = [passed, failed, fresh]
    f.see(all)
    await f.report('waiting', 'tests', 'A database for the unit tests')
    if (kind === 'older repair') f.p.run('update watch_repair_rounds set missing=null,given=null')
    for (let n = 0; n < 2; n++) {
      f.see(reported(all), limited)
      f.see(reported(all), limited)
      f.see(all)
    }
    assert.equal(f.jobs(), 1)
    f.see([passed, { ...failed, name: 'Types' }], limited)
    assert.equal(f.jobs(), 2, 'a check that really failed does')
  })

test('a refused reading of the rules is no news on a finished pull request', async (t) => {
  const f = await setup(t)
  f.see([passed, fresh])
  assert.equal(f.jobs(), 1)
  await f.report('waiting', 'checks', 'The Policy check')
  for (let n = 0; n < 2; n++) {
    f.see([passed], limited)
    f.see([passed, fresh])
  }
  assert.equal(f.jobs(), 1)
  f.see([passed, { ...fresh, state: 'SUCCESS' }])
  f.see([passed], limited)
  assert.equal(f.jobs(), 1)
})

test('a refused reading leaves a queued repair in line, once', async (t) => {
  const f = await setup(t)
  f.see([passed, failed, fresh])
  const { task } = f.care()
  f.see([passed, failed], limited)
  f.see([passed, failed, fresh])
  assert.deepEqual([f.jobs(), f.care().task, stateOf(f.p, task)], [1, task, 'queued'])
})

test('a repair given an incomplete list stays held when the whole list is back', async (t) => {
  for (const missing of ['checks', null]) {
    const f = await setup(t)
    f.see([passed, fresh])
    const head = 'b'.repeat(40)
    f.see([failed], { head, ...limited })
    const { task } = f.care()
    await f.report('waiting', 'checks', 'A rerun of Unit')
    if (!missing) f.p.run('update watch_repair_rounds set missing=null,given=null')
    f.see([passed, failed, fresh])
    f.see([passed, failed, fresh])
    assert.equal(f.care().task, task)
    f.see([passed, failed, fresh], { head: 'd'.repeat(40) })
    assert.notEqual(f.care().task, task, 'a new commit starts one')
  }
})

test('a poll that GitHub refuses halfway keeps the last complete list', async (t) => {
  const f = await setup(t)
  const run = (check: RequiredCheck) => ({ ...check, required: true })
  Object.assign(f.state, { providerId: 'P1', repositoryId: 'R1', ci: 'FAILURE', failed: ['Unit'] })
  Object.assign(f.state, { checks: [run(passed), run(failed)] })
  f.see([passed, failed, fresh])
  await f.report('waiting', 'tests', 'A database for the unit tests')
  f.p.run('update watch_repair_rounds set missing=null,given=null')
  const { task } = f.care()
  await f.poll()
  const { requiredChecks } = JSON.parse(f.p.one('select snapshot from github_watches').snapshot)
  assert.equal(requiredChecks.complete, false)
  assert.deepEqual(
    requiredChecks.checks.map((check: RequiredCheck) => [check.name, check.state]),
    [
      ['Lint', 'SUCCESS'],
      ['Policy', 'EXPECTED'],
      ['Unit', 'FAILURE'],
    ],
  )
  assert.equal(f.care().task, task)
})

test('what is kept of the rules never makes a pull request mergeable', () => {
  const s = { head: 'a'.repeat(40), baseBranch: 'main' }
  const list = (checks: RequiredCheck[], complete: boolean, change: object = {}) => ({
    ...{ head: s.head, base: 'main', checkedAt: 0, complete, checks, workflows: [] },
    ...change,
  })
  const workflows = [{ path: 'policy.yml', source: 7, ref: 'main', state: 'SUCCESS' }]
  const good = list([{ name: 'Lint', state: 'SUCCESS' }, fresh], true, { workflows })
  const kept = keepRequired(list([passed], false), good, s)!
  assert.deepEqual(
    [kept.complete, kept.checks, kept.workflows],
    [false, [{ name: 'Lint', state: 'SUCCESS' }, fresh], workflows],
  )
  assert.deepEqual(keepRequired(list([passed], false), kept, s)!.checks, kept.checks, 'a second refusal keeps it too')
  assert.equal(keepRequired(undefined, good, s)!.complete, false)
  const whole = list([passed], true)
  assert.equal(keepRequired(whole, good, s), whole, 'a complete list replaces it')
  for (const other of [
    { ...s, head: 'b'.repeat(40) },
    { ...s, baseBranch: 'dev' },
  ])
    assert.deepEqual(keepRequired(list([passed], false), good, other)!.checks, [passed])
  assert.deepEqual(keepRequired(list([passed], false), list([fresh], false), s)!.checks, [passed])
})
