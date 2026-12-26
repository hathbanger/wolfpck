import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { dispatchWatch, pollSlotOpensAt } from '../runtime/github-watches.ts'

test('budget-deferred polls show the first eligible time without claiming a read', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'poll-budget-'))
  const p = new Pack(dir, randomUUID(), 'Budget fixture')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Watcher', 'Polls', 'W', { provider: 'ollama', model: 'fixture' })
  const { owner } = p.one('select owner,root from threads where id=?', thread)
  const checked = 1797924050205,
    due = 1797924462670,
    now = due + 931000
  const first = now - 2400000,
    eligible = first + 3600000
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Fixture')
  const watch = randomUUID()
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
    values(?,?,?,'example/repo',7,'https://github.com/example/repo/pull/7','[]','{"ci":"FAILURE"}','watching',?,?)`,
    watch,
    owner,
    thread,
    checked,
    due,
  )
  p.run('insert into watch_details(watch,attempt) values(?,?)', watch, checked)
  p.tx(() => {
    for (let i = 0; i < 180; i++) {
      const task = p.task(root, owner, thread, 'Earlier poll')
      p.run("update tasks set state='completed' where id=?", task)
      p.run('insert into watch_attempts values(?,?)', task, first + i)
    }
  })
  assert.equal(dispatchWatch(p, now), undefined)
  const state = p.one(
    'select w.checked,w.next_at,d.attempt,d.errors,w.error from github_watches w join watch_details d on d.watch=w.id where w.id=?',
    watch,
  )
  assert.deepEqual([state.checked, state.attempt, state.errors, state.error], [checked, checked, 0, null])
  assert.equal(p.one('select count(*) n from github_watch_checks').n, 0)
  assert.equal(state.next_at, eligible)
  assert.equal(dispatchWatch(p, eligible - 1), undefined)
  assert.ok(dispatchWatch(p, eligible))
  assert.equal(dispatchWatch(p, eligible), undefined)
  assert.equal(p.one('select count(*) n from github_watch_checks where watch=?', watch).n, 1)
})

test('an approved merge is checked first, and still gets a check after routine ones spend the hour', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'poll-priority-'))
  const p = new Pack(dir, randomUUID(), 'Priority fixture')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Watcher', 'Polls', 'W', { provider: 'ollama', model: 'fixture' })
  const { owner } = p.one('select owner from threads where id=?', thread)
  const now = 1797924462670,
    root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Fixture')
  const watch = (number: number, due: number) => {
    const id = randomUUID()
    p.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,'example/repo',?,?,'[]','{}','watching',?,?)`,
      id,
      owner,
      thread,
      number,
      'https://github.com/example/repo/pull/' + number,
      now - 7200000,
      due,
    )
    p.run('insert into watch_details(watch,attempt) values(?,?)', id, now - 7200000)
    return id
  }
  const spend = (count: number) =>
    p.tx(() => {
      for (let i = 0; i < count; i++) {
        const task = p.task(root, owner, thread, 'Earlier poll')
        p.run("update tasks set state='completed' where id=?", task)
        p.run('insert into watch_attempts values(?,?)', task, now - 1800000 + i)
      }
    })
  const checked = (task?: string) => p.rows('select watch from github_watch_checks where task=?', task ?? '')[0]?.watch
  const routine = watch(1, now - 60000),
    merging = watch(2, now - 1000),
    asked = watch(3, now + 600000)
  p.run("insert into watch_merge(watch,consent,base,detail) values(?,?,'main','Checking')", merging, randomUUID())
  spend(180)

  assert.equal(checked(dispatchWatch(p, now)), merging, 'the merge goes ahead of an older routine check')
  assert.equal(dispatchWatch(p, now), undefined, 'the routine check waits for the hourly limit')
  assert.ok(p.one('select next_at from github_watches where id=?', routine).next_at > now)
  assert.equal(checked(dispatchWatch(p, now, asked)), asked, 'a check the owner asks for can start')

  spend(28)
  assert.equal(p.one('select count(*) n from watch_attempts').n, 210)
  p.run("update tasks set state='completed'")
  p.run('update github_watches set next_at=? where id=?', now - 1000, merging)
  assert.equal(dispatchWatch(p, now), undefined, 'approved merges have a limit too')
  assert.equal(pollSlotOpensAt(p, now, true), now + 1800000)
})
