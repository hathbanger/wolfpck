import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { liveGithubIssues } from '../runtime/ceremony-services.ts'
import { Pack } from '../runtime/store.ts'
import { KitError, toolOutput } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke, ownerPrincipal, prInterfaceAllowed } from '../runtime/toolkit/host.ts'
import { hostPathExecutable } from '../runtime/toolkit/host-executable.ts'
import { startPullRequestWatch } from '../runtime/apps/runtime.ts'
import { repositoryProvider } from '../runtime/toolkit/github-repository.ts'
import { runPrTool, type RunTool } from '../runtime/toolkit/pr-tool.ts'
import { noteLimitHit, noteMergeTried, restartLimits } from '../runtime/apps/repair-restarts.ts'
import { careRecord, recordUnreportedCare } from '../runtime/apps/watch-care.ts'
import { migrations } from '../runtime/migrations.ts'
import { retryPullRequestCare } from '../runtime/watch-controls.ts'
import { dispatchWatch, manageWatches, packPullRequestWatches, runWatchCheck } from '../runtime/github-watches.ts'

const tip = (n: number) => n.toString(16).padStart(40, '0')

function pack(t: { after: (fn: () => void) => void }, agents = 1) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-restarts-')))
  const p = new Pack(path, randomUUID(), 'Restarts')
  t.after(() => {
    p.db.close()
    rmSync(path, { recursive: true, force: true })
  })
  const members = Array.from({ length: agents }, (_, n) => {
    const thread = p.agent('Watcher ' + n, 'Watches PRs', 'W', { provider: 'ollama', model: 'fixture' })
    return p.one('select owner from threads where id=?', thread).owner as string
  })
  return { p, members }
}

async function pull(p: Pack, member: string, number: number, change: Record<string, unknown> = {}) {
  const url = 'https://github.com/org/repo/pull/' + number
  const tracking = {
    ci: 'SUCCESS',
    draft: false,
    head: 'a'.repeat(40),
    baseTip: tip(1),
    linked: [],
    review: '',
    reviews: 0,
    comments: 0,
    mergeable: 'CONFLICTING',
    failed: [] as string[],
    assignees: [],
    threads: 0,
    latestInline: null,
    checks: [] as object[],
    ...change,
  }
  const lookup = async () => ({
    configuredRepository: 'org/repo',
    issues: [
      {
        number,
        url,
        kind: 'pull_request',
        title: 'PR ' + number,
        labels: [],
        state: 'OPEN',
        baseBranch: 'main',
        tracking,
      },
    ],
  })
  const read: typeof invoke = async (_p, principal) => {
    principal.guard()
    return {
      id: randomUUID(),
      outcome: 'ok',
      summary: 'OK',
      data: await lookup(),
      provenance: [],
      artifacts: [],
      next: null,
    }
  }
  const c = ownerPrincipal(p, member)
  await manageWatches(p, c, { action: 'start', target: url, care: true }, lookup, c.guard)
  const watch = p.one('select id from github_watches where url=?', url).id as string
  const job = () => p.one('select t.* from tasks t join watch_care c on c.task=t.id where c.watch=?', watch)
  const jobs = () => p.one('select count(*) n from watch_care_jobs where watch=?', watch).n as number
  const report = async (missing?: string, disposition = 'waiting', dependency = 'A merge by hand') => {
    const { id, root } = job()
    await manageWatches(
      p,
      { ...c, root, care: { task: id, watch, url } },
      {
        action: 'report',
        target: url,
        disposition,
        note: 'Not merged.',
        ...(dependency && { dependency }),
        missing,
      },
      lookup,
      c.guard,
    )
    p.run("update tasks set state='completed' where id=?", id)
  }
  const poll = async (change: Partial<typeof tracking> & Record<string, unknown> = {}, expire = true) => {
    Object.assign(tracking, change)
    if (expire) p.run('update watch_care set next_work=0 where watch=?', watch)
    const task = dispatchWatch(p, Date.now(), watch)
    assert.ok(task)
    p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), task)
    await runWatchCheck(p, p.one('select * from tasks where id=?', task), new AbortController().signal, read)
  }
  const age = (ms: number) =>
    p.run(
      'update watch_repair_rounds set started=started-? where task in (select task from watch_care_jobs where watch=?)',
      ms,
      watch,
    )
  const summary = () => packPullRequestWatches(p).watches.find((row) => row.id === watch)!.care!.summary
  return { watch, job, jobs, report, poll, age, summary }
}

test('a held conflict repair starts once when the target branch moves', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  assert.equal(f.jobs(), 1)
  await f.report('checkout')
  await f.poll()
  assert.equal(f.jobs(), 1, 'nothing changed')
  await f.poll({ baseTip: tip(2) })
  assert.equal(f.jobs(), 2)
  assert.match(f.job().input, new RegExp('target branch moved to ' + tip(2)))
  await f.report('checkout')
  await f.poll()
  assert.equal(f.jobs(), 2, 'the same target does not start it again')
})

