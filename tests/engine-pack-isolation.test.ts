import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { Pack, limits } from '../runtime/store.ts'
import { extraCheckPlaces } from '../runtime/watch-places.ts'

function fixture(t: TestContext, count: number, width: number) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-attempts-'))
  const packs: Pack[] = []
  t.after(() => {
    for (const p of packs) p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  // Reproduce the task IDs retained when a Pack database is copied.
  const ids = Array.from({ length: width }, () => randomUUID())
  for (let i = 0; i < count; i++) {
    const p = new Pack(dir, randomUUID(), 'Pack ' + i)
    packs.push(p)
    for (const [n, id] of ids.entries()) {
      const thread = p.agent('Worker ' + n, 'Work', 'W', { provider: 'ollama', model: 'fixture' })
      const { owner } = p.one('select owner from threads where id=?', thread)
      const root = randomUUID()
      p.run('insert into roots(id,objective) values(?,?)', root, 'Work')
      p.task(root, owner, thread, 'Work', 'queued', null, limits.children, id)
    }
  }
  const engine = new Engine(new Set(packs), async () => {
    throw Error('Unexpected provider call')
  })
  const started: Parameters<Engine['run']>[] = []
  // Keep actual claims in flight without connecting to a provider.
  engine.run = async (...attempt) => {
    started.push(attempt)
  }
  return { packs, engine, ids, started }
}

test('identical task IDs in different Packs still consume separate global slots', (t) => {
  const count = Math.ceil(limits.global / limits.pack) + 1
  const { packs, engine, started } = fixture(t, count, limits.pack)
  engine.tick()
  engine.tick()
  const running = packs.map((p) => p.one("select count(*) n from tasks where state='running'").n)
  assert.equal(
    running.reduce((a, b) => a + b, 0),
    limits.global,
  )
  assert.equal(started.length, limits.global)
  assert.equal(engine.active.size, limits.global)
  assert.ok(running.every((n) => n <= limits.pack))
})

test('further checks of one Pack take no place from the jobs of other Packs', (t) => {
  const { packs, engine, started } = fixture(t, 3, 1)
  const [watching, ...others] = packs as [Pack, ...Pack[]]
  const queue = (p: Pack, name: string) => {
    const thread = p.agent(name, 'Work', 'W', { provider: 'ollama', model: 'fixture' })
    return { thread, owner: p.one('select owner from threads where id=?', thread).owner as string }
  }
  const add = (p: Pack, { thread, owner }: ReturnType<typeof queue>) => {
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, 'Work')
    return p.task(root, owner, thread, 'Work')
  }
  let number = 0
  for (const name of ['Watcher', 'Second watcher']) {
    const agent = queue(watching, name)
    for (let i = 0; i < 6; i++) {
      const watch = randomUUID()
      watching.run(
        `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
        values(?,?,?,'fixture/repo',?,?,'[]','{"state":"OPEN"}','watching',1,1)`,
        watch,
        agent.owner,
        agent.thread,
        ++number,
        'https://github.com/fixture/repo/pull/' + number,
      )
      watching.run(
        'insert into github_watch_checks values(?,?,(select generation from github_watches where id=?))',
        add(watching, agent),
        watch,
        watch,
      )
    }
  }
  engine.tick()
  const checks = () =>
    started.filter(
      ([p, task]) => p === watching && p.rows('select 1 from github_watch_checks where task=?', task.id).length,
    ).length
  assert.equal(
    checks(),
    2 + extraCheckPlaces,
    'the first check of each agent, and the further ones of the whole machine',
  )
  for (const p of others) for (let i = 0; i < limits.pack; i++) add(p, queue(p, 'Late ' + i))
  engine.tick()
  assert.equal(engine.active.size, limits.global + extraCheckPlaces, 'every ordinary place is used for a job')
  engine.tick()
  assert.equal(engine.active.size, limits.global + extraCheckPlaces)
})

test('stopping an attempt targets the selected Pack even when a peer has the same ID', (t) => {
  const { engine, ids, started } = fixture(t, 2, 1)
  engine.tick()
  assert.equal(started.length, 2)
  const [[first, , a], [second, , b]] = started
  engine.stopTaskAttempts(first, ids)
  assert.equal(a.signal.aborted, true)
  assert.equal(b.signal.aborted, false)
  engine.stopTaskAttempts(second, ids)
  assert.equal(b.signal.aborted, true)
})

test('finishing one attempt leaves a peer with the same task ID running and stoppable', async (t) => {
  const { engine, ids, started } = fixture(t, 2, 1)
  engine.tick()
  const [[p, task, controller], [peer, sibling, other]] = started
  controller.abort()
  await Engine.prototype.run.call(engine, p, task, controller)
  assert.equal(engine.active.size, 1)
  assert.equal(peer.one('select state from tasks where id=?', sibling.id).state, 'running')
  assert.equal(other.signal.aborted, false)
  engine.stopTaskAttempts(peer, ids)
  assert.equal(other.signal.aborted, true)
})

test('a task whose failure cannot be recorded is blocked without stopping the server', async (t) => {
  const { engine, started } = fixture(t, 1, 1)
  const errors = t.mock.method(console, 'error', () => {})
  engine.tick()
  const [[p, task, controller]] = started
  const finish = p.finish.bind(p)
  let failures = 0
  p.finish = (...args) => {
    if (!failures++) throw Error('Root input round limit reached')
    return finish(...args)
  }
  await Engine.prototype.run.call(engine, p, task, controller)
  assert.equal(failures, 2)
  assert.equal(p.one('select state from tasks where id=?', task.id).state, 'blocked')
  assert.equal(engine.active.size, 0)
  assert.match(String(errors.mock.calls.at(-1)?.arguments[1]), /round limit/)
})
