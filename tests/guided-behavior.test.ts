import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { interviewState } from '../runtime/agent-interview.ts'
import {
  type Ask,
  sessionDetail,
  openSession,
  applyProposal,
  closeSession,
  roleVersions,
  saveCase,
  sendBehaviorChange,
  therapyCommand,
} from '../runtime/agent-therapy.ts'

const message = 'Give quick answers a dry, concise voice.'
const prompt = 'Five PRs merged today. Give me the short version.'
const memory = 'Give the answer first, without a status heading.'
const owner = { actor: 'owner' } as const
const draft = {
  reply: 'I would answer first.',
  cause: 'context',
  memory,
  expect: { mustMention: ['durable'] },
  alternatePrompt: 'Change your tone.',
}
const fix = {
  ...draft,
  voicePrompt: prompt,
  expect: { maxWords: 9, mustNotMention: ['Outcome:'], mustNotCall: ['pages.publish'], appliesTo: ['merged'] },
}
const currentReply = 'Outcome: five PRs merged.'
const reply = 'Five merged. The queue lives to fight another day.'

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'guide-'))
  const p = new Pack(dir, randomUUID())
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Ash', 'Answer repo questions.', 'A', { provider: 'openai', model: 'execution-fixture' })
  const member = String(p.one('select owner from threads where id=?', thread).owner)
  const command = (name: string, args: unknown, ask?: Ask) =>
    therapyCommand(p, name, args, {} as never, () => ask ?? (async () => assert.fail('unexpected model call')))
  const send = (ask: Ask, guided = true) => sendBehaviorChange(p, { member, message, guided }, ask)
  return { p, member, thread, send, command }
}

function model(answers: unknown[], after = reply, observe?: (slot: string) => Promise<void>): Ask {
  let next = 0
  return async (_, body, slot) => {
    await observe?.(slot)
    if (slot === 'therapy') {
      assert.ok(next < answers.length, 'unexpected repair loop')
      return JSON.stringify(answers[next++])
    }
    const { yourNotebook } = JSON.parse(body)
    return JSON.stringify({ tools: [], reply: yourNotebook?.includes(memory) ? after : currentReply })
  }
}

test('the owner watches a single recovery, compares the same example and applies only the revised version', async (t) => {
  const { p, thread, member, command, send } = setup(t)
  p.message(thread, 'Can you change your voice for quick answers?')
  const stages: string[] = []
  const status = async () =>
    (await command('therapyList', { member, progressOnly: true })) as {
      progress: { stage: string; retry: boolean } | null
    }
  const ask = model([{ ...fix, memory: 'Keep it short.' }, fix], reply, async () => {
    const { progress } = await status()
    stages.push((progress?.retry ? 'retry ' : '') + progress?.stage)
  })
  const result = await send(ask)
  assert.deepEqual(stages, ['draft', 'rehearse', 'compare', 'retry draft', 'retry rehearse', 'retry compare'])
  assert.equal((await status()).progress, null)
  const detail = sessionDetail(p, result.session)
  assert.equal(detail.retried, true)
  assert.equal(detail.proposal?.example, prompt)
  assert.equal(detail.proposal?.before.reply, currentReply)
  assert.equal(detail.proposal?.rehearsal[0].reply, reply)
  assert.equal(detail.proposal?.passed, true)
  assert.equal(roleVersions(p, member).length, 0)
  assert.notEqual(interviewState(p, member).draft.memory, memory)
  const original = String(
    p.one('select id from therapy_proposals where session=? order by rowid limit 1', result.session).id,
  )
  assert.throws(() => applyProposal(p, owner, { session: result.session, proposal: original }), /newer proposal/)
  assert.deepEqual(await send(model([])), result, 'retrying delivery does not start another cycle')
  await command('therapyApply', { session: result.session, proposal: result.proposal!.id })
  assert.equal(interviewState(p, member).draft.memory, memory)
  const saved = sessionDetail(p, result.session)
  assert.equal(saved.cases[0].prompt, prompt)
  assert.equal(saved.cases[0].expect.maxWords, 9)
  assert.equal(saved.watch?.state, 'watching')
})

test('a second failure stops safely, leaves a retryable draft and rejects stale continuations', async (t) => {
  const { p, member, command, send } = setup(t)
  const { session, proposal } = await send(model([fix, fix], 'Outcome: still the same.'))
  assert.equal(proposal?.passed, false)
  assert.equal(sessionDetail(p, session).transcript.length, 4)
  assert.throws(() => applyProposal(p, owner, { session, proposal: proposal!.id }), /pass every rehearsal/)
  const retry = () => command('therapyTurn', { session, retryProposal: proposal!.id, message: 'Retry.' }, model([fix]))
  await retry()
  assert.equal(sessionDetail(p, session).proposal?.passed, true)
  await assert.rejects(retry(), /draft changed/)
  assert.equal(roleVersions(p, member).length, 0)
})

