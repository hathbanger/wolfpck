import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import type { RuntimeContext } from '../runtime/commands/context.ts'
import { globalCommands } from '../runtime/commands/global.ts'
import { pacer, packRevisions, paceSnapshotFallback, snapshotCache } from '../runtime/pack-revisions.ts'
import { snapshotReader } from '../runtime/snapshot-reader.ts'
import { tempDir } from './fixtures/pack.ts'

test('Pack revisions follow committed writes, the workshop and in-memory state', (t) => {
  const dir = tempDir(t, 'wp-rev-')
  const open = (id: string) => {
    const db = new DatabaseSync(join(dir, id + '.sqlite'))
    db.exec('pragma journal_mode=wal; create table if not exists t(x)')
    return { id, db }
  }
  const workshop = open('workshop'), a = open('a'), b = open('b')
  const sent: [string, number][] = []
  const memory = new Map<string, number>()
  const revs = packRevisions({ packs: () => [workshop, a, b], workshop: () => workshop, volatile: (p) => memory.get(p) ?? 0, publish: (p, r) => sent.push([p, r]), every: 60_000 })
  t.after(() => revs.stop())
  revs.poll()
  const start = { a: revs.current(a), b: revs.current(b), w: revs.current(workshop) }
  revs.poll()
  assert.deepEqual(sent, [], 'nothing changed, nothing sent')
  assert.equal(revs.current(a), start.a, 'reading does not move the revision')

  a.db.exec('insert into t values(1)')
  assert.equal(revs.current(a), start.a + 1)
  assert.equal(revs.current(b), start.b)
  revs.poll()
  assert.deepEqual(sent, [['a', start.a + 1]])

  a.db.exec('update t set x=x where 0')
  assert.equal(revs.current(a), start.a + 1, 'a statement that changes no rows is not a change')

  const other = new DatabaseSync(join(dir, 'b.sqlite'))
  other.exec('insert into t values(2)')
  other.close()
  assert.equal(revs.current(b), start.b + 1, 'a commit from another connection counts')

  workshop.db.exec('insert into t values(3)')
  assert.equal(revs.current(a), start.a + 2, 'a workshop write moves every Pack')
  assert.equal(revs.current(b), start.b + 2)
  assert.equal(revs.current(workshop), start.w + 1)

  a.db.exec('begin; insert into t values(4); rollback')
  a.db.exec('create temp table scratch(x); insert into scratch values(1)')
  assert.equal(revs.current(a), start.a + 2, 'rolled-back and temp-table writes are not changes')

  revs.poll()
  sent.length = 0
  memory.set('a', 1)
  assert.equal(revs.current(a), start.a + 3, 'in-memory snapshot state moves its own Pack')
  assert.equal(revs.current(b), start.b + 2, 'and no other Pack')
  revs.poll()
  assert.deepEqual(sent.map((s) => s[0]), ['a'])
  assert.deepEqual(revs.causes(), { commit: 3, memory: 1, workshop: 0, ignored: 0 })
})

test('the snapshot cache rebuilds only when the revision moved', (t) => {
  const dir = tempDir(t, 'wp-rev-')
  const db = new DatabaseSync(join(dir, 'p.sqlite'))
  db.exec('create table t(x)')
  const p = { id: 'p', db }
  const revs = packRevisions({ packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000 })
  t.after(() => revs.stop())
  let builds = 0
  const cache = snapshotCache(revs, () => ({ n: ++builds }))
  const first = cache.get(p) as { n: number; rev: number }
  assert.deepEqual(cache.get(p), first)
  assert.deepEqual(cache.get(p, first.rev), { unchanged: true, rev: first.rev })
  db.exec('insert into t values(1)')
  const second = cache.get(p, first.rev) as { n: number; rev: number }
  assert.equal(second.n, 2)
  assert.equal(second.rev, first.rev + 1)
  assert.deepEqual(cache.counts(), { unchanged: 1, cache_hit: 1, built: 2, same: 0, warmed: 0, checked: 0, missed: 0, projection_hit: 0, projection_read: 0, worker: 0, worker_retry: 0, worker_behind: 0, worker_fallback: 0 })

  const content = snapshotCache(revs, (q: typeof p) => ({ count: (q.db.prepare('select count(*) n from t').get() as { n: number }).n }))
  const base = content.get(p) as { rev: number }
  db.exec('insert into t values(2)')
  assert.equal(content.settle(p), base.rev + 1, 'a write that changes the snapshot advances its revision')
  db.exec('insert into t values(7); delete from t where x=7')
  assert.equal(content.settle(p), undefined, 'a write that leaves the snapshot identical does not')
  assert.deepEqual(content.get(p, base.rev + 1), { unchanged: true, rev: base.rev + 1 })
  assert.equal(content.counts().same, 1)

  db.exec('insert into t values(9)')
  const read = content.get(p, base.rev + 1) as { rev: number }
  assert.equal(read.rev, base.rev + 2, 'a read rebuilds first')
  assert.equal(content.settle(p), base.rev + 2, 'and settle still announces the change')
  assert.equal(content.settle(p), undefined, 'once')

  const writer = snapshotCache(revs, (q: typeof p) => (q.db.prepare('select count(*) from t').get(), q.db.exec('insert into t values(3)'), { n: ++builds }))
  writer.get(p)
  const again = writer.get(p) as { n: number }
  assert.equal(again.n, builds, 'a build that writes is rebuilt on the next request')
})

