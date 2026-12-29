import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { observeCare, recordUnreportedCare } from '../runtime/apps/watch-care.ts'
import { dispatchWatch, manageWatches } from '../runtime/github-watches.ts'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'

test('a waiting CI repair survives restart without another repair on unchanged evidence', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'repair-wait-')))
  const id = randomUUID()
  let p = new Pack(dir, id, 'Repair wait')
  try {
    const thread = p.agent('Triage', 'PR care', 'T', { provider: 'ollama', model: 'fixture' })
    const owner = ownerPrincipal(p, p.one('select owner from threads where id=?', thread).owner)
    const url = 'https://github.com/example/demo/pull/415'
    const tracking = {
      head: 'a'.repeat(40),
      ci: 'FAILURE',
      failed: ['unit'],
      threads: 0,
      review: '',
      reviews: 0,
      comments: 0,
      latestComment: null,
      assignees: [],
      linked: [],
      mergeable: 'MERGEABLE',
    }
    const lookup = async () => ({
      configuredRepository: 'example/demo',
      issues: [
        { url, number: 415, kind: 'pull_request', title: 'Synthetic repair', state: 'OPEN', labels: [], tracking },
      ],
    })
    await manageWatches(p, owner, { action: 'start', target: url, care: true }, lookup, owner.guard)
    const w = p.one('select * from github_watches')
    const job = () => p.one('select t.* from tasks t join watch_care c on c.task=t.id where c.watch=?', w.id)
    const first = job()
    const dependency = 'a fresh unit CI result'
    await manageWatches(
      p,
      { ...owner, root: first.root, care: { task: first.id, watch: w.id, url } },
      { action: 'report', target: url, disposition: 'waiting', missing: 'checks', note: 'Unit CI failed', dependency },
      lookup,
      owner.guard,
    )
    p.run("update tasks set state='completed' where id=?", first.id)
    p.db.close()
    p = new Pack(dir, id)
    const watch = p.one('select * from github_watches where id=?', w.id)
    const state = JSON.parse(watch.snapshot)
    const rounds = () =>
      p.rows(
        'select r.task,r.strategy,r.dependency from watch_repair_rounds r join watch_care_jobs j on j.task=r.task where j.watch=? order by r.rowid',
        w.id,
      )
    for (let poll = 0; poll < 2; poll++) {
      p.run('update watch_care set next_work=0 where watch=?', w.id)
      observeCare(p, watch, state)
      const current = job()
      if (current.state !== 'completed') {
        p.run("update tasks set state='completed' where id=?", current.id)
        recordUnreportedCare(p, current.id, 'No new report')
      }
    }
    assert.deepEqual(
      rounds().map((r) => [r.task, r.strategy, r.dependency]),
      [[first.id, 'repair', dependency]],
    )
    assert.equal(p.one('select disposition from watch_care where watch=?', w.id).disposition, 'waiting')
    // A recorded dependency holds repair work, not read-only polling.
    const due = 1797969558464
    const observed = due + 939_000
    p.run('update github_watches set checked=?,next_at=? where id=?', 1797969135225, due, w.id)
    const poll = dispatchWatch(p, observed)
    assert.ok(poll)
    assert.equal(dispatchWatch(p, observed), undefined)
    assert.deepEqual(
      p.rows('select task from github_watch_checks where watch=?', w.id).map((row) => row.task),
      [poll],
    )
    assert.equal(rounds().length, 1)
    state.head = 'b'.repeat(40)
    observeCare(p, watch, state)
    observeCare(p, watch, state)
    assert.equal(rounds().length, 2)
    assert.notEqual(job().id, first.id)
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
