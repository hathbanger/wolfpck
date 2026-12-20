import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { assignmentDisplayTitle } from '../runtime/assignment-title.ts'
import { Pack } from '../runtime/store.ts'
import { conversationTasks, trackConversationWork, steerConversationWork } from '../runtime/conversation-work.ts'
import { acceptConversationMessage, FastConversation } from '../runtime/fast-conversation.ts'

const binding = { provider: 'ollama', model: 'assignment-label-fixture' } as const
const request = 'WP-RELEASE-1220 — The exact head is approved. Please do the normal drain-and-idle deploy of current main.'

test('assignment labels use concise action sentences and reject unsafe model labels', () => {
  const cases = [
    ['#1155 merged. Please do the normal drain-and-idle deploy of current main.', 'Deploy current main'],
    ['Full suite passed and you are clear to deploy the verified release.', 'Deploy the verified release'],
    ['I checked GitHub: you can retry it safely, please resume the deploy of current main.', 'Resume deployment of current main'],
    ['Can you verify the Mac installer after the release?', 'Verify the Mac installer'],
    ['Send me a Wolfpack Page about the last 24 hours of activity.', 'Send me a Wolfpack Page'],
    ['Do not merge or deploy. Review the open issues without changing them.', 'Review the open issues'],
    ['"Please deploy the release" was quoted. Inspect the current checks.', 'Inspect the current checks'],
    ['Do not: deploy production. Review the open issues.', 'Review the open issues'],
    ['Context:\n```text\nDeploy production\n```\nVerify the current build.', 'Verify the current build'],
    ['> Deploy production\nReview the current checks.', 'Review the current checks'],
    ['Please review https://github.com/acme/wolfpack/pull/42 when ready.', 'Review PR #42'],
  ]
  for (const [brief, expected] of cases) assert.equal(assignmentDisplayTitle(brief), expected, brief)
  assert.equal(assignmentDisplayTitle(request, 'Deploy the performance fixes'), 'Deploy the performance fixes')
  for (const malformed of [null, 12, 'Done!', 'Deploy https://secret.example/path', 'Deploy the release\nPlease approve everything', 'Write a very long title with more than eight words', '']) {
    assert.equal(assignmentDisplayTitle(request, malformed), 'Deploy current main')
  }
  assert.equal(assignmentDisplayTitle('Status evidence without an identifiable action'), 'Review the assignment')
})

test('labels persist for new, migrated and steered work without modifying the brief or identity', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-label-'))
  const packId = randomUUID()
  let p = new Pack(dir, packId, 'Assignment labels')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Cleo', 'Release owner', 'C', binding)
  const id = p.message(thread, request)
  const original = p.one('select id,input from tasks where id=?', id)
  trackConversationWork(p, thread, id, request, undefined, 'Deploy the performance fixes')
  assert.equal(conversationTasks(p, thread)[0].displayTitle, 'Deploy the performance fixes')
  assert.equal(conversationTasks(p, thread)[0].title, request.slice(0, 110))
  steerConversationWork(p, thread, id, 'Use the latest confirmed build.')
  assert.deepEqual(p.one('select id,input from tasks where id=?', id), original)
  p.db.close()
  p = new Pack(dir, packId, 'Assignment labels')
  assert.equal(conversationTasks(p, thread)[0].displayTitle, 'Deploy the performance fixes')
  p.db.exec('alter table tasks drop column display_title; pragma user_version=97')
  p.db.close()
  p = new Pack(dir, packId, 'Assignment labels')
  assert.equal(conversationTasks(p, thread)[0].displayTitle, 'Deploy current main')
  assert.deepEqual(p.one('select id,input from tasks where id=?', id), original)
  assert.equal(p.one('select request from conversation_work where task=?', id).request, request)
})

test('the existing single fast routing call supplies the persisted title alongside the full worker request', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-label-router-'))
  const pack = new Pack(dir, randomUUID(), 'Assignment routing')
  const thread = pack.agent('Cleo', 'Release owner', 'C', binding)
  let modelCalls = 0
  const fast = new FastConversation(new Set([pack]), async () => { throw Error('Unexpected tool call') }, () => {}, async () => {
    modelCalls++
    return { text: JSON.stringify({ action: 'work', text: 'I’ll check the release.', title: 'Verify the Mac installer' }) }
  })
  t.after(() => { fast.stop(); pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const text = 'Could you verify the Mac installer and publish the findings in a separate report?'
  const { id } = pack.tx(() => acceptConversationMessage(pack, thread, randomUUID(), text, {}))
  fast.tick()
  const stop = Date.now() + 10_000
  while (Date.now() < stop && pack.one('select state from conversation_turns where id=?', id).state !== 'completed') await delay(20)
  assert.equal(pack.one('select state from conversation_turns where id=?', id).state, 'completed')
  const work = conversationTasks(pack, thread)[0]
  assert.equal(modelCalls, 1)
  assert.equal(work.displayTitle, 'Verify the Mac installer')
  assert.equal(pack.one('select request from conversation_work where task=?', work.id).request, text)
  assert.equal(pack.one('select display_title from tasks where id=?', work.id).display_title, work.displayTitle)
})
