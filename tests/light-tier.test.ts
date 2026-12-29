import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { acceptConversationMessage, FastConversation, setConversationModel } from '../runtime/fast-conversation.ts'
import { handoffTier, hasLightModel, lightBinding, relayTurn, routineBinding, routineTask, setLightModel, setTaskTier, taskTier } from '../runtime/model-usage.ts'
import { registerOwnerGoal } from '../runtime/durable-goals.ts'
import { Engine } from '../runtime/engine.ts'

function pack() {
  const dir = mkdtempSync(join(tmpdir(), 'light-tier-'))
  const p = new Pack(dir, randomUUID(), 'Tiers')
  return { p, close: () => { p.db.close(); rmSync(dir, { recursive: true, force: true }) } }
}

test('lookups, constraints and closeouts default to the light tier; work and explicit choices do not', () => {
  assert.equal(handoffTier({ focus: 'fact' }), 'auto')
  assert.equal(handoffTier({ focus: 'constraint' }, 'ask'), 'auto')
  assert.equal(handoffTier({ focus: 'closeout' }), 'auto')
  for (const focus of ['revision', 'plan', 'recommendation']) assert.equal(handoffTier({ focus }), undefined)
  for (const focus of ['implement', 'review']) assert.equal(handoffTier({ focus }), 'standard')
  assert.equal(handoffTier({ focus: 'fact' }, 'assign'), 'standard')
  assert.equal(handoffTier({ focus: 'fact', mode: 'assign' }), 'standard')
  assert.equal(handoffTier({ focus: 'fact', issueTarget: 'https://github.com/o/r/issues/1' }), 'standard')
  assert.equal(handoffTier({ focus: 'plan', reviewTarget: 'https://github.com/o/r/pull/1' }), 'standard')
  assert.equal(handoffTier({ focus: 'fact', tier: 'standard' }), 'standard')
  assert.equal(handoffTier({ focus: 'implement', tier: 'light' }), 'light')
  for (const spec of [{ focus: 'fact' }, { focus: 'fact', tier: 'light' as const }, { focus: 'plan' }])
    assert.equal(handoffTier(spec, 'ask', true), 'standard')
})

test('an automatic light tier needs a configured light model; explicit tiers are kept', (t) => {
  const { p, close } = pack()
  t.after(close)
  setTaskTier(p, 'auto-task', 'auto')
  setTaskTier(p, 'escalated', 'standard')
  setTaskTier(p, 'explicit', 'light')
  setTaskTier(p, 'unset', undefined)
  assert.equal(hasLightModel(p, 'openai'), false)
  assert.equal(taskTier(p, 'auto-task', 'openai'), 'standard')
  assert.equal(taskTier(p, 'explicit', 'openai'), 'light')
  setLightModel(p, 'openai', 'light-fixture')
  assert.equal(taskTier(p, 'auto-task', 'openai'), 'light')
  assert.equal(taskTier(p, 'auto-task'), 'standard')
  assert.equal(taskTier(p, 'escalated', 'openai'), 'standard')
  assert.equal(taskTier(p, 'unset', 'openai'), 'standard')
  assert.equal(taskTier(p, 'auto-task', 'ollama'), 'light')
})

test('relaying a teammate answer is a light turn unless the work continues or was escalated', () => {
  assert.equal(relayTurn({ followup: true, workFollowup: false, handoff: false }), true)
  assert.equal(relayTurn({ followup: true, workFollowup: true, handoff: false }), false)
  assert.equal(relayTurn({ followup: true, workFollowup: false, handoff: true }), false)
  assert.equal(relayTurn({ followup: true, workFollowup: false, handoff: false, requested: 'standard' }), false)
  assert.equal(relayTurn({ followup: false, workFollowup: false, handoff: false }), false)
})

