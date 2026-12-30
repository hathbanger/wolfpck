import { repairAbilities } from '../runtime/apps/repair-restarts.ts'
import { checkedGoal, type GoalRead } from '../runtime/authority/goal-reader.ts'
import { recordReviewVerdict } from '../runtime/review-verdicts.ts'
import { listenTargets } from '../runtime/watch-signals.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { dispatchWatch, manageWatches, runWatchCheck } from '../runtime/github-watches.ts'
import { holdChange, recordSideCall } from '../runtime/side-calls.ts'
import { tickSides, wakeSides } from '../runtime/side-work.ts'
import { observeCare, setCare } from '../runtime/apps/watch-care.ts'
import { stopSide } from '../runtime/side-sessions.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import type { Principal, Row, ToolId } from '../runtime/toolkit/contracts.ts'
import type { invoke } from '../runtime/toolkit/host.ts'
import { runPrTool, type RunTool } from '../runtime/toolkit/pr-tool.ts'
import { fixtureBinding } from './fixtures/pack.ts'
import { sideFixture, type Call } from './fixtures/side-session.ts'

const url = 'https://github.com/org/repo/pull/7'
const commit = (n: number) => String(n).repeat(40)

// GitHub is a small object here. github.pr, the watch, the waits and the engine are the real ones.
function github(f: ReturnType<typeof sideFixture>) {
  const state = { head: 1, ci: 'FAILURE', failed: ['unit'], job: 51, merged: false, pushes: [] as string[] }
  const pull = () => ({
    number: 7,
    kind: 'pull_request',
    url,
    title: 'Faster importer',
    labels: [],
    state: state.merged ? 'MERGED' : 'OPEN',
    baseBranch: 'main',
    tracking: {
      providerId: 'pr-7',
      repositoryId: 'repo-1',
      ci: state.ci,
      draft: false,
      head: commit(state.head),
      linked: [],
      review: 'APPROVED',
      reviews: 1,
      comments: 0,
      mergeable: 'MERGEABLE',
      failed: state.failed,
      assignees: [],
      threads: 0,
      latestInline: null,
      checks: [
        {
          name: 'unit',
          state: state.ci,
          required: true,
          url: 'https://github.com/org/repo/actions/runs/5/job/' + state.job,
        },
      ],
    },
  })
  const lookup = async () => ({ issues: [pull()], configuredRepository: 'org/repo' })
  const receipt = (over: Row) => ({
    id: randomUUID(),
    outcome: 'ok' as const,
    summary: 'OK',
    artifacts: [],
    provenance: [url],
    next: null,
    data: null,
    ...over,
  })
  const replies: Partial<Record<ToolId, (input: Row) => Row>> = {
    'github.issues': () => ({ issues: [pull()] }),
    'github.repository': () => ({ text: `Error: unit failed on ${commit(state.head).slice(0, 7)}`, next: null }),
    'github.pr_update': (input) => {
      state.pushes.push(input.title)
      Object.assign(state, { head: state.head + 1, ci: 'PENDING', failed: [] })
      return { checks: ['Passed unit'], revision: commit(state.head) }
    },
  }
  return {
    state,
    lookup,
    checks: (ci: string, failed: string[] = []) => Object.assign(state, { ci, failed }),
    pr(c: Principal, input: Row) {
      const run: RunTool = async (tool, args) => {
        const id = randomUUID()
        const at = Date.now()
        f.p.run(
          `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
            values(?,'agent',?,'default',?,?,?,?,'fixture',0,?,'running')`,
          id,
          c.member,
          c.session,
          c.run,
          c.root,
          tool,
          at,
        )
        const held = holdChange(f.p, c, tool, args, id)
        const result = receipt({
          id,
          ...(held ?? {
            data: replies[tool]!(args),
            summary: tool === 'github.pr_update' ? 'Pushed to ' + url : 'Read',
          }),
        })
        f.p.run('update kit_activity set finished=?,outcome=? where id=?', at, result.outcome, id)
        f.p.run('insert into kit_provenance values(?,?)', id, JSON.stringify(result.provenance))
        recordSideCall(f.p, c, { id: result.id, tool, input: args, result, at })
        return result
      }
      return runPrTool(f.p, c, { pr: url, ...input }, () => {}, run)
    },
    async follow(c: Principal) {
      const { watches } = await manageWatches(f.p, c, { action: 'start', target: url, care: false }, lookup, c.guard)
      return (watches[0] as Row).watchId as string
    },
    async poll(watch: string) {
      const task = dispatchWatch(f.p, Date.now(), watch)!
      f.p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), task)
      const read: typeof invoke = async (_p, principal) => {
        principal.guard()
        return receipt({ data: await lookup() }) as never
      }
      await runWatchCheck(f.p, f.task(task), new AbortController().signal, read)
    },
  }
}