test('a foreground read can reuse a warmed Pack and publish through its queued settle', (t) => {
  const dir = tempDir(t, 'wp-rev-')
  const db = new DatabaseSync(join(dir, 'p.sqlite'))
  db.exec('create table t(x)')
  const p = { id: 'p', db }
  const sent: number[] = []
  let builds = 0
  const cache = snapshotCache({ current: (q: typeof p) => revs.current(q), learn: (q, reads) => revs.learn(q, reads) }, (q: typeof p) => (builds++, { count: (q.db.prepare('select count(*) n from t').get() as { n: number }).n }))
  const turns: (() => void)[] = []
  let clock = 0
  const settling = pacer((q: typeof p) => {
    const rev = cache.settle(q)
    if (rev !== undefined) sent.push(rev)
  }, { now: () => clock, defer: run => { turns.push(run) } })
  const revs = packRevisions({
    packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000,
    onOpen: (q) => cache.warm(q),
    onMove: (q) => settling.request(q),
  })
  t.after(() => { settling.stop(); revs.stop() })
  revs.poll()
  assert.equal(builds, 1, 'the first poll warms the cache')
  const first = cache.get(p) as { count: number; rev: number }
  assert.equal(builds, 1, 'the first request is a cache hit')
  assert.equal(first.rev, 1)
  assert.deepEqual(cache.get(p, first.rev), { unchanged: true, rev: 1 })
  revs.poll()
  turns.shift()?.()
  assert.deepEqual(sent, [], 'learning what a build reads sends no change')

  clock = 250
  db.exec('insert into t values(1)')
  revs.poll()
  assert.deepEqual(sent, [])
  const second = cache.get(p, first.rev) as { count: number; rev: number }
  assert.deepEqual([second.count, second.rev], [1, 2])
  const built = builds
  turns.shift()?.()
  assert.deepEqual(sent, [2], 'settle announces the foreground read once')
  assert.equal(builds, built, 'settle reuses the foreground read')
  assert.deepEqual(cache.get(p), second)
  const counts = cache.counts()
  assert.equal(counts.warmed, 1)
  assert.equal(counts.cache_hit, 2)
  assert.equal(counts.unchanged, 1)
})

test('a narrow snapshot projection reuses the current value and refreshes once per changed Pack revision', (t) => {
  const dir = tempDir(t, 'wp-projection-')
  const db = new DatabaseSync(join(dir, 'p.sqlite'))
  db.exec('pragma journal_mode=wal; create table notices(id, pending); create table unrelated(x)')
  const p = { id: 'p', db }
  const revs = packRevisions({ packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000 })
  t.after(() => { revs.stop(); db.close() })
  const pending = () => (db.prepare('select count(*) n from notices where pending=1').get() as {n:number}).n
  let builds = 0, narrowReads = 0
  const cache = snapshotCache(revs, () => { builds++; return { pending: pending() } })
  const count = cache.project(value => value.pending, () => { narrowReads++; return pending() })
  db.exec('insert into notices values(1,1)')
  assert.equal(count(p), 1)
  assert.equal(count(p), 1)
  assert.deepEqual([builds,narrowReads], [0,1], 'an unwarmed Pack uses a narrow read once')
  cache.warm(p)
  assert.equal(count(p), 1)
  assert.deepEqual([builds,narrowReads], [1,1], 'the warm snapshot already contains the count')
  db.exec('insert into unrelated values(1)')
  assert.equal(count(p), 1)
  assert.deepEqual([builds,narrowReads], [1,1], 'an unrelated commit does not reread the view')
  db.exec('update notices set pending=0 where id=1')
  assert.equal(count(p), 0, 'a pending decision cleared after the snapshot is reflected immediately')
  assert.equal(count(p), 0)
  assert.deepEqual([builds,narrowReads], [1,2], 'only the narrow read runs for a stale snapshot')
  const foreign = new DatabaseSync(join(dir, 'p.sqlite'))
  foreign.exec('insert into notices values(2,1)')
  foreign.close()
  assert.equal(count(p), 1, 'a write from another connection invalidates the narrow read')
  assert.equal(count(p), 1)
  assert.deepEqual([builds,narrowReads], [1,3])
  assert.deepEqual([cache.counts().projection_hit,cache.counts().projection_read], [5,3])
})

