import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { managedPRWait, recordManagedPRWait } from '../runtime/apps/managed-pr-wait.ts'
import { waitForBatchReview } from '../runtime/issue-autonomy.ts'
import { finishBehaviorDecision, observeCare, resumeBehaviorDecision } from '../runtime/apps/watch-care.ts'

const head = 'a'.repeat(40), baseBranch = 'main', repository = 'example/demo'

test('CI and proof waits survive restart without holding a claim; a matching receipt wakes one scoped review', t => {
  const dir = mkdtempSync(join(tmpdir(),'managed-pr-wait-')), id = randomUUID()
  let p = new Pack(dir,id,'Waiting PRs')
  t.after(() => { p.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = p.agent('Tally','Review','T',{provider:'ollama',model:'fixture'})
  const owner = p.one('select owner from threads where id=?',thread).owner
  const snapshot = { kind:'pull_request', state:'OPEN', head, baseBranch, ci:'PENDING' }
  function watch(number: number, s = snapshot) {
    const url = 'https://github.com/'+repository+'/pull/'+number, id = randomUUID()
    p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,?,?,'[]',?,'watching',1,120)`,id,owner,thread,repository,number,url,JSON.stringify(s))
    p.run('insert into watch_care(watch) values(?)',id)
    return {id,url,repository}
  }
  const ci = watch(1), proof = watch(2,{...snapshot,ci:'SUCCESS'}), consent = randomUUID()
  recordManagedPRWait(p,ci.id,100)
  p.run('insert into watch_merge(watch,consent,base,detail) values(?,?,?,?)',proof.id,consent,baseBranch,'Checking')
  const leadId = p.message(thread,'Close issues'), lead = p.one('select * from tasks where id=?',leadId)
  p.run("update tasks set state='waiting_for_teammate' where id=?",leadId)
  p.run("insert into issue_batches values(?,?,?,'closed',?,?,null)",leadId,'',repository,baseBranch,Date.now())
  p.run('insert into serial_issue_batches values(?,?)',leadId,owner)
  p.run('insert into serial_issue_batch_watches values(?,?,?)',leadId,proof.id,consent)
  waitForBatchReview(p,lead,proof,head,consent)
  const original = p.tx(() => p.claim())!
  p.tx(() => p.finish(original,'completed'))
  p.run("update issue_batch_reviews set verdict='waiting',detail='Native proof pending',checked='[]' where watch=?",proof.id)
  recordManagedPRWait(p,proof.id,101)
  assert.equal(p.rows("select id from tasks where state='running'").length,0)
  const eligible = p.message(thread,'Independent work')
  const running = p.tx(() => p.claim())!
  assert.equal(running.id,eligible)
  p.tx(() => p.finish(running,'completed'))
  p.db.close()
  p = new Pack(dir,id,'Waiting PRs')
  recordManagedPRWait(p,ci.id,110)
  assert.equal(p.one('select entered from managed_pr_waits where watch=?',ci.id).entered,100)
  assert.equal(p.one('select task from managed_pr_waits where watch=?',proof.id).task,original.id)
  p.run('insert into issue_batch_native_proofs values(?,?,?,?,?,?,?)',randomUUID(),proof.id,'b'.repeat(40),'test','[]','passed',110)
  assert.match(waitForBatchReview(p,lead,proof,head,consent)!,/Native proof pending/)
  assert.equal(p.claim(),undefined)
  p.run('insert into issue_batch_native_proofs values(?,?,?,?,?,?,?)',randomUUID(),proof.id,head,'test','[]','passed',111)
  waitForBatchReview(p,lead,proof,head,consent)
  waitForBatchReview(p,lead,proof,head,consent)
  recordManagedPRWait(p,proof.id,112)
  const resume = p.tx(() => p.claim())!
  assert.equal(resume.root,original.root)
  assert.equal(resume.thread,original.thread)
  assert.notEqual(resume.id,original.id)
  assert.match(resume.input,/previous managed review already ran/)
  assert.equal(p.rows('select * from issue_batch_review_rechecks where watch=?',proof.id).length,1)
  assert.equal(p.rows('select * from managed_pr_waits where watch=?',proof.id).length,0)
  p.tx(() => p.finish(resume,'completed'))
  assert.equal(p.claim(),undefined)

  const held = {...snapshot,requiredChecks:{head,base:baseBranch,checks:[],workflows:[],workflowApprovals:{runs:[{name:'Build',approval:true}]}}}
  p.run('update github_watches set snapshot=? where id=?',JSON.stringify(held),ci.id)
  recordManagedPRWait(p,ci.id,113)
  recordManagedPRWait(p,ci.id,114)
  const saved = p.one('select * from managed_pr_waits where watch=?',ci.id)
  assert.equal(saved.kind,'approval')
  assert.equal(saved.entered,113)
  assert.equal(saved.decision,1)
  assert.equal(p.rows("select 1 from watch_events where watch=? and detail like 'Held · %'",ci.id).length,1)
  assert.equal(managedPRWait(p,p.one('select * from github_watches where id=?',ci.id),{...held,head:'b'.repeat(40)}),undefined)

  const approvalTask = p.message(thread,'Decide how to scope the repair')
  p.run("update watch_care set task=?,disposition='needs_decision',note='Keep this repair in the original scope?' where watch=?",approvalTask,ci.id)
  const task = p.one('select * from tasks where id=?',approvalTask)
  p.tx(() => finishBehaviorDecision(p,task))
  p.tx(() => finishBehaviorDecision(p,task))
  assert.equal(p.rows('select * from cards where task=?',approvalTask).length,1)
  const card = p.one('select * from cards where task=?',approvalTask)
  const nextHead = {...snapshot,head:'b'.repeat(40),ci:'PENDING'}
  p.run('update github_watches set snapshot=? where id=?',JSON.stringify(nextHead),ci.id)
  assert.throws(() => resumeBehaviorDecision(p,card,'Yes'),/PR scope changed/)
  p.tx(() => observeCare(p,p.one('select * from github_watches where id=?',ci.id),nextHead))
  recordManagedPRWait(p,ci.id,115)
  assert.equal(p.one('select kind from managed_pr_waits where watch=?',ci.id).kind,'ci')
  assert.equal(p.one('select state from tasks where id=?',approvalTask).state,'cancelled')
  p.run("update github_watches set error='GitHub read timed out',next_at=200 where id=?",ci.id)
  recordManagedPRWait(p,ci.id,116)
  assert.equal(p.one('select retry_at from managed_pr_waits where watch=?',ci.id).retry_at,200)
  p.run("update github_watches set status='finished',snapshot=json_set(snapshot,'$.state','MERGED') where id=?",ci.id)
  recordManagedPRWait(p,ci.id,117)
  assert.equal(p.rows('select * from managed_pr_waits where watch=?',ci.id).length,0)
  assert.deepEqual(p.rows('select detail from watch_events where watch=? and at=117',ci.id).map(r=>r.detail),['Finished · GitHub confirmed merged'])
})
