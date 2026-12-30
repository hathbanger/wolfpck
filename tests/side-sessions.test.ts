import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setSideSessions, sideById, startSide, stopOrphanedSides, stopSide } from '../runtime/side-sessions.ts'
import { listSides } from '../runtime/side-owner.ts'
import { limits } from '../runtime/store.ts'
import { tempPack } from './fixtures/pack.ts'

function fixture(t: TestContext) {
  const pack = tempPack(t, { agents: ['Bolt', 'Tally'] })
  setSideSessions(pack.p, true)
  const message = (text = 'Ship the importer', agent = 'Bolt') => {
    const id = pack.p.message(pack.threads[agent], text)
    return pack.p.one('select * from tasks where id=?', id)
  }
  const done = (id: string) => pack.p.finish(pack.p.one('select * from tasks where id=?', id), 'completed')
  const side = (origin: Record<string, any>, goal: string, subject?: string) =>
    startSide(pack.p, origin as never, { goal, subject }).side
  return {
    pack,
    get p() {
      return pack.p
    },
    message,
    done,
    side,
    state: (id: string) => pack.p.one('select state from tasks where id=?', id).state as string,
  }
}

test('a side session needs the setting, a main chat and a parent that is not a side session', (t) => {
  const f = fixture(t)
  const origin = f.message()
  setSideSessions(f.p, false)
  assert.throws(() => f.side(origin, 'Watch it'), /off in this Pack/)
  setSideSessions(f.p, true)
  const side = f.side(origin, 'Watch it')
  const job = f.p.one('select * from tasks where thread=?', side.thread)
  assert.throws(() => f.side(job, 'Watch more'), /cannot start another/)
  assert.equal(f.p.rows('select 1 from app_threads where id=?', side.thread).length, 0)
})

test('the owner list exposes recorded activity and failure for the requested chat', (t) => {
  const f = fixture(t)
  const origin = f.message()
  const side = f.side(origin, 'Watch it')
  const other = f.side(f.message('Other chat', 'Tally'), 'Not in this list')
  const started = new Date(side.created).toISOString()
  const activity = side.created + 60_000
  const event = f.p.event(side.thread, null, side.member, 'text', { text: 'Still checking' })
  f.p.run('update events set at=? where id=?', activity, event)
  f.p.run("update tasks set state='failed' where root=?", side.root)

  const { sides } = listSides(f.p, side.parent)
  assert.deepEqual(
    sides.map(({ id }) => id),
    [side.id],
  )
  assert.equal(sides[0]?.goal, side.goal)
  assert.equal(sides[0]?.started, started)
  assert.equal(sides[0]?.lastActivity, new Date(activity).toISOString())
  assert.equal(sides[0]?.state, 'stuck')
  assert.equal(sides[0]?.failed, true)
  assert.equal(listSides(f.p, other.parent).sides[0]?.failed, false)
})

test('a second start on the same subject returns the open one, and a closed one frees it', (t) => {
  const f = fixture(t)
  const origin = f.message()
  const url = 'https://github.com/org/repo/pull/7'
  const first = startSide(f.p, origin as never, { goal: 'PR 7 is merged', subject: url })
  assert.equal(first.existing, false)
  const again = startSide(f.p, f.message('Look at it', 'Tally') as never, {
    goal: 'Merge 7',
    subject: url.toUpperCase().replace('HTTPS://GITHUB.COM', 'https://github.com') + '/files',
  })
  assert.equal(again.existing, true)
  assert.equal(again.side.id, first.side.id)
  f.p.tx(() => stopSide(f.p, first.side, 'Not needed.'))
  assert.equal(startSide(f.p, origin as never, { goal: 'Again', subject: url }).existing, false)
})

test('six side sessions of one agent: five run beside its own work and the sixth waits its turn', (t) => {
  const f = fixture(t)
  const origin = f.message()
  const main = f.p.claim()!
  assert.equal(main.id, origin.id)
  const sides = Array.from({ length: 6 }, (_, i) => f.side(origin, 'Goal ' + i))
  const claimed = Array.from({ length: 5 }, () => f.p.claim()!)
  assert.deepEqual(
    claimed.map((x) => x.thread),
    sides.slice(0, 5).map((x) => x.thread),
    'oldest first',
  )
  assert.equal(f.p.claim(), undefined)
  f.p.finish(claimed[2], 'completed')
  assert.equal(f.p.claim()!.thread, sides[5].thread)
})