test('workshop commits move other Packs only when the part their snapshots show changes', (t) => {
  const dir = tempDir(t, 'wp-rev-')
  const open = (id: string) => {
    const db = new DatabaseSync(join(dir, id + '.sqlite'))
    db.exec('create table if not exists news(x); create table if not exists feed(x)')
    return { id, db }
  }
  const workshop = open('workshop'), a = open('a')
  const revs = packRevisions({ packs: () => [workshop, a], workshop: () => workshop, publish: () => {}, shared: (w) => (w.db.prepare('select count(*) n from news').get() as { n: number }).n, every: 60_000 })
  t.after(() => revs.stop())
  const start = { a: revs.current(a), w: revs.current(workshop) }
  for (let i = 0; i < 5; i++) workshop.db.exec('insert into feed values(1)')
  assert.equal(revs.current(a), start.a, 'background workshop writes leave other Packs alone')
  assert.equal(revs.current(workshop), start.w + 1, 'but move the workshop itself')
  workshop.db.exec('insert into news values(1)')
  assert.equal(revs.current(a), start.a + 1, 'a change to workshop news moves every Pack')
  assert.deepEqual(revs.causes(), { commit: 2, memory: 0, workshop: 1, ignored: 0 })
})

test('writes to tables a snapshot never reads leave its revision alone', (t) => {
  const dir = tempDir(t, 'wp-rev-')
  const db = new DatabaseSync(join(dir, 'p.sqlite'))
  db.exec('create table shown(x); create table feed(x); create view visible as select x from shown')
  const p = { id: 'p', db }
  const revs = packRevisions({ packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000 })
  t.after(() => revs.stop())
  const cache = snapshotCache(revs, (q: typeof p) => ({ n: (q.db.prepare('select count(*) n from visible').get() as { n: number }).n }))
  const first = cache.get(p) as { rev: number }
  db.exec('insert into feed values(1); update feed set x=2')
  assert.deepEqual(cache.get(p, first.rev), { unchanged: true, rev: first.rev }, 'a background table is not shown')
  db.exec('begin; insert into shown values(1); rollback')
  assert.deepEqual(cache.get(p, first.rev), { unchanged: true, rev: first.rev }, 'a rolled-back write to a shown table is not a change')
  db.exec('insert into shown values(1)')
  const next = cache.get(p, first.rev) as { n: number; rev: number }
  assert.equal(next.n, 1, 'a write behind a view the snapshot reads is a change')
  const other = new DatabaseSync(join(dir, 'p.sqlite'))
  other.exec('insert into feed values(3)')
  other.close()
  assert.notEqual(revs.current(p), next.rev, 'a commit from another connection always counts')
  assert.equal(revs.causes().ignored, 1)

  const settled = revs.current(p)
  const outsider = new DatabaseSync(join(dir, 'p.sqlite'))
  outsider.exec('insert into feed values(4)')
  outsider.close()
  db.exec('insert into feed values(5)')
  assert.notEqual(revs.current(p), settled, 'an outside commit counts even when an ignored local write lands in the same interval')
})

test('conversation work lists tasks by root through an index', async (t) => {
  const { Pack } = await import('../runtime/store.ts')
  const dir = tempDir(t, 'wp-idx-')
  const p = new Pack(dir, crypto.randomUUID(), 'Index check')
  const plan = p.rows('explain query plan select id from tasks where root=?', 'x').map((r) => r.detail).join(' ')
  assert.match(plan, /tasks_by_root/)
})