test('a pre-existing bad generated test can be repaired even when the edit is unchanged', async (t) => {
  const { p, command, send } = setup(t)
  const { session, proposal } = await send(model([draft]), false)
  assert.equal(proposal?.passed, false)
  assert.equal(sessionDetail(p, session).proposal?.voiceWord, 'durable')
  const retry = (word: string) =>
    command(
      'therapyTurn',
      { session, retryProposal: proposal!.id, replaceVoiceWord: word, message: 'Retry.' },
      model([fix]),
    )
  await assert.rejects(retry('merged'), /cannot be replaced/)
  await retry('durable')
  const detail = sessionDetail(p, session)
  assert.equal(detail.proposal?.passed, true)
  assert.equal(detail.proposal?.memory, memory)
  assert.deepEqual(detail.proposal?.rehearsal[0].failures, [])
})

test('only the owner-selected persistence word can be dropped, with the matching scope intact', async (t) => {
  const { p, command, send } = setup(t)
  const expect = { mustMention: ['durable', 'merged'], mustNotMention: ['unsafe'], appliesTo: ['repo'] }
  const { session, proposal } = await send(model([{ ...draft, expect }, fix]))
  assert.equal(proposal?.passed, false)
  await command(
    'therapyTurn',
    { session, retryProposal: proposal!.id, replaceVoiceWord: 'durable', message: 'Try a voice example.' },
    model([fix]),
  )
  const revised = sessionDetail(p, session).proposal!
  assert.equal(revised.passed, true)
  applyProposal(p, owner, { session, proposal: revised.id })
  const saved = sessionDetail(p, session).cases[0].expect
  assert.deepEqual(saved.mustMention, ['merged'])
  assert.deepEqual(saved.mustNotMention, ['unsafe', 'Outcome:'])
  assert.deepEqual(saved.appliesTo, ['repo'])
  const other = await send(
    model([
      { ...draft, memory: 'Say which changes shipped.', expect: { mustMention: ['shipped'] } },
      { ...fix, memory: 'Say which changes shipped.' },
    ]),
  )
  assert.equal(other.proposal?.passed, false)
  assert.deepEqual(sessionDetail(p, other.session).proposal?.rehearsal[0].failures, ['reply did not mention “shipped”'])
})

test('an owner can reopen a passing draft and retest a newly saved case before applying', async (t) => {
  const { p, member, command, send } = setup(t)
  const { session, proposal } = await send(model([fix]))
  assert.equal(proposal?.passed, true)
  const drafts = () => command('therapyList', { draftsOnly: true })
  assert.deepEqual(await drafts(), { drafts: [{ id: session, member }] })
  const saved = saveCase(p, owner, { session, prompt: 'How many merged?', expect: { mustMention: ['merged'] } })
  assert.equal(sessionDetail(p, session).proposal?.passed, false)
  await command('therapyTurn', { session, retryProposal: proposal!.id, message: 'Retry.' }, model([fix]))
  const updated = sessionDetail(p, session).proposal!
  assert.equal(updated.example, prompt)
  assert.equal(updated.rehearsal.length, 2)
  assert.ok(updated.rehearsal.some((r: { case: string }) => r.case === saved.case))
  assert.equal(updated.passed, true)
  await command('therapyApply', { session, proposal: updated.id })
  assert.deepEqual(await drafts(), { drafts: [] })
})

test('a generated voice example cannot replace owner wording or change a non-voice check', async (t) => {
  const { p, member } = setup(t)
  for (const note of ['Use the word durable in my concise replies.', 'Explain which writes survive a restart.']) {
    const sent = await sendBehaviorChange(p, { member, message: note, guided: true }, model([draft, fix]))
    const detail = sessionDetail(p, sent.session)
    assert.equal(detail.proposal?.passed, false)
    assert.equal(detail.proposal?.example, draft.alternatePrompt)
    assert.deepEqual(detail.proposal?.rehearsal[0].failures, ['reply did not mention “durable”'])
    closeSession(p, owner, { session: sent.session })
  }
})