test('side sessions of several agents leave a place for an owner message', (t) => {
  const f = fixture(t)
  const mine = f.message()
  const theirs = f.message('Ship the exporter', 'Tally')
  for (let i = 0; i < 5; i++) {
    f.side(mine, 'Bolt ' + i)
    f.side(theirs, 'Tally ' + i)
  }
  f.done(f.p.claim()!.id)
  f.done(f.p.claim()!.id)
  let running = 0
  while (f.p.claim()) running++
  assert.equal(running, limits.pack - limits.ownerPlaces)
  const owner = f.message('Are you there?')
  assert.equal(f.p.claim()!.id, owner.id)
})

test('an owner message goes before side sessions that were queued earlier', (t) => {
  const f = fixture(t)
  const origin = f.message()
  f.done(f.p.claim()!.id)
  f.side(origin, 'Watch it')
  const owner = f.message('Quick question', 'Tally')
  assert.equal(f.p.claim()!.id, owner.id)
})

test('the time from an owner message to the step that reads it is recorded once, with what ran beside it', (t) => {
  const f = fixture(t)
  const origin = f.message()
  f.p.claim()
  const starts = () => f.p.rows('select * from message_starts order by rowid')
  const [first] = starts()
  assert.equal(first!.task, origin.id)
  assert.ok(first!.started >= first!.sent)
  assert.deepEqual([first!.aside, first!.running], [0, 1])
  f.done(origin.id)
  f.side(origin, 'Watch it')
  f.p.claim()
  const next = f.message('Are you there?')
  f.p.run('update events set at=at-90000 where task=?', next.id)
  f.p.claim()
  const second = starts()[1]!
  assert.ok(second.started - second.sent >= 90_000)
  assert.deepEqual([second.task, second.aside, second.running], [next.id, 1, 2])
  f.p.run("update tasks set state='queued' where id=?", next.id)
  f.p.claim()
  assert.deepEqual(starts().length, 2, 'a later step does not count it again, and a goal is not an owner message')
  assert.equal(starts()[1]!.started, second.started)
})

test('no side session starts when the caller has only one place left overall', (t) => {
  const f = fixture(t)
  const origin = f.message()
  f.done(f.p.claim()!.id)
  const side = f.side(origin, 'Watch it')
  assert.equal(f.p.claim([], true, true, undefined, false), undefined)
  assert.equal(f.p.claim()!.thread, side.thread)
})

test('holding or cancelling the parent job reaches its side sessions before their next step', (t) => {
  const f = fixture(t)
  const origin = f.message()
  f.p.claim()
  const running = f.side(origin, 'Working')
  const job = f.p.claim()!
  assert.equal(job.thread, running.thread)
  const queued = f.side(origin, 'Queued')
  assert.ok(f.p.setTaskPaused(origin.id, true).includes(job.id))
  assert.throws(() => f.p.guard(job), /Run stopped/)
  assert.equal(f.p.claim(), undefined)
  f.p.setTaskPaused(origin.id, false)
  // The parent and both side sessions are queued again.
  const again = [f.p.claim()!, f.p.claim()!, f.p.claim()!]
  const resumed = again.find((x) => x.thread === running.thread)!
  f.p.guard(resumed)
  f.p.run('update roots set cancelled=1 where id=?', origin.root)
  assert.throws(() => f.p.guard(resumed), /Run stopped/)
  stopOrphanedSides(f.p)
  assert.equal(sideById(f.p, running.id)!.stage, 'stopped')
  assert.equal(sideById(f.p, queued.id)!.stage, 'stopped')
  assert.equal(f.state(resumed.id), 'cancelled')
})

test('twenty can be open, and the refusal names them', (t) => {
  const f = fixture(t)
  const origin = f.message()
  const sides = Array.from({ length: limits.openSideSessions }, (_, i) => f.side(origin, 'Goal ' + i))
  assert.throws(
    () => f.side(origin, 'One more'),
    (e: Error) => sides.every((side) => e.message.includes(side.id)),
  )
})