test('concurrent snapshot misses share the paced rebuild and read the newest committed state', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-paced-snapshot-'))
  const db = new DatabaseSync(join(dir, 'p.sqlite'))
  db.exec('create table t(x)')
  const p = { id: 'p', db }
  const revs = packRevisions({ packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000 })
  const cache = snapshotCache(revs, (pack: typeof p) => ({ count: Number(pack.db.prepare('select count(*) n from t').get()?.n) }))
  let clock = 0
  const turns: (() => void)[] = []
  const timers: { at: number; run: () => void }[] = []
  const sent: number[] = []
  const scheduler = cache.schedule({
    isOpen: () => true,
    publish: (_pack, rev) => sent.push(rev),
    onWarm: () => {},
    onError: error => assert.fail(String(error)),
    pacing: {
      now: () => clock,
      later: (run, ms) => { timers.push({ at: clock + ms, run }) },
      defer: run => { turns.push(run) },
    },
  })
  t.after(() => { scheduler.stop(); revs.stop(); db.close(); rmSync(dir, { recursive: true, force: true }) })
  const first = scheduler.read(p)
  assert.equal(cache.counts().built, 0, 'a cold request does not rebuild inline')
  turns.shift()?.()
  assert.deepEqual(await first, { count: 0, rev: 1 })
  assert.deepEqual(await scheduler.read(p, 1), { unchanged: true, rev: 1 })

  db.exec('insert into t values(1)')
  const read = scheduler.read(p, 1)
  const alreadyCurrent = scheduler.read(p, 2)
  scheduler.request(p, 'settle')
  db.exec('insert into t values(2)')
  const anotherClient = scheduler.read(p)
  assert.equal(cache.counts().built, 1)
  assert.equal(turns.length, 0)
  assert.deepEqual(timers.map(timer => timer.at), [250])
  clock = 250
  timers.shift()?.run()
  turns.shift()?.()
  assert.deepEqual(await read, { count: 2, rev: 2 })
  assert.deepEqual(await alreadyCurrent, { unchanged: true, rev: 2 })
  assert.deepEqual(await anotherClient, { count: 2, rev: 2 })
  assert.deepEqual(sent, [2])
  assert.equal(cache.counts().built, 2)

  db.exec('insert into t values(3)')
  const waiting = scheduler.read(p)
  scheduler.stop()
  await assert.rejects(waiting, /shutting down/)
  await assert.rejects(scheduler.read(p), /shutting down/)
})

test('pacer spaces each Pack by twice its rebuild cost and yields between ready Packs', () => {
  let clock = 0
  const timers: { at: number; run: () => void }[] = []
  const turns: (() => void)[] = []
  const ran: [string, number][] = []
  const settle = pacer((key: string) => {
    ran.push([key, clock])
    clock += key === 'big' ? 400 : 10
  }, {
    now: () => clock,
    later: (run, ms) => { timers.push({ at: clock + ms, run }) },
    defer: run => { turns.push(run) },
  })
  const turn = () => turns.shift()?.()
  const advance = (to: number) => {
    clock = to
    for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) { if (t.at <= clock) t.run(); else timers.push(t) }
  }
  settle.request('big')
  settle.request('small')
  assert.deepEqual(ran, [], 'revision polling never rebuilds inline')
  assert.equal(turns.length, 1)
  turn()
  assert.deepEqual(ran, [['big', 0]], 'only one rebuild in a turn')
  assert.equal(turns.length, 1)
  settle.request('big')
  settle.request('big')
  assert.equal(timers.length, 1, 'repeated requests while waiting coalesce into one run')
  assert.equal(timers[0].at, 400 + 800)
  turn()
  assert.deepEqual(ran, [['big', 0], ['small', 400]], 'another Pack has its own cooldown')
  advance(1199)
  turn()
  assert.equal(ran.length, 2)
  advance(1200)
  turn()
  assert.deepEqual(ran[2], ['big', 1200])
})

test('pacer keeps its cooldown bounds and forgets delayed or ready work', () => {
  let clock = 0
  const waits: number[] = []
  const timers: (() => void)[] = [], turns: (() => void)[] = []
  const ran: number[] = []
  const settle = pacer((cost: number) => { ran.push(cost); clock += cost }, {
    min: 250, max: 5000, now: () => clock,
    later: (run, ms) => { waits.push(ms); timers.push(run) },
    defer: run => { turns.push(run) },
  })
  settle.request(1); turns.shift()?.(); settle.request(1)
  settle.request(10_000); turns.shift()?.(); settle.request(10_000)
  assert.deepEqual(waits, [250, 5000])
  settle.forget(1)
  settle.request(1)
  timers.shift()?.()
  turns.shift()?.()
  assert.deepEqual(ran, [1, 10_000, 1], 'a forgotten timer cannot enqueue a second rebuild')
  assert.equal(turns.length, 0)
  settle.request(2)
  settle.stop()
  timers.shift()?.()
  turns.shift()?.()
  settle.request(3)
  assert.equal(turns.length, 0)
  assert.deepEqual(ran, [1, 10_000, 1], 'stopped work stays stopped')
})

