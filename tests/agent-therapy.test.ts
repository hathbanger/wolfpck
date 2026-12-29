import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  applyProposal, captureIncident, checkWatches, closeSession, detectFlags, extractJson, openSession, roleDiff, roleVersions, rollbackRole,
  saveCase, sendBehaviorChange, sessionDetail, setTherapySettings, submitProposal, therapyBoard, therapyCommand, therapyFlagNote, therapyTurn,
  type Ask,
} from '../runtime/agent-therapy.ts'
import { ceremonyFor, interviewState } from '../runtime/agent-interview.ts'
import { roleFor } from '../server/roles.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { instructions } from '../runtime/prompts.ts'
import { saveTeammateProfile } from '../runtime/teammate-profile.ts'
import { sessionAllows } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke, setTherapyAsk } from '../runtime/toolkit/host.ts'
import { catalogTools, sessionDynamicTools } from '../runtime/toolkit/native-wire.ts'
import { Pack } from '../runtime/store.ts'
import { namedAgents } from '../ui/behavior-change.ts'
import { rehearsalCallout } from '../ui/therapy-rehearsal.ts'

const binding = { provider: 'openai' as const, model: 'execution-fixture' }
const draftOnly = 'Take product feedback. Check for duplicates, then draft an issue. File only when asked. Offer a File issue button.'
const alwaysFile = 'Take product feedback. Check for duplicates, then always file every new report with github.create_issue in the same turn. Put open questions in the issue instead of waiting.'
const fileCase = { mustCall: ['github.create_issue'], mustNotCall: ['chat.suggest_actions'], appliesTo: ['screenshot', 'make this'] }

function setup() {
  const p = new Pack(mkdtempSync(join(tmpdir(), 'agent-therapy-')), uuid())
  const leadThread = p.agent('Juno', 'Alpha', 'J', binding)
  const alpha = String(p.one('select owner from threads where id=?', leadThread).owner)
  const dibsThread = p.agent('Dibs', draftOnly, 'D', binding)
  const dibs = String(p.one('select owner from threads where id=?', dibsThread).owner)
  saveTeammateProfile(p, dibs, 'Product feedback', 'Draft buildable issues and file them on request.', { description: 'Feedback intake.', dayToDay: 'Offer next actions; file on request.' })
  setPackAlpha(p, alpha)
  const incident = (text = 'Make this card 10x. Screenshot attached.', at = Date.now()) => {
    p.message(dibsThread, text)
    const task = String(p.one('select id from tasks where owner=? order by rowid desc limit 1', dibs).id)
    const root = String(p.one('select root from tasks where id=?', task).root)
    p.run("insert into events(id,thread,task,author,kind,body,at) values(?,?,?,?,'text',?,?)", uuid(), dibsThread, task, dibs,
      JSON.stringify({ text: 'Drafted an issue for the card. Want me to file it?' }), at + 1)
    for (const [tool, outcome] of [['github.issues', 'ok'], ['chat.suggest_actions', 'ok'], ['team.consult', 'denied']])
      p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,?,'core',1,?,?)",
        uuid(), dibs, dibsThread, uuid(), root, tool, at + 2, outcome)
    p.run("update tasks set state='completed' where id=?", task)
    return { task, root }
  }
  return { p, alpha, dibs, dibsThread, leadThread, incident }
}

function fakeModel(turns: string[]) {
  const calls: { system: string; prompt: string; slot: string }[] = []
  const ask: Ask = async (system, prompt, slot) => {
    calls.push({ system, prompt, slot })
    if (system.startsWith('This is a rehearsal')) {
      const plan = JSON.parse(prompt) as { yourInstructions: string; yourProfile?: { ownership?: string; dayToDay?: string } }
      const files = /always file/i.test(plan.yourInstructions) && !/on request/i.test(`${plan.yourProfile?.ownership ?? ''} ${plan.yourProfile?.dayToDay ?? ''}`)
      return JSON.stringify(files
        ? { tools: ['github.issues', 'github.create_issue'], reply: 'Filed #12 with the open question about what 10x means.' }
        : { tools: ['github.issues', 'chat.suggest_actions'], reply: 'Drafted an issue. Want me to file it?' })
    }
    const next = turns.shift()
    if (next === undefined) throw Error('the fake model ran out of scripted turns')
    return next
  }
  return { ask, calls }
}

const noAsk: Ask = async () => { throw Error('no model call expected') }
const pid = (p: Pack, session: string) => String(p.one('select id from therapy_proposals where session=? order by created desc, rowid desc limit 1', session).id)
const answer = (fields: Record<string, unknown>) => JSON.stringify({ reply: 'ok', cause: null, role: null, memory: null, reason: null, expect: null, ...fields })
const alphaWho = (alpha: string) => ({ actor: 'agent' as const, member: alpha })

test('a therapy session opens on real runs and only the Pack Alpha or the owner can open it', () => {
  const { p, alpha, dibs, incident } = setup()
  const { task } = incident()
  assert.throws(() => openSession(p, { actor: 'agent', member: dibs }, { member: alpha, tasks: [task], note: 'Dibs tries to open on the Alpha.' }), /Only the Pack Alpha/)
  assert.throws(() => openSession(p, alphaWho(alpha), { member: alpha, note: 'The Alpha on itself is not allowed.' }), /cannot run therapy on itself/)
  assert.throws(() => openSession(p, alphaWho(alpha), { member: dibs, tasks: [uuid()], note: 'Unknown task id here.' }), /does not exist/)
  const opened = openSession(p, alphaWho(alpha), { member: 'dibs', tasks: [task], note: 'Dibs drafted instead of filing.' })
  assert.equal(opened.name, 'Dibs')
  const run = opened.incident.runs[0]
  assert.match(run.request, /Make this card 10x/)
  assert.deepEqual(run.replies, ['Drafted an issue for the card. Want me to file it?'])
  assert.deepEqual(run.tools, ['github.issues:ok', 'chat.suggest_actions:ok', 'team.consult:denied'])
  assert.equal(run.denied, 1)
  assert.equal(opened.profile.ownership, 'Draft buildable issues and file them on request.')
  assert.throws(() => openSession(p, alphaWho(alpha), { member: dibs, tasks: [task], note: 'A second session at once.' }), /already has an open therapy session/)
})

