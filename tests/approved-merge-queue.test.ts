import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { observeCare } from '../runtime/apps/watch-care.ts'
import { holdsApprovedMerge } from '../runtime/apps/merge-queue.ts'
import { checkWatchMerge } from '../runtime/apps/watch-merge.ts'
import { manageWatches } from '../runtime/github-watches.ts'
import { recordReviewVerdict } from '../runtime/review-verdicts.ts'
import { sideHolding } from '../runtime/side-holds.ts'
import { stopSide } from '../runtime/side-sessions.ts'
import { wakeSides } from '../runtime/side-work.ts'
import { claimPush } from '../runtime/toolkit/side-tool.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { sideFixture } from './fixtures/side-session.ts'

const slug = 'org/repo'
const url = 'https://github.com/org/repo/pull/7'
const head = 'a'.repeat(40)
const remark = url + '#pullrequestreview-65'

/** An armed merge on a watch that a teammate holds. GitHub says everything it can say is ready. */
function armed(t: TestContext) {
  const f = sideFixture(t, ['Porter'])
  const { p } = f
  p.run("update pack_workspace set repository='org/repo' where id=1")
  p.run('insert into repository_review_opt_out values(?)', slug)
  const porter = p.one("select id from agents where name='Porter'").id as string
  const watch = randomUUID()
  const state: Row = {
    kind: 'pull_request',
    state: 'OPEN',
    title: 'Faster importer',
    head,
    baseBranch: 'main',
    providerId: 'pr7',
    repositoryId: 'repo',
    draft: false,
    ci: 'SUCCESS',
    failed: [],
    checks: [],
    labels: [],
    linked: [],
    assignees: [],
    reviews: 1,
    comments: 0,
    review: 'APPROVED',
    threads: 0,
    openThreads: [],
    coverage: 'Checks complete · Threads complete',
    mergeable: 'MERGEABLE',
    requiredChecks: { base: 'main', head, checkedAt: Date.now(), complete: true, checks: [], workflows: [] },
  }
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,7,?,'[]',?,'watching',1,0)`,
    watch,
    porter,
    f.pack.threads.Porter,
    slug,
    url,
    JSON.stringify(state),
  )
  p.run('insert into watch_care(watch) values(?)', watch)
  p.run("insert into watch_merge(watch,consent,base,detail) values(?,?,'main','Checking')", watch, randomUUID())
  const w = () => p.one('select * from github_watches where id=?', watch)
  const care = () =>
    p.one('select c.*,t.state from watch_care c left join tasks t on t.id=c.task where c.watch=?', watch)
  const writes: string[] = []
  const evidence = {
    pr: {
      id: 'pr7',
      number: 7,
      state: 'OPEN',
      isDraft: false,
      headRefOid: head,
      baseRefName: 'main',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'APPROVED',
    },
    repo: { id: 'repo', nameWithOwner: slug, squashMergeAllowed: true },
    ci: 'SUCCESS',
    contexts: [],
    latestReviews: [],
    reviewThreads: [],
    comments: [],
    requiredChecks: state.requiredChecks,
  }
  return {
    ...f,
    p,
    watch,
    state,
    evidence,
    wait: {
      action: 'wait',
      conditions: [{ on: 'pull_request', watch, changes: ['merged'] }],
      missing: 'The merge',
    },
    care,
    w,
    writes,
    /** A side quest takes the pull request. A follow-up that is already queued has not had its turn. */
    async take() {
      const queued = p.rows("select id from tasks where state='queued'").map(({ id }) => id)
      const all = JSON.stringify(queued)
      p.run("update tasks set state='blocked' where id in (select value from json_each(?))", all)
      const id = await f.start('Pull request 7 is merged', { subject: url })
      p.run("update tasks set state='queued' where id in (select value from json_each(?))", all)
      p.run('insert or ignore into watch_subscribers values(?,?)', watch, f.side(id).thread)
      return id
    },
    /** One check of GitHub, as the poller makes it. */
    observe(feedback?: string, change: Row = {}, resolved: string[] = []) {
      Object.assign(state, change)
      p.run('update github_watches set snapshot=? where id=?', JSON.stringify(state), watch)
      p.tx(() => observeCare(p, w(), state, feedback, new Set(resolved.map((link) => link.toLowerCase()))))
    },
    async merge() {
      const merged = await checkWatchMerge(
        p,
        ownerPrincipal(p, porter),
        w(),
        state as never,
        AbortSignal.timeout(5000),
        (async () => evidence) as never,
        (async () =>
          async (path: string, method = 'GET') => {
            if (method === 'GET')
              return {
                node_id: 'pr7',
                number: 7,
                state: 'open',
                draft: false,
                body: '',
                head: { sha: head, ref: 'x' },
                base: { ref: 'main', repo: { node_id: 'repo' } },
              }
            writes.push(method + ' ' + path)
            return { merged: true, sha: head }
          }) as never,
        async () => slug,
      )
      return { merged, detail: String(p.one('select detail from watch_merge').detail) }
    },
    report: (c: Principal) =>
      manageWatches(
        p,
        c,
        {
          action: 'report',
          target: url,
          disposition: 'handled',
          note: 'The remark is about the old name. Answered it.',
        },
        async () =>
          ({
            configuredRepository: slug,
            repository: slug,
            issues: [
              {
                number: 7,
                kind: 'pull_request',
                url,
                title: '',
                labels: [],
                state: 'OPEN',
                baseBranch: 'main',
                tracking: { ...state, linked: [], reviews: 1, comments: 0, assignees: [] },
              },
            ],
          }) as never,
        c.guard,
      ),
  }
}

test('#15202: a merge does not wait for a follow-up that the side quest holding its pull request keeps from starting', async (t) => {
  const f = armed(t)
  f.observe(remark)
  const job = f.care().task
  assert.equal(f.care().state, 'queued')
  await f.take()
  f.observe()
  const held = await f.merge()
  assert.equal(held.merged, false, 'the remark is still open')
  assert.match(held.detail, /Waiting for the side quest that has this pull request/)
  assert.equal(f.task(job).state, 'cancelled', 'the follow-up is withdrawn')
  await f.run(async (call, _, c) => {
    const wait = await call('work.side', f.wait)
    assert.ok(wait.summary.includes(remark), 'the holder is told before it sleeps')
    await f.report(c)
    assert.equal((await call('work.side', f.wait)).outcome, 'ok')
    return 'Answered it.'
  })
  assert.equal((await f.merge()).merged, true)
  assert.equal(f.writes.length, 1)
})

const ownerAsked = (f: ReturnType<typeof armed>, job: string) =>
  f.p.run(
    "insert into app_requests values('github','1',?,?,?,'{}',?,?)",
    f.task(job).thread,
    randomUUID(),
    JSON.stringify({ id: 'watch:' + f.watch, action: 'Address feedback' }),
    job,
    Date.now(),
  )

for (const [what, own] of [
  ['the owner asked for', ownerAsked],
  ['has already started', (f, job) => f.p.run('update tasks set epoch=1 where id=?', job)],
] as [string, typeof ownerAsked][])
  test(`a queued repair that ${what} holds the merge, and the side quest lets it run`, async (t) => {
    const f = armed(t)
    f.observe(remark)
    const job = f.care().task
    own(f, job)
    f.p.run("update watch_care set feedback=''")
    const id = await f.take()
    f.observe()
    assert.equal(f.task(job).state, 'queued')
    const { merged, detail } = await f.merge()
    assert.deepEqual([merged, detail, f.writes.length], [false, 'Waiting for the babysitter’s current work', 0])

    // The side quest has begun its turn. The repair starts after it, not beside it.
    f.p.run("update tasks set state='blocked' where id=?", job)
    await f.run(async (call) => {
      f.p.run("update tasks set state='queued' where id=?", job)
      assert.equal(f.p.claim(), undefined)
      await call('work.side', f.wait)
      return 'Waiting.'
    })
    assert.equal(f.p.claim()?.id, job)
    assert.equal((await f.merge()).merged, false, 'it runs now')

    f.p.run("update tasks set state='completed' where id=?", job)
    f.p.run("update watch_care set disposition='handled'")
    f.observe()
    assert.equal(sideHolding(f.p, url)?.id, id, 'the side quest has its pull request again')
    assert.equal((await f.merge()).merged, true)
    assert.equal(f.writes.length, 1)
  })

/** The side quest has the pull request and sleeps until it is merged. */
async function held(t: TestContext) {
  const f = armed(t)
  const id = await f.take()
  await f.run(async (call) => {
    await call('work.side', f.wait)
    return 'Waiting.'
  })
  return { ...f, id }
}

test('a side quest that wants to sleep hears once that feedback is left, and only what it was told counts as handled', async (t) => {
  const f = await held(t)
  const newer = url + '#issuecomment-66'
  f.observe(remark)
  assert.equal(f.care().task, null, 'no follow-up starts beside it')
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call, prompt, c) => {
    assert.ok(prompt.includes(remark), 'it wakes with a link to what is left')
    const vague = await call('github.watch', { action: 'report', target: url, disposition: 'waiting', note: 'Later' })
    assert.match(vague.summary, /reports only feedback it has dealt with/)
    const first = await call('work.side', f.wait)
    assert.equal(first.outcome, 'stale')
    assert.ok(first.summary.includes(remark))
    f.observe(newer)
    const { confirmation } = (await f.report(c)) as Row
    assert.ok(confirmation.includes(newer), 'a remark it had not seen stays open')
    assert.equal(f.care().feedback, newer)
    assert.equal((await call('work.side', f.wait)).outcome, 'stale')
    assert.equal((await call('work.side', f.wait)).outcome, 'ok', 'it can still decide to wait')
    return 'Waiting.'
  })
  assert.equal((await f.merge()).merged, false)
  assert.equal(wakeSides(f.p), 0, 'the same remark does not wake it again')

  // It went to sleep on the remark, so it lets go at once.
  f.observe()
  const { task, state } = f.care()
  assert.equal(state, 'queued')
  const first = () => f.p.rows(`select id from tasks t where ${holdsApprovedMerge('t.id')}`).map(({ id }) => id)
  assert.deepEqual(first(), [task], 'the follow-up is known to hold up the merge from the start')
  assert.equal(f.p.claim()?.id, task)
  assert.equal(sideHolding(f.p, url), undefined)
  // Once the remark is dealt with, the side quest has its pull request again.
  f.p.run("update tasks set state='completed' where id=?", task)
  f.p.run("update watch_care set feedback='',disposition='handled' where watch=?", f.watch)
  f.observe()
  assert.equal(sideHolding(f.p, url)?.id, f.id)
})

test('a stuck side quest lets go, and the follow-up is made again with its feedback and its age', async (t) => {
  const f = armed(t)
  f.observe(remark)
  const first = f.care().task
  f.p.run('update watch_repair_rounds set queued_at=1000 where task=?', first)
  const id = await f.take()
  f.observe()
  assert.equal(f.task(first).state, 'cancelled')
  f.p.tx(() => stopSide(f.p, f.side(id), 'Not needed.'))
  assert.equal((await f.merge()).merged, false, 'the remark is still open before the next follow-up exists')
  f.observe()
  const again = f.care()
  assert.notEqual(again.task, first)
  assert.deepEqual([again.state, again.feedback, again.attempts], ['queued', remark, 1])
  assert.equal(f.p.one('select queued_at from watch_repair_rounds where task=?', again.task).queued_at, 1000)
  assert.equal(f.p.claim()?.id, again.task)
})

test('a teammate’s change request goes back when its follow-up is withdrawn, and the holder can settle it', async (t) => {
  const f = armed(t)
  const bolt = f.p.one("select id from agents where name='Bolt'").id
  recordReviewVerdict(f.p, {
    review: 9,
    url,
    link: url + '#pullrequestreview-9',
    head,
    verdict: 'changes',
    member: bolt,
  })
  f.observe()
  const first = f.care().task
  assert.ok(first)
  const id = await f.take()
  f.observe()
  assert.match((await f.merge()).detail, /pullrequestreview-9/)
  await f.run(async (call, _, c) => {
    await call('work.side', f.wait)
    await f.report(c)
    return 'Done.'
  })
  assert.equal((await f.merge()).merged, true)
})

test('a follow-up with nothing left closes without a run and says why, but a remark or an unread check keeps it', async (t) => {
  const f = armed(t)
  const thread = { id: 'T1', path: 'a.ts', url: url + '#discussion_r5' }
  const open = { threads: 1, openThreads: [thread] }
  const none = { threads: 0, openThreads: [] }
  f.observe(undefined, open)
  const job = f.care().task
  assert.equal(f.care().state, 'queued')

  const checks = (state: string) => ({ ...f.state.requiredChecks, checks: [{ name: 'unit', state }] })
  f.observe(undefined, { ...none, requiredChecks: checks('PENDING') })
  assert.equal(f.task(job).state, 'queued', 'a required check still runs')
  f.observe(undefined, { requiredChecks: checks('SUCCESS'), mergeable: 'UNKNOWN' })
  assert.equal(f.task(job).state, 'queued', 'GitHub has not said whether it conflicts')
  f.observe(undefined, { mergeable: 'MERGEABLE', coverage: 'Checks complete' })
  assert.equal(f.task(job).state, 'queued', 'the thread list was not read to the end')
  f.observe(remark, { coverage: 'Checks complete · Threads complete' })
  assert.equal(f.task(job).state, 'queued', 'a remark without a thread is still open')

  f.observe(undefined, {}, [remark])
  assert.equal(f.task(job).state, 'cancelled')
  assert.equal(f.task(job).epoch, 0)
  assert.match(
    f.p.one("select detail from watch_events where stamp like 'withdrawn:%'").detail,
    /Nothing is left to do/,
  )
  assert.equal(f.p.claim(), undefined)
  assert.equal((await f.merge()).merged, true)
})

test('a follow-up holds up an approved merge only while it is the last thing the merge waits for', async (t) => {
  const f = armed(t)
  f.observe(remark)
  const alone = () => f.p.rows(`select id from tasks t where ${holdsApprovedMerge('t.id')}`).map(({ id }) => id)
  assert.deepEqual(alone(), [], 'the merge has not been checked')
  assert.match((await f.merge()).detail, /current work/)
  assert.deepEqual(alone(), [f.care().task])

  f.evidence.pr.reviewDecision = 'REVIEW_REQUIRED'
  await f.merge()
  assert.deepEqual(alone(), [], 'a review is missing as well')
  f.evidence.pr.reviewDecision = 'APPROVED'
  await f.merge()
  assert.equal(alone().length, 1)
  f.p.run("update github_watches set snapshot=json_set(snapshot,'$.head',?)", 'b'.repeat(40))
  assert.deepEqual(alone(), [], 'the pull request moved')
  f.p.run("update github_watches set snapshot=json_set(snapshot,'$.head',?)", head)
  assert.equal(alone().length, 1)
  f.p.run('delete from watch_merge')
  assert.deepEqual(alone(), [], 'merging was turned off')
})

test('a side quest waiting on the watcher resumes to resolve its own feedback, including after a poll withdrew the repair', async (t) => {
  const f = armed(t)
  f.observe(remark)
  const repair = f.care().task
  const side = await f.take()
  const lead = await f.run(async (call) => {
    const ask = await call('team.consult', {
      member: 'Porter',
      mode: 'ask',
      focus: 'fact',
      note: 'What does the review need?',
    })
    assert.equal(ask.outcome, 'ok', ask.summary)
    return ''
  })
  f.deliver()
  assert.equal(f.task(lead.id).state, 'waiting_for_teammate')
  f.observe()
  assert.equal(f.task(repair).state, 'cancelled')
  assert.equal((await f.merge()).merged, false)
  assert.equal(wakeSides(f.p), 1)
  assert.equal(wakeSides(f.p), 0)
  assert.equal(f.task(lead.id).state, 'queued')
  const child = f.p.one('select child from consultations where continuation=?', lead.id).child
  // The teammate may get a turn before the resumed side quest.
  f.p.run('update side_sessions set ready=(select max(rowid)+1 from tasks) where id=?', side)
  const reply = await f.run(async (_call, _prompt, c) => {
    assert.throws(() => claimPush({ p: f.p, c, key: randomUUID() }, url), /side quest is working/)
    claimPush({ p: f.p, c, key: randomUUID() }, url + '0')
    return 'No open threads.'
  })
  assert.equal(reply.id, child)
  await f.run(async (call, prompt, c) => {
    assert.match(prompt, /pullrequestreview-65/)
    assert.equal(sideHolding(f.p, url)?.id, side)
    await f.report(c)
    assert.equal((await call('work.side', f.wait)).outcome, 'ok')
    return 'Handled the feedback.'
  })
  f.deliver()
  assert.equal(f.task(child).state, 'completed')
  assert.equal((await f.merge()).merged, true)
  assert.equal(f.writes.length, 1)
})

test('a busy watcher is not a cycle, and neither is a repair the owner requested', async (t) => {
  for (const requested of [false, true]) {
    const f = armed(t)
    if (requested) f.observe(remark)
    await f.take()
    const lead = await f.run(async (call) => {
      const ask = await call('team.consult', {
        member: 'Porter',
        mode: 'ask',
        focus: 'fact',
        note: 'How is the review going?',
      })
      assert.equal(ask.outcome, 'ok', ask.summary)
      return ''
    })
    f.deliver()
    if (requested) ownerAsked(f, f.care().task)
    assert.equal(wakeSides(f.p), 0)
    assert.equal(f.task(lead.id).state, 'waiting_for_teammate')
  }
})
