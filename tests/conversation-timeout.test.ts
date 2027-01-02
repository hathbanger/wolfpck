import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AccountTurnBusy } from '../runtime/account-errors.ts'
import { Pack } from '../runtime/store.ts'
import { acceptConversationMessage, applyDirectTaskControl, FastConversation, retryConversationTurn, setConversationModel } from '../runtime/fast-conversation.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'

test('a provider that ignores cancellation cannot block fallback, leak its error or duplicate a retry', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-timeout-'))
  const p = new Pack(dir, uuid())
  const thread = p.agent('Scout', 'Investigator', 'S', { provider: 'openai', model: 'execution-fixture' })
  setConversationModel(p, undefined, 'fast-fixture')
  const actualTimeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', (ms: number) => actualTimeout(ms === 12_000 ? 10 : ms))
  const late: (() => void)[] = []
  const work = { text: JSON.stringify({ action: 'work' }) }
  let failFallback = false
  const fast = new FastConversation(new Set([p]), async () => { throw Error('unexpected broker call') }, () => {},
    async (_p, _turn, binding) => {
      if (binding.model === 'fast-fixture') return new Promise(resolve => late.push(() => resolve(work)))
      if (failFallback) throw Error('private raw provider detail')
      return { text: JSON.stringify({ action: 'reply', text: 'Fallback answered.' }) }
    })
  t.after(() => { fast.stop(); p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const send = (text: string) => {
    const { id } = p.tx(() => acceptConversationMessage(p, thread, uuid(), text, {}))
    fast.tick()
    return id
  }
  const settled = async (id: string, state: string) => {
    for (let i = 0; i < 100; i++) {
      const row = p.one('select state,diagnostics from conversation_turns where id=?', id)
      if (row.state === state) return JSON.parse(row.diagnostics)
      await delay(10)
    }
    assert.fail('Turn did not settle after the fast model stopped responding')
  }
  const first = send('First request')
  const result = await settled(first, 'completed')
  assert.deepEqual(result.attempts.map((a: { model: string; outcome: string; reason?: string }) =>
    [a.model, a.outcome, a.reason]), [['fast-fixture', 'failed', 'timeout'], ['execution-fixture', 'answered', undefined]])
  failFallback = true
  const second = send('Keep this original message')
  const failed = await settled(second, 'failed')
  assert.deepEqual(failed.attempts.map((a: { reason: string }) => a.reason), ['timeout', 'provider-error'])
  assert(failed.attempts.every((a: { elapsedMs: number }) => Number.isInteger(a.elapsedMs) && a.elapsedMs >= 0))
  assert.equal(p.one('select author from events where id=?', second).author, 'owner')
  assert(!JSON.stringify(p.rows('select body from events where thread=?', thread)).includes('private raw provider detail'))
  assert(!JSON.stringify(failed).includes('private raw provider detail'))
  failFallback = false
  assert.equal(retryConversationTurn(p, second, thread), true)
  assert.equal(retryConversationTurn(p, second, thread), false)
  fast.tick()
  await settled(second, 'completed')
  for (const finish of late) finish()
  await delay(10)
  assert.equal(p.one("select count(*) total from events where thread=? and kind='text' and author='owner' and json_extract(body,'$.text')='Keep this original message'", thread).total, 1)
  assert.equal(p.one("select count(*) total from events where thread=? and kind='text' and json_extract(body,'$.conversationTurn')=?", thread, second).total, 1)
  assert.equal(p.one('select count(*) total from tasks where thread=?', thread).total, 0)
})

for (const [name, outcome] of [
  ['a busy native guard after a fast timeout lets the same DM reach its fallback once', 'answered'],
  ['a guard that stays busy leaves an ambiguous steering message retryable without launching another worker', 'account-busy'],
  ['a timeout after the guard clears leaves steering retryable without launching another worker', 'timeout'],
] as const) test(name, async t => {
  const staysBusy = outcome === 'account-busy'
  const dir = mkdtempSync(join(tmpdir(), 'conversation-guard-'))
  const p = new Pack(dir, uuid())
  const thread = p.agent('Scout', 'Investigator', 'S', { provider: 'openai', model: 'execution-fixture' })
  setConversationModel(p, undefined, 'fast-fixture')
  const existing = p.tx(() => {
    const input = 'Review the dashboard.'
    const id = p.message(thread, input)
    trackConversationWork(p, thread, id, input)
    assert.equal(p.claim()?.id, id)
    return id
  })
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', (ms: number) => timeout(ms === 12_000 ? 10 : ms === 42_000 && outcome === 'timeout' ? 250 : ms))
  const attempts: { prompt: string; deadline: number }[] = []
  let late: (() => void) | undefined
  const fast = new FastConversation(new Set([p]), async () => { throw Error('unexpected broker call') }, () => {},
    async (_p, _turn, binding, _system, prompt, _signal, deadline) => {
      if (binding.model === 'fast-fixture') return new Promise(resolve => {
        late = () => resolve({ text: JSON.stringify({ action: 'work' }) })
      })
      attempts.push({ prompt, deadline })
      if (attempts.length === 1 || staysBusy) throw new AccountTurnBusy()
      if (outcome === 'timeout') return new Promise(() => {})
      return { text: JSON.stringify({ action: 'reply', text: 'Morning. All quiet.' }) }
    })
  t.after(() => { fast.stop(); p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const text = outcome !== 'answered' ? 'Actually, forget the dashboard review. Leave it alone.' : 'Morning. How did last night go?'
  const { id } = p.tx(() => {
    const turn = acceptConversationMessage(p, thread, uuid(), text, { peopleOwner: true, connectedOwner: true })
    assert.equal(applyDirectTaskControl(p, thread, turn.id, text), undefined)
    return turn
  })
  fast.tick()
  for (let i = 0; i < 200 && fast.inFlight; i++) await delay(10)
  const turn = p.one('select state,diagnostics from conversation_turns where id=?', id)
  const diagnostics = JSON.parse(turn.diagnostics).attempts
  assert.deepEqual(diagnostics.map((a: any) => a.reason ?? a.outcome), ['timeout', outcome])
  assert.equal(diagnostics[1].busyRetries, staysBusy ? 3 : 1)
  assert.equal(attempts.length, staysBusy ? 4 : 2)
  for (const attempt of attempts) assert.deepEqual(attempt, attempts[0])
  assert.equal(JSON.parse(attempts[0].prompt).request, text)
  assert(late)
  late()
  await delay(10)
  const events = p.rows("select kind,json_extract(body,'$.text') text from events where thread=? and json_extract(body,'$.conversationTurn')=?", thread, id)
  assert.equal(events.length, 1)
  if (outcome !== 'answered') {
    assert.equal(turn.state, 'failed')
    assert.equal(events[0].kind, 'error')
    assert.equal(retryConversationTurn(p, id, thread), true)
  } else {
    assert.equal(turn.state, 'completed')
    assert.equal(events[0].text, 'Morning. All quiet.')
  }
  assert.equal(retryConversationTurn(p, id, thread), false)
  assert.equal(p.one('select state from tasks where id=?', existing).state, 'running')
  assert.equal(p.one('select count(*) n from tasks where thread=?', thread).n, 1)
})

test('a personal chat timeout hands off the original message once alongside existing work', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-timeout-handoff-'))
  const p = new Pack(dir, uuid())
  const thread = p.agent('Scout', 'Investigator', 'S', { provider: 'openai', model: 'execution-fixture' })
  setConversationModel(p, undefined, 'execution-fixture')
  const existing = p.tx(() => {
    const input = 'Investigate the Issues layout.'
    const id = p.message(thread, input)
    trackConversationWork(p, thread, id, input)
    assert.equal(p.claim()?.id, id)
    return id
  })
  const actualTimeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', (ms: number) => actualTimeout(ms === 42_000 ? 10 : ms))
  let answerLate: (() => void) | undefined
  const fast = new FastConversation(new Set([p]), async () => { throw Error('unexpected broker call') }, () => {},
    async () => new Promise(resolve => {
      answerLate = () => resolve({ text: JSON.stringify({ action: 'work' }) })
    }))
  t.after(() => { fast.stop(); p.db.close(); rmSync(dir, { recursive: true, force: true }) })

  const request = 'Add more realistic animations to these wolves.'
  const { id, worker } = p.tx(() => acceptConversationMessage(p, thread, uuid(), request, {}))
  assert.equal(worker, false)
  fast.tick()
  for (let i = 0; i < 100 && fast.inFlight; i++) await delay(10)
  const turn = p.one('select state,diagnostics from conversation_turns where id=?', id)
  assert.equal(turn.state, 'completed')
  assert.equal(JSON.parse(turn.diagnostics).profile, 'tracked work after conversation timeout')
  assert.equal(retryConversationTurn(p, id, thread), false)
  assert(answerLate)
  answerLate()
  await delay(10)

  const original = p.one('select task from events where id=? and author=\'owner\' and json_extract(body,\'$.text\')=?', id, request)
  assert.deepEqual(p.rows('select task from conversation_work where origin=?', id).map(row => row.task), [original.task])
  assert.equal(p.one('select state from tasks where id=?', original.task).state, 'queued')
  assert.equal(p.one('select state from tasks where id=?', existing).state, 'running')
  assert.equal(p.one('select count(*) total from tasks where thread=?', thread).total, 2)
  assert.equal(p.rows("select 1 from events where kind='error' and json_extract(body,'$.conversationTurn')=?", id).length, 0)
})

test('work from chat posts the agent’s one-line plan at once and tracks the original message', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'conversation-plan-'))
  const p = new Pack(dir, uuid())
  const thread = p.agent('Dibs', 'Builder', 'D', { provider: 'openai', model: 'execution-fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  setConversationModel(p, undefined, 'execution-fixture')
  const plan = 'On it. I’ll ask Cairn about the layout and Rex about the animations.'
  const fast = new FastConversation(new Set([p]), async () => { throw Error('unexpected broker call') }, () => {},
    async () => ({ text: JSON.stringify({ action: 'work', text: plan }) }))
  t.after(() => { fast.stop(); p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const request = 'Polish the Issues page and the wolf animations.'
  const { id } = p.tx(() => acceptConversationMessage(p, thread, uuid(), request, {}))
  fast.tick()
  for (let i = 0; i < 100 && fast.inFlight; i++) await delay(10)
  const replies = p.rows("select task, json_extract(body,'$.text') text, json_extract(body,'$.acknowledgment') ack from events where thread=? and author=? and kind='text'", thread, member)
  assert.deepEqual(replies.map((r) => ({ ...r })), [{ task: null, text: plan, ack: 1 }])
  const work = p.rows('select task from conversation_work where origin=?', id)
  assert.equal(work.length, 1)
  assert.equal(p.one('select input from tasks where id=?', work[0].task).input, request)

  const silent = new FastConversation(new Set([p]), async () => { throw Error('unexpected broker call') }, () => {},
    async () => ({ text: JSON.stringify({ action: 'work', text: '' }) }))
  t.after(() => silent.stop())
  const second = p.tx(() => acceptConversationMessage(p, thread, uuid(), 'Also check the Builders page.', {}))
  silent.tick()
  for (let i = 0; i < 100 && silent.inFlight; i++) await delay(10)
  assert.equal(p.rows('select 1 from conversation_work where origin=?', second.id).length, 1)
  assert.equal(p.one("select count(*) n from events where thread=? and author=? and kind='text'", thread, member).n, 1)
})
