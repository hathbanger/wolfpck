import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal, type invoke } from '../runtime/toolkit/host.ts'
import { manageWatches, dispatchWatch, runWatchCheck, recoverWatches } from '../runtime/github-watches.ts'
import { setCare } from '../runtime/apps/watch-care.ts'
import { listenTargets, routeGithubSignal, wakeFromEvent, watchWakeReport } from '../runtime/watch-signals.ts'

const minute = 60_000
const far = () => Date.now() + 60 * minute

type Check = {name: string; state: string; url?: string}
function fixture(t: {after: (fn: () => void) => void}) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-signals-')))
  const id = randomUUID()
  const state = {p: new Pack(path, id, 'Signals')}
  t.after(() => { state.p.db.close(); rmSync(path, {recursive: true, force: true}) })
  const member = state.p.one('select owner from threads where id=?',
    state.p.agent('Tally', 'Watches PRs', 'T', {provider: 'ollama', model: 'fixture'})).owner
  const prs = new Map<number, Record<string, any>>()
  const item = (number: number) => {
    const head = String(number % 10).repeat(40)
    const pr = {number, kind: 'pull_request', url: 'https://github.com/org/repo/pull/' + number, title: 'PR ' + number,
      labels: [], state: 'OPEN', baseBranch: 'main',
      tracking: {ci: 'PENDING', draft: false, head, linked: [], review: '', reviews: 0, comments: 0, mergeable: 'MERGEABLE',
        failed: [], assignees: [], threads: 0, latestInline: null, checks: [{name: 'unit', state: 'PENDING'}] as Check[]}}
    prs.set(number, pr)
    return pr
  }
  const lookup = async (n: number) => ({issues: [prs.get(n)], configuredRepository: 'org/repo'})
  let reads = 0
  const read: typeof invoke = async (_p, principal, _tool, args: any) => {
    principal.guard()
    reads++
    return {id: randomUUID(), outcome: 'ok', summary: 'OK', data: await lookup(args.number), provenance: [], artifacts: [], next: null}
  }
  const start = async (number: number) => {
    item(number)
    const c = ownerPrincipal(state.p, member)
    const result = await manageWatches(state.p, c, {action: 'start', target: '#' + number, care: false}, lookup, c.guard)
    return (result.watches[0] as {watchId?: string}).watchId!
  }
  const running = (task: string) => {
    state.p.run("update tasks set state='running',epoch=epoch+1,started=? where id=?", Date.now(), task)
    return state.p.one('select * from tasks where id=?', task)
  }
  const run = (task: string, during?: () => void) => runWatchCheck(state.p, running(task), new AbortController().signal,
    during ? async (...args) => { const result = await read(...args); during(); return result } : read)
  const poll = async (watch: string) => run(dispatchWatch(state.p, Date.now(), watch)!)
  const due = (watch: string) => state.p.one('select next_at from github_watches where id=?', watch).next_at <= Date.now()
  const defer = (...watches: string[]) => { for (const w of watches) state.p.run('update github_watches set next_at=? where id=?', far(), w) }
  const signal = (number: number, s: Record<string, string>) =>
    routeGithubSignal(state.p, {repository: 'org/repo', number, head: prs.get(number)!.tracking.head, ...s}).outcomes.map(o => o.outcome)
  const events = (watch: string) => state.p.one('select count(*) n from watch_events where watch=?', watch).n
  const chat = () => state.p.one("select count(*) n from events where kind='text'").n
  return {state, path, id, prs, start, run, poll, due, defer, signal, events, chat, reads: () => reads}
}

test('a passed check wakes only its current-head watch and replays or fallback polls add no transition', async t => {
  const f = fixture(t)
  const a = await f.start(41), b = await f.start(42)
  await f.poll(a); await f.poll(b)
  f.defer(a, b)
  const pr = f.prs.get(41)!.tracking
  pr.checks = [{name: 'unit', state: 'SUCCESS'}]; pr.ci = 'SUCCESS'
  assert.deepEqual(f.signal(41, {reason: 'check', subject: 'unit', state: 'SUCCESS', attempt: '1'}), ['wake'])
  assert.equal(f.due(a), true)
  assert.equal(f.due(b), false)
  assert.deepEqual(f.signal(41, {reason: 'check', subject: 'unit', state: 'SUCCESS', attempt: '1'}), ['duplicate'])
  const task = dispatchWatch(f.state.p)!
  assert.equal(dispatchWatch(f.state.p), undefined, 'the unrelated PR stays on its schedule')
  assert.deepEqual(JSON.parse(f.state.p.one('select reasons from watch_wake_checks where task=?', task).reasons), ['check'])
  const before = f.events(a)
  await f.run(task)
  assert.equal(f.events(a), before + 1)
  assert.equal(f.state.p.one('select transitions from watch_wake_checks where task=?', task).transitions, 2)
  await f.poll(a)
  assert.equal(f.events(a), before + 1, 'an unchanged fallback poll is quiet')
  assert.equal(f.state.p.one('select transitions from watch_wake_checks order by dispatched desc,rowid desc limit 1').transitions, 0)
  f.defer(a)
  assert.deepEqual(f.signal(41, {reason: 'check', subject: 'unit', state: 'SUCCESS', attempt: '1'}), ['duplicate'])
  assert.deepEqual(f.signal(41, {reason: 'check', subject: 'unit', state: 'SUCCESS', attempt: '2'}), ['unchanged'], 'a rerun with the same result is not a new condition')
  assert.equal(f.due(a), false)
  assert.equal(f.state.p.one("select count(*) n from github_watch_checks where watch=?", a).n, 3)

  pr.checks = [{name: 'unit', state: 'FAILURE'}]; pr.ci = 'FAILURE'; pr.failed = ['unit']
  assert.deepEqual(f.signal(41, {reason: 'check', subject: 'unit', state: 'FAILURE', attempt: '3'}), ['wake'], 'a rerun that changes the result wakes')
  await f.poll(a)
  f.defer(a)
  assert.deepEqual(f.signal(41, {reason: 'check', subject: 'unit', state: 'IN_PROGRESS', attempt: '1'}), ['stale'], 'an older attempt cannot replace the current result')
  assert.equal(f.due(a), false)
})