test('background snapshot work leaves an aggregate rest interval even when several Packs are ready', () => {
  let clock = 0
  const timers: { at: number; run: () => void }[] = []
  const turns: (() => void)[] = []
  const ran: [string,number][] = []
  const costs: Record<string,number> = { big: 400, small: 100, last: 20 }
  const settle = pacer((key: string) => {
    ran.push([key,clock]); clock += costs[key]
  }, {
    restAfter: 1, now: () => clock,
    later: (run,ms) => { timers.push({at:clock+ms,run}) },
    defer: run => { turns.push(run) },
  })
  const advance = (to: number) => {
    clock = to
    for (const t of timers.splice(0).sort((a,b)=>a.at-b.at)) { if(t.at<=clock)t.run();else timers.push(t) }
  }
  settle.request('big'); settle.request('small'); settle.request('last')
  turns.shift()?.()
  assert.deepEqual(ran,[['big',0]])
  assert.equal(turns.length,0,'a ready second Pack cannot consume the next event-loop turn immediately')
  settle.request('big'); settle.request('small')
  advance(799); assert.equal(turns.length,0)
  advance(800); turns.shift()?.()
  assert.deepEqual(ran,[['big',0],['small',800]])
  advance(999); assert.equal(turns.length,0)
  advance(1000); turns.shift()?.()
  assert.deepEqual(ran,[['big',0],['small',800],['last',1000]])
  advance(1200); turns.shift()?.()
  assert.deepEqual(ran,[['big',0],['small',800],['last',1000],['big',1200]],'per-Pack cooldown and FIFO work are retained')
  settle.request('small'); settle.stop(); advance(5000); turns.shift()?.()
  assert.equal(ran.length,4,'stopped work cannot execute through the aggregate timer')
})

test('only a new value in a column the snapshot reads rebuilds it', (t) => {
  const dir = tempDir(t, 'wp-columns-')
  const db = new DatabaseSync(join(dir, 'p.sqlite'))
  db.exec(`pragma journal_mode=wal; create table watch(id integer primary key, state, checked, note);
    create view open_watch as select id,state from watch where state!='closed';
    create table made(a, b as (a+1)); insert into watch values(1,'open',0,'a'); insert into made values(1)`)
  const p = { id: 'p', db }
  let builds = 0, withNote = false
  const revs = packRevisions({ packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000 })
  t.after(() => { revs.stop(); db.close() })
  const cache = snapshotCache(revs, (q: typeof p) => (builds++, {
    open: q.db.prepare('select state from open_watch').all(), made: q.db.prepare('select b from made').all(),
    ...(withNote && { notes: q.db.prepare('select note from watch').all() }),
  }))
  const rebuilds = (sql: string) => {
    const before = builds
    db.exec(sql)
    const value = JSON.parse(JSON.stringify(cache.get(p)))
    return { rebuilt: builds > before, value: value as { open: unknown[]; made: { b: number }[]; notes?: { note: string }[] } }
  }
  cache.get(p)
  cache.get(p)
  assert.equal(rebuilds('update watch set checked=checked+1').rebuilt, false, 'a column no build reads')
  assert.equal(rebuilds("update watch set state='open'").rebuilt, false, 'the value it already had')
  assert.deepEqual(rebuilds("update watch set state='done'").value.open, [{ state: 'done' }])
  assert.equal(rebuilds('update watch set state=null').rebuilt, true, 'a value replaced by null')
  assert.deepEqual(rebuilds("insert into watch values(2,'open',0,'b')").value.open, [{ state: 'open' }])
  assert.deepEqual(rebuilds('delete from watch where id=2').value.open, [])
  assert.deepEqual(rebuilds('update made set a=5').value.made, [{ b: 6 }], 'a computed column follows its source')
  db.exec('begin; insert into watch values(3,null,0,null); rollback')
  assert.equal(rebuilds('select 1').rebuilt, false, 'a write that was rolled back')

  withNote = true
  assert.equal(rebuilds("update watch set note='c'").rebuilt, false, 'not read yet')
  rebuilds("update watch set state='x'")
  assert.deepEqual(rebuilds("update watch set note='d'").value.notes, [{ note: 'd' }], 'a column a later build starts to read')
})