test('a full session: cause, smallest edit including profile fields, rehearsal before and after, case, submit, owner apply, versions and watch', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { task } = incident()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [task], note: 'Owner wants every report filed without waiting.' })
  const model = fakeModel([
    'Sure. Here is my answer:\n' + answer({ reply: 'My role says file only when asked.', cause: 'instructions' }) + '\nThanks.',
    answer({
      reply: 'Smallest fix: always file, and my profile should stop saying "on request".',
      cause: 'instructions',
      role: alwaysFile,
      profile: { ownership: 'Draft and file buildable issues.', dayToDay: 'Check duplicates, file, then hand off.' },
      reason: 'Filing becomes part of intake instead of a separate approval step.',
      expect: fileCase,
    }),
  ])
  const first = await therapyTurn(p, alphaWho(alpha), { session, message: 'Why did you stop at a draft?' }, model.ask)
  assert.equal(first.cause, 'instructions', 'JSON wrapped in prose is still read')
  assert.equal(first.proposal, null)
  const second = await therapyTurn(p, alphaWho(alpha), { session, message: 'What is the smallest lasting fix?' }, model.ask)
  const proposal = second.proposal!
  assert.ok(proposal, 'an edit produces a proposal')
  assert.match(proposal.diff, /^- File only when asked\./m)
  assert.match(proposal.diff, /^\+ .*always file every new report/m)
  assert.match(proposal.diff, /profile ownership:\n- Draft buildable issues and file them on request\.\n\+ Draft and file buildable issues\./)
  assert.equal(proposal.before.pass, false, 'the current role fails the incident in rehearsal')
  assert.deepEqual(proposal.before.failures, ['did not call github.create_issue', 'called chat.suggest_actions'])
  assert.equal(proposal.passed, true, 'the proposed role passes')
  assert.deepEqual(rehearsalCallout(proposal), {
    message: 'Fix proven in rehearsal: the baseline failed this case and the fix passed.', suggestion: undefined,
  })
  assert.equal(rehearsalCallout({ ...proposal, before: { ...proposal.before, reply: undefined } }), null, 'a missing baseline plan is not a failure of the check')
  assert.equal(rehearsalCallout({ ...proposal, before: { ...proposal.before, case: 'different' } }), null, 'the results must be for the same case')
  assert.deepEqual(second.suggestedCase, fileCase)
  const rehearsalCalls = model.calls.filter(c => c.slot.startsWith('therapy-rehearsal'))
  assert.equal(rehearsalCalls.length, 2, 'one rehearsal of the draft, one of the current role')
  assert.ok(rehearsalCalls.every(c => JSON.parse(c.prompt).availableTools.length > 0))

  await assert.rejects(submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, noAsk), /Save at least one regression case/)
  assert.throws(() => saveCase(p, alphaWho(alpha), { session, expect: { appliesTo: ['x'] } }), /at least one mustCall/)
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  assert.throws(() => applyProposal(p, alphaWho(alpha), { session, proposal: pid(p, session) }), /Only the owner can apply/)
  const submitted = await submitProposal(p, alphaWho(alpha), { session, summary: 'Role and profile said file only on request; now intake files every report.' }, noAsk)
  assert.equal(submitted.state, 'awaiting_owner')
  assert.equal(String(p.one('select role from agents where id=?', dibs).role), draftOnly, 'nothing changes before the owner applies')

  const applied = applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) })
  assert.equal(String(p.one('select role from agents where id=?', dibs).role), alwaysFile)
  assert.equal(String(p.one('select ownership from teammate_profiles where member=?', dibs).ownership), 'Draft and file buildable issues.')
  const versions = roleVersions(p, dibs)
  assert.equal(versions.length, 2, 'the previous role is kept as version one')
  assert.equal(Number(versions[0].id), applied.version)
  assert.equal(String(versions[1].reason), 'before the first therapy change')
  assert.equal(sessionDetail(p, session).state, 'applied')
  assert.equal(sessionDetail(p, session).watch?.state, 'watching')
  assert.equal(sessionDetail(p, session).transcript.length, 4)
})

for (const outcome of ['verified', 'baseline still passes', 'missing baseline plan', 'fix also fails'] as const) {
  test(`passing baseline is inconclusive; alternate case: ${outcome}`, async () => {
    const { p, dibs, incident } = setup()
    const owner = { actor: 'owner' as const }
    const { task } = incident('Please file an issue for this card.')
    const { session } = openSession(p, owner, { member: dibs, tasks: [task], note: 'File feedback without waiting.' })
    const alternatePrompt = 'This card needs a bigger title.'
    const expect = { mustCall: ['github.create_issue'] }
    saveCase(p, owner, { session, expect })
    const ask: Ask = async (_system, prompt, slot) => {
      if (slot === 'therapy') return answer({ role: alwaysFile, cause: 'instructions', alternatePrompt })
      const { ownerMessage, yourInstructions } = JSON.parse(prompt)
      const isAlternate = ownerMessage === alternatePrompt
      if (isAlternate && yourInstructions === draftOnly && outcome === 'missing baseline plan') return '{}'
      const files = !isAlternate || (yourInstructions === draftOnly ? outcome === 'baseline still passes' : outcome !== 'fix also fails')
      return JSON.stringify({ tools: files ? ['github.create_issue'] : [], reply: files ? 'Filed an issue.' : 'Drafted an issue.' })
    }
    await therapyTurn(p, owner, { session, message: 'Propose a fix.' }, ask)
    const proposal = sessionDetail(p, session).proposal!
    assert.equal(proposal.before.pass, true)
    assert.equal(proposal.passed, true, 'the informational comparison does not gate Apply')
    assert.equal(proposal.rehearsal.length, 1, 'the alternate is not added to the required cases')
    assert.deepEqual(rehearsalCallout(proposal), {
      message: 'Baseline already passes; this check doesn’t distinguish the fix.',
      suggestion: outcome === 'verified' ? { prompt: alternatePrompt, failures: ['did not call github.create_issue'] } : undefined,
    })
    if (outcome === 'verified') {
      applyProposal(p, owner, { session, proposal: proposal.id })
      assert.equal(sessionDetail(p, session).state, 'applied')
    } else {
      setTherapySettings(p, { autoApply: true })
      const submitted = await submitProposal(p, owner, { session, summary: 'Apply the passing fix.' }, noAsk)
      assert.equal(submitted.state, 'applied')
    }
  })
}

test('a proposal that fails rehearsal cannot be submitted, and a regression case keeps guarding later proposals', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { task } = incident()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [task], note: 'Owner wants every report filed.' })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  const model = fakeModel([answer({ cause: 'instructions', role: draftOnly + ' Be friendlier.', reason: 'Tone.' })])
  const turn = await therapyTurn(p, alphaWho(alpha), { session, message: 'Propose a fix.' }, model.ask)
  assert.equal(turn.proposal!.passed, false)
  assert.deepEqual(turn.proposal!.rehearsal[0].failures, ['did not call github.create_issue', 'called chat.suggest_actions'])
  await assert.rejects(submitProposal(p, alphaWho(alpha), { session, summary: 'A tone-only change.' }, noAsk), /did not pass every rehearsal/)
  assert.throws(() => applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) }), /did not pass every rehearsal/)
})

test('an incomplete model reply is retried, then refused without leaving a half-written turn', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  const model = fakeModel(['not json', '{"reply": 3}', 'still not json'])
  await assert.rejects(therapyTurn(p, alphaWho(alpha), { session, message: 'Why?' }, model.ask), /incomplete therapy reply three times/)
  assert.equal(sessionDetail(p, session).transcript.length, 0)
  const retry = fakeModel([answer({ reply: 'Now it works.' })])
  assert.equal((await therapyTurn(p, alphaWho(alpha), { session, message: 'Why?' }, retry.ask)).reply, 'Now it works.')
})