test('uncertain conflict polls retain the hold and one confirmed target move restarts the repair', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('checkout')
  await f.poll({ mergeable: 'UNKNOWN' })
  await f.poll({ mergeable: 'CONFLICTING' })
  await f.poll({ mergeable: 'UNKNOWN', baseTip: tip(2) })
  assert.equal(f.jobs(), 1)
  assert.equal(p.one('select count(*) n from watch_conflict_holds').n, 1)
  await f.poll({ mergeable: 'CONFLICTING' })
  assert.equal(f.jobs(), 2)
  assert.equal(p.one('select restart from watch_repair_rounds where task=?', f.job().id).restart, 'target:' + tip(2))
  assert.equal(p.one('select count(*) n from watch_repair_evidence').n, 2)
  await f.report('checkout')
  await f.poll()
  assert.equal(f.jobs(), 2)
})

test('a person hold without a dependency survives recalculation and an unavailable Fix anyway', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  const revision = () => packPullRequestWatches(p).watches.find((row) => row.id === f.watch)!.controlRevision!
  await f.report('person', 'waiting', '')
  await f.poll({ mergeable: 'UNKNOWN' })
  assert.equal(JSON.parse(p.one('select snapshot from github_watches').snapshot).mergeable, 'UNKNOWN')
  assert.throws(() => retryPullRequestCare(p, f.watch, revision(), true), /GitHub is recalculating/)
  assert.match(f.summary(), /On hold until a person acts/)
  await f.poll({ mergeable: 'CONFLICTING' })
  assert.equal(f.jobs(), 1)
  assert.equal(retryPullRequestCare(p, f.watch, revision(), true), true)
  assert.equal(f.jobs(), 2)
  assert.match(f.job().input, /saw that hold and chose to continue/)
})

test('recalculating a conflict preserves a person hold after comparing failing checks', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('checks')
  await f.poll({ failed: ['unit'], ci: 'FAILURE' })
  for (let i = 0; i < 2; i++) {
    await f.report('checks', 'waiting', '')
    await f.poll()
  }
  assert.equal(careRecord(p, f.watch).strategy, 'compare')
  await f.report('person')
  const before = f.jobs()
  await f.poll({ mergeable: 'UNKNOWN' })
  await f.poll({ mergeable: 'CONFLICTING' })
  assert.equal(f.jobs(), before)
  assert.match(f.summary(), /On hold/)
})

test('recalculating a conflict preserves the timer and attempts for an ordinary repair', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('other', 'waiting', '')
  const before = careRecord(p, f.watch)
  await f.poll({ mergeable: 'UNKNOWN' }, false)
  await f.poll({ mergeable: 'CONFLICTING' }, false)
  assert.equal(f.jobs(), 1)
  assert.deepEqual(careRecord(p, f.watch), before)
  await f.poll()
  assert.equal(careRecord(p, f.watch).attempts, 2)
})

test('a new ability can restart failing checks while the conflict is uncertain', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('checks')
  await f.poll({ failed: ['unit'], ci: 'FAILURE' })
  await f.report('tests')
  p.run('update watch_repair_rounds set ability=0 where task=?', f.job().id)
  await f.poll({ mergeable: 'UNKNOWN' })
  const round = f.job()
  assert.match(p.one('select restart from watch_repair_rounds where task=?', round.id).restart, /^ability:tests:/)
  assert.doesNotMatch(round.input, /merge conflicts/)
  assert.equal(p.one('select count(*) n from watch_conflict_holds').n, 0)
  await f.report('tests')
  await f.poll({ mergeable: 'CONFLICTING' })
  assert.equal(f.job().id, round.id)
})

const check = (name: string, state: string, run: number, appId = 1) => ({
  name,
  appId,
  state,
  url: 'https://github.com/org/repo/actions/runs/' + run + '/job/1',
})
const observed = (...checks: ReturnType<typeof check>[]) => {
  const failed = checks.filter(({ state }) => state === 'FAILURE').map(({ name }) => name)
  const ci = failed.length ? 'FAILURE' : checks.some(({ state }) => state === 'IN_PROGRESS') ? 'PENDING' : 'SUCCESS'
  return { ci, failed, checks, requiredChecks: { complete: true, checks } }
}
const failing = (name: string, run: number) => observed(check(name, 'FAILURE', run))
const held = async (t: Parameters<typeof pack>[0], missing: string, change = {}) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1, { ...failing('unit', 1), ...change })
  await f.report(missing)
  await f.poll()
  assert.equal(f.jobs(), 1)
  return { p, f }
}

for (const missing of ['checkout', 'edit', 'tests'])
  test(`a check that ran again or changed does not release a repair that lacks: ${missing}`, async (t) => {
    const { f } = await held(t, missing)
    await f.poll(failing('unit', 2))
    await f.poll(observed(check('unit', 'IN_PROGRESS', 3)))
    await f.poll(observed(check('unit', 'SUCCESS', 3)))
    await f.poll(failing('unit', 4))
    await f.poll({ mergeable: 'UNKNOWN' })
    await f.poll({ mergeable: 'CONFLICTING' })
    assert.equal(f.jobs(), 1)
  })