test('a rebuild that changes nothing names the writes that caused it', (t) => {
  const db = new DatabaseSync(join(tempDir(t, 'wp-wasted-'), 'p.sqlite'))
  db.exec("pragma journal_mode=wal; create table a(id integer primary key, x, y, z); create table b(v); insert into a values(1,'old',0,0)")
  const p = { id: 'p', db }
  const revs = packRevisions({ packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000 })
  t.after(() => { revs.stop(); db.close() })
  const cache = snapshotCache(revs, (q: typeof p) => {
    q.db.prepare('select x,y from a').all()
    q.db.prepare('select v from b').all()
    return { shown: q.db.prepare("select count(*) n from a where x='new'").get() }
  })
  const after = (sql: string) => (db.exec(sql), cache.get(p), cache.wasted())
  cache.get(p)
  cache.get(p)
  assert.deepEqual(after('update a set z=1'), {}, 'nothing the snapshot reads')
  assert.deepEqual(Object.keys(after('update a set y=1')), ['a.y'])
  after("begin; update a set x='other',y=2; insert into b values(1); commit")
  after('update a set y=3')
  const before = cache.wasted()
  assert.deepEqual(Object.fromEntries(Object.entries(before).map(([k, w]) => [k, [w.rebuilds, w.alone]])), { 'a.y': [3, 2], 'a.x': [1, 0], 'b insert': [1, 0] })
  assert.deepEqual(after("update a set x='new'"), before, 'a rebuild that changed the snapshot is not wasted')
  assert.deepEqual(after('begin; delete from b; rollback'), before)
})

function answerPack(t: TestContext, trustMs: number, now = Date.now) {
  const db = new DatabaseSync(join(tempDir(t, 'wp-answers-'), 'p.sqlite'))
  db.exec(`pragma journal_mode=wal; create table call(id integer primary key, task, tool, outcome); create table task(id integer primary key, state, title);
    create table blocked(task); create table noise(id integer primary key, v);
    insert into task values(1,'running','one'),(2,'done','two'),(3,'running','three')`)
  const held = db.prepare('select count(*) n from blocked where task=?')
  db.function('is_blocked', (task) => Number((held.get(task as number) as { n: number }).n > 0))
  db.exec('create view open_task as select * from task where not is_blocked(id)')
  const kept = db.prepare("select count(*) n from noise where v='kept'")
  const p = { id: 'p', db }
  const build = (q: typeof p) => ({
    tasks: (q.db.prepare('select id,title,state from open_task order by id').all() as { id: number; title: string; state: string }[]).map((task) => ({
      ...task, tool: task.state === 'running' ? q.db.prepare("select tool from call where task=? and outcome='running' order by id desc limit 1").get(task.id)?.tool : null,
    })),
    failed: (q.db.prepare("select count(*) n from call where outcome='failed'").get() as { n: number }).n > 2,
    kept: (kept.get() as { n: number }).n,
  })
  let builds = 0
  const revs = packRevisions({ packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000 })
  t.after(() => { revs.stop(); db.close() })
  const cache = snapshotCache(revs, (q: typeof p) => (builds++, build(q)), { trustMs, now })
  return { db, p, cache, revs, built: () => builds, truth: () => JSON.parse(JSON.stringify(build(p))), shown: () => { const { rev: _, ...value } = JSON.parse(JSON.stringify(cache.get(p))); return value } }
}

test('a write that changes no answer is checked, not rebuilt, and full builds still come round', (t) => {
  let clock = 0
  const x = answerPack(t, 1000, () => clock)
  x.shown(); x.shown()
  x.db.exec("insert into call values(1,2,'read','running')")
  x.shown()
  x.db.exec("update call set outcome='ok' where id=1")
  x.shown()
  const before = x.built()
  for (let i = 2; i < 30; i++) {
    x.db.exec(`insert into call values(${i},2,'read','running')`)
    x.shown()
    x.db.exec(`update call set outcome='ok' where id=${i}`)
    assert.deepEqual(x.shown(), x.truth())
  }
  assert.equal(x.built(), before, 'tool calls on a finished task show nothing')
  assert.ok(x.cache.counts().checked >= 50)
  x.db.exec("insert into call values(99,1,'search','running')")
  assert.equal(x.shown().tasks[0].tool, 'search')
  x.db.exec("insert into call values(100,2,'read','running')")
  clock = 5000
  const now = x.built()
  x.shown()
  assert.equal(x.built(), now + 1, 'the trust limit forces a full build')
  assert.equal(x.cache.counts().missed, 0)
  const other = new DatabaseSync(x.db.location()!)
  other.exec("update task set title='elsewhere' where id=1")
  other.close()
  x.db.exec("insert into call values(101,2,'read','running')")
  assert.equal(x.shown().tasks[0].title, 'elsewhere', 'a write from another connection is always rebuilt')
})

