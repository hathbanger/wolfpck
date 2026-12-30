import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { sideWakeTimes, stopSide, currentWait } from '../runtime/side-sessions.ts'
import { sideStatus } from '../runtime/side-status.ts'
import { endTurn, quietAfter, takeTurn, turnTaken } from '../runtime/side-turns.ts'
import { wakeSides } from '../runtime/side-work.ts'
import { agentWorking, workingHead } from '../runtime/working-note.ts'
import { waitLine } from '../ui/side-lines.ts'
import { asked, chat, look, refusedFor, signal, together } from './fixtures/side-sharing.ts'

const waits = (f: ReturnType<typeof chat>, id: string) =>
  sideWakeTimes(JSON.parse(currentWait(f.p, id)!.conditions)).map(({ on, what }) => ({ on, what }))

test('while its main chat has the screen a session sleeps, says so, and wakes when it is free', async (t) => {
  const f = chat(t)
  const id = await f.fork()
  f.say('Open the window')
  const [used, slept] = [signal(), signal()]
  const step = together(
    f,
    async (call) => {
      await used.promise
      refusedFor(await call('computer.window', look), /Your main chat is using the screen/)
      const free = { action: 'wait', conditions: [{ on: 'turn', what: 'browser' }], missing: 'x' }
      assert.equal((await call('work.side', free)).outcome, 'stale', 'nobody has the browser')
      setTimeout(slept.resolve, 300)
      return ''
    },
    async (call) => {
      await call('computer.window', look)
      used.resolve()
      await slept.promise
      assert.deepEqual(waits(f, id), [{ on: 'turn', what: 'screen' }])
      assert.equal(f.state(id), 'sleeping')
      assert.equal(waitLine(sideStatus(f.p, f.side(id)).waits), 'waiting for its turn with the screen')
      assert.equal(wakeSides(f.p), 0)
      return ''
    },
  )
  await step
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (call) => {
    await call('computer.window', look)
    return ''
  })
  const [main, side] = f.seen
  assert.equal(f.seen.length, 2)
  assert.notEqual(side.run, main.run)
  assert.equal(side.thread, f.thread, 'the desktop sees the chat the owner has open')
  assert.equal(side.origin, 'key/' + asked + '. The importer is fixed')
})

test('the main chat never gets a no: it waits for the call in progress and goes next', async (t) => {
  const f = chat(t)
  await f.fork()
  f.say('Open the window')
  const [started, finish, again, done] = [signal(), signal(), signal(), signal()]
  f.holding(finish.promise)
  await together(
    f,
    async (call) => {
      const mine = call('computer.window', look)
      started.resolve()
      await again.promise
      refusedFor(await call('computer.window', look), /main chat/)
      f.holding(undefined)
      finish.resolve()
      await mine
      done.resolve()
      return ''
    },
    async (call) => {
      await started.promise
      const theirs = call('computer.window', look)
      await new Promise((next) => setTimeout(next, 150))
      assert.equal(f.seen.length, 1, 'it has not started')
      again.resolve()
      await Promise.all([theirs, done.promise])
      return ''
    },
  )
  assert.equal(f.seen.length, 2)
  assert.equal(f.most(), 1, 'never two at once')
})

/** Turns taken by steps that run now, without a model. */
async function steps(t: TestContext) {
  const f = chat(t)
  const ids = [await f.fork('One'), await f.fork('Two')]
  f.say('Main')
  const { member } = f.side(ids[0])
  const start = () => {
    const job = f.p.claim()!
    const run = crypto.randomUUID()
    f.p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, job.thread, job.id)
    const side = job.thread === f.thread ? undefined : 'side'
    return { job, c: { actor: 'agent', member, session: job.thread, run, side } as never, session: job.thread }
  }
  const all = [start(), start(), start()]
  const of = (session: string) => all.find((step) => step.session === session)!
  const take = (step: (typeof all)[0], key: string, stop?: (why: Error) => void) =>
    takeTurn({ p: f.p, c: step.c, key, signal: AbortSignal.timeout(5000), stop }, 'homebase')
  const taken = (step: (typeof all)[0], now?: number) => turnTaken(f.p, member, step.session, 'homebase', now)
  const [one, two] = ids.map((id) => of(f.side(id).thread))
  return { f, ids, one, two, main: of(f.thread), take, taken }
}

test('a session keeps its turn through its step, and gives it up when it ends, stops or goes quiet', async (t) => {
  for (const end of ['ends', 'stops', 'quiet'] as const) {
    const { f, ids, one, two, take, taken } = await steps(t)
    assert.equal(await take(one, 'a'), undefined)
    assert.match((await take(two, 'b'))!, /Another side session/)
    endTurn(f.p, 'a')
    assert.ok(taken(two), 'between two calls it still has it')
    if (end === 'ends') f.p.run("update tasks set state='waiting_for_event' where id=?", one.job.id)
    if (end === 'stops') f.p.tx(() => stopSide(f.p, f.side(ids[0]), 'Stopped.'))
    assert.equal(taken(two, end === 'quiet' ? Date.now() + quietAfter + 1 : undefined), false, end)
  }
})

