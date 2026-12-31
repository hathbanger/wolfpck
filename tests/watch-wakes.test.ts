import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import {
  closeStaleRoutineTicks,
  chatRoutineList,
  dispatchChatRoutine,
  stopChatRoutine,
} from '../runtime/chat-routines.ts'
import { enableWatchMerge, mergeRequestHold, recordMergeRequest } from '../runtime/apps/watch-merge.ts'
import { accountToolkit, piToolkit } from '../runtime/toolkit/adapters.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { sessionDynamicTools } from '../runtime/toolkit/native-wire.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { resumeAfterRestart } from '../runtime/restart-recovery.ts'
import { hourlyChecks, wakeWorkWatches } from '../runtime/watch-wakes.ts'
import { wakeWords, watchLine } from '../runtime/watch-words.ts'
import {
  checkWorkWatchNow,
  endIdleWorkWatches,
  failWorkWatchDelivery,
  finishWorkWatchDelivery,
  wakeWorkWatchesFromGitHub,
  workWatchContext,
} from '../runtime/work-watches.ts'
import { tempPack } from './fixtures/pack.ts'
import { sideFixture } from './fixtures/side-session.ts'

const minute = 60_000
const day = 24 * 60 * minute

type Step = {
  task: Row
  run: string
  c: ReturnType<typeof agentPrincipal>
  call: (tool: string, input: Row) => ReturnType<typeof invoke>
}

function fixture(t: TestContext) {
  const pack = tempPack(t, { agents: ['Tally', 'Dibs'] })
  const member = (name: string) =>
    pack.p.one('select owner from threads where id=?', pack.threads[name]).owner as string
  const f = {
    get p() {
      return pack.p
    },
    thread: pack.threads.Tally,
    tally: member('Tally'),
    dibs: member('Dibs'),
    reopen: pack.reopen,
    /** The step of a job, with the tools it would really have. */
    step(task: Row): Step {
      const run = randomUUID()
      f.p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
      const c = agentPrincipal(f.p, task, run)
      return { task, run, c, call: (tool: string, input: Row) => invoke(f.p, c, tool as never, input) }
    },
    ask(text = 'Keep an eye on it.'): Step {
      f.p.message(f.thread, text)
      return f.step(f.p.claim()!)
    },
    async start(input: Row): ReturnType<typeof invoke> {
      const step = f.ask()
      const result = await step.call('work.watch', {
        action: 'start',
        title: 'The release',
        condition: 'It is out',
        ...input,
      })
      f.p.finish(step.task as never, 'completed')
      return result
    },
    async watch(input: Row): Promise<string> {
      const result = await f.start(input)
      assert.equal(result.outcome, 'ok', result.summary)
      return (result.data as Row).watches[0].id as string
    },
    /** What the service does on every tick. */
    tick(now = Date.now()): string | undefined {
      wakeWorkWatches(f.p, now)
      return dispatchChatRoutine(f.p, now)
    },
    /** The check that is queued, in its own step. */
    check(now = Date.now()): Step {
      const id = f.tick(now)
      assert.ok(id, 'a check starts')
      const task = f.p.claim()!
      assert.equal(task.id, id)
      return f.step(task)
    },
    async report(check: Step, more: Row = {}): ReturnType<typeof invoke> {
      const result = await check.call('work.watch', {
        action: 'report',
        status: 'waiting',
        observation: 'Not yet.',
        ...more,
      })
      if (result.outcome === 'ok') f.p.finish(check.task as never, 'completed')
      return result
    },
    list: (id: string): Row => chatRoutineList(f.p, f.thread, id)[0],
    wakes: (id: string): string => watchLine(f.list(id) as never),
    checks: (id: string) => f.p.one('select count(*) n from chat_routine_ticks where routine=?', id).n as number,
    pull(number: number): string {
      const id = randomUUID()
      f.p.run(
        `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
          values(?,?,?,'org/repo',?,?,'[]',?,'watching',1,1)`,
        id,
        f.tally,
        f.thread,
        number,
        'https://github.com/org/repo/pull/' + number,
        JSON.stringify({
          kind: 'pull_request',
          state: 'OPEN',
          head: 'a',
          ci: 'PENDING',
          review: '',
          checks: [],
          failed: [],
        }),
      )
      return id
    },
    /** What the next read of GitHub saves. */
    saw: (id: string, facts: Row, status = 'watching'): unknown =>
      f.p.run(
        'update github_watches set snapshot=json_patch(snapshot,?),status=? where id=?',
        JSON.stringify(facts),
        status,
        id,
      ),
    /** A job Tally assigned to Dibs. */
    job(): string {
      const lead = f.p.message(f.thread, 'Hand this on.')
      const task = f.p.claim()!
      assert.equal(task.id, lead)
      const child = f.p.task(task.root, f.dibs, pack.threads.Dibs, 'Do it', 'running', lead)
      f.p.finish(task, 'completed')
      return child
    },
    end: (task: string, state = 'completed'): unknown => f.p.run('update tasks set state=? where id=?', state, task),
  }
  return f
}
const onPull = (watch: string, ...changes: string[]) => ({ on: 'pull_request', watch, changes })