test('random writes never leave a checked snapshot out of date', (t) => {
  let seed = 7
  const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  const x = answerPack(t, Infinity)
  const writes = [
    () => `insert into call(task,tool,outcome) values(${1 + pick(4)},'${['read', 'search', 'edit'][pick(3)]}','running')`,
    () => `update call set outcome='${['ok', 'failed', 'running'][pick(3)]}' where id=(select id from call order by id desc limit 1 offset ${pick(4)})`,
    () => `update call set outcome='ok' where outcome!='ok'`,
    () => `insert into blocked values(${1 + pick(4)})`,
    () => `delete from blocked where rowid=(select max(rowid) from blocked)`,
    () => `update task set state='${['running', 'done'][pick(2)]}' where id=${1 + pick(3)}`,
    () => `insert into noise(v) values('${['kept', 'x', 'y'][pick(3)]}')`,
    () => `insert into task(state,title) select 'done','new' where (select count(*) from task)<6`,
    () => `begin; insert into call(task,tool,outcome) values(1,'gone','running'); rollback`,
  ]
  for (let i = 0; i < 4000; i++) {
    for (let n = pick(3); n >= 0; n--) x.db.exec(writes[pick(writes.length)]())
    assert.deepEqual(x.shown(), x.truth(), `after step ${i}`)
  }
  assert.ok(x.cache.counts().checked > 200, String(x.cache.counts().checked))
})


test('a Pack that changes during a worker read is never rebuilt on the daemon, and no request sees less than was committed when it asked', async (t) => {
  const db = new DatabaseSync(join(tempDir(t), 'pack.sqlite'))
  db.exec('create table access(allowed); insert into access values(1)')
  const p = { id: 'pack', db }
  const revs = packRevisions({ packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000 })
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const current = () => ({ allowed: Boolean(db.prepare('select allowed from access').get()?.allowed) })
  let runs = 0
  let local = 0
  let fallback = false
  const cache = snapshotCache(revs, () => { local++; return current() }, { remote: {
    prepare: () => ({}),
    async build() {
      const value = current()
      if (++runs === 1) {
        started.resolve()
        await resume.promise
      }
      return { same: false, value, reads: new Map([['access', new Set(['allowed'])]]), hash: String(value.allowed), ms: 1, bytes: 1, token: String(runs) }
    },
    onFallback() { fallback = true },
  } })
  const published: number[] = []
  const scheduler = cache.schedule({ isOpen: () => true, publish: (_, rev) => published.push(rev), onError: error => { throw error }, onWarm: () => {},
    pacing: { min: 0, defer: run => { const timer = setImmediate(run); return () => clearImmediate(timer) } },
  })
  t.after(() => { scheduler.stop(); revs.stop(); db.close() })
  scheduler.request(p, 'settle')
  const before = scheduler.read(p)
  await started.promise
  db.exec('update access set allowed=0')
  const after = scheduler.read(p)
  resume.resolve()
  assert.deepEqual(await before, { allowed: true, rev: 1 })
  assert.deepEqual(await after, { allowed: false, rev: 2 }, 'a request made after the revocation waits for a build that holds it')
  assert.deepEqual(await scheduler.read(p), { allowed: false, rev: 2 })
  assert.deepEqual(published, [2])
  assert.equal(runs, 2)
  assert.equal(local, 0)
  assert.equal(fallback, false)
  assert.equal(cache.counts().worker_behind, 1)
  assert.equal(cache.counts().worker_fallback, 0)
})

for (const fault of ['stops', 'falls behind'] as const) test(`a worker that ${fault} serves a fresh snapshot through the fallback`, async (t) => {
  const source = fault === 'stops' ? 'process.exit(1)' : `import { parentPort } from 'node:worker_threads'; parentPort.on('message', () => {})`
  const reader = snapshotReader({ url: new URL(`data:text/javascript,${encodeURIComponent(source)}`), deadlineMs: 1_000 })
  const db = new DatabaseSync(join(tempDir(t), 'pack.sqlite'))
  db.exec("create table state(name); insert into state values('Before')")
  const p = { id: 'pack', db }
  const revs = packRevisions({ packs: () => [p], workshop: () => undefined, publish: () => {}, every: 60_000 })
  const current = () => ({ name: db.prepare('select name from state').get()?.name })
  const started = Promise.withResolvers<void>()
  let reason: string | undefined
  const cache = snapshotCache(revs, current, { remote: {
    prepare: () => ({}),
    async build() {
      started.resolve()
      // The fixture worker never inspects the message; use structured-cloneable inputs.
      await reader.read({ id: p.id, file: db.location()!, full: false, main: {} as never, keep: [] })
      throw Error('The fixture worker unexpectedly replied')
    },
    onFallback(error) { reason = (error as Error).message },
  } })
  const schedule = cache.schedule({ isOpen: () => true, publish: () => {}, onError: error => { throw error }, onWarm: () => {} })
  t.after(async () => { schedule.stop(); revs.stop(); await reader.stop(); db.close() })
  const read = schedule.read(p)
  await started.promise
  db.exec("update state set name='After'")
  assert.deepEqual(await read, { name: 'After', rev: 1 })
  assert.equal(cache.counts().worker_fallback, 1)
  assert.equal(reason, fault === 'stops' ? 'Snapshot worker stopped' : 'Snapshot worker timed out')
})