test('a stale delivery cannot affect a newer head while another PR progresses', async t => {
  const f = fixture(t)
  const a = await f.start(41), b = await f.start(42)
  await f.poll(a); await f.poll(b)
  f.defer(a, b)
  const pr = f.prs.get(41)!.tracking
  const oldHead = pr.head
  pr.head = 'c'.repeat(40); pr.checks = [{name: 'unit', state: 'QUEUED'}]
  assert.deepEqual(f.signal(41, {reason: 'head', subject: 'head', state: pr.head}), ['wake'])
  const inFlight = dispatchWatch(f.state.p, Date.now(), a)!
  await f.run(inFlight, () => {
    assert.deepEqual(f.signal(42, {reason: 'thread', subject: 'unresolved', state: '1:r1'}), ['wake'])
    assert.equal(f.due(b), true, 'PR 42 is not held behind PR 41')
    assert.deepEqual(f.signal(41, {reason: 'check', subject: 'unit', state: 'QUEUED'}), ['wake'])
  })
  assert.equal(f.due(a), false, 'the poll observed the in-flight delivery, so no second read is queued')
  assert.equal(f.state.p.one("select outcome from watch_signals where watch=? and reason='check'", a).outcome, 'observed')
  assert.equal(f.state.p.one("select head from watch_facts where watch=? and reason='check' and subject='unit'", a).head, pr.head)
  assert.deepEqual(routeGithubSignal(f.state.p, {repository: 'org/repo', number: 41, head: oldHead, reason: 'check', subject: 'unit', state: 'SUCCESS'})
    .outcomes.map(o => o.outcome), ['stale'])
  assert.deepEqual(routeGithubSignal(f.state.p, {repository: 'org/repo', number: 41, head: oldHead, reason: 'head', subject: 'head', state: oldHead})
    .outcomes.map(o => o.outcome), ['duplicate'])
  assert.equal(f.due(a), false)
  assert.equal(f.state.p.one("select state from watch_facts where watch=? and reason='check' and subject='unit'", a).state, 'QUEUED')
  const next = dispatchWatch(f.state.p)!
  assert.equal(f.state.p.one('select watch from github_watch_checks where task=?', next).watch, b)
  assert.deepEqual(routeGithubSignal(f.state.p, {repository: 'org/repo', number: 77, head: oldHead, reason: 'check', subject: 'unit', state: 'SUCCESS'}).outcomes, [])
  assert.throws(() => routeGithubSignal(f.state.p, {repository: 'org/repo', number: 41, head: 'HEAD', reason: 'check', subject: 'unit', state: 'SUCCESS'}))
})

test('a change missed during a disconnect is reconciled once and a pending wake survives restart', async t => {
  const f = fixture(t)
  const a = await f.start(41)
  await f.poll(a)
  const pr = f.prs.get(41)!.tracking
  pr.mergeable = 'CONFLICTING'
  const before = f.events(a), chatBefore = f.chat()
  await f.poll(a)
  assert.equal(f.events(a), before + 1)
  assert.match(f.state.p.one('select detail from watch_events where watch=? order by id desc limit 1', a).detail, /merge conflicts need resolution/)
  assert.equal(f.chat(), chatBefore + 1)
  f.defer(a)
  assert.deepEqual(f.signal(41, {reason: 'conflict', subject: 'mergeable', state: 'CONFLICTING:main'}), ['unchanged'], 'the late delivery after reconnect is already reconciled')
  assert.equal(f.due(a), false)
  assert.equal(f.chat(), chatBefore + 1)

  const inFlight = dispatchWatch(f.state.p, Date.now(), a)!
  f.state.p.run("update tasks set state='running' where id=?", inFlight)
  pr.checks = [{name: 'unit', state: 'SUCCESS'}]
  assert.deepEqual(f.signal(41, {reason: 'check', subject: 'unit', state: 'SUCCESS'}), ['wake'])
  f.defer(a)
  f.state.p.db.close()
  f.state.p = new Pack(f.path, f.id)
  f.state.p.run("update tasks set state='interrupted' where id=?", inFlight)
  recoverWatches(f.state.p)
  assert.equal(f.due(a), true, 'the persisted delivery is due after restart')
  await f.run(inFlight)
  assert.equal(f.state.p.one("select outcome from watch_signals where watch=? and reason='check'", a).outcome, 'observed')
  assert.equal(f.due(a), false)
  assert.equal(f.state.p.one('select count(*) n from github_watch_checks where watch=?', a).n, 3)
})