test('a watch sleeps until its pull request changes, and its check hears what happened', async (t) => {
  const f = fixture(t)
  const pull = f.pull(1905)
  const started = await f.start({ wakeOn: [onPull(pull, 'checks', 'merged')] })
  assert.equal(started.outcome, 'ok', started.summary)
  const id = (started.data as Row).watches[0].id
  assert.match(started.summary, /It wakes when #1905’s checks finish or it is merged\./)
  assert.equal((started.data as Row).now[0].checks, 'PENDING', 'the agent can see whether it was already too late')
  assert.equal(f.wakes(id), 'Wakes when #1905’s checks finish or it is merged')
  assert.equal(f.tick(Date.now() + 2 * day), undefined, 'nothing happened, so no check costs anything')

  f.saw(pull, { ci: 'SUCCESS' })
  const check = f.check()
  const told = workWatchContext(f.p, check.task.id)
  assert.match(told, /The pull request changed: checks\. https:\/\/github\.com\/org\/repo\/pull\/1905/)
  assert.match(told, /After this check the watch wakes when #1905’s checks finish or it is merged/)
  const report = await f.report(check)
  assert.match(report.summary, /It wakes when #1905’s checks finish/)
  assert.equal(f.tick(), undefined, 'the same facts do not wake it twice')
  f.saw(pull, { state: 'MERGED' }, 'finished')
  assert.match(workWatchContext(f.p, f.check().task.id), /changed: merged.*\nNothing is left that can wake this watch/s)
})

test('events during a check give one more check, also after a restart', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  const id = await f.watch({ wakeOn: [onPull(pull, 'checks', 'head')] })
  f.saw(pull, { ci: 'FAILURE', failed: ['unit'] })
  const check = f.check()
  f.saw(pull, { head: 'b', ci: 'PENDING', failed: [] })
  assert.equal(f.tick(), undefined, 'one check at a time')
  f.saw(pull, { head: 'c', ci: 'SUCCESS' })
  assert.equal(f.tick(), undefined)
  // Setting the same condition again must not hide what came while the check ran.
  const report = await f.report(check, { wakeOn: [onPull(pull, 'checks', 'head')] })
  assert.equal(report.outcome, 'ok', report.summary)
  f.reopen()
  const next = f.check()
  assert.match(workWatchContext(f.p, next.task.id), /changed: checks, head/)
  await f.report(next)
  assert.equal(f.tick(), undefined)
  assert.equal(f.checks(id), 2)
})

test('what a report waits for next replaces what came up during the check', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  await f.watch({ wakeOn: [onPull(pull, 'checks')] })
  f.saw(pull, { ci: 'FAILURE' })
  const check = f.check()
  f.saw(pull, { ci: 'SUCCESS' })
  assert.equal(f.tick(), undefined)
  await f.report(check, { wakeOn: [{ on: 'time', minutes: 60 }] })
  assert.equal(f.tick(Date.now() + 10 * minute), undefined)
})

test('a job wakes it once, and a watch that nothing can wake says so', async (t) => {
  const f = fixture(t)
  const job = f.job()
  const id = await f.watch({ wakeOn: [{ on: 'job', task: job }] })
  assert.equal(f.wakes(id), 'Wakes when Dibs’s job ends')
  assert.equal(f.tick(), undefined)
  f.end(job, 'blocked')
  f.reopen()
  const check = f.check()
  assert.match(workWatchContext(f.p, check.task.id), new RegExp(`Job ${job} ended: blocked`))
  const report = await check.call('work.watch', { action: 'report', status: 'blocked', observation: 'Dibs is stuck.' })
  assert.match(report.summary, /Nothing can wake this watch now/)
  assert.equal(f.wakes(id), 'Checking now')
  const card = JSON.parse(f.p.one('select body from live_messages where source=?', 'work-watch/' + id).body)
  assert.match(JSON.stringify(card), /Nothing can wake it now/)

  const again = await f.report(check, { status: 'blocked', wakeOn: [{ on: 'time', minutes: 30 }] })
  assert.match(again.summary, /It wakes (at|on) /)
  assert.match(f.wakes(id), /^Wakes (at|on) /)
  assert.equal(f.tick(Date.now() + 29 * minute), undefined, 'the job counts once')
  assert.ok(f.tick(Date.now() + 31 * minute), 'a blocked watch still wakes')
})

test('a watch cannot wait for something that is over, for a stranger’s job or for itself', async (t) => {
  const f = fixture(t)
  const ended = f.job()
  f.end(ended)
  const late = await f.start({ wakeOn: [{ on: 'job', task: ended }] })
  assert.equal(late.outcome, 'stale')
  assert.match(late.summary, /already ended: completed/)
  f.p.message(f.p.one('select thread from tasks where id=?', ended).thread, 'Something of its own')
  const other = f.p.claim()!
  assert.equal(other.owner, f.dibs)
  assert.equal((await f.start({ wakeOn: [{ on: 'job', task: other.id }] })).outcome, 'failed')
  assert.equal(f.p.one('select count(*) n from work_watches').n, 0, 'a refused start leaves nothing behind')

  const step = f.ask()
  const own = await step.call('work.watch', {
    action: 'start',
    title: 'Me',
    condition: 'I am done',
    wakeOn: [{ on: 'job', task: step.task.id }],
  })
  assert.match(own.summary, /That is this job/)
  f.p.finish(step.task as never, 'completed')
  await f.watch({ wakeOn: [{ on: 'time', minutes: 5 }] })
  const check = f.check(Date.now() + 6 * minute)
  const loop = await f.report(check, { wakeOn: [{ on: 'job', task: check.task.id }] })
  assert.match(loop.summary, /That is this job/)
})

test('a watch that causes what it waits for runs a few times an hour, and loses nothing', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  const id = await f.watch({ wakeOn: [onPull(pull, 'comment')] })
  const from = Date.now()
  // Every check leaves a comment, and a bot answers it.
  const answered = (n: number) => f.saw(pull, { latestComment: { id: 'answer-' + n } })
  answered(0)
  let ran = 0
  for (let at = from; at < from + 60 * minute; at += minute) {
    if (!f.tick(at)) continue
    await f.report(f.step(f.p.claim()!))
    answered(++ran)
  }
  assert.equal(ran, hourlyChecks)
  assert.ok(f.tick(from + 61 * minute), 'the last answer is still seen')
  assert.equal(f.checks(id), hourlyChecks + 1)
})