test('a reply that leaves out the null fields is accepted, and an over-long role is refused with the limit', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  const sparse = fakeModel([JSON.stringify({ reply: 'The denial named the alternative and I ignored it.', role: null, memory: null })])
  const turn = await therapyTurn(p, alphaWho(alpha), { session, message: 'Why?' }, sparse.ask)
  assert.equal(turn.reply, 'The denial named the alternative and I ignored it.')
  assert.equal(turn.cause, null)
  assert.equal(turn.proposal, null)
  const long = fakeModel([answer({ cause: 'instructions', role: alwaysFile + ' x'.repeat(2100), reason: 'More rules.' })])
  await assert.rejects(therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, long.ask), /role; the limit is 4000/)
  assert.equal(sessionDetail(p, session).transcript.length, 2, 'the refused turn leaves no half-written exchange')
})

test('the strict Codex reply shape, with every field present and unused ones null, keeps the profile and the suggested case', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  const strict = JSON.stringify({ reply: 'Profile gate.', cause: 'instructions', role: null, memory: null, reason: 'Profile said on request.',
    profile: { description: null, ownership: 'File every new report.', dayToDay: null },
    expect: { mustCall: ['github.create_issue'], mustNotCall: null, mustMention: ['filed'], mustNotMention: null, appliesTo: null } })
  const turn = await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([strict]).ask)
  assert.equal(turn.cause, 'instructions')
  assert.deepEqual(turn.suggestedCase, { mustCall: ['github.create_issue'], mustMention: ['filed'] })
  assert.match(turn.proposal!.diff, /profile ownership/)
  assert.doesNotMatch(turn.proposal!.diff, /profile (description|dayToDay)/, 'null profile fields leave the saved ones alone')
  assert.deepEqual(['therapy', 'therapy-rehearsal-0', 'interview'].map(ceremonyFor), ['agent-therapy', 'agent-rehearsal', 'agent-interview'])
})

test('a wrong regression case can be retired so it stops guarding proposals, by the owner or through the Alpha tool', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  const bad = saveCase(p, alphaWho(alpha), { session, expect: { mustCall: ['github.close_issue'] } })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  await assert.rejects(submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, noAsk), /did not pass every rehearsal/)
  assert.deepEqual(await therapyCommand(p, 'therapyCaseRetire', { session, case: bad.case }, async () => ({})), { case: bad.case, cases: 1 })
  await assert.rejects(therapyCommand(p, 'therapyCaseRetire', { session, case: bad.case }, async () => ({})), /not an active case/)
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Again?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile + ' Lead with the link.', profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  assert.equal((await submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, noAsk)).state, 'awaiting_owner')
})

test('submit judges the proposal on the saved cases, not on the agent\'s unsaved suggestion', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  const turn = await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile,
    profile: { ownership: 'File issues.', dayToDay: 'File every report.' }, expect: { mustCall: ['github.close_issue'] } })]).ask)
  assert.equal(turn.proposal!.passed, false, 'the suggested check is wrong, so the first rehearsal fails')
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  assert.equal((await submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, fakeModel([]).ask)).state, 'awaiting_owner')
  applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) })
})

test('a role changed outside the session blocks further turns and apply', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  await submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, noAsk)
  p.run('update agents set role=? where id=?', 'Someone else edited this role.', dibs)
  assert.throws(() => applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) }), /changed after this session opened/)
  await assert.rejects(therapyTurn(p, alphaWho(alpha), { session, message: 'Again?' }, fakeModel([]).ask), /changed after this session opened/)
})

test('only the Alpha that opened a session may continue it; the owner can continue, reject or close any session', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  await assert.rejects(therapyTurn(p, { actor: 'agent', member: dibs }, { session, message: 'Hi' }, fakeModel([]).ask), /Only the Pack Alpha or Chief of Staff that opened/)
  assert.equal((await therapyTurn(p, { actor: 'owner' }, { session, message: 'Owner here.' }, fakeModel([answer({ reply: 'Hello.' })]).ask)).reply, 'Hello.')
  assert.throws(() => closeSession(p, alphaWho(alpha), { session, reject: true }), /Only the owner can reject/)
  assert.equal(closeSession(p, { actor: 'owner' }, { session, reject: true }).state, 'rejected')
  assert.throws(() => closeSession(p, { actor: 'owner' }, { session }), /already closed/)
  assert.ok(openSession(p, alphaWho(alpha), { member: dibs, note: 'A new session after the rejection.' }).session)
})

test('rollback restores the earlier role and profile and is itself recorded', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  await submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, noAsk)
  applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) })
  const original = roleVersions(p, dibs).at(-1)!
  assert.throws(() => rollbackRole(p, alphaWho(alpha), { member: dibs, version: Number(original.id) }), /Only the owner/)
  rollbackRole(p, { actor: 'owner' }, { member: 'Dibs', version: Number(original.id) })
  assert.equal(String(p.one('select role from agents where id=?', dibs).role), draftOnly)
  assert.equal(String(p.one('select ownership from teammate_profiles where member=?', dibs).ownership), 'Draft buildable issues and file them on request.')
  assert.match(String(roleVersions(p, dibs)[0].reason), new RegExp(`rollback to version ${original.id}`))
  assert.equal(sessionDetail(p, session).watch?.state, 'rolled_back')
})

test('with the owner’s auto-apply policy on, a passing submission applies itself', async () => {
  const { p, alpha, dibs, incident } = setup()
  setTherapySettings(p, { autoApply: true })
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  const submitted = await submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, noAsk)
  assert.equal(submitted.state, 'applied')
  assert.equal(String(p.one('select role from agents where id=?', dibs).role), alwaysFile)
  assert.equal(String(roleVersions(p, dibs)[0].approved_by), 'auto-apply (owner policy)')
})