const wait = (watch: string, missing: string) => ({
  action: 'wait',
  conditions: [{ on: 'pull_request', watch, changes: ['checks', 'review', 'merged', 'closed'] }],
  missing,
})
const edit = (after: string) => [{ path: 'src/importer.ts', before: 'slow', after }]

test('a side session takes a pull request to merged, and the main session answers from its return', async (t) => {
  const f = sideFixture(t)
  const hub = github(f)
  const id = await f.start('Pull request 7 is merged', { subject: url })
  let watch = ''
  await f.run(async (call, _, c) => {
    watch = await hub.follow(c)
    await assert.rejects(
      manageWatches(f.p, c, { action: 'start', target: url, care: true }, async () => ({}), c.guard),
      /does the repairs itself/,
    )
    assert.match(JSON.stringify(await hub.pr(c, { action: 'log', check: '1' })), /unit failed/)
    assert.equal((await hub.pr(c, { action: 'push', title: 'Fix the parser', edits: edit('fast') })).outcome, 'ok')
    const waiting = await call('work.side', wait(watch, 'Checks on the parser fix'))
    assert.equal(waiting.outcome, 'ok', waiting.summary)
    return 'Pushed a parser fix.'
  })
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 0, 'running checks are not a result')
  assert.equal(f.state(id), 'sleeping')

  hub.checks('FAILURE', ['unit'])
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 1)
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 0, 'the same failure is one wake')
  await f.run(async (call, prompt, c) => {
    for (const part of [/"changed":\["checks"\]/, /Fix the parser/, /unit failed on 1111111/, /Pushed a parser fix/])
      assert.match(prompt, part)
    assert.equal((await hub.pr(c, { action: 'push', title: 'Fix the encoder', edits: edit('faster') })).outcome, 'ok')
    await call('work.side', wait(watch, 'Checks on the encoder fix, then the merge'))
    return 'The encoder was the cause.'
  })
  hub.checks('SUCCESS')
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call) => {
    await call('work.side', wait(watch, 'The merge'))
    return 'Checks pass.'
  })
  hub.state.merged = true
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /"merged"/)
    const push = f.p.rows(
      "select invocation from side_calls where tool='github.pr_update' order by rowid desc limit 1",
    )[0]
    const done = await call('work.side', {
      action: 'return',
      report: {
        outcome: 'Pull request 7 is merged.',
        evidence: [push.invocation],
        learned: ['The encoder was slow, not the parser'],
        failed: ['Fixing only the parser'],
      },
    })
    assert.equal(done.outcome, 'ok', done.summary)
    return 'Merged.'
  })
  assert.equal(f.state(id), 'returned')
  assert.deepEqual(hub.state.pushes, ['Fix the parser', 'Fix the encoder'])
  f.ask('What happened with pull request 7?')
  await f.run((_, prompt) => {
    for (const part of [
      /Pull request 7 is merged/,
      /The encoder was slow, not the parser/,
      /Fixing only the parser/,
      /"tool":"github\.pr_update"/,
    ])
      assert.match(prompt, part)
    return 'It is merged. The encoder was slow.'
  })
  const lines = f.p.rows(
    "select json_extract(body,'$.text') text from events where thread=? and kind='outcome'",
    f.thread,
  )
  assert.deepEqual(
    lines.map(({ text }) => text),
    ['Started a side quest: Pull request 7 is merged', 'Done: Pull request 7 is merged'],
  )
})

test('a side session leaves its pull request alone while a repair works on it', async (t) => {
  const f = sideFixture(t)
  const hub = github(f)
  await f.start('Pull request 7 is merged', { subject: url })
  await f.run(async (_, __, c) => {
    const watch = await hub.follow(c)
    const repair = f.p.task(c.root, c.member, f.thread, 'Repair it', 'running')
    f.p.run('insert into watch_care(watch,task) values(?,?)', watch, repair)
    f.p.run('insert into watch_care_jobs(task,watch,feedback) values(?,?,?)', repair, watch, '')
    await hub.pr(c, { action: 'status' })
    const held = await hub.pr(c, { action: 'push', title: 'Mine', edits: edit('fast') })
    assert.equal(held.outcome, 'conflict')
    f.p.run("update tasks set state='completed' where id=?", repair)
    assert.equal((await hub.pr(c, { action: 'push', title: 'Mine', edits: edit('fast') })).outcome, 'ok')
    return 'Pushed.'
  })
  assert.deepEqual(hub.state.pushes, ['Mine'])
})

