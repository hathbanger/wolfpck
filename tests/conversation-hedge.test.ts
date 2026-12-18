import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { acceptConversationMessage, conversationTiming, FastConversation, hedged, setConversationModel } from '../runtime/fast-conversation.ts'
import { conversationHome } from '../runtime/codex-account.ts'

const far = () => performance.now() + 60_000
const lanes = () => {
  const started: string[] = []
  const aborted: string[] = []
  const run = (plan: Record<string, { ms: number; fail?: boolean }>) => (signal: AbortSignal, lane: string) => {
    started.push(lane)
    const step = plan[lane]
    return new Promise<string>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => { settled = true; step.fail ? reject(Error('failed ' + lane)) : resolve('answer' + lane) }, step.ms)
      signal.addEventListener('abort', () => { if (settled) return; clearTimeout(timer); aborted.push(lane); reject(Error('aborted')) }, { once: true })
    })
  }
  return { started, aborted, run }
}

test('a prompt answer never starts a second request', async () => {
  const l = lanes()
  assert.equal(await hedged(l.run({ '': { ms: 5 } }), new AbortController().signal, far(), 50), 'answer')
  await delay(80)
  assert.deepEqual(l.started, [''])
})

test('a silent first request gets one more in its own lane and the first answer wins', async () => {
  const l = lanes()
  const result = await hedged(l.run({ '': { ms: 10_000 }, '-hedge': { ms: 10 } }), new AbortController().signal, far(), 30)
  assert.equal(result, 'answer-hedge')
  assert.deepEqual(l.started, ['', '-hedge'])
  assert.deepEqual(l.aborted, [''])
})

test('the first request still wins when the hedge fails', async () => {
  const l = lanes()
  assert.equal(await hedged(l.run({ '': { ms: 80 }, '-hedge': { ms: 5, fail: true } }), new AbortController().signal, far(), 30), 'answer')
})

test('an early error fails at once instead of starting another request', async () => {
  const l = lanes()
  await assert.rejects(hedged(l.run({ '': { ms: 5, fail: true } }), new AbortController().signal, far(), 50), /failed $/)
  await delay(80)
  assert.deepEqual(l.started, [''])
})

test('both lanes failing reports the last error, and cancellation stops every lane', async () => {
  const l = lanes()
  await assert.rejects(hedged(l.run({ '': { ms: 60, fail: true }, '-hedge': { ms: 100, fail: true } }), new AbortController().signal, far(), 20), /failed -hedge/)
  const c = new AbortController()
  const m = lanes()
  const pending = hedged(m.run({ '': { ms: 10_000 }, '-hedge': { ms: 10_000 } }), c.signal, far(), 10)
  await delay(40)
  c.abort()
  await assert.rejects(pending, /aborted/)
  assert.deepEqual(m.aborted.sort(), ['', '-hedge'])
})

test('no hedge starts when too little of the deadline would remain', async () => {
  const l = lanes()
  assert.equal(await hedged(l.run({ '': { ms: 60 } }), new AbortController().signal, performance.now() + 40, 30), 'answer')
  assert.deepEqual(l.started, [''])
})

test('conversation turns use a Wolfpack-owned Codex home that links only the account sign-in', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'conversation-home-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const account = join(base, 'owner-codex')
  const other = join(base, 'other-codex')
  for (const dir of [account, other]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(join(dir, 'sessions'), { recursive: true })
    writeFileSync(join(dir, 'auth.json'), '{}')
  }
  const previous = process.env.WOLFPACK_CODEX_ACCOUNT_HOME
  t.after(() => { if (previous === undefined) delete process.env.WOLFPACK_CODEX_ACCOUNT_HOME; else process.env.WOLFPACK_CODEX_ACCOUNT_HOME = previous })
  process.env.WOLFPACK_CODEX_ACCOUNT_HOME = account
  const home = conversationHome(join(base, 'profile'))
  assert.equal(home, join(base, 'profile.codex-work', 'conversation-home'))
  assert.equal(readlinkSync(join(home, 'auth.json')), join(account, 'auth.json'))
  assert.deepEqual(readdirSync(home), ['auth.json'])
  assert.equal(existsSync(join(home, 'sessions')), false)
  assert.equal(conversationHome(join(base, 'profile')), home)
  process.env.WOLFPACK_CODEX_ACCOUNT_HOME = other
  conversationHome(join(base, 'profile'))
  assert.equal(readlinkSync(join(home, 'auth.json')), join(other, 'auth.json'))
})

for (const provider of ['openrouter', 'ollama'] as const) {
  test(`a stalled ${provider} conversation request ${provider === 'ollama' ? 'is not duplicated on the local machine' : 'gets one more request and answers from it'}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'conversation-provider-hedge-'))
    const p = new Pack(dir, randomUUID())
    const thread = p.agent('Dibs', 'Builder', 'D', { provider, model: 'fixture' })
    const member = p.one('select owner from threads where id=?', thread).owner
    if (provider !== 'ollama') p.run('insert into grants values(?,?,?,1)', randomUUID(), member, provider)
    setConversationModel(p, undefined, 'fixture')
    const previous = conversationTiming.hedgeAfterMs
    conversationTiming.hedgeAfterMs = 30
    let calls = 0
    const fast = new FastConversation(new Set([p]), async (_kind: string, _args: unknown, signal?: AbortSignal) => {
      calls++
      const call = calls
      const reply = { content: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: 'reply', text: call === 1 ? 'Answered by the first request.' : 'Answered by the second request.' }) } }] }) }
      if (call > 1) return reply
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(reply), 200)
        signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Error('aborted')) }, { once: true })
      })
    }, () => {})
    t.after(() => { conversationTiming.hedgeAfterMs = previous; fast.stop(); p.db.close(); rmSync(dir, { recursive: true, force: true }) })
    const { id } = p.tx(() => acceptConversationMessage(p, thread, randomUUID(), 'How is the build?', {}))
    fast.tick()
    await delay(20)
    for (let i = 0; i < 100 && fast.inFlight; i++) await delay(10)
    assert.equal(calls, provider === 'ollama' ? 1 : 2)
    assert.equal(p.one('select state from conversation_turns where id=?', id).state, 'completed')
    assert.equal(p.one("select json_extract(body,'$.text') text from events where thread=? and author=? and kind='text'", thread, member).text,
      provider === 'ollama' ? 'Answered by the first request.' : 'Answered by the second request.')
  })
}