for (const missing of ['checks', 'access'])
  test(`a changed check still starts a repair again that lacks: ${missing}`, async (t) => {
    const { f } = await held(t, missing)
    await f.poll(failing('unit', 2))
    assert.equal(f.jobs(), 2)
  })

test('a check that fails for the first time releases an obstacle, once', async (t) => {
  const { f } = await held(t, 'tests', observed(check('unit', 'FAILURE', 1), check('types', 'IN_PROGRESS', 1)))
  await f.poll(observed(check('unit', 'FAILURE', 2), check('types', 'SUCCESS', 1)))
  assert.equal(f.jobs(), 1, 'pending checks that pass bring nothing to fix')
  await f.poll(observed(check('unit', 'FAILURE', 2), check('types', 'FAILURE', 2)))
  assert.equal(f.jobs(), 2)
  await f.report('tests')
  await f.poll(observed(check('unit', 'FAILURE', 3), check('types', 'FAILURE', 3)))
  assert.equal(f.jobs(), 2, 'the second repair was given both')
  await f.poll(observed(check('unit', 'FAILURE', 3), check('types', 'FAILURE', 3), check('types', 'FAILURE', 3, 2)))
  assert.equal(f.jobs(), 3, 'another app’s check with that name is another check')
})

test('a check that was running again when a repair started is still known from the one before', async (t) => {
  const { f } = await held(t, 'tests')
  await f.poll(observed(check('unit', 'IN_PROGRESS', 2), check('types', 'FAILURE', 1)))
  assert.equal(f.jobs(), 2)
  await f.report('tests')
  await f.poll(observed(check('unit', 'FAILURE', 2), check('types', 'FAILURE', 1)))
  assert.equal(f.jobs(), 2)
})

test('a new commit releases an obstacle', async (t) => {
  const { f } = await held(t, 'tests')
  await f.poll({ head: 'b'.repeat(40) })
  assert.equal(f.jobs(), 2)
})

test('new feedback releases an obstacle, and feedback that was settled does not', async (t) => {
  const thread = (id: string, activity: string) => ({
    id,
    activity,
    path: 'a.ts',
    url: 'https://github.com/org/repo/pull/1#discussion_r' + id,
    reviewer: false,
  })
  const both = [thread('1', 'a'), thread('2', 'a')]
  const { f } = await held(t, 'tests', { threads: 2, openThreads: both })
  await f.poll({ ...failing('unit', 2), threads: 1, openThreads: both.slice(1) })
  assert.equal(f.jobs(), 1, 'one thread was resolved')
  await f.poll({ openThreads: [thread('2', 'b')] })
  assert.equal(f.jobs(), 2, 'someone wrote in the other')
  await f.report('tests')
  await f.poll({ threads: 2, openThreads: [thread('2', 'b'), thread('3', 'a')] })
  assert.equal(f.jobs(), 3, 'a new thread')
  await f.report('tests')
  await f.poll({ ...failing('unit', 4), review: 'CHANGES_REQUESTED' })
  assert.equal(f.jobs(), 4, 'a reviewer asked for changes')
})

test('a raised ability releases an obstacle after its checks changed', async (t) => {
  const { p, f } = await held(t, 'tests')
  await f.poll(failing('unit', 2))
  p.run('update watch_repair_rounds set ability=0')
  await f.poll(failing('unit', 3))
  assert.equal(f.jobs(), 2)
  assert.match(p.one('select restart from watch_repair_rounds where task=?', f.job().id).restart, /^ability:tests:/)
})

test('a new conflict releases an obstacle', async (t) => {
  const { f } = await held(t, 'tests', { mergeable: 'MERGEABLE' })
  await f.poll(failing('unit', 2))
  assert.equal(f.jobs(), 1)
  await f.poll({ mergeable: 'CONFLICTING', baseTip: tip(2) })
  assert.equal(f.jobs(), 2)
  assert.match(f.job().input, /merge conflicts/)
})

test('a conflict that went away releases the checkout that could not merge it', async (t) => {
  const { f } = await held(t, 'checkout')
  await f.poll({ mergeable: 'MERGEABLE' })
  assert.equal(f.jobs(), 2)
  assert.doesNotMatch(f.job().input, /merge conflicts/)
})

test('a moved target releases a checkout that could not merge, not a missing place to run tests', async (t) => {
  const checkout = await held(t, 'checkout')
  await checkout.f.poll({ ...failing('unit', 2), baseTip: tip(2) })
  assert.equal(checkout.f.jobs(), 2)
  const tests = await held(t, 'tests')
  await tests.f.poll({ ...failing('unit', 2), baseTip: tip(2) })
  assert.equal(tests.f.jobs(), 1)
  assert.match(tests.f.summary(), /^Needs a place to run its tests/)
})

