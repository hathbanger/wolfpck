import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { dispatchWatch } from '../runtime/github-watches.ts'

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