test('news about a pull request that changes nothing on it soon wakes a watch only hourly', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  await f.watch({ wakeOn: [onPull(pull, 'comment')] })
  const from = Date.now()
  let ran = 0
  for (let at = from; at < from + 50 * minute; at += minute) {
    f.p.run(
      `insert into watch_signals(watch,key,reason,subject,head,state,source,at,outcome) values(?,?,'thread','own','a','x','test',?,'observed')`,
      pull,
      randomUUID(),
      at,
    )
    if (!f.tick(at)) continue
    await f.report(f.step(f.p.claim()!))
    ran++
  }
  assert.equal(ran, 2)
  assert.ok(f.tick(from + 62 * minute))
})

test('a check that asked the owner waits for the answer instead of trying again', async (t) => {
  const f = fixture(t)
  const job = f.job()
  const id = await f.watch({ wakeOn: [{ on: 'job', task: job }] })
  f.end(job)
  const check = f.check()
  const asked = await check.call('team.ask_owner', { question: 'Which release?', answers: ['12', '13'] })
  assert.equal(asked.outcome, 'ok', asked.summary)
  finishWorkWatchDelivery(f.p, check.task.id, check.run)
  assert.equal(f.list(id).nextAt, null)
})

test('a timed watch that keeps finding nothing new goes on hourly, until it finds something', async (t) => {
  const f = fixture(t)
  const again = { wakeOn: [{ on: 'time', minutes: 5 }] }
  const id = await f.watch(again)
  const at = () => f.list(id).watchWakes[0].at as number
  const round = async (facts?: Row) => {
    const check = f.check(at())
    const { id: receipt } = await check.call('pack.query', { sql: 'select 1 as seen' })
    const report = await f.report(check, { ...again, ...(facts && { facts, evidence: [receipt] }) })
    assert.equal(report.outcome, 'ok', report.summary)
    return Math.round((at() - Date.now()) / minute)
  }
  assert.deepEqual([await round(), await round(), await round()], [5, 60, 60])
  assert.equal(await round({ milestone: 'Half of it is out' }), 5)
})