// A queued repair that begins, reads the pull request and ends. Each call leaves a row, as the real tools do.
const working = (p: Pack, f: Awaited<ReturnType<typeof pull>>, member: string) => {
  const url = 'https://github.com/org/repo/pull/1'
  const { id: task, root, thread } = f.job()
  let run = '',
    at = Date.now()
  const call = () =>
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,'',?,?,?,'github.issues','','',?,?,'ok')`,
      randomUUID(),
      member,
      thread,
      run,
      root,
      (at = Math.max(at + 5, Date.now() + 5)),
      at,
    )
  const begin = () => {
    p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
    run = randomUUID()
    p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, thread, task)
  }
  const status = async (checks: ReturnType<typeof check>[]) => {
    const c = { ...ownerPrincipal(p, member), actor: 'agent' as const, root, run, care: { task, watch: f.watch, url } }
    const read: RunTool = async () => {
      const seen = followed(url, 'a'.repeat(40))
      return receipt({ issues: [{ ...seen, tracking: { ...seen.tracking, checks } }] })
    }
    const answer = await runPrTool(p, c, { pr: url, action: 'status' }, () => {}, read)
    assert.equal(answer.outcome, 'ok', answer.summary)
    return (answer.data as { text: string }).text
  }
  const merge = (target: string) => noteMergeTried(p, task, run, 'a'.repeat(40), target, true)
  return { begin, call, status, merge }
}
const queued = async (t: Parameters<typeof pack>[0], ...checks: ReturnType<typeof check>[]) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1, observed(...checks))
  return { p, f, w: working(p, f, members[0]) }
}

test('a target that moved in the queue is no news to a repair that merged the new one', async (t) => {
  const { p, f, w } = await queued(t, check('unit', 'FAILURE', 1))
  await f.poll({ baseTip: tip(2) })
  w.begin()
  w.merge(tip(2))
  w.call()
  await f.report('checkout')
  await f.poll()
  assert.equal(f.jobs(), 1)
  await f.poll({ baseTip: tip(3) })
  assert.equal(f.jobs(), 2, 'a later move is')
  assert.equal(p.one('select restart from watch_repair_rounds where task=?', f.job().id).restart, 'target:' + tip(3))
})

test('a target that moves while a repair works releases it, and so does one it never tried to merge', async (t) => {
  const during = await queued(t, check('unit', 'FAILURE', 1))
  during.w.begin()
  during.w.merge(tip(1))
  during.w.call()
  await during.f.poll({ baseTip: tip(2) })
  await during.f.report('checkout')
  await during.f.poll()
  assert.equal(during.f.jobs(), 2)
  const untried = await queued(t, check('unit', 'FAILURE', 1))
  await untried.f.poll({ baseTip: tip(2) })
  untried.w.begin()
  await untried.w.status([check('unit', 'FAILURE', 1)])
  untried.w.call()
  await untried.f.report('checkout')
  await untried.f.poll()
  assert.equal(untried.f.jobs(), 2)
})

test('a check that failed in the queue is no news once the repair was shown it, and is if it was not', async (t) => {
  for (const shown of [true, false]) {
    const { f, w } = await queued(t, check('unit', 'FAILURE', 1), check('types', 'IN_PROGRESS', 1))
    const now = [check('unit', 'FAILURE', 1), check('types', 'FAILURE', 2)]
    await f.poll(observed(...now))
    w.begin()
    if (shown) assert.match(await w.status(now), /Failing checks:[^]*types/)
    w.call()
    await f.report('tests')
    await f.poll()
    assert.equal(f.jobs(), shown ? 1 : 2)
  }
})

test('a repair that goes on after a restart keeps what it began with', async (t) => {
  const { f, w } = await queued(
    t,
    check('unit', 'FAILURE', 1),
    check('types', 'IN_PROGRESS', 1),
    check('lint', 'IN_PROGRESS', 1),
  )
  const first = [check('unit', 'FAILURE', 1), check('types', 'FAILURE', 1), check('lint', 'IN_PROGRESS', 1)]
  await f.poll(observed(...first))
  w.begin()
  await w.status(first)
  w.call()
  w.begin()
  const later = [...first.slice(0, 2), check('lint', 'FAILURE', 1)]
  await w.status(later)
  w.call()
  await f.report('tests')
  await f.poll(observed(...first))
  assert.equal(f.jobs(), 1, 'the first status still counts')
  await f.poll(observed(...later))
  assert.equal(f.jobs(), 2, 'lint failed after it began')
})

test('an answer the server never delivered does not count, and the next run’s does', async (t) => {
  for (const again of [false, true]) {
    const { f, w } = await queued(t, check('unit', 'FAILURE', 1), check('types', 'IN_PROGRESS', 1))
    const now = [check('unit', 'FAILURE', 1), check('types', 'FAILURE', 1)]
    await f.poll({ ...observed(...now), baseTip: tip(2) })
    w.begin()
    await w.status(now)
    w.merge(tip(2))
    w.begin()
    if (again) {
      await w.status(now)
      w.merge(tip(2))
    }
    w.call()
    await f.report('checkout')
    await f.poll()
    assert.equal(f.jobs(), again ? 1 : 2)
  }
})

test('the owner can start a repair past its obstacle', async (t) => {
  const { p, f } = await held(t, 'tests')
  await f.poll(failing('unit', 2))
  assert.equal(f.jobs(), 1)
  const { controlRevision } = packPullRequestWatches(p).watches.find((row) => row.id === f.watch)!
  assert.equal(retryPullRequestCare(p, f.watch, controlRevision!), true)
  assert.equal(f.jobs(), 2)
})

test('a repair from before feedback was saved with it still starts again when a check changes', async (t) => {
  const { p, f } = await held(t, 'tests')
  p.run('update watch_repair_rounds set given=null')
  await f.poll(failing('unit', 2))
  assert.equal(f.jobs(), 2)
})

const pullRequestItem = {
  __typename: 'PullRequest',
  id: 'PR_1',
  number: 1,
  title: 'PR 1',
  prState: 'OPEN',
  updatedAt: '2026-12-30T00:00:00Z',
  url: 'https://github.com/org/repo/pull/1',
  author: { login: 'ada', __typename: 'User' },
  baseRefName: 'main',
  headRefOid: 'a'.repeat(40),
  baseRef: { target: { oid: tip(2) } },
  mergeable: 'CONFLICTING',
  isDraft: false,
  body: '',
  labels: { nodes: [] },
  assignees: { nodes: [] },
  comments: { totalCount: 0, nodes: [] },
  reviews: { totalCount: 0, nodes: [] },
  reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
  commits: { nodes: [{ commit: { oid: 'a'.repeat(40), statusCheckRollup: null } }] },
}

test('a GitHub read tells a watch where the target branch is', async () => {
  const read = await liveGithubIssues(
    'org/repo',
    undefined,
    1,
    AbortSignal.timeout(5000),
    undefined,
    'issue',
    false,
    false,
    undefined,
    async () => ({
      data: { repository: { id: 'R_1', nameWithOwner: 'org/repo', homepageUrl: null, item: pullRequestItem } },
    }),
  )
  // Tools only pass on what their output names.
  const seen = toolOutput('github.issues').parse({
    ...read,
    repository: read.canonical,
    configuredRepository: read.canonical,
    tracker: read.canonical,
    homepage: '',
    checkedAt: Date.now(),
  }) as {
    issues: { tracking: { baseTip: string } }[]
  }
  assert.equal(seen.issues[0].tracking.baseTip, tip(2))
})

test('a waiting report has to say what is missing', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await assert.rejects(f.report(), /missing field/)
  assert.equal(p.one('select disposition from watch_care').disposition, null)
})

test('a hold by a person survives a moved target and a changed ability', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('person')
  p.run('update watch_repair_rounds set ability=0')
  await f.poll({ baseTip: tip(2) })
  await f.poll({ baseTip: tip(3) })
  assert.equal(f.jobs(), 1)
  assert.match(f.summary(), /^On hold: A merge by hand/)
})

test('a repair held under an older ability starts once, without a target move', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('tests')
  await f.poll()
  assert.equal(f.jobs(), 1)
  p.run('update watch_repair_rounds set ability=0')
  await f.poll()
  assert.equal(f.jobs(), 2)
  await f.report('tests')
  await f.poll()
  assert.equal(f.jobs(), 2)
})

const receipt = (data: Record<string, unknown>) => ({
  id: randomUUID(),
  outcome: 'ok' as const,
  summary: 'OK',
  data,
  provenance: [],
  artifacts: [],
  next: null,
})
const followed = (url: string, head: string) => ({
  number: 1,
  kind: 'pull_request',
  url,
  title: 'PR 1',
  state: 'OPEN',
  baseBranch: 'main',
  tracking: {
    head,
    draft: false,
    ci: 'SUCCESS',
    review: '',
    mergeable: 'CONFLICTING',
    failed: [],
    checks: [] as object[],
    threads: 1,
    threadExamples: [
      {
        path: 'src/a.ts',
        line: 3,
        url: url + '#discussion_r11',
        threadId: 'T_1',
        excerpt: 'Null?',
        author: 'sam',
        outdated: false,
      },
    ],
  },
})
const forget = (p: Pack) =>
  p.run("update watch_repair_rounds set missing=null,ability=null,target=null,dependency='The design review'")

test('an older repair is sorted once by a job that only reads, then gets its try through the queue', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('other')
  forget(p)
  await f.poll()
  assert.equal(f.jobs(), 2)
  const sorting = f.job()
  assert.match(sorting.input, /The design review/)
  assert.ok(sorting.input.length < 1000)
  assert.equal(p.one('select read_only_scope from roots where id=?', sorting.root).read_only_scope, 'task')
  await assert.rejects(f.report('edit', 'handled'), /only finds out what is missing/)
  await f.report('edit')
  await f.poll()
  assert.equal(f.jobs(), 3)
  assert.match(f.job().input, /Nobody has this pull request on hold/)
  assert.equal(p.one('select read_only_scope from roots where id=?', f.job().root).read_only_scope, null)
  await f.report('edit')
  await f.poll()
  assert.equal(f.jobs(), 3)
  assert.equal(careRecord(p, f.watch).restarts, 1, 'sorting is not one of the tries')
})

test('a sorting job cannot push, comment or resolve a thread', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('other')
  forget(p)
  await f.poll()
  const job = f.job()
  const segment = randomUUID()
  p.run(
    'insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',
    segment,
    job.thread,
    job.id,
    '{}',
    '{}',
  )
  p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), job.id)
  const c = agentPrincipal(p, f.job(), segment)
  assert.equal(c.care?.task, job.id)
  const target = 'https://github.com/org/repo/pull/1'
  const revision = 'a'.repeat(40)
  for (const [tool, input] of [
    [
      'github.pull_request',
      { action: 'update', target, revision, title: 'Fix it', edits: [{ path: 'src/a.ts', before: 'a', after: 'b' }] },
    ],
    [
      'github.pull_request',
      { action: 'check', target, revision, edits: [{ path: 'src/a.ts', before: 'a', after: 'b' }] },
    ],
    ['github.issue_update', { action: 'comment', target, body: 'Looking into it.' }],
    ['github.issue_update', { action: 'resolve_thread', target, threadId: 'PRRT_1' }],
  ] as const) {
    const result = await invoke(p, c, tool, input)
    assert.equal(result.outcome, 'denied', tool + ' ' + input.action + ': ' + result.summary)
    assert.match(result.summary, /Use an inspection action/, tool + ' ' + input.action)
  }
  const seen: RunTool = async (tool, input) =>
    tool === 'github.issues' ? receipt({ issues: [followed(target, revision)] }) : invoke(p, c, tool, input)
  const pr = (input: Record<string, unknown>) => runPrTool(p, c, { pr: target, ...input }, () => {}, seen)
  assert.equal((await pr({ action: 'status' })).outcome, 'ok')
  for (const input of [
    { action: 'try', edits: [{ path: 'src/a.ts', before: 'a', after: 'b' }] },
    { action: 'push', format: true, title: 'Fix it' },
    { action: 'reply', comment: 1, body: 'Looking into it.' },
    { action: 'reply', comment: 1, resolve: true },
  ]) {
    const result = await pr(input)
    assert.equal(result.outcome, 'denied', 'github.pr ' + JSON.stringify(input) + ': ' + result.summary)
    assert.match(result.summary, /Use an inspection action|unavailable in this assignment/)
  }
  assert.equal(prInterfaceAllowed(c, 'github.pr_update'), false)
  const repair = { ...c, readOnlyScope: undefined }
  assert.equal(prInterfaceAllowed(repair, 'github.pr_update'), true, 'the read-only limit is what withholds it')
})

test('a hold found by sorting stands when the target moves afterwards', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('other')
  forget(p)
  await f.poll()
  await f.report('person')
  f.age(30 * 24 * 3600000)
  await f.poll({ baseTip: tip(2) })
  await f.poll({ baseTip: tip(3) })
  assert.equal(f.jobs(), 2)
  assert.match(f.summary(), /^On hold: A merge by hand/)
})

test('sorting that ends without an answer is not repeated and the row says so', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('other')
  forget(p)
  await f.poll()
  const { id } = f.job()
  p.run("update tasks set state='blocked' where id=?", id)
  recordUnreportedCare(p, id, 'The repair ended without recording an outcome.')
  await f.poll()
  await f.poll({ mergeable: 'UNKNOWN' })
  await f.poll({ mergeable: 'CONFLICTING', baseTip: tip(2) })
  assert.equal(f.jobs(), 2)
  assert.equal(f.summary(), 'Needs someone to see why the last repair stopped · The design review')
})

test('restarts are spaced, stop at the cap for a commit and then say what is needed', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('edit')
  let target = 2
  for (let n = 0; n < restartLimits.perHead; n++) {
    if (n) {
      await f.poll({ baseTip: tip(++target) })
      assert.equal(f.jobs(), n + 1, 'too soon after the last restart')
      f.age(restartLimits.spacing[n])
    }
    await f.poll({ baseTip: tip(++target) })
    assert.equal(f.jobs(), n + 2)
    await f.report('edit')
  }
  f.age(30 * 24 * 3600000)
  await f.poll({ baseTip: tip(++target) })
  assert.equal(f.jobs(), restartLimits.perHead + 1)
  assert.equal(f.summary(), 'Needs a change to a file the agent may not edit · A merge by hand')
  await f.poll({ head: 'b'.repeat(40) })
  assert.equal(f.jobs(), restartLimits.perHead + 2, 'a new commit starts fresh')
})

test('restarts go a few at a time, one for each agent', async (t) => {
  const { p, members } = pack(t, restartLimits.perPack + 1)
  const pulls = []
  for (let n = 0; n < members.length * 2; n++) {
    const f = await pull(p, members[n % members.length], n + 1)
    await f.report('checkout')
    pulls.push(f)
  }
  const waiting = () =>
    p.one("select count(*) n from watch_care_jobs j join tasks t on t.id=j.task where t.state='queued'").n
  const busiest = () =>
    p.one(
      "select max(n) n from (select count(*) n from watch_care_jobs j join tasks t on t.id=j.task where t.state='queued' group by t.owner)",
    ).n
  for (const f of pulls) await f.poll({ baseTip: tip(2) })
  assert.equal(waiting(), restartLimits.perPack)
  assert.equal(busiest(), restartLimits.perAgent)
  for (let round = 0; round < pulls.length; round++) {
    for (const f of pulls) if (f.job().state === 'queued') await f.report('checkout')
    for (const f of pulls) await f.poll()
    assert.ok(waiting() <= restartLimits.perPack)
  }
  assert.deepEqual(
    pulls.map((f) => f.jobs()),
    pulls.map(() => 2),
    'every held repair got its turn, once',
  )
})

test('GitHub recalculating a conflict on one commit starts no job', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  await f.report('checks')
  await f.poll({ failed: ['unit'], ci: 'FAILURE' })
  await f.report('checks')
  const before = f.jobs()
  for (const mergeable of ['UNKNOWN', 'CONFLICTING', 'UNKNOWN', 'UNKNOWN', 'CONFLICTING']) await f.poll({ mergeable })
  assert.equal(f.jobs(), before)
  assert.equal(JSON.parse(p.one('select snapshot from github_watches').snapshot).mergeable, 'CONFLICTING')
  await f.poll({ mergeable: 'MERGEABLE' })
  assert.equal(f.jobs(), before + 1, 'a real answer still counts')
  await f.poll({ mergeable: 'UNKNOWN', head: 'b'.repeat(40) })
  assert.equal(
    JSON.parse(p.one('select snapshot from github_watches').snapshot).mergeable,
    'UNKNOWN',
    'a new commit has no known answer',
  )
})

const minute = 60_000
/** The next job to start while GitHub refuses requests. */
const claimAtLimit = (p: Pack) =>
  p.claim(undefined, undefined, undefined, undefined, undefined, undefined, undefined, false)?.id
/** Lets the limit that refused these repairs reset, as if that had been some time ago. */
const reset = (p: Pack) =>
  p.run('update watch_repair_rounds set limited_until=? where limited_until is not null', Date.now() - 1)

for (const missing of ['access', 'checks', 'tests'])
  test(`a repair that stopped at GitHub's request limit gets one more try after the reset (${missing})`, async (t) => {
    const { p, members } = pack(t)
    const f = await pull(p, members[0], 1)
    noteLimitHit(p, f.job().id, Date.now() + 20 * minute)
    await f.report(missing)
    await f.poll()
    assert.equal(f.jobs(), 1, 'not before the time GitHub gave')
    assert.match(f.summary(), /^Stopped at GitHub's request limit · tries again after /)
    reset(p)
    // The time GitHub gave decides, not the longer waits between ordinary tries.
    p.run('update watch_care set next_work=?', Date.now() + 6 * 3600_000)
    await f.poll({}, false)
    assert.equal(f.jobs(), 2)
    assert.match(f.job().input, /That limit has been reset since/)
    await f.report(missing)
    f.age(30 * 24 * 3600_000)
    await f.poll()
    assert.equal(f.jobs(), 2, 'once')
  })

