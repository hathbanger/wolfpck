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
    ['Started a side session: Pull request 7 is merged', 'Side session returned: Pull request 7 is merged'],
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
      assert.match(prompt, /A side session is stuck/)
      return 'I cannot help.'
    })
  const told = () =>
    f.p.rows(
      "select json_extract(body,'$.text') text from events where thread=? and author='system' and body like '%is stuck: Pull%'",
      f.thread,
    )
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
  tickSides(f.p, Date.now() + 6_000)
  assert.equal(told().length, 1)
  assert.match(told()[0]!.text, /paused/)
  f.p.run("update github_watches set status='watching' where id=?", watch)
  hub.checks('SUCCESS')
  await hub.poll(watch)
  assert.equal(wakeSides(f.p), 1, 'it still wakes when the pull request moves')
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
    const waiting = await call('work.side', wait(await hub.follow(side), 'Another review'))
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