test('a paused Pack, a stopped watch and a denied tool keep it asleep, and only a stop is for good', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  const wakeOn = [onPull(pull, 'checks')]
  const stopped = await f.watch({ title: 'Stopped', wakeOn })
  const id = await f.watch({ title: 'Kept', wakeOn })
  stopChatRoutine(f.p, stopped)
  f.saw(pull, { ci: 'SUCCESS' })
  f.p.run('update pack set paused=1')
  assert.deepEqual(wakeWorkWatches(f.p), [])
  f.p.run('update pack set paused=0')
  for (const resource of ['work.watch', 'routine.chat', 'github.watch']) {
    f.p.run('insert into kit_denials values(?,?)', f.tally, resource)
    assert.deepEqual(wakeWorkWatches(f.p), [], resource)
    assert.match(f.wakes(id), /\((watches are off for this agent|this agent has no access to it)\)$/)
    assert.equal(endIdleWorkWatches(f.p, Date.now() + 4 * day), 0, 'access can come back')
    f.p.run('delete from kit_denials')
  }
  f.p.run('insert into kit_denials values(?,?)', f.tally, 'github.watch')
  assert.equal((await f.start({ title: 'Third', wakeOn })).outcome, 'denied')
  f.p.run('delete from kit_denials')
  assert.deepEqual(wakeWorkWatches(f.p), [id], 'what happened meanwhile still wakes it, and never the stopped one')
})

test('a check that fails does not lose what woke it, and gives up after two retries', async (t) => {
  const f = fixture(t)
  const job = f.job()
  const id = await f.watch({ wakeOn: [{ on: 'job', task: job }] })
  f.end(job)
  let now = Date.now()
  const lost = f.check(now)
  f.p.finish(lost.task as never, 'blocked')
  failWorkWatchDelivery(f.p, lost.task.id, 'The model went away')
  assert.equal(f.tick(now + 5 * minute), undefined)
  const silent = f.check((now += 11 * minute))
  assert.match(workWatchContext(f.p, silent.task.id), new RegExp(`Job ${job} ended`))
  f.p.finish(silent.task as never, 'completed')
  finishWorkWatchDelivery(f.p, silent.task.id, silent.run)
  const last = f.check((now += 11 * minute))
  assert.match(workWatchContext(f.p, last.task.id), new RegExp(`Job ${job} ended`))
  f.p.finish(last.task as never, 'blocked')
  failWorkWatchDelivery(f.p, last.task.id, 'The model went away')
  assert.equal(f.tick(now + day), undefined)
  assert.equal(f.wakes(id), 'Nothing can wake it now')
})

