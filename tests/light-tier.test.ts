import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { acceptConversationMessage, FastConversation, setConversationModel } from '../runtime/fast-conversation.ts'
import { handoffTier, hasLightModel, relayTurn, setLightModel, setTaskTier, taskTier } from '../runtime/model-usage.ts'

function pack() {
  const dir = mkdtempSync(join(tmpdir(), 'light-tier-'))
  const p = new Pack(dir, randomUUID(), 'Tiers')
  return { p, close: () => { p.db.close(); rmSync(dir, { recursive: true, force: true }) } }
}

test('lookups, constraints and closeouts default to the light tier; work and explicit choices do not', () => {
  assert.equal(handoffTier({ focus: 'fact' }), 'auto')
  assert.equal(handoffTier({ focus: 'constraint' }, 'ask'), 'auto')
  assert.equal(handoffTier({ focus: 'closeout' }), 'auto')
  for (const focus of ['implement', 'revision', 'review', 'plan', 'recommendation']) assert.equal(handoffTier({ focus }), undefined)
  assert.equal(handoffTier({ focus: 'fact' }, 'assign'), undefined)
  assert.equal(handoffTier({ focus: 'fact', mode: 'assign' }), undefined)
  assert.equal(handoffTier({ focus: 'fact', issueTarget: 'https://github.com/o/r/issues/1' }), undefined)
  assert.equal(handoffTier({ focus: 'fact', tier: 'standard' }), 'standard')
  assert.equal(handoffTier({ focus: 'implement', tier: 'light' }), 'light')
})

test('an automatic light tier needs a configured light model; explicit tiers are kept', (t) => {
  const { p, close } = pack()
  t.after(close)
  setTaskTier(p, 'auto-task', 'auto')
  setTaskTier(p, 'escalated', 'standard')
  setTaskTier(p, 'explicit', 'light')
  setTaskTier(p, 'unset', undefined)
  assert.equal(hasLightModel(p, 'codex-account'), false)
  assert.equal(taskTier(p, 'auto-task', 'codex-account'), 'standard')
  assert.equal(taskTier(p, 'explicit', 'codex-account'), 'light')
  setLightModel(p, 'codex-account', 'gpt-6-luna')
  assert.equal(taskTier(p, 'auto-task', 'codex-account'), 'light')
  assert.equal(taskTier(p, 'auto-task'), 'standard')
  assert.equal(taskTier(p, 'escalated', 'codex-account'), 'standard')
  assert.equal(taskTier(p, 'unset', 'codex-account'), 'standard')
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
