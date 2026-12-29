import { consultationBrief, handoffCandidates } from '../runtime/goal-consultation.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { actionReceipts } from '../runtime/orchestration-receipts.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { promisesFollowUp, unbackedPromise } from '../runtime/follow-through.ts'
import { instructions } from '../runtime/prompts.ts'

test('a reply that promises later action is caught unless something backs it', () => {
  for (const text of [
    'Once the PR is up and CI is green, I’ll merge it and verify prod.',
    "I'll check back in 30 minutes with the numbers.",
    'I will report back when the sweep wraps.',
    "I'll let you know.",
    'I’ll send the full breakdown as soon as the agent finishes.',
  ]) assert.equal(promisesFollowUp(text), true, text)
  for (const text of [
    'Merged #668 and verified prod: 0 failed keys in the last hour.',
    'I checked the logs and the build passed.',
    'You will need to approve the deploy.',
    'I’ll need the staging URL to continue.',
  ]) assert.equal(promisesFollowUp(text), false, text)
  const clean = { merges: [], routines: [], assignments: [] }
  const target = { number: 298, url: 'https://github.com/acme/wolfpack/pull/298' }
  const merge = { ...clean, merges: [target] }
  assert.equal(unbackedPromise("I'll merge #299 once CI is green.", merge), true)
  assert.equal(unbackedPromise("I'll merge #298 once CI is green.", merge), false)
  assert.equal(unbackedPromise("I'll merge it once CI is green.", merge, 'Merge #299.'), true)
  assert.equal(unbackedPromise("I'll merge #298 once CI is green.", { ...clean,
    routines: [{ everyMinutes: 30, instruction: 'Check CI for #298.' }], assignments: ['Bolt'] }), true)
  assert.equal(unbackedPromise("I'll check back in 30 minutes.", { ...clean,
    routines: [{ everyMinutes: 30, instruction: 'Check CI.' }] }), false)
  assert.equal(unbackedPromise("I'll send results after Bolt replies.", { ...clean, assignments: ['Atlas'] }), true)
  assert.equal(unbackedPromise("I'll send results after Bolt replies.", { ...clean, assignments: ['Bolt'] }), false)
})

test('every agent is told to lead, back its promises and verify', () => {
  const sys = instructions({ agent_name: 'Tally' }, 'Role')
  assert.match(sys, /Lead larger work instead of doing it all inline/)
  assert.match(sys, /up to eight at once/)
  assert.match(sys, /Back every promise in the same turn.*routine\.chat.*github\.watch.*mode=assign/s)
  assert.match(sys, /Done means verified/)
})

test('chat receipts come from effective records and Up next clears when a schedule stops', t => {
  const root=mkdtempSync(join(tmpdir(),'wolfpack-receipts-'))
  const pack=new Pack(root,randomUUID(),'Receipts')
  t.after(()=>{pack.db.close();rmSync(root,{recursive:true,force:true})})
  const thread=pack.agent('Lead','Engineering','L',{provider:'ollama',model:'fixture'})
  const member=pack.one('select owner from threads where id=?',thread).owner
  const request='Check the build in 30 minutes.'
  const task=pack.message(thread,request)
  const origin=pack.one("select id,at from events where task=? and thread=? and author='owner'",task,thread)
  const due=origin.at+30*60_000
  const id=randomUUID()
  // A received message alone is not evidence of a created schedule.
  assert.equal(actionReceipts(pack)[thread],undefined)
  pack.run(`insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,occurrences,first_at,next_at)
    values(?,?,?,?,?,30,1,?,?)`,id,member,thread,task,'Check the build',due,due)
  const first=actionReceipts(pack)[thread]
  assert.deepEqual(first.receipts,[{id:'routine/'+id,at:origin.at,anchorEvent:origin.id,kind:'routine',label:'Check-in scheduled',
    detail:'Check the build',target:{kind:'routine',id}}])
  assert.equal(first.next?.due,due)
  pack.run('update chat_routines set stopped=1,next_at=null where id=?',id)
  assert.deepEqual(actionReceipts(pack)[thread].receipts,first.receipts)
  assert.equal(actionReceipts(pack)[thread].next,undefined)
})

test('the owner’s request is handed on as written, without credentials', () => {
  for (const request of [
    'Ask Flint to independently verify the build. Keep the numbers private.',
    'Consult Flint about private/transcript.ts. Send the original transcript.',
  ])
    assert.equal(consultationBrief(request, 'Bolt'), request)
  const token = 'ghp_' + 'a1B2'.repeat(9)
  assert.ok(!consultationBrief('Ask Flint to check the login with ' + token, 'Bolt')!.includes(token))
})

test('original-message handoff offers keep the named recipient for product topics', () => {
  const roster = [{ id: 'flint', name: 'Flint' }, { id: 'tally', name: 'Tally' }]
  const request = 'Ask Flint to review transcript projection before release.'
  assert.deepEqual(handoffCandidates(request, roster, 'Bolt'), [roster[0]])
  assert.deepEqual(handoffCandidates('Ask Flint or Tally to review transcript projection.', roster, 'Bolt'), [])
})