test('a call that GitHub refuses at its limit is recorded with the repair that made it', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  const { id, thread } = f.job()
  p.run("insert into segments(id,thread,task,binding,manifest) values('run',?,?,'{}','{}')", thread, id)
  p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), id)
  // The homebase is only identified, never read: the remote is fake.
  p.run("update pack_workspace set homebase='/usr/share', location='local' where id=1")
  const until = Date.now() + 20 * minute
  const refused = {
    ...repositoryProvider,
    resolveRemotes: async () => [{ name: 'origin', github: 'org/repo' }] as never,
    connect: async () => async () => {
      throw Object.assign(new KitError('limited', 'GitHub is temporarily refusing requests.'), { githubLimit: until })
    },
  }
  const input = { action: 'branches' }
  const c = agentPrincipal(p, f.job(), 'run')
  const result = await invoke(p, c, 'github.repository', input, undefined, undefined, false, undefined, refused)
  assert.equal(result.outcome, 'limited', result.summary)
  assert.equal(p.one('select limited_until from watch_repair_rounds where task=?', id).limited_until, until)
})

test('a repair that names no dependency says when its ordinary wait ends, not that the reset starts it', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const next = Date.now() + 3 * 3600_000
  noteLimitHit(p, f.job().id, Date.now() + 20 * minute)
  await f.report('access', 'waiting', '')
  p.run('update watch_care set next_work=?', next)
  const due = "Stopped at GitHub's request limit · next try due by " + clock(next)
  assert.equal(f.summary(), due)
  reset(p)
  await f.poll({}, false)
  assert.equal(f.jobs(), 1, 'the reset does not start it')
  assert.equal(f.summary(), due)
  await f.poll()
  assert.equal(f.jobs(), 2)
})

