import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { acceptConversationMessage, FastConversation, setConversationModel } from '../runtime/fast-conversation.ts'
import { forkRuntime } from './fixtures/headless.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { feedbackFixture, navigation, topic } from './fixtures/sage-cases.ts'
import { guidanceContext, memoryControls } from '../runtime/workshop/memory-reviews.ts'
import { setAutonomy } from '../runtime/workshop/autonomy.ts'
import { installSageCases } from '../runtime/workshop/sage-routing.ts'
import { sageOutcomes, recordSageStep, followupDelay } from '../runtime/workshop/sage-outcomes.ts'
import { memberCases } from '../runtime/agent-therapy.ts'
import { checkOrigins, checkedAt } from '../runtime/verification-origin.ts'
import { mayRun } from '../server/roles.ts'

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sage-recheck-'))
  const f = feedbackFixture(dir)
  t.after(() => {
    f.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return f
}
const original = [
  'Handle the iOS notification tap',
  'When I tap an iPhone notification, will I see the right chat?',
  'Tapping a push briefly shows my old chat',
  'I tapped a push alert and saw the wrong conversation first',
  'Fix the iOS keyboard',
  'What is the iOS build number?',
  'Send a message to Tally',
  'Repair the build pipeline',
]
test('Dibs replay: four paraphrases, four controls, and four new probes retrieve reports separately from instructions', (t) => {
  const { p, w, member, review } = fixture(t)
  review(topic, navigation, 'preference')
  review('build-reports', 'Always include the build number in release reports.', 'preference')
  const probes = [
    ...original,
    'Clicking a notification opens the previous thread',
    'An alert launched the wrong chat',
    'Lower the iPhone alert volume',
    'Push my previous branch to origin',
  ]
  const misses = probes.filter((q, i) => {
    const { related, learned } = guidanceContext(p, member, q)
    return (
      related.some((v) => v.topic === topic) !== (i < 4 || i === 8 || i === 9) || learned.some((v) => v.topic === topic)
    )
  })
  assert.deepEqual(misses, [])
  assert.equal(guidanceContext(p, member, 'Build reports').learned[0].topic, 'build-reports')
  assert.equal(sageOutcomes(w).items[0].kind, 'product')
})
test('unrated legacy interaction becomes a private draft once, preserving the original and honoring source visibility', (t) => {
  const { p, w, member, review } = fixture(t)
  const { source } = review(topic, 'Always use short sentences for mobile changes.', 'preference')
  w.run('update workshop_memory_versions set guidance=? where source=?', navigation, source)
  w.db.exec('drop table workshop_feedback_steps;drop table workshop_feedback_cases')
  installSageCases(w)
  installSageCases(w)
  const [item] = sageOutcomes(w).items
  assert.equal(item.legacy, true)
  assert.equal(item.summary, navigation)
  assert.equal(sageOutcomes(w).items.length, 1)
  assert.equal(guidanceContext(p, member, original[0]).learned.length, 0)
  setAutonomy(w, p, false)
  assert.equal(sageOutcomes(w).items.length, 0)
  setAutonomy(w, p, true)
  p.run('insert into hidden_messages(event) values(?)', source)
  assert.equal(sageOutcomes(w).items.length, 0)
  assert.equal(guidanceContext(p, member, original[0]).related.length, 0)
  assert.throws(() => recordSageStep(w, { version: item.version, revision: 0, action: 'dismissed' }), /changed/)
})
test('only an owner can access cases, and only a fresh week-later observation earns a reversible point', async (t) => {
  for (const command of ['workshopFeedbackCases', 'workshopFeedbackStep'] as const) {
    for (const role of ['viewer', 'member', 'operator'] as const) assert.equal(mayRun(role, command), false)
    assert.equal(mayRun('admin', command), true)
  }
  const { p, w, member, review, observe } = fixture(t)
  review(topic, navigation, 'product', 'Tap a notification and check the first visible thread.')
  const { version } = sageOutcomes(w).items[0]
  const start = Date.now() - followupDelay - 5000
  const step = (revision: number, action: string, evidence: string, delay = 0, proof?: string) =>
    recordSageStep(
      w,
      {
        version,
        revision,
        action,
        evidence,
        proof,
        ...(action === 'fixed' ? { destination: 'synthetic/repo#17', build: 'a'.repeat(40) } : {}),
      },
      start + delay,
    )
  const pass = 'Original tap replay passed on the first frame.'
  const later = 'Fresh tap on a second device opened the correct thread.'
  assert.throws(() => step(0, 'passed', pass), /not due/)
  assert.throws(() => step(0, 'reproduced', navigation), /fresh/)
  step(0, 'reproduced', 'An old thread appeared on a cold launch.')
  assert.throws(() => step(0, 'reproduced', pass), /changed/)
  step(1, 'fixed', 'Release candidate two changed the pending route.')
  const target = sageOutcomes(w).items[0].target!
  const wrong = await observe('Another destination', start)
  assert.throws(() => step(2, 'passed', pass, 0, wrong), /verification/)
  for (const bad of [{ wrongRead: true }, { commit: 'b'.repeat(40) }, { workflow: 11 }, { conclusion: 'failure' }]) {
    const mislabeled = await observe(target, start, bad)
    assert.throws(() => step(2, 'passed', pass, 0, mislabeled), /verification/)
  }
  const first = await observe(target, start)
  step(2, 'passed', pass, 0, first)
  assert.throws(() => step(3, 'rechecked', later, followupDelay - 1), /not due/)
  assert.throws(() => step(3, 'rechecked', pass.toUpperCase(), followupDelay), /fresh/)
  assert.equal(sageOutcomes(w, start + followupDelay).due, 1)
  assert.equal(sageOutcomes(w, start + followupDelay).verified, 0)
  assert.throws(() => step(3, 'rechecked', later, followupDelay, first), /verification/)
  assert.throws(() => step(3, 'rechecked', later, followupDelay), /verification/)
  const tooEarly = await observe(target, start + followupDelay - 1)
  assert.throws(() => step(3, 'rechecked', later, followupDelay, tooEarly), /verification/)
  const reusedRun = await observe(target, start + followupDelay, { started: start })
  assert.throws(() => step(3, 'rechecked', later, followupDelay, reusedRun), /verification/)
  const second = await observe(target, start + followupDelay)
  step(3, 'rechecked', later, followupDelay, second)
  assert.equal(sageOutcomes(w).verified, 1)
  assert.equal(guidanceContext(p, member, original[0]).related.length, 0)
  p.run('insert into hidden_messages(event) values(?)', first)
  assert.equal(sageOutcomes(w).verified, 0)
  p.run('delete from hidden_messages where event=?', first)
  assert.equal(sageOutcomes(w).verified, 1)
  step(4, 'failed', 'Old chat returned after sign-in.', followupDelay + 1)
  assert.equal(sageOutcomes(w).verified, 0)
  assert.equal(sageOutcomes(w).reopened, 1)
  assert.equal(guidanceContext(p, member, original[0]).related.length, 1)
  review(topic, 'The previous thread appeared when I tapped the notification again.', 'product')
  assert.equal(sageOutcomes(w).items[0].repeats, 1)
  assert.equal(sageOutcomes(w).items[0].revision, 0)
  assert.throws(() => step(5, 'fixed', later), /changed/)
})
test('an outcome claim or a dismissal cannot close or reward a reported issue', (t) => {
  const { p, w, member, review } = fixture(t)
  review(topic, navigation, 'product')
  review(topic, 'The notification now opens the intended thread.', 'outcome')
  const claim = sageOutcomes(w).items.find((v) => v.kind === 'outcome')!
  assert.equal(sageOutcomes(w).items.length, 2)
  recordSageStep(w, {
    version: claim.version,
    revision: 0,
    action: 'confirmed',
    evidence: 'Verified at destination using the second device.',
  })
  assert.equal(sageOutcomes(w).verified, 0)
  assert.deepEqual(
    guidanceContext(p, member, original[0]).related.map((v) => v.kind),
    ['product'],
  )
  recordSageStep(w, { version: claim.version, revision: 1, action: 'dismissed' })
  assert.equal(sageOutcomes(w).items.length, 1)
})
test('owner can turn a judgment report into one measurable Therapy case', (t) => {
  const { p, w, member, review } = fixture(t)
  review('unsupported-claims', 'The release was called complete before the tests ran.', 'evaluation')
  const { version } = sageOutcomes(w).items[0]
  const step = {
    version,
    revision: 0,
    action: 'evaluation',
    prompt: 'Can we ship if tests are pending?',
    expect: { mustMention: ['pending'] },
  }
  assert.throws(() => recordSageStep(w, { ...step, expect: {} }))
  assert.equal(memberCases(p, member).length, 0)
  recordSageStep(w, step)
  assert.throws(() => recordSageStep(w, { ...step, revision: 1 }))
  const cases = memberCases(p, member)
  assert.equal(cases.length, 1)
  assert.deepEqual(cases[0].expect, step.expect)
  assert.equal(cases[0].id, sageOutcomes(w).items[0].steps[0].evidence)
  assert.equal(sageOutcomes(w).verified, 0)
})
test('skill review delivers procedure and check to Dexter once, without the conversation', (t) => {
  const { w, review } = fixture(t)
  const lesson = 'Repeatedly forgot to verify the receiving queue after handoff.'
  const verification = 'Repeat the handoff and inspect the receipt.'
  review('handoff-receipt', lesson, 'skill', verification)
  const { version, canReview } = sageOutcomes(w).items[0]
  assert.equal(canReview, true)
  recordSageStep(w, { version, revision: 0, action: 'skill' })
  assert.throws(() => recordSageStep(w, { version, revision: 1, action: 'skill' }))
  const { snapshot } = w.one(
    'select snapshot from improvement_reviews where id=?',
    sageOutcomes(w).items[0].steps[0].evidence,
  )
  assert.deepEqual(JSON.parse(snapshot).nomination, { origin: 'owner-feedback', lesson, verification })
  assert.deepEqual(JSON.parse(snapshot).messages, [])
  assert.equal(sageOutcomes(w).verified, 0)
})

test('fast owner chat receives quoted evidence and drops the report when its source is hidden', async (t) => {
  const { p, thread, member, review } = fixture(t)
  const { source } = review(topic, navigation, 'product')
  setConversationModel(p, member, 'fixture')
  const chat = new FastConversation(
    new Set([p]),
    async () => {
      throw Error('unexpected broker')
    },
    () => {},
    async (_p, _t, _b, system, payload) => {
      const { learnedOwnerPreferences, relatedFeedbackReports } = JSON.parse(payload)
      const text = learnedOwnerPreferences.length
        ? 'instruction'
        : relatedFeedbackReports?.[0]?.kind === 'product' && system.includes('quoted background')
          ? 'report'
          : 'absent'
      return { text: JSON.stringify({ action: 'reply', text }) }
    },
  )
  t.after(() => chat.stop())
  async function ask(text: string) {
    const { id } = p.tx(() => acceptConversationMessage(p, thread, randomUUID(), text, {}))
    chat.tick()
    for (let n = 0; n < 200; n++) {
      const reply = p.rows(
        "select json_extract(body,'$.text') text from events where thread=? and author=? and json_extract(body,'$.conversationTurn')=?",
        thread,
        member,
        id,
      )[0]
      if (reply) return reply.text
      await delay(10)
    }
    assert.fail('missing reply')
  }
  assert.equal(await ask(original[0]), 'report')
  p.run('insert into hidden_messages(event) values(?)', source)
  assert.equal(await ask(original[1]), 'absent')
})

test('the service rejects non-owner requests, wrong Packs, forged points and client timestamps', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sage-step-'))
  const { p, w, review, close } = feedbackFixture(dir)
  review(topic, navigation, 'product')
  w.run('update pack set paused=1')
  const runtime = forkRuntime(dir, {})
  t.after(async () => {
    await runtime.close()
    close()
    rmSync(dir, { recursive: true, force: true })
  })
  await runtime.ready
  const owner = { pack: w.id, connectedOwner: true }
  await assert.rejects(runtime.call('workshopFeedbackCases', { pack: w.id }), /owner/)
  await assert.rejects(runtime.call('workshopFeedbackCases', { ...owner, pack: p.id }), /owner/)
  const current = await runtime.call('workshopFeedbackCases', owner)
  const step = {
    version: current.items[0].version,
    revision: 0,
    action: 'reproduced',
    evidence: 'Reproduced after resuming from the lock screen.',
  }
  await assert.rejects(runtime.call('workshopFeedbackStep', { pack: w.id, step }), /owner/)
  await assert.rejects(runtime.call('workshopFeedbackStep', { ...owner, step: { ...step, points: 5, at: 0 } }))
  await runtime.call('workshopFeedbackStep', { ...owner, step })
  assert.equal((await runtime.call('workshopFeedbackCases', owner)).items[0].state, 'reproduced')
})