async function chat(setup: (p: Pack) => void) {
  const { p, close } = pack()
  const thread = p.agent('Scout', 'Investigator', 'S', { provider: 'openai', model: 'execution-fixture' })
  setup(p)
  const models: string[] = []
  const fast = new FastConversation(new Set([p]), async () => { throw Error('Unexpected broker call') }, () => {},
    async (_pack, _turn, selected) => {
      models.push(selected.model)
      return { text: JSON.stringify({ action: 'reply', text: 'Hi.' }), usage: { input_tokens: 100, output_tokens: 5 } }
    })
  try {
    const { id } = p.tx(() => acceptConversationMessage(p, thread, randomUUID(), 'hey', {}))
    fast.tick()
    for (let i = 0; i < 200 && !p.rows("select 1 from conversation_turns where id=? and state='completed'", id).length; i++) await delay(10)
    const usage = p.rows("select model,tier from model_usage where surface='chat'").map(r => ({ ...r }))
    const profile = JSON.parse(p.one('select diagnostics from conversation_turns where id=?', id).diagnostics).profile
    return { models, usage, profile }
  } finally {
    fast.stop()
    close()
  }
}

test('chat replies run on the Pack light model and record the light tier', async () => {
  const light = await chat(p => setLightModel(p, 'openai', 'light-fixture'))
  assert.deepEqual(light.models, ['light-fixture'])
  assert.deepEqual(light.usage, [{ model: 'light-fixture', tier: 'light' }])
  assert.equal(light.profile, 'light model')
})

test('chat keeps the execution model without a light model and honours a configured chat model', async () => {
  const none = await chat(() => {})
  assert.deepEqual(none.models, ['execution-fixture'])
  assert.deepEqual(none.usage, [{ model: 'execution-fixture', tier: 'standard' }])
  const configured = await chat(p => { setLightModel(p, 'openai', 'light-fixture'); setConversationModel(p, undefined, 'chosen-fixture') })
  assert.deepEqual(configured.models, ['chosen-fixture'])
  assert.deepEqual(configured.usage, [{ model: 'chosen-fixture', tier: 'standard' }])
})

test('codex-account light routing defaults to gpt-6-luna; an owner setting overrides it', (t) => {
  const { p, close } = pack()
  t.after(close)
  const binding = { provider: 'codex-account', model: 'gpt-6.2-sol', effort: 'high' }
  setTaskTier(p, 'lookup', 'auto')
  assert.equal(hasLightModel(p, 'codex-account'), true)
  assert.equal(taskTier(p, 'lookup', 'codex-account'), 'light')
  assert.deepEqual(lightBinding(p, binding), { provider: 'codex-account', model: 'gpt-6-luna', effort: undefined })
  setLightModel(p, 'codex-account', 'gpt-6.2-astra')
  assert.equal(lightBinding(p, binding).model, 'gpt-6.2-astra')
  setLightModel(p, 'codex-account', null)
  assert.equal(lightBinding(p, binding).model, 'gpt-6-luna')
})

test('routine bindings move gpt-6.2-sol to gpt-6.2-astra and keep other models', () => {
  assert.deepEqual(routineBinding({ provider: 'codex-account', model: 'gpt-6.2-sol', effort: 'high' }),
    { provider: 'codex-account', model: 'gpt-6.2-astra', effort: 'high' })
  assert.deepEqual(routineBinding({ provider: 'codex-account', model: 'gpt-6.2-astra' }), { provider: 'codex-account', model: 'gpt-6.2-astra' })
})

const sol = { provider: 'ollama', model: 'gpt-6.2-sol' } as const

function team(goal = false) {
  const { p, close } = pack()
  const leadThread = p.agent('Lead', 'Coordinator', 'L', sol)
  const peerThread = p.agent('Peer', 'Specialist', 'P', sol)
  const owner = p.one('select owner from threads where id=?', leadThread).owner
  const peer = p.one('select owner from threads where id=?', peerThread).owner
  p.run('update agents set peer=? where id=?', 'lead-fixture', owner)
  p.run('update agents set peer=? where id=?', 'peer-fixture', peer)
  const text = (goal ? '/goal ' : '') + 'Summarize the open handoffs.'
  const leadId = p.tx(() => { const task = p.message(leadThread, text); if (goal) registerOwnerGoal(p, task, text); return task })
  const lead = p.claim()!
  const request = p.one("select id from events where task=? and author='owner'", leadId).id
  const child = p.tx(() => p.consult(lead, peer, request, 'Report the status of the open handoffs.', 'Return a short status report.'))
  const row = () => p.one('select * from tasks where id=?', child)
  return { p, close, lead, child, row }
}