test('a call that still runs keeps the turn even after its session is stopped', async (t) => {
  const { f, ids, one, two, take, taken } = await steps(t)
  await take(one, 'a')
  f.p.tx(() => stopSide(f.p, f.side(ids[0]), 'Stopped.'))
  assert.ok(taken(two, Date.now() + quietAfter + 1), 'never two writers')
  endTurn(f.p, 'a')
  assert.equal(taken(two), false)
})

test('a restart leaves nobody with a turn', async (t) => {
  const { f, one, two, take } = await steps(t)
  await take(one, 'a')
  const { member } = f.side(f.p.one('select id from side_sessions limit 1').id)
  assert.equal(turnTaken(f.pack.reopen(), member, two.session, 'homebase'), false)
})

test('the main chat stops a session’s long command instead of waiting for it', async (t) => {
  const { f, one, main, take } = await steps(t)
  let stopped = 0
  await take(one, 'long', (why) => {
    assert.match(why.message, /stopped, because your main chat needed the homebase/)
    stopped++
    endTurn(f.p, 'long')
  })
  const { now } = Date
  t.after(() => (Date.now = now))
  const wanted = take(main, 'm')
  await new Promise((done) => setTimeout(done, 120))
  assert.equal(stopped, 0, 'it gets a moment to finish')
  Date.now = () => now() + 31_000
  assert.equal(await wanted, undefined)
  assert.equal(stopped, 1)
})

test('a session saves the working note in each step, and never over a newer one', async (t) => {
  const f = chat(t)
  await f.fork()
  const body = () => workingHead(f.p, f.p.one('select owner from threads where id=?', f.thread).owner).body
  const save = (run: string, text: string) => {
    const { task } = f.p.one('select task from segments where id=?', run)
    return f.p.tx(() => agentWorking(f.p, f.task(task), run, text))
  }
  await f.run(async (call, _, c) => {
    save(c.run!, 'First')
    f.say('Note it')
    await call('work.side', { action: 'wait', conditions: [{ on: 'time', minutes: 1 }], missing: 'More' })
    return ''
  })
  await f.run((_, __, c) => (save(c.run!, 'Main'), ''))
  f.p.run("update side_waits set conditions=json_set(conditions,'$[0].at',1) where ended is null")
  assert.equal(wakeSides(f.p), 1)
  await f.run(async (_, prompt, c) => {
    assert.match(prompt, /Main/, 'it reads the newest note')
    f.p.run(
      "insert into working_revisions select 'f0000000000000000000000000000000',member,id,'Owner’s own','Owner',at,null,null from working_revisions order by rowid desc limit 1",
    )
    assert.throws(() => save(c.run!, 'Stale'), /changed/)
    return 'Read.'
  })
  assert.equal(body(), 'Owner’s own')
})

test('a routine or timed check it sets belongs to the main chat and goes on after the session', async (t) => {
  const f = chat(t)
  const id = await f.fork()
  await f.run(async (call) => {
    const set = await call('routine.chat', { action: 'start', everyMinutes: 60, instruction: 'Check the importer' })
    assert.equal(set.outcome, 'ok', set.summary)
    const other = await call('routine.chat', { action: 'start', everyMinutes: 60, instruction: 'Something else' })
    assert.equal(other.outcome, 'conflict', 'it is told, instead of getting the first one back')
    const watch = await call('work.watch', {
      action: 'start',
      title: 'Importer',
      condition: 'it is fixed',
      everyMinutes: 30,
    })
    assert.equal(watch.outcome, 'ok', watch.summary)
    return ''
  })
  f.p.tx(() => stopSide(f.p, f.side(id), 'Stopped.'))
  const rows = f.p.rows('select thread,stopped from chat_routines').map((row) => ({ ...row }))
  assert.deepEqual(rows, [
    { thread: f.thread, stopped: 0 },
    { thread: f.thread, stopped: 0 },
  ])
})

test('a goal the owner did not write cannot set a routine or open a window', async (t) => {
  const f = chat(t)
  const { owner } = f.p.one('select owner from threads where id=?', f.thread)
  const root = crypto.randomUUID()
  f.p.run('insert into roots(id,objective) values(?,?)', root, asked)
  f.p.event(f.thread, f.p.task(root, owner, f.thread, asked), 'system', 'text', { text: asked })
  await f.run(async (call) => {
    await call('work.side', { action: 'start', goal: asked })
    return ''
  })
  await f.run(async (call) => {
    assert.equal(
      (await call('routine.chat', { action: 'start', everyMinutes: 60, instruction: 'Look again' })).outcome,
      'denied',
    )
    assert.equal((await call('computer.window', look)).outcome, 'denied')
    return ''
  })
  assert.deepEqual(f.seen, [])
})