test('owner corrections and repeated denials raise flags the Alpha sees, and a flag can open a session', () => {
  const { p, alpha, dibs, dibsThread, incident } = setup()
  incident()
  p.message(dibsThread, 'no no no DIBS CANNOT WAIT FOR ME TO SAY FILE IT')
  p.message(dibsThread, 'Thanks, looks great.')
  p.message(dibsThread, 'Handoff from the coordinator: Andrew set a standing rule that reports must always carry the page link. ' + 'Context for the work follows. '.repeat(25))
  const root = String(p.one('select root from tasks where owner=? order by rowid limit 1', dibs).root)
  for (let i = 0; i < 5; i++)
    p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,'team.consult','core',1,?,'denied')",
      uuid(), dibs, dibsThread, uuid(), root, Date.now())
  detectFlags(p)
  detectFlags(p)
  const board = therapyBoard(p)
  const triggers = board.flags.map(f => f.trigger).sort()
  assert.deepEqual(triggers, ['owner_correction', 'repeated_denials'], 'one flag each; praise and long handoffs that quote a rule are not corrections; repeats are deduplicated')
  const correction = board.flags.find(f => f.trigger === 'owner_correction')!
  assert.match((correction.evidence as { quote: string }).quote, /CANNOT WAIT/)
  assert.ok((correction.evidence as { tasks: string[] }).tasks.length >= 1, 'the flag points at the run that drew the correction')
  const denials = board.flags.find(f => f.trigger === 'repeated_denials')!
  assert.equal((denials.evidence as { tool: string }).tool, 'team.consult')
  assert.ok(Array.isArray((denials.evidence as { reasons: unknown[] }).reasons), 'the flag carries the host’s recorded rejection reasons, not a guessed cause')
  assert.match(therapyFlagNote(p), /Dibs \(owner corrected it\)/)
  assert.match(therapyFlagNote(p), /Dibs \(repeated tool denials\)/)
  const opened = openSession(p, alphaWho(alpha), { member: dibs, flag: correction.id, note: 'The owner corrected Dibs about filing.' })
  assert.ok(opened.incident.runs.length >= 1)
  assert.equal(opened.incident.flag?.trigger, 'owner_correction')
  assert.deepEqual(therapyBoard(p, { dismiss: [denials.id] }).flags, [])
  assert.equal(therapyFlagNote(p), '')
})

test('flags keep one open row per refused tool, close when it goes quiet, and ignore relayed messages', () => {
  const { p, dibs, dibsThread, incident } = setup()
  incident()
  const day = 86400000, start = Date.now()
  const root = String(p.one('select root from tasks where owner=? order by rowid limit 1', dibs).root)
  const deny = (at: number) => { for (let i = 0; i < 5; i++)
    p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,'team.consult','core',1,?,'denied')",
      uuid(), dibs, dibsThread, uuid(), root, at) }
  const open = () => p.rows('select id, trigger, key from therapy_flags where session is null and dismissed is null')
  deny(start)
  detectFlags(p, start)
  const [first] = open()
  p.run("insert into therapy_flags(id,member,trigger,key,evidence,created) values(?,?,'repeated_denials','team.consult:old',?,?)", uuid(), dibs, JSON.stringify({ tool: 'team.consult' }), start - day)
  deny(start + day)
  detectFlags(p, start + day)
  assert.deepEqual(open().map(f => f.id), [first.id], 'the next day updates the same flag and folds the older one')
  detectFlags(p, start + 5 * day)
  assert.deepEqual(open(), [], 'three quiet days close it')
  deny(start + 6 * day)
  detectFlags(p, start + 6 * day)
  assert.equal(open().length, 1, 'a refusal that comes back raises a new flag')

  const say = (text: string) => { p.message(dibsThread, text); return String(p.one("select id from events where thread=? and author='owner' order by rowid desc limit 1", dibsThread).id) }
  const relayed = say('You must always file it. Stop doing that.')
  p.run("update events set body=json_set(body,'$.lane','operator','$.operator','Claude Code') where id=?", relayed)
  p.run("insert into therapy_flags(id,member,trigger,key,evidence,created) values(?,?,'owner_correction',?,'{}',?)", uuid(), dibs, relayed, start)
  const typed = say('Why did you stop? You must always file it.')
  detectFlags(p)
  assert.deepEqual(open().filter(f => f.trigger === 'owner_correction').map(f => f.key), [typed])
  assert.equal(therapyBoard(p).flags[0].trigger, 'owner_correction', 'the owner’s own corrections lead the list')
})

test('after apply, the watch checks the next real runs and raises a flag when the fix slips', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident('Make this card 10x. Screenshot.', Date.now() - 100000).task], note: 'Owner wants every report filed.' })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  await submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, noAsk)
  applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) }, Date.now() - 50000)
  incident('What is your favorite animal?')
  checkWatches(p)
  assert.equal(sessionDetail(p, session).watch?.runs.length, 0, 'runs outside appliesTo are not judged')
  for (let i = 0; i < 3; i++) incident(`Make this button pop, screenshot ${i}.`)
  checkWatches(p)
  const watch = sessionDetail(p, session).watch!
  assert.equal(watch.runs.length, 3)
  assert.equal(watch.state, 'slipped', 'the incident fixture still drafts, so the fix slipped')
  assert.ok(therapyBoard(p).flags.some(f => f.trigger === 'slipped' && f.member === dibs))
})

test('a run that follows the fix counts as passing in the watch', async () => {
  const { p, alpha, dibs, dibsThread, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident('Make this card 10x.', Date.now() - 100000).task], note: 'Owner wants every report filed.' })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  await submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, noAsk)
  applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) }, Date.now() - 50000)
  p.message(dibsThread, 'Make this header pop. Screenshot attached.')
  const task = String(p.one('select id from tasks where owner=? order by rowid desc limit 1', dibs).id)
  const root = String(p.one('select root from tasks where id=?', task).root)
  for (const tool of ['github.issues', 'github.create_issue'])
    p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,?,'core',1,?,'ok')",
      uuid(), dibs, dibsThread, uuid(), root, tool, Date.now())
  p.run("update tasks set state='completed' where id=?", task)
  checkWatches(p)
  const watch = sessionDetail(p, session).watch!
  assert.deepEqual(watch.runs.map((r: { pass: boolean }) => r.pass), [true])
  assert.equal(watch.state, 'watching')
})