test('a linked pull request that changes during a retry still gets its check', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  const job = f.job()
  const id = await f.watch({ githubWatch: pull, wakeOn: [{ on: 'job', task: job }] })
  f.end(job)
  const now = Date.now()
  const lost = f.check(now)
  f.p.finish(lost.task as never, 'blocked')
  failWorkWatchDelivery(f.p, lost.task.id, 'The model went away')
  const retry = f.check(now + 11 * minute)
  wakeWorkWatchesFromGitHub(f.p, pull, now + 12 * minute)
  assert.equal((await f.report(retry)).outcome, 'ok')
  assert.equal(f.list(id).nextAt, now + 12 * minute)
  assert.ok(f.tick(now + 13 * minute))
})

test('a check that reports after all takes back only the retry planned for it', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  const job = f.job()
  const id = await f.watch({ githubWatch: pull, wakeOn: [{ on: 'job', task: job }] })
  f.end(job)
  const check = f.check()
  const again = () => {
    f.p.run("update tasks set state='blocked' where id=?", check.task.id)
    failWorkWatchDelivery(f.p, check.task.id, 'The model went away')
    f.p.run("update tasks set state='running' where id=?", check.task.id)
  }
  again()
  assert.ok(f.list(id).nextAt)
  await check.call('work.watch', { action: 'report', status: 'waiting', observation: 'Read it after all.' })
  assert.equal(f.list(id).nextAt, null)
  again()
  const news = Date.now()
  wakeWorkWatchesFromGitHub(f.p, pull, news)
  await f.report(check)
  assert.equal(f.list(id).nextAt, news)
})

test('a change due at the time of a planned retry keeps that check', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  const id = await f.watch({ githubWatch: pull, wakeOn: [onPull(pull, 'comment')] })
  const from = Date.now()
  let check!: ReturnType<typeof f.check>
  for (let at = 1; at <= hourlyChecks; at++) {
    f.saw(pull, { latestComment: { id: 'c' + at } })
    check = f.check(from + at * minute)
    if (at < hourlyChecks) await f.report(check)
  }
  f.p.run("update tasks set state='blocked' where id=?", check.task.id)
  failWorkWatchDelivery(f.p, check.task.id, 'The model went away')
  f.p.run("update tasks set state='running' where id=?", check.task.id)
  const planned = f.p.one('select next_at from chat_routines where id=?', id).next_at
  wakeWorkWatchesFromGitHub(f.p, pull, from + 7 * minute)
  assert.equal((await f.report(check)).outcome, 'ok')
  assert.equal(f.list(id).nextAt, planned)
})

test('retries count toward the six checks an hour', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  await f.watch({ wakeOn: [onPull(pull, 'comment')] })
  const from = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: from })
  const started: number[] = []
  for (let at = 0; at < 180; at++) {
    t.mock.timers.setTime(from + at * minute)
    f.saw(pull, { latestComment: { id: 'c' + at } })
    if (!f.tick()) continue
    started.push(at)
    const check = f.step(f.p.claim()!)
    if (started.length % 3) await f.report(check)
    else {
      f.p.finish(check.task as never, 'blocked')
      failWorkWatchDelivery(f.p, check.task.id, 'The model went away')
    }
  }
  t.mock.timers.reset()
  const busiest = Math.max(...started.map((from) => started.filter((at) => at >= from && at < from + 60).length))
  assert.equal(busiest, hourlyChecks)
})