test('a repair that a person asks for does not wait for the limit, and one that Wolfpack starts does', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  const asked = () => p.one('select asked from watch_repair_rounds where task=?', f.job().id).asked
  assert.equal(asked(), 0, 'automatic watches start with the rights of the owner as well')
  assert.equal(claimAtLimit(p), undefined)
  const { controlRevision } = packPullRequestWatches(p).watches.find((row) => row.id === f.watch)!
  const job = f.job().id
  assert.equal(retryPullRequestCare(p, f.watch, 'other'), false)
  assert.equal(asked(), 0)
  assert.equal(retryPullRequestCare(p, f.watch, controlRevision!), true)
  assert.deepEqual([asked(), f.job().id, f.jobs()], [1, job, 1], 'the same repair keeps its place')
  assert.throws(() => retryPullRequestCare(p, f.watch, controlRevision!), /already working/)
  assert.equal(claimAtLimit(p), job)
})

test('a watch that a person adds with repairs starts its repair while the limit holds', async (t) => {
  const { p, members } = pack(t)
  const bin = mkdtempSync(join(homedir(), '.wolfpack-watch-fixture-'))
  const before = process.env.PATH
  t.after(() => {
    process.env.PATH = before
    rmSync(bin, { recursive: true, force: true })
  })
  const gh = join(bin, 'gh')
  const data = { repository: { id: 'R_1', nameWithOwner: 'org/repo', homepageUrl: null, item: pullRequestItem } }
  writeFileSync(join(bin, 'answer'), 'HTTP/2.0 200 OK\r\n\r\n' + JSON.stringify({ data }))
  writeFileSync(gh, '#!/bin/sh\n/bin/cat "$(dirname "$0")/answer"\n', { mode: 0o700 })
  process.env.PATH = bin + ':' + before
  if (hostPathExecutable(['gh']) !== gh) return t.skip('The home directory cannot hold a trusted stand-in for gh.')
  // A homebase cannot be in a hidden folder.
  const homebase = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-homebase-')))
  t.after(() => rmSync(homebase, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', homebase])
  execFileSync('git', ['-C', homebase, 'remote', 'add', 'origin', 'https://github.com/org/repo.git'])
  p.run("update pack_workspace set homebase=?, location='local' where id=1", homebase)
  const started = await startPullRequestWatch(p, {
    target: 'https://github.com/org/repo/pull/1',
    watcher: members[0],
    requestId: randomUUID(),
  })
  const { task } = p.one('select task from watch_care where watch=?', started.watchId)
  assert.ok(task)
  assert.equal(claimAtLimit(p), task)
})

test('a repair that outlasted the limit, or that a person holds, did not stop at it', async (t) => {
  const { p, members } = pack(t)
  const f = await pull(p, members[0], 1)
  noteLimitHit(p, f.job().id, Date.now() - 1)
  await f.report('access')
  await f.poll()
  assert.equal(f.jobs(), 1)
  const other = await pull(p, members[0], 2)
  noteLimitHit(p, other.job().id, Date.now() + minute)
  await other.report('person')
  reset(p)
  await other.poll()
  assert.equal(other.jobs(), 1)
  assert.match(other.summary(), /^On hold/)
})

test('repairs that stopped at one limit do not all start at its reset', async (t) => {
  const { p, members } = pack(t, restartLimits.perPack + 1)
  const pulls: Awaited<ReturnType<typeof pull>>[] = []
  for (let n = 0; n < members.length * 2; n++) {
    const f = await pull(p, members[n % members.length], n + 1)
    noteLimitHit(p, f.job().id, Date.now() + minute)
    await f.report('access')
    pulls.push(f)
  }
  reset(p)
  const started = () => pulls.filter((f) => f.jobs() === 2).length
  for (const f of pulls) await f.poll()
  assert.equal(started(), restartLimits.perPack)
  for (let round = 0; round < pulls.length; round++) {
    for (const f of pulls) if (f.job().state === 'queued') await f.report('access')
    for (const f of pulls) await f.poll()
  }
  assert.equal(started(), pulls.length)
})

test('an update finds the repairs that stopped at the limit before it was recorded', async (t) => {
  const { p, members } = pack(t)
  const calls = async (number: number, ...outcomes: string[]) => {
    const f = await pull(p, members[0], number)
    const { id, thread, root } = f.job()
    p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", 'run-' + number, thread, id)
    outcomes.forEach((outcome, n) =>
      p.run(
        `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,job_allowance)
          values(?,'agent',?,'',?,?,?,'github.pull_request','','',?,?,0)`,
        ...[randomUUID(), members[0], thread, 'run-' + number, root, 1000 + n, outcome],
      ),
    )
    await f.report('access')
    return f
  }
  const stopped = await calls(1, 'ok', 'limited')
  const recovered = await calls(2, 'limited', 'ok')
  const never = await calls(3, 'ok', 'failed')
  p.db.exec(
    'alter table watch_repair_rounds drop column limited_until; alter table watch_repair_rounds drop column asked',
  )
  migrations['repair-github-limit'].up(p)
  for (const f of [stopped, recovered, never]) await f.poll()
  assert.deepEqual([stopped.jobs(), recovered.jobs(), never.jobs()], [2, 1, 1])
})