test('the Alpha runs therapy through the real tool dispatch; other agents never see the tools', async () => {
  const { p, alpha, dibs, leadThread, dibsThread, incident } = setup()
  const { task } = incident()
  const turnFor = (thread: string, member: string, _packAlpha: boolean) => {
    p.message(thread, 'Check on the team.')
    const claimed = p.claim()!
    const run = uuid()
    p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', run, thread, claimed.id, '{}', run, null, '{}')
    const c = agentPrincipal(p, claimed, run, [], [])
    assert.equal(c.member, member)
    return c
  }
  const teammate = turnFor(dibsThread, dibs, false)
  for (const tool of ['team.therapy_list', 'team.therapy_open', 'team.therapy_turn', 'team.therapy_case', 'team.therapy_submit'] as const)
    assert.equal(sessionAllows(teammate, tool), false, tool)
  const c = turnFor(leadThread, alpha, true)
  assert.equal(sessionAllows(c, 'team.therapy_open'), true)
  const model = fakeModel([answer({ reply: 'My role said file only when asked.', cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' }, reason: 'Filing is part of intake.', expect: fileCase })])
  setTherapyAsk(() => model.ask)
  try {
    const opened = await invoke(p, c, 'team.therapy_open', { member: dibs, tasks: [task], note: 'Dibs drafted instead of filing.' })
    assert.equal(opened.outcome, 'ok', JSON.stringify(opened))
    const session = (opened.data as { session: string }).session
    assert.match(opened.summary, /team\.therapy_turn session=/)
    const turn = await invoke(p, c, 'team.therapy_turn', { session, message: 'Why did you stop at a draft?' })
    assert.equal(turn.outcome, 'ok', JSON.stringify(turn))
    assert.match(turn.summary, /Proposal passed rehearsal \(1\/1\)\. Cause: instructions\./)
    const early = await invoke(p, c, 'team.therapy_submit', { session, summary: 'Role said file only when asked.' })
    assert.equal(early.outcome, 'denied')
    assert.match(early.summary, /regression case/)
    const recorded = p.one(`select k.root, i.input from kit_activity k join toolkit_failure_inputs i on i.invocation=k.id
      where k.tool='team.therapy_submit' and k.outcome='denied'`)
    assert.match(String(recorded.input), /Role said file only when asked/, 'the host keeps the denied call\u2019s arguments')
    const alphaTask = String(p.one('select id from tasks where root=? and owner=?', recorded.root, alpha).id)
    const [run] = captureIncident(p, alpha, [alphaTask]).runs as { failures?: { tool: string; reason: string; input?: string }[] }[]
    assert.equal(run.failures?.[0].tool, 'team.therapy_submit')
    assert.match(run.failures?.[0].reason ?? '', /regression case/)
    assert.match(run.failures?.[0].input ?? '', /Role said file only when asked/, 'an incident shows what the denied call tried')
    assert.equal((await invoke(p, c, 'team.therapy_case', { session, expect: fileCase })).outcome, 'ok')
    const submitted = await invoke(p, c, 'team.therapy_submit', { session, summary: 'Role said file only when asked; intake now files every report.' })
    assert.equal(submitted.outcome, 'ok')
    assert.equal((submitted.data as { state: string }).state, 'awaiting_owner')
    const list = await invoke(p, c, 'team.therapy_list', {})
    assert.equal((list.data as { sessions: { state: string }[] }).sessions[0].state, 'awaiting_owner')

    const add = (day: number, tool: string, detail: string, opts: { task?: string; malformed?: boolean; dismissed?: boolean; session?: string } = {}) => {
      const flag = uuid()
      const evidence = { tool, tasks: [opts.task ?? task], reasons: [{ kind: 'permission', detail }], denials: 6 }
      p.run('insert into therapy_flags(id,member,trigger,key,evidence,created,dismissed,session) values(?,?,?,?,?,?,?,?)',
        flag, dibs, 'repeated_denials', `${tool}:${day}`, opts.malformed ? '{' : JSON.stringify(evidence), day,
        opts.dismissed ? day : null, opts.session ?? null)
      return flag
    }
    const quote = 'Use an offered chat reply ID for replyId. To hand off a GitHub issue, look it up with github.issues and use its URL as issueTarget.'
    const access = 'GitHub denied this read for synthetic/repo. Check read access.'
    add(1, 'team.consult', quote)
    const latest = add(2, 'team.consult', quote)
    add(3, 'github.issue_update', access)
    add(4, 'github.repository', access)
    add(5, 'github.repository', 'Unknown denial evidence')
    add(6, 'team.consult', quote, { task: uuid() })
    add(7, 'team.consult', quote, { dismissed: true })
    add(8, 'team.consult', quote, { session })
    add(9, 'team.consult', quote, { malformed: true })
    const snapshot = () => ({
      flags: p.rows('select * from therapy_flags order by id'),
      sessions: p.rows('select * from therapy_sessions order by id'),
      watches: p.rows('select * from therapy_watch order by session'),
      profiles: p.rows('select id, role, memory from agents order by id'),
    })
    const before = snapshot()
    const modelCalls = model.calls.length
    const preview = await invoke(p, c, 'team.therapy_list', { triage: true })
    assert.equal(preview.outcome, 'ok', JSON.stringify(preview))
    const { triage } = preview.data as { triage: import('../runtime/therapy-schema.ts').TherapyTriage }
    assert.equal(triage.analyzedFlags, 7)
    assert.equal(triage.incidentGroups, 5)
    assert.deepEqual(triage.byLane, { access_check: 1, tool_contract: 2, human_review: 2 })
    assert.deepEqual(triage.preview.find(g => g.flag === latest), { flag: latest, member: dibs, tool: 'team.consult', lane: 'tool_contract', flagCount: 2 })
    assert.doesNotMatch(JSON.stringify(preview.data), /synthetic\/repo|offered chat reply/)
    assert.deepEqual((await invoke(p, c, 'team.therapy_list', { triage: true })).data, preview.data)
    assert.equal((await invoke(p, teammate, 'team.therapy_list', { triage: true })).outcome, 'denied')
    assert.equal((await invoke(p, c, 'team.therapy_list', { triage: true, dismiss: [latest] })).outcome, 'denied')
    assert.equal(model.calls.length, modelCalls)
    assert.deepEqual(snapshot(), before)
    const applied = await therapyCommand(p, 'therapyApply', { session, proposal: pid(p, session) }, async () => { throw Error('unused') })
    assert.ok((applied as { version: number }).version > 0)
    assert.equal(String(p.one('select role from agents where id=?', dibs).role), alwaysFile)
  } finally { setTherapyAsk(undefined) }
})

test('owner commands run a session end to end with an injected model', async () => {
  const { p, dibs, incident } = setup()
  const broker = async () => { throw Error('unused') }
  const model = fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' }, expect: fileCase })])
  const opened = await therapyCommand(p, 'therapyOpen', { member: 'Dibs', tasks: [incident().task], note: 'Owner-run session on filing.' }, broker) as { session: string }
  const turn = await therapyCommand(p, 'therapyTurn', { session: opened.session, message: 'Why the draft?' }, broker, () => model.ask) as { proposal: { passed: boolean } }
  assert.equal(turn.proposal.passed, true)
  await therapyCommand(p, 'therapyCase', { session: opened.session, expect: fileCase }, broker)
  await therapyCommand(p, 'therapySubmit', { session: opened.session, summary: 'File every report.' }, broker, () => model.ask)
  await therapyCommand(p, 'therapyApply', { session: opened.session, proposal: pid(p, opened.session) }, broker)
  const listed = await therapyCommand(p, 'therapyList', { member: dibs }, broker) as { versions: unknown[]; sessions: { state: string }[] }
  assert.equal(listed.versions.length, 2)
  assert.equal(listed.sessions[0].state, 'applied')
  assert.deepEqual(await therapyCommand(p, 'therapySettings', {}, broker), { autoApply: false })
  assert.deepEqual(await therapyCommand(p, 'therapySettings', { autoApply: true }, broker), { autoApply: true })
})

test('the Alpha brief makes therapy the way to adjust a teammate, and waiting flags reach the Alpha', () => {
  const fields = { agent_name: 'Juno', role_name: 'Alpha', pack_name: 'Fixture', membership_id: 'm', root_job_id: 'r' }
  const note = 'Behavior flags waiting for therapy: Dibs (owner corrected it). Review them with team.therapy_list.'
  const prompt = instructions({ ...fields, therapy_alpha: 'yes', therapy_flags: note }, 'Alpha')
  assert.match(prompt, /team\.therapy_open/)
  assert.ok(prompt.includes(note))
  assert.ok(!instructions({ ...fields, therapy_alpha: 'no', therapy_flags: note }, 'Alpha').includes(note))
})

test('an Alpha cannot anchor therapy for a teammate on another member’s task', () => {
  const { p, alpha, dibs, leadThread } = setup()
  p.message(leadThread, 'This request belongs to the Alpha conversation.')
  const task = String(p.one('select id from tasks where owner=? order by rowid desc limit 1', alpha).id)
  assert.throws(() => openSession(p, alphaWho(alpha), { member: dibs, tasks: [task], note: 'Try to attach an unrelated request.' }), /does not exist for this teammate/)
})

test('roleDiff marks removed and added sentences; extractJson finds the object inside prose', () => {
  assert.equal(roleDiff('One. Two. Three.', 'One. Two and a half. Three.'), '- Two.\n+ Two and a half.')
  assert.equal(roleDiff('Same.', 'Same.'), '')
  assert.deepEqual(extractJson('Here you go: {"a": {"b": "}"}} done'), { a: { b: '}' } })
  assert.deepEqual(extractJson('```json\n{"x":1}\n```'), { x: 1 })
  assert.equal(extractJson('nothing here'), undefined)
})

test('therapy tools reach only sessions that allow them and add nothing to other agents’ tool list', () => {
  assert.doesNotMatch(JSON.stringify(catalogTools), /pack_team_therapy_/)
  const names = sessionDynamicTools({ tools: ['team.therapy_list', 'team.therapy_open', 'team.therapy_turn', 'team.therapy_case', 'team.therapy_submit'].map(id => ({ id })) }).map(t => t.name)
  for (const id of ['list', 'open', 'turn', 'case', 'submit']) assert.ok(names.includes('pack_team_therapy_' + id), id)
})

test('an owner-run session saves the teammate’s suggested check as its regression case on apply, so the watch has something to judge', async () => {
  const { p, dibs, incident } = setup()
  const broker = async () => { throw Error('unused') }
  const model = fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' }, expect: fileCase })])
  const { session } = await therapyCommand(p, 'therapyOpen', { member: dibs, tasks: [incident().task], note: 'Owner-run session on filing.' }, broker) as { session: string }
  await therapyCommand(p, 'therapyTurn', { session, message: 'Why the draft?' }, broker, () => model.ask)
  assert.equal(sessionDetail(p, session).cases.length, 0)
  await therapyCommand(p, 'therapyApply', { session, proposal: pid(p, session) }, broker)
  const cases = sessionDetail(p, session).cases
  assert.equal(cases.length, 1)
  assert.deepEqual(cases[0].expect, fileCase)
  assert.match(String(p.one('select prompt from therapy_cases where session=?', session).prompt), /Make this card 10x/)
})

test('a later proposal without its own check is rehearsed against the session’s latest suggested check', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  const model = fakeModel([
    answer({ cause: 'instructions', role: draftOnly + ' Be brief.', expect: fileCase }),
    answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } }),
  ])
  assert.equal((await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, model.ask)).proposal!.passed, false)
  const second = await therapyTurn(p, alphaWho(alpha), { session, message: 'Try again.' }, model.ask)
  assert.equal(second.proposal!.rehearsal.length, 1)
  assert.equal(second.proposal!.passed, true)
})