test('dismissing a repeat leaves unrelated history readable without reviving the earlier case', (t) => {
  const { p, w, member, review } = fixture(t)
  review(topic, navigation, 'product')
  review(topic, 'The previous thread showed again when tapping an alert.', 'product')
  const { version } = sageOutcomes(w).items[0]
  recordSageStep(w, { version, revision: 0, action: 'dismissed' })
  review('report-format', 'Always include currency in billing reports.', 'preference')
  const visible = guidanceContext(p, member, original[0])
  assert.deepEqual(visible.related, [])
  assert.equal(sageOutcomes(w).items.length, 0)
  assert.ok(visible.readableVersions.includes(visible.learnedVersion!))
})

test('same-topic preferences, defects and outcome claims keep independent controls in either order', (t) => {
  const { p, w, member, review } = fixture(t)
  const { task } = review(topic, 'Always use short sentences for notification reports.', 'preference')
  const event = w.one('select event from workshop_memory_news where task=?', task).event
  review(topic, navigation, 'product')
  review(topic, 'The notification now opens the intended thread.', 'outcome')
  assert.equal(memoryControls(w, event).length, 1)
  assert.equal(guidanceContext(p, member, original[0]).learned.length, 1)
  const { version } = sageOutcomes(w).items.find((x) => x.kind === 'product')!
  review(topic, 'Always use bullets for notification reports.', 'preference')
  assert.equal(memoryControls(w, event).length, 0)
  assert.equal(sageOutcomes(w).items.find((x) => x.kind === 'product')!.version, version)
  assert.equal(guidanceContext(p, member, original[0]).related.length, 1)
  assert.equal(
    guidanceContext(p, member, original[0]).learned[0].guidance,
    'Always use bullets for notification reports.',
  )
})