/** It sleeps on the pull request with its checks failed, and nothing else to wake it. */
async function asleep(t: TestContext) {
  const f = sideFixture(t)
  const hub = github(f)
  const id = await f.start('Pull request 7 is merged', { subject: url })
  let watch = ''
  await f.run(async (call, _, c) => {
    watch = await hub.follow(c)
    assert.equal((await call('work.side', wait(watch, 'The rerun'))).outcome, 'ok')
    return 'Waiting for the rerun.'
  })
  const again = () =>
    f.run(async (call) => {
      await call('work.side', wait(watch, 'The rerun'))
      return 'Again.'
    })
  const helped = () =>
    f.run((_, prompt) => {
      assert.match(prompt, /A side quest is stuck/)
      return 'I cannot help.'
    })
  const told = () => f.p.rows("select scope text from cards where kind='input' and state='pending'")
  return { f, hub, id, watch, again, helped, told }
}

test('a rerun that fails the same way wakes it, seen running or not, and counts as no progress', async (t) => {
  const { f, hub, id, watch, again } = await asleep(t)
  hub.state.job = 52
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 1, 'the rerun ended before anybody saw it run')
  await again()
  assert.equal(f.state(id), 'sleeping')
  Object.assign(hub.state, { job: 53, ci: 'PENDING' })
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 0)
  hub.checks('FAILURE', ['unit'])
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 1)
  await again()
  assert.equal(f.state(id), 'stuck')
  hub.state.job = 54
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 0, 'one more identical failure does not wake a stuck session')
})

test('a watch that is paused leaves nothing to wake for: the main session hears first, then the owner once', async (t) => {
  const { f, hub, id, watch, helped, told } = await asleep(t)
  f.p.run("update github_watches set status='paused' where id=?", watch)
  tickSides(f.p, Date.now() + 2_000)
  assert.equal(f.state(id), 'stuck')
  assert.equal(told().length, 0)
  await helped()
  tickSides(f.p, Date.now() + 4_000)
  assert.equal(told().length, 0, 'it looks for another way first')
  await f.run(async (call) => {
    await call('work.side', { action: 'wait', conditions: [], missing: 'The watch is paused' })
    return 'Only the owner can resume it.'
  })
  tickSides(f.p, Date.now() + 6_000)
  assert.equal(told().length, 1)
  assert.match(told()[0]!.text, /paused/)
  f.p.run("update github_watches set status='watching' where id=?", watch)
  hub.checks('SUCCESS')
  await hub.poll(watch)
  assert.equal(f.state(id), 'needs you')
})

test('a day without a word is stuck, and a time the agent set is left alone', async (t) => {
  const { f, id, watch } = await asleep(t)
  const day = 24 * 60 * 60_000
  tickSides(f.p, Date.now() + day - 60_000)
  assert.equal(f.state(id), 'sleeping')
  tickSides(f.p, Date.now() + day + 60_000)
  assert.equal(f.state(id), 'stuck')

  const other = sideFixture(t)
  const timed = await other.start('Look next week')
  await other.sleep('Next week', 7 * 24 * 60)
  tickSides(other.p, Date.now() + 2 * day)
  assert.equal(other.state(timed), 'sleeping')
  assert.ok(watch)
})

test('while a side session has the pull request no repair starts, and a queued one keeps its place', async (t) => {
  const { f, hub, id, watch } = await asleep(t)
  const { p } = f
  const w = () => p.one('select * from github_watches where id=?', watch)
  const state = () => JSON.parse(w().snapshot)
  const repair = () => p.one('select task from watch_care where watch=?', watch).task as string | null
  setCare(p, w(), state(), true)
  await hub.poll(watch)
  assert.equal(repair(), null, 'the watch goes on, without a repair')

  f.p.run("update github_watches set status='paused' where id=?", watch)
  tickSides(p, Date.now() + 2_000)
  assert.equal(f.state(id), 'stuck')
  f.p.run("update github_watches set status='watching' where id=?", watch)
  observeCare(p, w(), state())
  const queued = repair()
  assert.ok(queued, 'a stuck session lets go')
  p.run('update side_waits set stuck=0')
  p.run("update tasks set state='completed' where id!=? and state='queued'", queued)
  assert.equal(p.claim(), undefined, 'it is held, not dropped')
  assert.equal(p.one('select state from tasks where id=?', queued).state, 'queued')
  p.tx(() => stopSide(p, f.side(id), 'Not needed.'))
  assert.equal(p.claim()?.id, queued)
})