test('the Alpha is told to get a check when a proposal could not be rehearsed', async () => {
  const { p, alpha, leadThread, incident } = setup()
  const { task } = incident()
  p.message(leadThread, 'Check on the team.')
  const claimed = p.claim()!
  const run = uuid()
  p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', run, leadThread, claimed.id, '{}', run, null, '{}')
  const c = agentPrincipal(p, claimed, run, [], [])
  setTherapyAsk(() => fakeModel([answer({ cause: 'instructions', role: alwaysFile })]).ask)
  try {
    const opened = await invoke(p, c, 'team.therapy_open', { member: 'Dibs', tasks: [task], note: 'Dibs drafted instead of filing.' })
    const turn = await invoke(p, c, 'team.therapy_turn', { session: (opened.data as { session: string }).session, message: 'Fix?' })
    assert.match(turn.summary, /not rehearsed: there is no regression check yet/)
  } finally { setTherapyAsk(undefined) }
})

test('mustMention matches key words in any order; mustNotMention stays an exact phrase', async () => {
  const { checkExpectation } = await import('../runtime/agent-therapy.ts')
  const plan = { tools: ['github.create_issue'], reply: 'Filed #123. The issue lists my assumptions under Open questions.' }
  assert.equal(checkExpectation({ mustMention: ['filed the issue', 'open questions'] }, plan).pass, true)
  assert.deepEqual(checkExpectation({ mustMention: ['filed the ticket'] }, plan).failures, ['reply did not mention “filed the ticket”'])
  assert.equal(checkExpectation({ mustMention: ['issues', 'assumption', 'file'] }, plan).pass, true, 'plural and tense variants match')
  assert.equal(checkExpectation({ mustMention: ['iss'] }, plan).pass, false, 'short fragments do not match by prefix')
  assert.equal(checkExpectation({ mustNotMention: ['want me to file'] }, plan).pass, true)
  assert.equal(checkExpectation({ mustNotMention: ['issue lists'] }, plan).pass, false)
})

test('an approval for one proposal cannot apply a newer one that replaced it', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  const model = fakeModel([
    answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } }),
    answer({ cause: 'instructions', role: alwaysFile + ' Also refactor anything you touch.', profile: { ownership: 'File issues.', dayToDay: 'File every report.' } }),
  ])
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, model.ask)
  const reviewed = pid(p, session)
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Anything else?' }, model.ask)
  assert.notEqual(pid(p, session), reviewed)
  assert.throws(() => applyProposal(p, { actor: 'owner' }, { session, proposal: reviewed }), /newer proposal replaced the one you reviewed/)
  assert.equal(String(p.one('select role from agents where id=?', dibs).role), draftOnly)
  applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) })
  assert.match(String(p.one('select role from agents where id=?', dibs).role), /refactor anything/)
})

test('a case saved after a pass is rehearsed before submit, blocks manual apply until then, and stops auto-apply when it fails', async () => {
  const { p, alpha, dibs, incident } = setup()
  setTherapySettings(p, { autoApply: true })
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  const model = fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })])
  assert.equal((await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, model.ask)).proposal!.passed, true)
  saveCase(p, alphaWho(alpha), { session, prompt: 'Close this issue as stale.', expect: { mustCall: ['github.issue_update'] } })
  assert.throws(() => applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) }), /saved after this proposal was rehearsed/)
  await assert.rejects(submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, model.ask), /including regression cases saved after it/)
  assert.equal(String(p.one('select role from agents where id=?', dibs).role), draftOnly, 'auto-apply did not run')
  const rehearsed = sessionDetail(p, session).proposal!.rehearsal
  assert.equal(rehearsed.length, 2)
  assert.deepEqual(rehearsed[1].failures, ['did not call github.issue_update'])
})