for (const command of [false, true])
  test(`a check cut off by a restart ${command ? 'during a command is replaced' : 'goes on'}`, async (t) => {
    const f = fixture(t)
    const job = f.job()
    const id = await f.watch({ wakeOn: [{ on: 'job', task: job }] })
    f.end(job)
    const check = f.check()
    if (command)
      f.p.run(
        `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,job_allowance)
          values('command','agent',?,'',?,?,?,'computer.run','','',?,'running',0)`,
        f.tally,
        f.thread,
        check.run,
        check.task.root,
        Date.now(),
      )
    f.reopen()
    assert.deepEqual(resumeAfterRestart(f.p), command ? { resumed: 0, held: 1 } : { resumed: 1, held: 0 })
    if (!command) {
      assert.equal(f.p.claim()!.id, check.task.id)
      assert.match(workWatchContext(f.p, check.task.id), new RegExp(`Job ${job} ended`))
      return
    }
    assert.notEqual(f.wakes(id), 'Nothing can wake it now')
    const next = f.check(Date.now() + 11 * minute)
    assert.notEqual(next.task.id, check.task.id)
    closeStaleRoutineTicks(f.p)
    const told = workWatchContext(f.p, next.task.id)
    assert.match(told, new RegExp(`Job ${job} ended`))
    assert.match(told, /Do not repeat it/)
    assert.equal(f.p.one('select state from tasks where id=?', check.task.id).state, 'cancelled', 'it is not run again')
    assert.equal(f.p.one("select outcome from kit_activity where id='command'").outcome, 'interrupted')
  })

test('a check the owner stops is not tried again', async (t) => {
  const f = fixture(t)
  const job = f.job()
  await f.watch({ wakeOn: [{ on: 'job', task: job }] })
  f.end(job)
  const check = f.check()
  f.p.cancel(check.task.root)
  failWorkWatchDelivery(f.p, check.task.id, 'Stopped')
  assert.equal(f.tick(Date.now() + day), undefined)
})

test('a report that says done ends every condition', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  await f.watch({ wakeOn: [onPull(pull, 'checks')] })
  f.saw(pull, { ci: 'SUCCESS' })
  const check = f.check()
  const read = await check.call('pack.query', { sql: 'select 1 as done' })
  assert.equal((await f.report(check, { status: 'done', evidence: [read.id] })).outcome, 'ok')
  f.saw(pull, { ci: 'FAILURE' })
  assert.equal(f.tick(), undefined)
})

test('one message can start several watches, and repeating a call changes nothing', async (t) => {
  const f = fixture(t)
  const step = f.ask('Watch both.')
  const [one, two] = [f.pull(1), f.pull(2)]
  const start = (title: string, pull: string) =>
    step.call('work.watch', { action: 'start', title, condition: 'Merged', wakeOn: [onPull(pull, 'merged')] })
  const ids = []
  for (const [title, pull] of [
    ['One', one],
    ['Two', two],
    ['One', one],
  ] as const) {
    const result = await start(title, pull)
    assert.equal(result.outcome, 'ok', result.summary)
    ids.push((result.data as Row).watches[0].id)
  }
  assert.equal(ids[0], ids[2])
  assert.notEqual(ids[0], ids[1])
  assert.equal((await start('One', two)).outcome, 'conflict')
  assert.equal(f.wakes(ids[0]), 'Wakes when #1 is merged')
})

test('the cleanup of idle watches spares every one that something can still wake', async (t) => {
  const f = fixture(t)
  const job = f.job()
  const pull = f.pull(8)
  const ids = {
    job: await f.watch({ title: 'Job', wakeOn: [{ on: 'job', task: job }] }),
    time: await f.watch({ title: 'Time', wakeOn: [{ on: 'time', minutes: 10 * 24 * 60 }] }),
    pull: await f.watch({ title: 'Pull', wakeOn: [onPull(pull, 'merged')] }),
    spent: await f.watch({ title: 'Spent', wakeOn: [{ on: 'time', minutes: 5 }] }),
  }
  await f.report(f.check(Date.now() + 6 * minute))
  const later = Date.now() + 5 * day
  assert.equal(endIdleWorkWatches(f.p, later), 1)
  assert.deepEqual(
    Object.values(ids).map((id) => f.list(id).status),
    ['watching', 'watching', 'watching', 'stopped'],
  )
  f.end(job)
  assert.deepEqual(wakeWorkWatches(f.p, later), [ids.job])
})

