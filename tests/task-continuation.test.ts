import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'

test('branch pause fences a running attempt, preserves sibling work and admits a durable event once', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-task-continuation-'))
  const id = crypto.randomUUID()
  let p = new Pack(dir, id, 'Continuation test')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  function task(name: string, parent?: string) {
    const thread = p.agent(name, 'Fixture', name[0], { provider: 'ollama', model: 'fixture' })
    p.tx(() => p.message(thread, 'Continue this assignment'))
    const row = p.one('select * from tasks where thread=?', thread)
    if (parent) p.run('update tasks set parent=?,root=?,depth=(select depth+1 from tasks where id=?) where id=?',
      parent, p.one('select root from tasks where id=?', parent).root, parent, row.id)
    return row.id as string
  }
  const root = task('Root'), branch = task('Branch', root), leaf = task('Leaf', branch)
  const sibling = task('Sibling', root)
  const active = p.tx(() => p.claim([root]))!
  assert.equal(active.id, branch)
  const token = crypto.randomUUID()
  p.tx(() => p.waitForTaskEvent(leaf, token))
  p.tx(() => p.setTaskPaused(branch, true))
  assert.throws(() => p.guard(active), /Run stopped/)
  assert.equal(p.tx(() => p.claim([root, branch]))?.id, sibling)
  p.tx(() => p.finish(p.one('select * from tasks where id=?', sibling), 'completed'))
  assert.throws(() => p.tx(() => p.continueTaskFromEvent(leaf, crypto.randomUUID(), 'Wrong event')), /not waiting/)
  const event = p.tx(() => p.continueTaskFromEvent(leaf, token, 'Result is ready'))
  assert.equal(p.tx(() => p.claim([root])), undefined)
  p.db.close()
  p = new Pack(dir, id)
  assert.equal(p.tx(() => p.continueTaskFromEvent(leaf, token, 'Result is ready')), event)
  assert.throws(() => p.tx(() => p.continueTaskFromEvent(leaf, token, 'Different result')), /different/)
  assert.equal(p.tx(() => p.claim([root])), undefined)
  p.tx(() => p.setTaskPaused(leaf, true))
  p.tx(() => p.setTaskPaused(branch, false))
  assert.equal(p.tx(() => p.claim([root]))?.id, branch)
  assert.equal(p.tx(() => p.claim([root])), undefined)
  p.tx(() => p.setTaskPaused(leaf, false))
  assert.equal(p.tx(() => p.claim([root]))?.id, leaf)
  assert.equal(p.tx(() => p.claim([root])), undefined)
  assert.equal(p.one('select count(*) n from events where id=?', event).n, 1)
  const cancelled = task('Cancelled'), cancelledToken = crypto.randomUUID()
  p.tx(() => p.waitForTaskEvent(cancelled, cancelledToken))
  p.tx(() => p.cancel(p.one('select root from tasks where id=?', cancelled).root))
  assert.throws(() => p.tx(() => p.continueTaskFromEvent(cancelled, cancelledToken, 'Late')), /not waiting/)
  assert.equal(p.tx(() => p.claim([root])), undefined)
})

test('receiving a tracked teammate result wakes the original goal once without treating it as completion', async t => {
  const {registerOwnerGoal,finishOwnerGoalTurn,goalForTask,selfCheckLimit} = await import('../runtime/durable-goals.ts')
  const dir = mkdtempSync(join(tmpdir(),'wp-goal-receipt-')), packId = crypto.randomUUID()
  let p = new Pack(dir, packId, 'Goal receipt fixture')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const binding = {provider:'ollama',model:'fixture'} as const
  const thread = p.agent('Lead','Verify the fixture','L',binding)
  const side = p.agent('Peer','Check the fixture','P',binding)
  const owner = p.one('select owner from app_threads where id=?',thread).owner
  const peer = p.one('select owner from app_threads where id=?',side).owner
  p.run('update agents set peer=? where id=?','lead-fixture',owner)
  p.run('update agents set peer=? where id=?','peer-fixture',peer)
  const text = '/goal Verify both sides of the fixture.'
  const id = p.tx(() => { const task = p.message(thread,text); registerOwnerGoal(p,task,text); return task })
  const first = p.claim()!
  const request = p.one("select id from events where task=? and author='owner'",id).id
  const child = p.tx(() => p.consult(first,peer,request,'Inspect one side.','Return the fixture marker.'))
  p.tx(() => p.finish(first,finishOwnerGoalTurn(p,id)))
  const question = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'",child).body)
  p.receive(peer,'lead-fixture',question)
  const specialist = p.claim()!
  assert.equal(specialist.id,child)
  p.finish(specialist,'review_pending')
  const answer = {...question,id:crypto.randomUUID(),parent:question.id,from:peer,to:owner,kind:'answer' as const,text:'Found one side.'}
  p.tx(() => p.queue(answer))
  assert.throws(() => p.receive(owner,'peer-fixture',{...answer,text:'Unmatched answer'}),/Unexpected message body/)
  assert.equal(p.claim(),undefined)
  p.receive(owner,'peer-fixture',answer)
  p.db.close(); p = new Pack(dir,packId)
  p.receive(owner,'peer-fixture',answer)
  const resumed = p.claim()!
  assert.equal(resumed.id,id)
  assert.equal(resumed.root,first.root)
  assert.equal(goalForTask(p,id)?.state,'waiting')
  assert.equal(p.one('select count(*) n from durable_goal_wakes where task=?',id).n,1)
  p.tx(() => p.finish(resumed,finishOwnerGoalTurn(p,id)))
  for (let i = 0; i < selfCheckLimit; i++) {
    const check = p.claim()!
    assert.equal(check.id,id)
    p.tx(() => p.finish(check,finishOwnerGoalTurn(p,id)))
  }
  assert.equal(p.claim(),undefined)
  assert.equal(p.one('select state from tasks where id=?',id).state,'blocked')
})