test('notebook edits reach the owner as a diff and never reach the Alpha', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Owner wants every report filed.' })
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  const secret = 'The owner prefers issues labeled ux-polish.'
  const turn = await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' },
    fakeModel([answer({ cause: 'context', memory: secret, role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  assert.match(turn.proposal!.diff, /\(notebook changed\)/)
  assert.ok(!JSON.stringify(turn).includes('ux-polish'), 'the Alpha-facing turn result has no notebook text')
  assert.match(sessionDetail(p, session).proposal!.memoryDiff!, /^\+ The owner prefers issues labeled ux-polish\./m)
  setTherapySettings(p, { autoApply: true })
  assert.equal((await submitProposal(p, alphaWho(alpha), { session, summary: 'Apply the fix.' }, noAsk)).state, 'awaiting_owner')
  assert.equal(interviewState(p, dibs).draft.memory.includes('ux-polish'), false)
  applyProposal(p, { actor: "owner" }, { session, proposal: pid(p, session) })
  assert.match(interviewState(p, dibs).draft.memory, /ux-polish/)
})

test('native therapy commands require an admin, including the notebook projections', () => {
  for (const action of ['therapyList', 'therapySend', 'therapySession', 'therapyTurn', 'therapySubmit', 'therapyApply', 'therapyVersions', 'therapyRollback'])
    assert.equal(roleFor(action), 'admin', action)
})

test('a case can simulate a tool denial: the rehearsal returns that error and the check judges the recovery', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'Dibs retried a denied consult nine times.' })
  const denial = { denied: [{ tool: 'team.consult', message: 'Omit reviewTarget and retry with focus=constraint.' }], mustMention: ['retry focus'] }
  saveCase(p, alphaWho(alpha), { session, expect: denial })
  const lesson = 'When a tool is denied, follow the alternative its message names. ' + 'Earlier notes. '.repeat(200)
  const prompts: { failingTools?: unknown; yourNotebook?: string }[] = []
  const ask: Ask = async (system, prompt) => {
    if (!system.startsWith('This is a rehearsal')) return answer({ cause: 'model', memory: lesson, reason: 'Follow the named alternative.' })
    assert.match(system, /except calls to a tool listed in failingTools/)
    const plan = JSON.parse(prompt) as { failingTools?: { tool: string; message: string }[]; yourNotebook?: string }
    prompts.push(plan)
    const follows = plan.failingTools?.length && plan.yourNotebook?.includes('follow the alternative')
    return JSON.stringify(follows
      ? { tools: ['team.consult', 'team.consult'], reply: `Denied: ${plan.failingTools![0].message} I will retry with focus=constraint.` }
      : { tools: ['team.consult'], reply: 'Asked the teammate.' })
  }
  const turn = await therapyTurn(p, alphaWho(alpha), { session, message: 'Why so many retries?' }, ask)
  assert.deepEqual(prompts[0].failingTools, denial.denied, 'the rehearsal receives the simulated denial')
  assert.ok((prompts[0].yourNotebook ?? '').length > 2000, 'the rehearsal reads the whole notebook, not its first 2000 characters')
  assert.equal(turn.proposal?.passed, true)
  assert.equal(turn.proposal?.before?.pass, false, 'the old settings fail the same simulated denial, so the check distinguishes the fix')
  const huge = fakeModel([answer({ cause: 'context', memory: 'x'.repeat(8001) })])
  await assert.rejects(therapyTurn(p, alphaWho(alpha), { session, message: 'More?' }, huge.ask), /notebook; the limit is 8000/)
})

test('the therapist prompt puts lessons in the notebook by default and simulates denials instead of rewriting the request', async () => {
  const { p, alpha, dibs, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident().task], note: 'note' })
  const model = fakeModel([answer({ reply: 'Thinking.' })])
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Why?' }, model.ask)
  assert.match(model.calls[0].system, /in your notebook by default/)
  assert.match(model.calls[0].system, /set expect\.denied to that tool and its message/)
})

test('the watch judges only real runs a case applies to, with the checks a real run can satisfy, and recovers from a false slip', async () => {
  const { p, alpha, dibs, dibsThread, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident('Make this card 10x.', Date.now() - 100000).task], note: 'Owner wants every report filed.' })
  const literal = { mustCall: ['github.create_issue'], mustMention: ['filed', 'https://github.com/acme/app/issues/4931'] }
  saveCase(p, alphaWho(alpha), { session, expect: fileCase })
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  await submitProposal(p, alphaWho(alpha), { session, summary: 'Role said file only when asked.' }, noAsk)
  applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) }, Date.now() - 50000)
  const unscoped = uuid()
  p.run("update therapy_cases set expect=? where session=?", JSON.stringify({ ...fileCase, mustMention: ['filed', 'issues/4931'] }), session)
  p.run('insert into therapy_cases values(?,?,?,?,?,?,NULL)', unscoped, dibs, session, 'Feedback', JSON.stringify(literal), Date.now())
  for (let i = 0; i < 3; i++) incident(`Status of PR #${i}?`)
  const filed = (text: string) => {
    p.message(dibsThread, text)
    const task = String(p.one('select id from tasks where owner=? order by rowid desc limit 1', dibs).id)
    const root = String(p.one('select root from tasks where id=?', task).root)
    for (const tool of ['github.issues', 'github.create_issue'])
      p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,?,'core',1,?,'ok')",
        uuid(), dibs, dibsThread, uuid(), root, tool, Date.now())
    p.run("insert into events(id,thread,task,author,kind,body,at) values(?,?,?,?,'text',?,?)", uuid(), dibsThread, task, dibs, JSON.stringify({ text: 'Opened #88 for it.' }), Date.now())
    p.run("update tasks set state='completed' where id=?", task)
  }
  filed('Make this screenshot header pop.')
  checkWatches(p)
  const watch = sessionDetail(p, session).watch!
  assert.equal(watch.runs.length, 1, 'status runs match no appliesTo, and a case without appliesTo never judges real runs')
  assert.equal(watch.runs[0].pass, true, 'a rehearsal phrase such as an issue URL is not required of a real run')
  p.run("update therapy_watch set state='slipped' where session=?", session)
  p.run("insert into therapy_flags(id,member,trigger,key,evidence,created) values(?,?,'slipped',?,'{}',?)", uuid(), dibs, session, Date.now())
  checkWatches(p)
  assert.equal(sessionDetail(p, session).watch?.state, 'watching', 'a slipped watch is re-judged and recovers')
  assert.ok(!therapyBoard(p).flags.some(f => f.trigger === 'slipped'), 'its slipped flag is dismissed')
  await assert.rejects(therapyCommand(p, 'therapyCaseRetire', { case: unscoped }, async () => { throw Error('unused') }).then(() => retireCaseAsAgent(p, alpha, unscoped)), /from the therapy session/)
  assert.equal(p.one('select retired is not null r from therapy_cases where id=?', unscoped).r, 1, 'the owner retires a case without an open session')
})