test('the cleanup spares a watch whose event nobody has seen yet', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  const id = await f.watch({ wakeOn: [onPull(pull, 'merged')] })
  const bare = await f.watch({ title: 'Bare', wakeOn: [] })
  f.p.run('update chat_routines set next_at=null where id=?', bare)
  f.saw(pull, { state: 'MERGED' }, 'finished')
  const later = Date.now() + 4 * day
  f.p.run('update pack set paused=1')
  assert.equal(endIdleWorkWatches(f.p, later), 0, 'a paused Pack ends nothing')
  f.p.run('update pack set paused=0')
  f.p.run('insert into kit_denials values(?,?)', f.tally, 'github.watch')
  assert.equal(f.tick(later), undefined)
  assert.equal(endIdleWorkWatches(f.p, later), 1)
  assert.equal(f.list(bare).status, 'stopped')
  assert.match(f.wakes(id), /when #7 is merged \(this agent has no access to it\)/)
  f.p.run('delete from kit_denials')
  assert.deepEqual(wakeWorkWatches(f.p, later), [id])
})

test('a paused GitHub watch holds a watch without ending it', async (t) => {
  const f = fixture(t)
  const pull = f.pull(7)
  const id = await f.watch({ wakeOn: [onPull(pull, 'merged')] })
  const bare = await f.watch({ title: 'Bare' })
  f.p.run('update chat_routines set next_at=null where id=?', bare)
  f.saw(pull, {}, 'paused')
  assert.match(f.wakes(id), /its GitHub watch is paused/)
  assert.equal(endIdleWorkWatches(f.p, Date.now() + 4 * day), 1)
  assert.equal(f.list(id).status, 'watching')
  assert.equal(f.list(bare).status, 'stopped')
  checkWorkWatchNow(f.p, id, f.thread)
  assert.match((await f.report(f.check())).summary, /until somebody changes that/)
})

test('a watch from a side quest follows its pull request in the main chat', async (t) => {
  const f = sideFixture(t)
  await f.start('Pull request 7 is merged')
  const watch = randomUUID()
  await f.run(async (call, _prompt, c) => {
    f.p.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
        values(?,?,?,'org/repo',7,'https://github.com/org/repo/pull/7','[]',?,'watching',1,1)`,
      watch,
      c.member,
      c.session,
      JSON.stringify({ kind: 'pull_request', state: 'OPEN', head: 'a', ci: 'PENDING', checks: [] }),
    )
    const wakeOn = [onPull(watch, 'checks')]
    const result = await call('work.watch', { action: 'start', title: 'Seven', condition: 'Green', wakeOn })
    assert.equal(result.outcome, 'ok', result.summary)
    return 'Started.'
  })
  f.p.run("update github_watches set snapshot=json_set(snapshot,'$.ci','SUCCESS') where id=?", watch)
  assert.equal(wakeWorkWatches(f.p).length, 1)
  assert.equal(chatRoutineList(f.p, f.thread).length, 1)
})

test('a move between a side quest and its main chat keeps merge when ready, and every other move ends it', async (t) => {
  const f = sideFixture(t, ['Dibs'])
  const id = await f.start('Pull request 7 is merged')
  const other = await f.start('Something else')
  const side = f.side(id)
  const place = (watch: string) => f.p.one('select member,thread from github_watches where id=?', watch)
  const merging = (watch: string) => f.p.rows('select 1 from watch_merge where watch=?', watch).length === 1
  let number = 0
  const watched = (thread: string) => {
    const watch = randomUUID()
    f.p.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
        values(?,?,?,'org/repo',?,?,'[]',?,'watching',1,1)`,
      watch,
      side.member,
      thread,
      ++number,
      'https://github.com/org/repo/pull/' + number,
      JSON.stringify({ kind: 'pull_request', state: 'OPEN', head: 'a', ci: 'PENDING', checks: [], baseBranch: 'main' }),
    )
    enableWatchMerge(f.p, watch, 'main', false)
    assert.ok(merging(watch))
    return watch
  }
  await f.run(async (call, _given, c) => {
    for (const how of ['wakeOn', 'githubWatch']) {
      const watch = watched(side.thread)
      const asked = f.p.one("select id from events where thread=? and author='owner' limit 1", side.parent).id
      recordMergeRequest(f.p, watch, side.thread, side.member, asked)
      const input = how === 'wakeOn' ? { wakeOn: [onPull(watch, 'merged')] } : { githubWatch: watch }
      const result = await call('work.watch', { action: 'start', title: how, condition: 'Merged', ...input })
      assert.equal(result.outcome, 'ok', result.summary)
      const moved = f.p.one('select * from github_watches where id=?', watch)
      assert.equal(moved.thread, side.parent)
      assert.ok(merging(watch), how)
      const { consent } = f.p.one('select consent from watch_merge where watch=?', watch)
      assert.equal(mergeRequestHold(f.p, moved, consent, 'a'), undefined, 'the merge still counts as asked for')
    }
    return 'Started.'
  })
  const move = (watch: string, to: Row) => {
    const now: Row = { ...place(watch), status: 'watching', ...to }
    f.p.run(
      'update github_watches set member=?,thread=?,status=? where id=?',
      now.member,
      now.thread,
      now.status,
      watch,
    )
    return merging(watch)
  }
  assert.ok(move(watched(side.parent), { thread: side.thread }), 'back into the side quest')
  assert.ok(!move(watched(side.thread), { thread: f.side(other).thread }), 'into another side quest')
  const dibs = { member: f.p.one("select id from agents where name='Dibs'").id, thread: f.pack.threads.Dibs }
  assert.ok(!move(watched(side.thread), dibs), 'to another agent')
  assert.ok(!move(watched(side.thread), { member: dibs.member }), 'another agent in the same chat')
  assert.ok(!move(watched(side.parent), { thread: side.thread, member: dibs.member }), 'another agent in its chats')
  assert.ok(!move(watched(side.thread), { thread: dibs.thread }), 'to another chat')
  assert.ok(!move(watched(side.thread), { thread: side.parent, status: 'stopped' }), 'a watch that stops')
  const stopped = watched(side.thread)
  f.p.run("update side_sessions set stage='stopped' where id=?", id)
  assert.ok(!move(stopped, { thread: side.parent }), 'out of a side quest that was stopped')
})

