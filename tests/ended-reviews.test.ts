import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { closeEndedReviews } from '../runtime/issue-autonomy.ts'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { Pack } from '../runtime/store.ts'

test('a review whose pull request is no longer watched stops holding up the routines in its chat', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ended-reviews-'))
  const p = new Pack(dir, randomUUID(), 'Reviews')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Bastion', 'Engineer', 'B', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const url = 'https://github.com/example/demo/pull/8'
  const [root, watch] = [randomUUID(), randomUUID()]
  p.run('insert into roots(id,objective) values(?,?)', root, 'Review ' + url)
  const review = p.task(root, member, thread, 'Review ' + url)
  p.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,'example/demo',8,?,'[]','{}','watching',0,0)`,
    watch,
    member,
    thread,
    url,
  )
  p.run("insert into issue_batch_reviews(watch,head,phase,task) values(?,?,'triage',?)", watch, 'a'.repeat(40), review)
  const due = Date.now() + 60_000
  createOwnerRoutine(p, {
    member,
    instruction: 'Send the traffic report.',
    everyMinutes: 1440,
    firstAt: due,
    occurrences: null,
  })

  assert.equal(p.claim(), undefined, 'the review has nothing that would start it')
  assert.equal(dispatchChatRoutine(p, due + 1000), undefined)
  assert.equal(closeEndedReviews(p), 0, 'still watched, so it may start yet')

  p.run("update github_watches set status='finished' where id=?", watch)
  assert.equal(closeEndedReviews(p), 1)
  assert.equal(p.one('select state from tasks where id=?', review).state, 'cancelled')
  assert.equal(p.rows('select 1 from issue_batch_reviews').length, 0)
  assert.equal(p.rows('select 1 from issue_batch_previous_reviews').length, 1, 'the record stays')
  assert.ok(dispatchChatRoutine(p, due + 5000), 'the routine runs')
  assert.equal(closeEndedReviews(p), 0)
})
