import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { claudeCodeReply } from '../runtime/claude-code.ts'
import type { ceremonyTurn } from '../runtime/codex-account.ts'
import { packAlphaContacts } from '../runtime/command-center-home.ts'
import { helperTurn } from '../runtime/helper-turn.ts'
import { NativeSubscriptionQuotaError } from '../runtime/provider-errors.ts'
import { Pack } from '../runtime/store.ts'
import { setRecoveryPolicy } from '../runtime/subscription-recovery.ts'

const codexBinding = { provider: 'codex-account', model: 'gpt-6.2-sol' } as const
const claudeBinding = { provider: 'claude-code', model: 'claude-sonnet-5-6' } as const

function fixture(t: TestContext, failure?: () => Error | undefined) {
  const root = mkdtempSync(join(tmpdir(), 'helper-turn-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Studio')
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const thread = p.agent('Ash', 'Lead', 'A', codexBinding)
  const member: string = p.one('select owner from threads where id=?', thread).owner
  const calls: string[] = []
  const asked: Parameters<typeof claudeCodeReply>[0][] = []
  const models = {
    codex: (async (input) => {
      calls.push('codex')
      const error = failure?.()
      if (error) throw error
      return { id: input.thread, text: 'from codex', draft: undefined, usage: undefined }
    }) as typeof ceremonyTurn,
    claude: (async (input) => {
      calls.push('claude')
      asked.push(input)
      return { text: 'from claude', usage: undefined, visualObservation: undefined }
    }) as typeof claudeCodeReply,
  }
  const input = (prompt = 'What is stale?') => ({
    packDir: p.dir,
    owner: 'library-answer',
    thread: randomUUID(),
    model: 'gpt-6.2-astra',
    ceremony: 'library-answer' as const,
    system: 'You are the Librarian.',
    prompt,
    signal: AbortSignal.timeout(5_000),
    deadline: performance.now() + 5_000,
    reserve() {},
    opened() {},
  })
  return { p, member, calls, asked, models, input }
}
const quota = () => new NativeSubscriptionQuotaError('codex-account')

test('a helper moves to the Pack’s Claude backup when the Codex plan runs out', async (t) => {
  const s = fixture(t, quota)
  setRecoveryPolicy(s.p, s.member, { primary: codexBinding, chat: [claudeBinding], work: [] })
  assert.equal((await helperTurn(s.p, undefined, s.models)(s.input())).text, 'from claude')
  assert.deepEqual(s.calls, ['codex', 'claude'])
  assert.equal(s.asked[0].model, claudeBinding.model)
  assert.equal(s.asked[0].schema, 'library-answer')
  await helperTurn(s.p, undefined, s.models)(s.input())
  assert.deepEqual(s.calls, ['codex', 'claude', 'claude'])
})

test('a helper follows the Alpha when the Pack is switched to Claude', async (t) => {
  const s = fixture(t)
  assert.equal((await helperTurn(s.p, undefined, s.models)(s.input())).text, 'from codex')
  s.p.run('update agents set binding=? where id=?', JSON.stringify(claudeBinding), s.member)
  assert.equal((await helperTurn(s.p, undefined, s.models)(s.input())).text, 'from claude')
  assert.deepEqual(s.calls, ['codex', 'claude'])
})

test('a helper works in a Pack that has members but no Alpha', async (t) => {
  const s = fixture(t)
  const other = new Pack(mkdtempSync(join(tmpdir(), 'helper-no-alpha-')), randomUUID(), 'Workbench')
  t.after(() => {
    other.db.close()
    rmSync(other.dir, { recursive: true, force: true })
  })
  other.agent('Dexter', 'Engineer', 'D', codexBinding)
  other.agent('Gauge', 'Engineer', 'G', claudeBinding)
  assert.equal(packAlphaContacts(other).alpha, null)
  assert.equal((await helperTurn(other, undefined, s.models)(s.input())).text, 'from codex')
})

test('a helper that switches part way keeps the earlier exchange', async (t) => {
  let limited = false
  const s = fixture(t, () => (limited ? quota() : undefined))
  setRecoveryPolicy(s.p, s.member, { primary: codexBinding, chat: [claudeBinding], work: [] })
  const turn = helperTurn(s.p, undefined, s.models)
  await turn(s.input('Inspect the index'))
  limited = true
  await turn(s.input('Here are the results'))
  assert.match(s.asked[0].prompt, /Inspect the index.*from codex.*Here are the results/s)
})

test('a helper stays on Codex without a Claude backup or for any other failure', async (t) => {
  const s = fixture(t, quota)
  await assert.rejects(helperTurn(s.p, undefined, s.models)(s.input()), /usage limit/)
  const other = fixture(t, () => Error('Codex stopped before returning a complete reply.'))
  setRecoveryPolicy(other.p, other.member, { primary: codexBinding, chat: [claudeBinding], work: [] })
  await assert.rejects(helperTurn(other.p, undefined, other.models)(other.input()), /stopped before/)
  assert.deepEqual([...s.calls, ...other.calls], ['codex', 'codex'])
})

test('the Librarian’s reply format has room for every part its instructions ask for', () => {
  const schema = JSON.parse(readFileSync(new URL('../runtime/ceremony-library-answer.json', import.meta.url), 'utf8'))
  assert.deepEqual(schema.required.toSorted(), ['answer', 'next', 'notes', 'sources'])
  assert.deepEqual(Object.keys(schema.properties).toSorted(), schema.required.toSorted())
})
