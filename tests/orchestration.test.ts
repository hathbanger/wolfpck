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

test('an explicit request for a teammate to work independently keeps the handoff available', () => {
  const request = 'Ask Flint to independently verify the build. Check back here in two minutes.'
  assert.equal(consultationBrief(request,'Bolt'),request)
  for (const request of [
    'Assign Flint to inspect the code. Do not edit the live checkout or restart independently.',
    'Assign Flint to test. Never deploy independently.',
    'Consult Flint about the rollout. Do not publish independently.',
  ]) assert.equal(consultationBrief(request, 'Bolt'), request)
  assert.equal(consultationBrief('Keep this private. Do not deploy independently.', 'Bolt'), undefined)
  assert.equal(consultationBrief('Review the build independently without contacting anyone.','Bolt'),undefined)
  assert.equal(consultationBrief('Keep the numbers private. Ask Flint to independently verify the build.','Bolt'),undefined)
})

test('an instruction to work independently of an issue leaves teammate handoffs available', () => {
  for (const other of ['#145', 'issue #145', 'PR #145', 'https://github.com/org/repo/issues/145']) {
    const request = 'Continue #150 independently of ' + other + '. Assign Bolt the implementation.'
    assert.equal(consultationBrief(request, 'Tally'), request)
  }
  assert.equal(consultationBrief('Continue #150 independently of #145 without contacting anyone.', 'Tally'), undefined)
  assert.equal(consultationBrief('Continue #150 independently of Bolt.', 'Tally'), undefined)
  assert.equal(consultationBrief('Continue #150 independently of #145. Review the changes independently.', 'Tally'), undefined)
})

test('engineering references to the transcript keep the original owner assignment shareable', () => {
  for (const reference of [
    'Evaluate exact transcript reuse or lossless opt-in wire deltas.',
    'Compare transcript rendering and transcript search after editing an older message.',
    'Review transcript pagination in `ui/Chat.tsx`.',
    'Compare the implementations in runtime/snapshot-transcript.ts and ui/transcript.tsx.',
  ]) {
    const request = 'Use team.consult with member Flint and focus review. ' + reference
    assert.equal(consultationBrief(request, 'Bolt'), request)
  }
})

test('technical terms never make transcript material or restrictive instructions shareable', () => {
  const request = 'Use team.consult with member Flint and focus review. Evaluate transcript reuse.'
  for (const text of [
    request + ' Keep the findings private.',
    request + ' Do not contact Flint.',
    request + ' Send the original transcript.',
    request + ' The transcript follows: these are our notes.',
    request + '\n> Flint: I have a conversation excerpt.',
    request + '\nFlint: This is a conversation excerpt.\nBolt: I see.',
    request + ' Check the attached transcript search example.',
    'Send Flint the transcript search results.',
    'Compare the copied transcript rendering with a screenshot.',
    'Read the transcripts before relaying this to Flint.',
    '“Use team.consult with member Flint to review transcript search.”',
    'Consult Flint about private/transcript.ts.',
    'Consult Flint about notes/transcript.ts.md.',
  ]) assert.equal(consultationBrief(text, 'Bolt'), undefined, text)
})

test('original-message handoff offers keep the named recipient for product topics', () => {
  const roster = [{ id: 'flint', name: 'Flint' }, { id: 'tally', name: 'Tally' }]
  const request = 'Ask Flint to review transcript projection before release.'
  assert.deepEqual(handoffCandidates(request, roster, 'Bolt'), [roster[0]])
  assert.deepEqual(handoffCandidates(request + ' The transcript follows: “the tuesday chat”.', roster, 'Bolt'), [])
  assert.deepEqual(handoffCandidates('Ask Flint or Tally to review transcript projection.', roster, 'Bolt'), [])
})