test('a routine teammate handoff is downgraded; owner-direct work, goals, builds, reviews and explicit choices are not', (t) => {
  const routine = team()
  t.after(routine.close)
  const { p, lead, child, row } = routine
  assert.equal(routineTask(p, row()), true)
  assert.equal(routineTask(p, lead), false)
  assert.equal(routineTask(p, { ...row(), executionBinding: JSON.stringify(sol) }), false)
  assert.equal(routineTask(p, { ...row(), issueBuild: true }), false)
  assert.equal(routineTask(p, { ...row(), scopedReview: true }), false)
  assert.equal(routineTask(p, { ...row(), buildConsultation: true }), false)
  setTaskTier(p, child, 'auto')
  assert.equal(routineTask(p, row()), true)
  setTaskTier(p, child, 'standard')
  assert.equal(routineTask(p, row()), false)
  p.run('delete from task_tiers where task=?', child)
  p.run('insert into background_assignments values(?,?,?)', child, lead.id, 'fingerprint')
  assert.equal(routineTask(p, row()), false)
  p.run('delete from background_assignments')
  p.run("insert into consultation_pr_targets(task,url,head,opened,home_repo) values(?,'https://github.com/o/r/pull/1','abc',1,1)", child)
  assert.equal(routineTask(p, row()), false)
  p.run('delete from consultation_pr_targets')
  assert.equal(routineTask(p, row()), true)
  p.event(row().thread, null, 'owner', 'switch', { binding: sol })
  assert.equal(routineTask(p, row()), false)

  const goal = team(true)
  t.after(goal.close)
  assert.equal(goal.p.rows('select 1 from durable_goals').length, 1)
  assert.equal(routineTask(goal.p, goal.lead), false)
  assert.equal(routineTask(goal.p, goal.row()), false)
})

async function runModel(p: Pack, id: string) {
  const models: string[] = []
  const engine = new Engine(new Set([p]), async (operation, args) => {
    assert.equal(operation, 'provider')
    const request = JSON.parse(args.body)
    models.push(request.model)
    const chunk = { id: 'fixture', object: 'chat.completion.chunk', model: request.model,
      choices: [{ index: 0, delta: { role: 'assistant', content: 'Two handoffs are open.' }, finish_reason: 'stop' }] }
    return { type: 'text/event-stream', content: 'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n' }
  })
  const task = p.claim()!
  assert.equal(task.id, id)
  await engine.run(p, task, new AbortController())
  return { models, usage: p.rows('select model,tier from model_usage where task=?', id).map(r => ({ ...r })) }
}

function deliver(p: Pack, child: string) {
  const body = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=? and json_extract(body,'$.kind')='question'", child).body)
  p.receive(body.to, p.one('select peer from agents where id=?', body.from).peer, body)
}

test('a routine handoff runs and records gpt-6.2-astra; owner-direct work keeps gpt-6.2-sol', async (t) => {
  const { p, close, lead, child } = team()
  t.after(close)
  p.tx(() => p.finish(lead, 'waiting_for_teammate'))
  deliver(p, child)
  const handoff = await runModel(p, child)
  assert.deepEqual(handoff.models, ['gpt-6.2-astra'])
  assert.deepEqual(handoff.usage, [{ model: 'gpt-6.2-astra', tier: 'standard' }])

  const direct = pack()
  t.after(direct.close)
  const thread = direct.p.agent('Lead', 'Coordinator', 'L', sol)
  const id = direct.p.message(thread, 'Summarize the open handoffs.')
  const owner = await runModel(direct.p, id)
  assert.deepEqual(owner.models, ['gpt-6.2-sol'])
  assert.deepEqual(owner.usage, [{ model: 'gpt-6.2-sol', tier: 'standard' }])
})