test('every provider offers the conditions, in a chat and in a check', async (t) => {
  const f = fixture(t)
  const kinds = (schema: Row) =>
    (schema.properties.wakeOn.items.oneOf ?? schema.properties.wakeOn.items.anyOf).map(
      (one: Row) => one.properties.on.const,
    )
  const offered = (step: Step) => {
    const signal = new AbortController().signal
    const bridge = accountToolkit(f.p, step.c, signal)
    const named = (tools: Row[]) => tools.find(({ name }) => name === 'pack_work_watch')!
    return [
      named(piToolkit(f.p, step.c, signal) as Row[]).parameters,
      named(sessionDynamicTools(bridge) as Row[]).inputSchema,
    ]
  }
  const step = f.ask()
  for (const schema of offered(step)) assert.deepEqual(kinds(schema), ['pull_request', 'job', 'time'])
  f.p.finish(step.task as never, 'completed')
  await f.watch({ wakeOn: [{ on: 'time', minutes: 5 }] })
  const check = f.check(Date.now() + 6 * minute)
  for (const schema of offered(check)) assert.deepEqual(kinds(schema), ['pull_request', 'job', 'time'])
  const many = Array.from({ length: 9 }, () => ({ on: 'time', minutes: 5 }))
  assert.equal((await f.report(check, { wakeOn: many })).outcome, 'failed')
})

test('what a watch waits for reads as a sentence', () => {
  const now = new Date(2026, 11, 31, 9).getTime()
  const at = new Date(2026, 11, 31, 14, 5).getTime()
  assert.match(
    wakeWords([{ text: 'when Tally’s job ends' }, { at }], now),
    /^when Tally’s job ends or at \S*2:05|14:05/,
  )
  assert.match(wakeWords([{ at: at + day }], now), /^on .+ at /)
  assert.equal(wakeWords([]), '')
})