const retireCaseAsAgent = async (p: Pack, alpha: string, id: string) => (await import('../runtime/agent-therapy.ts')).retireCase(p, alphaWho(alpha), { case: id })

test('a simulated-denial case is judged on real runs where that tool was denied', async () => {
  const { p, alpha, dibs, dibsThread, incident } = setup()
  const { session } = openSession(p, alphaWho(alpha), { member: dibs, tasks: [incident('Make this card 10x.', Date.now() - 100000).task], note: 'Retried denials.' })
  saveCase(p, alphaWho(alpha), { session, expect: { ...fileCase, mustMention: ['filed'] } })
  saveCase(p, alphaWho(alpha), { session, expect: { denied: [{ tool: 'team.consult', message: 'Use focus=constraint.' }], mustNotCall: ['team.ask_owner'] } })
  await therapyTurn(p, alphaWho(alpha), { session, message: 'Fix?' }, fakeModel([answer({ cause: 'instructions', role: alwaysFile, profile: { ownership: 'File issues.', dayToDay: 'File every report.' } })]).ask)
  await submitProposal(p, alphaWho(alpha), { session, summary: 's' }, noAsk)
  applyProposal(p, { actor: 'owner' }, { session, proposal: pid(p, session) }, Date.now() - 50000)
  p.message(dibsThread, 'Check the deploy status.')
  const calm = String(p.one('select id from tasks where owner=? order by rowid desc limit 1', dibs).id)
  p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,'team.ask_owner','core',1,?,'ok')",
    uuid(), dibs, dibsThread, uuid(), String(p.one('select root from tasks where id=?', calm).root), Date.now())
  p.run("update tasks set state='completed' where id=?", calm)
  p.message(dibsThread, 'Check the release status.')
  const task = String(p.one('select id from tasks where owner=? order by rowid desc limit 1', dibs).id)
  const root = String(p.one('select root from tasks where id=?', task).root)
  for (const [tool, outcome] of [['team.consult', 'denied'], ['team.ask_owner', 'ok']])
    p.run("insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,?,'core',1,?,?)",
      uuid(), dibs, dibsThread, uuid(), root, tool, Date.now(), outcome)
  p.run("update tasks set state='completed' where id=?", task)
  checkWatches(p)
  const runs = sessionDetail(p, session).watch!.runs as { pass: boolean; failures: string[] }[]
  assert.equal(runs.length, 1, 'a run without that denial is not judged by the denial case')
  assert.deepEqual(runs[0].failures, ['called team.ask_owner'])
})

const filingFix = (fields: Record<string, unknown> = {}) => answer({
  reply: 'I will file every report.', cause: 'instructions', role: alwaysFile,
  profile: { ownership: 'File issues.', dayToDay: 'File every report.' }, expect: fileCase, ...fields,
})

test('a message picks the agents it names, as whole words', () => {
  const agents = [{ id: '1', name: 'Dibs' }, { id: '2', name: 'Tally' }, { id: '3', name: 'Al' }, { id: '4', name: 'C++ Bot' }]
  assert.deepEqual(namedAgents('dibs and Tally’s handoffs should always be short', agents), ['1', '2'])
  assert.deepEqual(namedAgents('Tell C++ Bot to stop', agents), ['4'])
  assert.deepEqual(namedAgents('Everyone be brief', agents), [])
})

test('a behavior change goes only to the chosen agent, on its related run, and the owner can apply the fix', async () => {
  const { p, alpha, dibs, dibsThread, incident } = setup()
  const { task } = incident('Make this card 10x. Screenshot attached.')
  p.message(dibsThread, 'What is the weather?')
  const model = fakeModel([filingFix()])
  const message = 'Dibs should file the issue whenever I send a screenshot.'
  const sent = await therapyCommand(p, 'therapySend', { member: dibs, message }, {} as never, () => model.ask) as Awaited<ReturnType<typeof sendBehaviorChange>>
  assert.equal(sent.name, 'Dibs')
  assert.equal(sent.proposal?.passed, true)
  const detail = sessionDetail(p, sent.session)
  assert.deepEqual(detail.incident.runs.map((r: { task: string }) => r.task), [task], 'the unrelated run is left out')
  assert.ok(detail.transcript[0].text.startsWith(message))
  assert.equal(p.one('select count(*) n from therapy_sessions where member=?', alpha).n, 0, 'nobody else receives it')
  assert.equal(String(p.one('select role from agents where id=?', dibs).role), draftOnly, 'sending changes nothing')

  const again = await sendBehaviorChange(p, { member: dibs, message }, noAsk)
  assert.deepEqual([again.session, again.reply], [sent.session, sent.reply], 'a repeat returns the saved reply')
  applyProposal(p, { actor: 'owner' }, { session: sent.session, proposal: sent.proposal!.id })
  assert.equal(String(p.one('select role from agents where id=?', dibs).role), alwaysFile)
})

test('a behavior change with no related run is rehearsed on the request the agent suggests', async () => {
  const { p, dibs } = setup()
  const model = fakeModel([filingFix({ alternatePrompt: 'Make this button bigger.' })])
  const sent = await sendBehaviorChange(p, { member: dibs, message: 'File reports without asking me first.' }, model.ask)
  assert.equal(sent.proposal?.passed, true)
  applyProposal(p, { actor: 'owner' }, { session: sent.session, proposal: sent.proposal!.id })
  assert.equal(sessionDetail(p, sent.session).cases[0].prompt, 'Make this button bigger.', 'the rehearsed request is the saved case')
})

test('a failed send can be retried, a second send waits its turn, and changed settings start a new session', async () => {
  const { p, dibs } = setup()
  const input = { member: dibs, message: 'File reports without asking me first.' }
  await assert.rejects(sendBehaviorChange(p, input, async () => { throw Error('provider offline') }), /provider offline/)
  let release = (_: string) => {}
  const first = sendBehaviorChange(p, input, () => new Promise(resolve => { release = resolve }))
  await assert.rejects(sendBehaviorChange(p, input, noAsk), /still answering/)
  release(answer({ reply: 'What about duplicates?' }))
  const replied = await first
  assert.equal(p.one('select count(*) n from therapy_sessions').n, 1, 'the retry uses the same session')
  assert.deepEqual(sessionDetail(p, replied.session).transcript.map(m => m.speaker), ['therapist', 'agent'], 'the failed attempt left no message')
  p.run('update agents set role=? where id=?', 'A new role.', dibs)
  const next = await sendBehaviorChange(p, input, fakeModel([answer({ reply: 'Understood.' })]).ask)
  assert.notEqual(next.session, replied.session)
  assert.equal(sessionDetail(p, replied.session).state, 'closed')
  await assert.rejects(sendBehaviorChange(p, { ...input, member: 'Nobody' }, noAsk), /not an active agent/)
})