test('a repair starts beside an open side session that went to sleep on feedback it was told about', async (t) => {
  const { f, hub, id, watch } = await asleep(t)
  const { p } = f
  const w = () => p.one('select * from github_watches where id=?', watch)
  const state = () => JSON.parse(w().snapshot)
  setCare(p, w(), state(), true)
  await hub.poll(watch)
  p.run('update side_waits set stuck=1 where side=?', id)
  observeCare(p, w(), state())
  const queued = p.one('select task from watch_care where watch=?', watch).task as string
  assert.ok(queued)
  p.run('update side_waits set stuck=0 where side=?', id)
  p.run("update tasks set state='completed' where id!=? and state='queued'", queued)
  assert.equal(p.claim(), undefined, 'the side session holds the pull request')
  p.run('insert into side_feedback(side,watch,link,at,passed) values(?,?,?,?,1)', id, watch, url + '#r1', Date.now())
  assert.equal(f.state(id), 'sleeping')
  assert.equal(p.claim()?.id, queued)
})

test("a repair the owner asked for starts after the side session's turn, and before other repairs", async (t) => {
  const { f, hub, id, watch } = await asleep(t)
  const { p } = f
  const w = () => p.one('select * from github_watches where id=?', watch)
  const state = () => JSON.parse(w().snapshot)
  setCare(p, w(), state(), true)
  await hub.poll(watch)
  p.run('update side_waits set stuck=1 where side=?', id)
  observeCare(p, w(), state())
  const asked = p.one('select task from watch_care where watch=?', watch).task as string
  assert.ok(asked)
  p.run('update side_waits set stuck=0 where side=?', id)
  p.run("update tasks set state='completed' where id!=? and state='queued'", asked)
  // An older repair on another pull request, which nobody asked for.
  const other = randomUUID()
  const root = randomUUID()
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      select ?,member,thread,repository,8,'https://github.com/org/repo/pull/8',resources,snapshot,'watching',checked,next_at
      from github_watches where id=?`,
    other,
    watch,
  )
  p.run('insert into roots(id,objective) values(?,?)', root, 'Repair #8')
  const older = p.task(root, w().member, p.one('select thread from tasks where id=?', asked).thread, 'Repair #8')
  p.run('insert into watch_care_jobs values(?,?,?)', older, other, '')
  p.run('update tasks set rowid=(select min(rowid) from tasks)-1 where id=?', older)

  const turn = p.one(
    'select id from tasks where thread=(select thread from side_sessions where id=?) order by rowid desc limit 1',
    id,
  ).id
  p.run("update tasks set state='running' where id=?", turn)
  p.run(
    "insert into app_requests(app,version,thread,id,operation,task,at) values('babysitting','1',?,?,?,?,?)",
    w().thread,
    randomUUID(),
    JSON.stringify({ id: 'watch:' + watch, action: 'Fix failing checks' }),
    asked,
    Date.now(),
  )
  const before = p.claim()
  assert.equal(before?.id, older, 'the side session is in the middle of its turn')
  p.run("update tasks set state='queued' where id=?", older)
  p.run('update tasks set epoch=0 where id=?', older)
  p.run("update tasks set state='completed' where id=?", turn)
  assert.equal(p.claim()?.id, asked)
})

test('a side session that follows a pull request leaves the care it already had', async (t) => {
  const f = sideFixture(t)
  const hub = github(f)
  const { member } = await f.start('Look after it', { subject: url }).then((id) => f.side(id))
  const c = ownerPrincipal(f.p, member)
  const { watches } = await manageWatches(f.p, c, { action: 'start', target: url, care: true }, hub.lookup, c.guard)
  const { watchId } = watches[0] as Row
  await f.run(async (_, __, side) => {
    assert.equal(await hub.follow(side), watchId)
    return 'Following.'
  })
  assert.equal(f.p.rows('select 1 from watch_care where watch=?', watchId).length, 1)
})

test('a side session can wait on a pull request that a teammate already watches', async (t) => {
  const f = sideFixture(t)
  const hub = github(f)
  const { owner: member } = f.p.one(
    'select owner from threads where id=?',
    f.p.agent('Tally', 'Tally', 'T', fixtureBinding),
  )
  const c = ownerPrincipal(f.p, member)
  const { watches } = await manageWatches(f.p, c, { action: 'start', target: url, care: false }, hub.lookup, c.guard)
  const id = await f.start('Pull request 7 is merged', { subject: url })
  await f.run(async (call, _, side) => {
    const watch = await hub.follow(side)
    assert.equal(watch, (watches[0] as Row).watchId)
    const waiting = await call('work.side', wait(watch, 'The merge'))
    assert.equal(waiting.outcome, 'ok', waiting.summary)
    return 'Waiting.'
  })
  hub.state.merged = true
  await hub.poll((watches[0] as Row).watchId)
  assert.equal(wakeSides(f.p), 1)
  assert.equal(f.state(id), 'working')
})

test('a teammate’s review from the owner’s account wakes the session that has the pull request', async (t) => {
  const { f, hub, id, watch } = await asleep(t)
  const { p } = f
  const reviewer = p.one('select owner from threads where id=?', p.agent('Iris', 'Iris', 'I', fixtureBinding)).owner
  const { member } = f.side(id)
  const give = (review: number, by: string) =>
    recordReviewVerdict(p, {
      review,
      url,
      link: url + '#pullrequestreview-' + review,
      head: JSON.parse(p.one('select snapshot from github_watches where id=?', watch).snapshot).head,
      verdict: 'changes',
      member: by,
    })
  const current = () => p.one('select * from github_watches where id=?', watch)
  assert.deepEqual(listenTargets(p, ['org/repo']), [url], 'its pull request is listened to without repairs')
  assert.deepEqual(listenTargets(p, ['org/other']), [])
  setCare(p, current(), JSON.parse(current().snapshot), true)
  assert.equal(p.rows('select 1 from watch_care where watch=?', watch).length, 1, 'repairs are on')
  give(1, member)
  assert.equal(wakeSides(p), 0, 'its own review is no news')
  // The teammate who watches a pull request may also be the one who reviews it.
  p.run('update github_watches set member=? where id=?', reviewer, watch)
  p.run('insert or ignore into watch_subscribers values(?,?)', watch, f.thread)
  give(2, reviewer)
  assert.equal(wakeSides(p), 1)
  assert.equal(f.state(id), 'working')
  p.run('update github_watches set member=? where id=?', member, watch)
  await hub.poll(watch)
  assert.equal(p.rows('select 1 from watch_care_jobs where watch=?', watch).length, 0, 'the session has it, no repair')
  await f.run(async (call, prompt, side) => {
    assert.match(prompt, /The pull request changed: review\./)
    const again = wait(await hub.follow(side), 'Another review')
    assert.match((await call('work.side', again)).summary, /yours to deal with: .*pullrequestreview-2/, 'reminded once')
    const waiting = await call('work.side', again)
    assert.match(JSON.stringify(waiting.data), /Iris.*changes.*pullrequestreview-2/)
    return 'Waiting.'
  })
  assert.equal(wakeSides(p), 0, 'the same review wakes it once')
  give(3, reviewer)
  assert.equal(wakeSides(p), 1)
  p.tx(() => stopSide(p, f.side(id), 'Not needed.'))
  await hub.poll(watch)
  assert.equal(p.rows('select 1 from watch_care_jobs where watch=?', watch).length, 1, 'the repair it held back')
  p.run('delete from watch_care_jobs')
  p.run('delete from watch_care')
  assert.deepEqual(listenTargets(p, ['org/repo']), [], 'nobody works on it now')
})

test('a refused assignment leaves the saved wait standing, and the next check wakes the session', async (t) => {
  const f = sideFixture(t, ['Proof'])
  const hub = github(f)
  const id = await f.start('Pull request 7 is merged', { subject: url })
  f.p.run("insert into kit_denials(member,resource) select id,'team.consult' from agents where name='Proof'")
  const refuse = async (call: Call) => {
    const input = { member: 'Proof', focus: 'review', mode: 'assign', note: 'Review it' }
    assert.equal((await call('team.consult', input)).outcome, 'denied')
  }
  // The one automatic second try is spent on a step that did nothing else.
  await f.run(async (call) => {
    await refuse(call)
    return 'Proof cannot take it.'
  })
  let watch = ''
  await f.run(async (call, _, c) => {
    await refuse(call)
    watch = await hub.follow(c)
    const waiting = await call('work.side', wait(watch, 'The checks'))
    assert.equal(waiting.outcome, 'ok', waiting.summary)
    return 'I follow the checks myself.'
  })
  assert.equal(f.state(id), 'sleeping')
  hub.checks('SUCCESS')
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call, prompt) => {
    assert.match(prompt, /"changed":\["checks"\]/)
    await call('work.side', wait(watch, 'The merge'))
    return 'Checks pass.'
  })
  assert.equal(f.state(id), 'sleeping')
})

// The model that reads a goal is replaced by what it should say about it. Code still judges the pull request.
const needsMerge: GoalRead = async (work) =>
  checkedGoal(
    JSON.stringify({
      needs: [{ what: 'Pull request 7 is merged', kind: 'pull_merged', pull: '7', done: true, proof: ['report'] }],
    }),
    work,
  )

/** The session of #15202: no subject, a watch another chat started, and a teammate's patch it could not use. */
async function babysat(t: TestContext) {
  const f = sideFixture(t, ['Ridge'])
  const hub = github(f)
  f.reads(needsMerge)
  const id = await f.start('Babysit this pr to merge: #7')
  const ridge = f.p.one("select id from agents where name='Ridge'").id
  let watch = ''
  await f.run(async (call, _, c) => {
    watch = await hub.follow(c)
    f.p.run('update github_watches set member=?,thread=? where id=?', ridge, f.pack.threads.Ridge, watch)
    f.p.run('insert or ignore into watch_subscribers(watch,thread) values(?,?)', watch, c.session)
    assert.equal((await call('work.side', wait(watch, 'The repair, then the merge'))).outcome, 'ok')
    return 'Watching it.'
  })
  const report = {
    outcome: 'PR #7 remains open and unmerged.',
    failed: ['The patch cannot be used from this job'],
    open: [{ what: 'Put the repair on the branch and merge it', next: 'main' }],
  }
  const poll = () => hub.poll(watch)
  const claim = (outcome = report.outcome) =>
    f.run(async (call) => {
      claimed = await call('work.side', { action: 'return', report: { ...report, outcome } })
      return outcome
    })
  let claimed: Row = {}
  return { f, hub, id, watch, report, poll, claim, claimed: () => claimed }
}

test('#15202: a session that babysits to merge cannot return while it is open, whatever it says, and ends once it is merged', async (t) => {
  const { f, hub, id, poll, claim, claimed } = await babysat(t)
  hub.checks('FAILURE', ['lint'])
  await poll()
  assert.equal(wakeSides(f.p), 1)
  await claim('PR #7 is merged.')
  assert.match(claimed().data.missing[0], /is merged \(Saved state: open\.\)/)
  assert.equal(f.state(id), 'sleeping', 'it sleeps on the pull request by itself')
  tickSides(f.p, Date.now() + 60 * 60_000)
  assert.equal(f.state(id), 'sleeping')
  assert.equal(f.p.claim(), undefined)

  // Somebody else merges it while it sleeps.
  hub.state.merged = true
  await poll()
  assert.equal(wakeSides(f.p), 1)
  await claim('Someone merged it.')
  assert.deepEqual([f.state(id), f.side(id).met], ['returned', 1])
})

test('a pull request that somebody closed: the main session decides, and ending it says it was not done', async (t) => {
  const { f, hub, id, watch, claim, claimed } = await babysat(t)
  const snapshot = JSON.parse(f.p.one('select snapshot from github_watches where id=?', watch).snapshot)
  f.p.run(
    "update github_watches set status='done',snapshot=? where id=?",
    JSON.stringify({ ...snapshot, state: 'CLOSED' }),
    watch,
  )
  assert.ok(hub)
  assert.equal(wakeSides(f.p), 1)
  await claim('It was closed.')
  assert.match(claimed().summary, /can no longer be met/)
  assert.equal(f.state(id), 'stuck')
  await f.run(async (call, prompt) => {
    assert.match(prompt, /closed without being merged/)
    await call('work.side', { action: 'message', id, state: 'bring_back' })
    return 'It was closed, so I ended it.'
  })
  assert.deepEqual([f.state(id), f.side(id).met], ['returned', 0])
})

/** Puts the database back to before goals were checked, then updates it. */
function updated(f: ReturnType<typeof sideFixture>) {
  for (const column of ['met', 'stopped_by', 'watches', 'carry_on'])
    f.p.db.exec('alter table side_sessions drop column ' + column)
  for (const column of ['tried', 'card']) f.p.db.exec('alter table side_waits drop column ' + column)
  f.p.run("delete from schema_migrations where name='side-sessions-goals'")
  f.pack.reopen()
}

test('a session that gave up before this change carries on by itself, once, unless somebody has its pull request', async (t) => {
  for (const other of [false, true]) {
    const { f, hub, id, poll, claim } = await babysat(t)
    hub.checks('FAILURE', ['lint'])
    await poll()
    wakeSides(f.p)
    f.reads(async () => ({ met: true, missing: [] }))
    await claim()
    assert.equal(f.state(id), 'returned')
    const holder = other && (await f.start('Pull request 7 is merged', { subject: url }))
    updated(f)
    assert.equal(f.side(id).met, 0)
    tickSides(f.p)
    assert.equal(f.state(id), other ? 'returned' : 'working', String(holder))
    const lines = f.p.rows(
      "select 1 from events where thread=? and body like '%Carried on by itself%'",
      f.thread,
    ).length
    assert.equal(lines, other ? 0 : 1)
    if (other) {
      const refused = await f.steer(id, { text: 'Go on' }).catch((error) => error)
      assert.match(refused.summary ?? refused.message, /Another side session works on this/)
      continue
    }
    f.reads(needsMerge)
    await f.run(async (call, prompt) => {
      for (const part of [/You ended this before its goal was met/, /The patch cannot be used/])
        assert.match(prompt, part)
      return 'Going on.'
    })
    await f.steer(id, { state: 'bring_back' })
    tickSides(f.p, Date.now() + 10 * 60_000)
    assert.equal(f.state(id), 'returned', 'only once')
  }
})

test('an update leaves alone what the owner ended, what is merged and what proves nothing', async (t) => {
  const { f, hub, id, poll, claim } = await babysat(t)
  hub.checks('FAILURE', ['lint'])
  await poll()
  wakeSides(f.p)
  f.reads(async () => ({ met: true, missing: [] }))
  await claim()
  hub.state.merged = true
  await poll()
  const stopped = await f.start('Stopped')
  f.p.tx(() => stopSide(f.p, f.side(stopped), 'Stopped by the owner.'))
  const answered = await f.start('Which test is slowest?')
  await f.run(async (call) => {
    await call('work.side', { action: 'return', report: { outcome: 'unit' } })
    return 'unit'
  })
  updated(f)
  tickSides(f.p)
  assert.deepEqual(
    [id, stopped, answered].map((one) => [f.state(one), f.side(one).met]),
    [
      ['returned', null],
      ['stopped', 0],
      ['returned', null],
    ],
  )
})

test('a Wolfpack version that can do more on a pull request wakes a session that waits on one', async (t) => {
  const { f, id } = await babysat(t)
  assert.equal(wakeSides(f.p), 0)
  const before = repairAbilities.edit!
  t.after(() => void (repairAbilities.edit = before))
  repairAbilities.edit = before + 1
  assert.equal(wakeSides(f.p), 1)
  assert.equal(wakeSides(f.p), 0)
  assert.equal(f.state(id), 'working')
})

test('code decides what a reading may rest on', () => {
  const pull = { url, number: 7, state: 'OPEN' }
  const call = (id: string, outcome = 'ok') => ({ id, tool: 'github.pr', outcome })
  const work = { goal: '', asked: [], report: {}, calls: [call('a'), call('b', 'failed')], pulls: [pull] }
  const need = (more: object) => ({ what: 'It', kind: 'result', pull: '', done: true, proof: ['a'], ...more })
  const read = (needs: object[], over = {}) => checkedGoal(JSON.stringify({ needs }), { ...work, ...over })
  assert.equal(read([need({})])?.met, true)
  assert.equal(read([need({ proof: ['report'] })])?.met, true)
  for (const bad of [{ proof: [] }, { proof: ['b'] }, { proof: ['a', 'made-up'] }, { done: false }])
    assert.equal(read([need({}), need(bad)])?.met, false, JSON.stringify(bad))
  const merged = need({ kind: 'pull_merged', pull: url.toUpperCase() })
  const at = (state: string) => ({ pulls: [{ ...pull, state }] })
  assert.equal(read([merged])?.met, false, 'no word of a model makes it merged')
  assert.equal(read([merged], at('MERGED'))?.met, true)
  assert.deepEqual(read([merged], at('CLOSED'))?.impossible, true)
  assert.equal(read([need({ kind: 'pull_closed', pull: '#7' })], at('CLOSED'))?.met, true)
  assert.equal(read([merged], { pulls: [] })?.met, false)
  for (const raw of ['', 'met', '{}', '{"needs":[]}']) assert.equal(checkedGoal(raw, work), undefined)
})

/** Started with a short number, so it has no subject. Someone else watches the pull request, with repairs on. */
async function short(t: TestContext) {
  const f = sideFixture(t, ['Porter'])
  const hub = github(f)
  const id = await f.start('Babysit this pr to merge: #7')
  assert.equal(f.side(id).subject, null)
  const porter = f.p.one("select id from agents where name='Porter'").id
  let watch = ''
  const follow = async (c: Principal) => {
    watch = await hub.follow(c)
    f.p.run('update github_watches set member=?,thread=? where id=?', porter, f.pack.threads.Porter, watch)
    f.p.run('insert or ignore into watch_subscribers(watch,thread) values(?,?)', watch, c.session)
    const saved = () => f.p.one('select * from github_watches where id=?', watch)
    f.p.run('delete from watch_care')
    f.p.run('delete from watch_care_jobs')
    return () => setCare(f.p, saved(), JSON.parse(saved().snapshot), true)
  }
  const repairs = () =>
    f.p.rows('select task from watch_care_jobs where watch=?', watch).map(({ task }) => String(task))
  return { f, hub, id, follow, repairs, watch: () => watch }
}

test('#15202: a watch repair sees that a side session without a subject already works on the pull request', async (t) => {
  for (const how of ['waited', 'changed'] as const) {
    const { f, hub, id, follow, repairs, watch } = await short(t)
    await f.run(async (call, _, c) => {
      const care = await follow(c)
      if (how === 'waited') await call('work.side', wait(watch(), 'The rerun'))
      else {
        await hub.pr(c, { action: 'status', pr: url })
        const pushed = await hub.pr(c, { action: 'push', title: 'Mine', edits: edit('fast') })
        assert.equal(pushed.outcome, 'ok', pushed.summary)
        await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 5 }], missing: 'A while' })
      }
      care()
      return 'Working on it.'
    })
    hub.checks('FAILURE', ['lint'])
    await hub.poll(watch())
    assert.deepEqual(repairs(), [], `${how}: the session has it`)
    f.p.tx(() => stopSide(f.p, f.side(id), 'Not needed.'))
    await hub.poll(watch())
    assert.equal(repairs().length, 1, `${how}: the repair it held back`)
  }
})

test('a side session that only waits for a pull request to be merged leaves its repairs alone', async (t) => {
  const { f, hub, follow, repairs, watch } = await short(t)
  await f.run(async (call, _, c) => {
    const care = await follow(c)
    const conditions = [{ on: 'pull_request', watch: watch(), changes: ['merged', 'closed'] }]
    await call('work.side', { action: 'wait', conditions, missing: 'The merge, before my own work' })
    care()
    return 'Waiting.'
  })
  hub.checks('FAILURE', ['lint'])
  await hub.poll(watch())
  assert.equal(repairs().length, 1)
})

test('a repair that starts beside a session just started from a number keeps that session from pushing', async (t) => {
  const { f, hub, follow, repairs, watch } = await short(t)
  await f.run(async (_, __, c) => {
    const care = await follow(c)
    care()
    hub.checks('FAILURE', ['lint'])
    await hub.poll(watch())
    assert.equal(repairs().length, 1, 'nothing recorded names its pull request yet')
    f.p.run("update tasks set state='running' where id=?", repairs()[0])
    await hub.pr(c, { action: 'status', pr: url })
    const held = await hub.pr(c, { action: 'push', title: 'Mine', edits: edit('fast') })
    assert.equal(held.outcome, 'conflict')
    assert.match(held.summary, /A repair is working on this pull request now/)
    return 'I wait for the repair.'
  })
  assert.deepEqual(hub.state.pushes, [])
})