test('wake routing reports latency, duplicates and GitHub reads for a multi-PR fixture', async t => {
  const f = fixture(t)
  const watches = [await f.start(41), await f.start(42), await f.start(43)]
  for (const w of watches) await f.poll(w)
  const since = Date.now()
  const readsBefore = f.reads()
  const scheduled = watches.map(w => f.state.p.one('select next_at from github_watches where id=?', w).next_at)
  for (const [i, number] of [41, 42, 43].entries()) {
    const pr = f.prs.get(number)!.tracking
    pr.checks = [{name: 'unit', state: 'SUCCESS'}]; pr.ci = 'SUCCESS'
    assert.deepEqual(f.signal(number, {reason: 'check', subject: 'unit', state: 'SUCCESS', attempt: '1'}), ['wake'])
    assert.deepEqual(f.signal(number, {reason: 'check', subject: 'unit', state: 'SUCCESS', attempt: '1'}), ['duplicate'])
    if (i === 1) assert.deepEqual(f.signal(number, {reason: 'check', subject: 'ci', state: 'SUCCESS'}), ['wake'])
  }
  let task
  while ((task = dispatchWatch(f.state.p))) await f.run(task)
  const report = watchWakeReport(f.state.p, since)
  const pollingLatency = Math.min(...scheduled) - since
  t.diagnostic(JSON.stringify({...report, pollingLatencyMs: pollingLatency}))
  assert.equal(report.checks, 3)
  assert.equal(report.wakeChecks, 3)
  assert.equal(report.githubReads, 3)
  assert.equal(f.reads() - readsBefore, 3)
  assert.equal(report.duplicateDeliveries, 3)
  assert.equal(report.deliveries, 7)
  assert.ok(report.medianWakeToResultMs! < 5_000)
  assert.ok(pollingLatency >= 14 * minute, 'periodic polling alone would wait for the next interval')
  assert.equal(f.state.p.one("select count(*) n from watch_signals where outcome='wake' and task is null").n, 0)
})

test('an event from GitHub only makes the watch due, and many before a check need one', async t => {
  const f = fixture(t)
  const watch = await f.start(41)
  await f.poll(watch)
  f.defer(watch)
  const { p } = f.state
  const url = 'https://github.com/org/repo/pull/41'
  const before = p.one('select snapshot from github_watches where id=?', watch).snapshot
  assert.deepEqual(wakeFromEvent(p, 'https://github.com/org/repo/pull/99', 'e0'), [])
  assert.deepEqual(wakeFromEvent(p, url, 'e1'), ['wake'])
  assert.equal(f.due(watch), true)
  assert.equal(p.one('select snapshot from github_watches where id=?', watch).snapshot, before, 'the event itself says nothing')
  assert.deepEqual(wakeFromEvent(p, url, 'e2'), ['ignored'], 'the check to come covers it')
  const task = dispatchWatch(p)!
  // This one may be newer than what the running check read.
  await f.run(task, () => assert.deepEqual(wakeFromEvent(p, url, 'e3'), ['wake']))
  assert.equal(f.due(watch), true)
  await f.poll(watch)
  f.defer(watch)
  assert.deepEqual(wakeFromEvent(p, url, 'e3'), ['duplicate'])
  assert.equal(f.due(watch), false)
  for (let i = 0; i < 30; i++) {
    wakeFromEvent(p, url, 'many' + i)
    p.run("update watch_signals set task=? where watch=? and task is null", task, watch)
  }
  assert.equal(p.one("select count(*) n from watch_signals where watch=? and reason='event'", watch).n, 20, 'an hour has a limit')
})

test('only open pull requests under repair in the named repositories are listened to', async t => {
  const f = fixture(t)
  const { p } = f.state
  const [a, b] = [await f.start(41), await f.start(42)]
  assert.deepEqual(listenTargets(p, ['org/repo']), [])
  for (const id of [a, b]) setCare(p, p.one('select * from github_watches where id=?', id), { kind: 'pull_request', state: 'OPEN' }, true)
  assert.deepEqual(listenTargets(p, ['org/repo']), ['https://github.com/org/repo/pull/42', 'https://github.com/org/repo/pull/41'])
  assert.deepEqual(listenTargets(p, ['org/other']), [])
  p.run("update github_watches set status='paused' where id=?", b)
  assert.deepEqual(listenTargets(p, ['org/repo']), ['https://github.com/org/repo/pull/41'])
  p.run('update pack set paused=1')
  assert.deepEqual(listenTargets(p, ['org/repo']), [])
})