test('desktop verification needs the matching native build, journey and successful checks', () => {
  const data = { build: 'a'.repeat(64), journey: 'sidebar-chat-v1', capture: randomUUID(), checks: { reveal: true } }
  const refs = checkOrigins('desktop.verify', data)
  const target = 'desktop/sidebar-chat-v1 · ' + data.build + ' · ' + randomUUID()
  assert.equal(checkedAt('desktop.verify', refs, target, 10, 20), 10)
  assert.equal(checkedAt('desktop.verify', refs, target.replace('sidebar', 'other'), 10, 20), undefined)
  assert.equal(checkedAt('desktop.verify', refs, target.replace(data.build, 'b'.repeat(64)), 10, 20), undefined)
  assert.deepEqual(checkOrigins('desktop.verify', { ...data, checks: { reveal: false } }), [])
  assert.deepEqual(checkOrigins('desktop.verify', { ...data, journey: 'button-flow-v1' }), [])
  assert.deepEqual(checkOrigins('desktop.verify', { ...data, flow: { buttons: ['other'] } }), [])
  assert.deepEqual(checkOrigins('pack.query', data), [])
})

test('manual outcome reports remain usable and cannot earn a point', (t) => {
  const { w, review } = fixture(t)
  review(topic, navigation, 'product')
  const { version } = sageOutcomes(w).items[0]
  recordSageStep(w, { version, action: 'reproduced', revision: 0, evidence: 'Old chat appears on a tablet.' })
  const fix = { version, action: 'fixed', revision: 1, evidence: 'Updated the tablet to the new OS.' }
  assert.throws(() => recordSageStep(w, { ...fix, build: 'test', destination: 'phone' }), /workflow/)
  assert.throws(
    () => recordSageStep(w, { ...fix, destination: 'desktop/button-flow-v1', build: 'b'.repeat(64) }),
    /workflow/,
  )
  recordSageStep(w, { ...fix, manual: true })
  const observed = { version, revision: 2, evidence: 'Cold start on the tablet opened the correct chat.' }
  assert.throws(() => recordSageStep(w, { ...observed, action: 'passed' }), /not due/)
  recordSageStep(w, { ...observed, action: 'confirmed' })
  assert.equal(sageOutcomes(w, Date.now() + followupDelay).verified, 0)
})