test('a restart question keeps its example even when the owner also wants a concise tone', async (t) => {
  const { p, member, thread } = setup(t)
  const original = 'Which writes survive a restart?'
  p.message(thread, original)
  const result = await sendBehaviorChange(
    p,
    { member, message: 'In a concise tone, explain which writes survive a restart.', guided: true },
    model([draft, fix]),
  )
  const detail = sessionDetail(p, result.session)
  assert.equal(detail.proposal?.example, original)
  assert.equal(detail.proposal?.passed, false)
  assert.deepEqual(detail.proposal?.rehearsal[0].failures, ['reply did not mention “durable”'])
})

test('a profile edit elsewhere makes the saved draft stale and blocks approval', async (t) => {
  const { p, member, send } = setup(t)
  const { session, proposal } = await send(model([fix]))
  assert.equal(proposal?.passed, true)
  p.run('update agents set role=? where id=?', 'Review the active release.', member)
  const stale = sessionDetail(p, session)
  assert.equal(stale.stale, true)
  assert.equal(stale.proposal?.passed, false)
  assert.throws(() => applyProposal(p, owner, { session, proposal: proposal!.id }), /changed after this session opened/)
  assert.equal(interviewState(p, member).draft.role, 'Review the active release.')
})

test('a mixed voice request keeps the whole question and original criteria on both kinds of retry', async (t) => {
  const { p, member, thread, command } = setup(t)
  const original = 'Change your tone to deadpan and tell me what data is kept after a reboot.'
  p.message(thread, original)
  const { session, proposal } = await sendBehaviorChange(
    p,
    { member, message: original, guided: true },
    model([draft, fix]),
  )
  const check = () => {
    const current = sessionDetail(p, session).proposal!
    assert.equal(current.passed, false)
    assert.equal(current.example, original)
    assert.deepEqual(current.rehearsal[0].failures, ['reply did not mention “durable”'])
  }
  check()
  await command('therapyTurn', { session, retryProposal: proposal!.id, message: 'Retry.' }, model([fix]))
  check()
})

test('a voice retry cannot erase an independent saved check or a required tool', async (t) => {
  const { p, member, send } = setup(t)
  const { session } = openSession(p, owner, { member, note: message })
  saveCase(p, owner, { session, prompt: 'How many merged?', expect: { mustCall: ['github.issues'] } })
  const sent = await send(model([draft, fix]))
  assert.equal(sent.proposal?.passed, false)
  assert.deepEqual(sessionDetail(p, session).proposal?.rehearsal[0].failures, ['did not call github.issues'])
  assert.equal(sessionDetail(p, session).cases.length, 1)
  closeSession(p, owner, { session })
  const next = await send(model([{ ...draft, expect: { mustCall: ['github.issues'] } }, fix]))
  assert.deepEqual(sessionDetail(p, next.session).proposal?.rehearsal[0].failures, ['did not call github.issues'])
})

test('closing a running session cannot resurrect it and duplicate sends do not duplicate work', async (t) => {
  const { p, send } = setup(t)
  const pending = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const sending = send(
    model([fix], reply, async (slot) => {
      if (slot === 'therapy-rehearsal-0') {
        started.resolve()
        await pending.promise
      }
    }),
  )
  await started.promise
  await assert.rejects(send(model([])), /still answering/)
  const session = String(p.one('select id from therapy_sessions').id)
  closeSession(p, owner, { session })
  pending.resolve()
  await assert.rejects(sending, /changed during rehearsal/)
  assert.equal(sessionDetail(p, session).state, 'closed')
  assert.equal(sessionDetail(p, session).proposal, null)
})

test('a provider outage cannot pass a comparison using just the draft', async (t) => {
  const { p, send } = setup(t)
  const respond = model([fix, fix])
  const sent = await send(async (system, body, slot) => {
    if (slot !== 'therapy' && !JSON.parse(body).yourNotebook) throw Error('offline')
    return respond(system, body, slot)
  })
  assert.equal(sent.proposal?.passed, false)
  const result = sessionDetail(p, sent.session)
  assert.equal(result.proposal?.before.reply, undefined)
  assert.equal(result.transcript[2].speaker, 'guide')
  assert.throws(
    () => applyProposal(p, owner, { session: sent.session, proposal: sent.proposal!.id }),
    /pass every rehearsal/,
  )
})

test('setup questions stay with the owner and are never retried automatically', async (t) => {
  const { p, send } = setup(t)
  const sent = await send(model([{ cause: 'setup', reply: 'Which project should I use?' }]))
  assert.equal(sent.proposal, null)
  assert.equal(sessionDetail(p, sent.session).transcript.length, 2)
})