test('a stuck snapshot misses its own deadline without spilling unrelated Pack reads onto the daemon', { timeout: 12_000 }, async (t) => {
  const dir = tempDir(t)
  const packs = ['stuck', 'queued', 'cached'].map(id => {
    const db = new DatabaseSync(join(dir, `${id}.sqlite`))
    db.exec('create table pack(name)')
    db.prepare('insert into pack values(?)').run(id)
    return { id, db }
  })
  const [stuck, queued, cached] = packs
  const started = new Int32Array(new SharedArrayBuffer(4))
  const source = `import { parentPort } from 'node:worker_threads'
    parentPort.on('message', ({ request, job }) => {
      if (job.id === 'stuck') {
        const started = new Int32Array(job.main.started)
        Atomics.store(started, 0, 1)
        Atomics.wait(started, 0, 1)
      }
      parentPort.postMessage({ request, result: {
        same: false, value: { pack: { name: job.id } }, reads: new Map(),
        hash: job.id, token: job.id, bytes: 1, ms: 1,
      } })
    })`
  const reader = snapshotReader({ url: new URL(`data:text/javascript,${encodeURIComponent(source)}`), deadlineMs: 2500 })
  const local: string[] = []
  const submitted: string[] = []
  const cache = snapshotCache<typeof stuck, { pack: { name: string } }, { started: SharedArrayBuffer }>({ current: () => 1 }, p => {
    local.push(p.id)
    return { pack: { name: p.id } }
  }, { remote: {
    prepare: () => ({ started: started.buffer }),
    build(p, main) {
      submitted.push(p.id)
      return reader.read({ id: p.id, file: p.db.location()!, full: false, main: main as never, keep: [] })
    },
    onFallback() {},
  } })
  const schedule = cache.schedule({ isOpen: () => true, publish: () => {}, onError: error => { throw error }, onWarm: () => {} })
  t.after(async () => { schedule.stop(); await reader.stop(); for (const p of packs) p.db.close() })
  const context = {
    releaseProjectPacks: () => packs,
    packDirectory: () => packs.map(p => ({ id: p.id, ...p.db.prepare('select * from pack').get() })),
  } as unknown as RuntimeContext

  const cachedResult = await schedule.read(cached)
  let settled = false
  const failed = schedule.read(stuck).finally(() => { settled = true })
  const next = schedule.read(queued)
  // Wait until the healthy miss is queued and the first worker is actually blocked.
  while ((!Atomics.load(started, 0) || !submitted.includes(queued.id)) && !settled) await turn()
  assert.equal(Atomics.load(started, 0), 1)
  assert.equal(await schedule.read(cached), cachedResult)
  assert.deepEqual(await globalCommands(context, 'packs', {}), packs.map(({ id }) => ({ id, name: id })))
  assert.equal(settled, false, 'unrelated probes finish while the worker is still blocked')
  assert.deepEqual(await Promise.all([failed, next]), [{ pack: { name: 'stuck' }, rev: 1 }, { pack: { name: 'queued' }, rev: 1 }])
  assert.deepEqual(local, ['stuck'], 'only the timed-out job fell back to the daemon')
  assert.equal(cache.counts().worker, 2)
})

test('local fallback gives unrelated work a turn between Packs even after a failed rebuild', async () => {
  const order: string[] = []
  const first = paceSnapshotFallback(() => {
    order.push('first Pack')
    void turn().then(() => { order.push('unrelated work') })
    throw Error('first Pack failed')
  })
  const second = paceSnapshotFallback(() => { order.push('second Pack') })
  await Promise.all([assert.rejects(first, /first Pack failed/), second])
  assert.deepEqual(order, ['first Pack', 'unrelated work', 'second Pack'])
})
