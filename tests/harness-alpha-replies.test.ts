import assert from 'node:assert/strict'
import { test } from 'node:test'
import { alphaTasks, alphaTrial, alphaWordCount, runAlpha, summarizeAlpha } from '../scripts/harness-eval/alpha-replies.ts'
import { acceptConversationMessage, FastConversation } from '../runtime/fast-conversation.ts'
import { ownerConversationReplyStyle } from '../runtime/conversation-profile.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { Pack } from '../runtime/store.ts'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

const base = { role: 'baseline' as const, provider: 'fixture-provider', model: 'fixture-model', mode: 'fast',
  task: 'alpha-done', rep: 1, state: 'answered', route: 'chat', evidence: 'matching-settings', openingSha: 'same', answer: 'One two three four.' }
const candidate = { ...base, role: 'candidate' as const, answer: 'One two.' }
const binding = { provider: 'ollama', model: 'fixture' } as const
const policy = /Owner reply policy:/

test('measures full text and shows paired distributions', () => {
  assert.equal(alphaWordCount('**Hi!** Don’t miss [the PR](https://example.test/pull/41).'), 6)
  assert.equal(alphaWordCount('word '.repeat(400)), 400)
  const [result] = summarizeAlpha([base, candidate, { ...base, rep: 2, answer: 'One two.' }, { ...candidate, rep: 2, answer: 'One.' }])
  assert.deepEqual(result.baselineWords, { median: 3, sorted: [2, 4] })
  assert.deepEqual(result.candidateWords, { median: 1.5, sorted: [1, 2] })
  assert.deepEqual(result.pairedReductionPct, { median: 50, sorted: [50, 50] })
})

test('incomplete or incomparable arms cannot produce a number', () => {
  for (const rows of [[base], [base, candidate, candidate], [base, { ...candidate, state: 'timeout' }],
    [base, { ...candidate, evidence: 'different-binding' }], [base, { ...candidate, openingSha: 'different-input' }],
    [base, { ...candidate, route: 'work' }]]) {
    const [result] = summarizeAlpha(rows)
    assert.equal(result.pairs, 0)
    assert.equal(result.unpaired, 1)
    assert.equal(result.pairedReductionPct.median, null)
  }
})

test('missing baseline does not send a candidate message', async () => {
  const result = await alphaTrial({ arm: { name: 'candidate', role: 'candidate', sha: 'fixture' }, provider: base,
    server: { root: '', call: async () => { throw Error('Must not call a provider') } } }, base.task, 1, 'fast', 100, false)
  assert.equal(result.state, 'baseline_unavailable')
})

test('multiple cases and repetitions use fresh agents, select canonical Alpha, and persist runner errors as incomplete', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-alpha-harness-'))
  const id = randomUUID()
  const dir = join(root, 'packs', id)
  mkdirSync(dir, { recursive: true })
  const p = new Pack(join(root, 'packs'), id)
  t.after(() => { p.db.close(); rmSync(root, { recursive: true, force: true }) })
  const names: string[] = []
  const selections: string[] = []
  const out = join(root, 'alpha.json')
  const lane = { arm: { name: 'baseline', role: 'baseline', sha: 'fixture' }, provider: binding, pack: id,
    server: { root, call: async (action: string, args: any) => {
      if (action === 'agent') {
        names.push(args.name)
        return p.agent(args.name, args.role, args.avatar, binding)
      }
      if (action === 'packAlphaSet') {
        selections.push(args.member)
        return setPackAlpha(p, args.member)
      }
      if (action === 'conversationMode' || action === 'conversationModel') return true
      throw Error('Fixture message transport failed')
    } } }
  assert.equal(await runAlpha([lane], alphaTasks.slice(0, 2), 2, 'fast', 100, out, {}), false)
  assert.equal(new Set(names).size, 4)
  assert.equal(new Set(selections).size, 4)
  const { trials, paired } = JSON.parse(readFileSync(out, 'utf8'))
  assert.deepEqual(trials.map((trial: { state: string }) => trial.state), Array(4).fill('runner_error'))
  assert.equal(paired[0].pairs, 0)
})

test('iPhone-style direct sends retain the owner reply policy for old and new agents across Alpha reassignment', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-alpha-policy-'))
  const p = new Pack(dir, randomUUID())
  const thread = p.agent('Anvil', 'Lead engineer. Use dry humor at 30%.', 'A', binding)
  const member = p.one('select owner from threads where id=?', thread).owner
  let observed = ''
  let answer = 'Owner-facing fixture reply.'
  const fast = new FastConversation(new Set([p]), async () => { throw Error('Unexpected broker call') }, () => {},
    async (_p, _turn, _binding, system) => {
      observed = system
      return { text: JSON.stringify({ action: 'reply', text: answer }) }
    })
  t.after(() => { fast.stop(); p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const send = async (target: string, text = 'Morning. All quiet here.', expected = answer) => {
    const { id, worker } = p.tx(() => acceptConversationMessage(p, target, randomUUID(), text,
      { connectedOwner: true, mobile: { desktopConnected: false } }))
    assert.equal(worker, false)
    fast.tick()
    const deadline = Date.now() + 3000
    while (p.one('select state from conversation_turns where id=?', id).state !== 'completed' && Date.now() < deadline) await sleep(10)
    assert.equal(p.one('select state from conversation_turns where id=?', id).state, 'completed')
    assert.equal(p.one("select json_extract(body,'$.text') text from events where thread=? and json_extract(body,'$.conversationTurn')=?", target, id).text,
      expected)
    return observed
  }
  assert.match(await send(thread), policy)
  const other = p.agent('Harbor', 'Operator', 'H', binding)
  const otherMember = p.one('select owner from threads where id=?', other).owner
  assert.match(await send(thread), policy)
  setPackAlpha(p, member)
  answer = 'This detail belongs here. '.repeat(50).trim()
  const long = await send(thread, 'Please give me the full, detailed onboarding note, in four sections.')
  const clean = answer
  answer += ' Bearer example.invalidValue'
  await send(thread, 'And the other details?', clean + ' [redacted]')
  assert.equal(p.rows('select 1 from tasks where thread=?', thread).length, 0)
  assert.equal(p.rows("select 1 from events where thread=? and json_extract(body,'$.ownerPageRequired')=1", thread).length, 0)
  answer = 'Owner-facing fixture reply.'
  assert.match(long, /Use dry humor at 30%/)
  assert.match(long, /Honor the requested delivery format/)
  assert.doesNotMatch(long, /On it\. I['’]m reading that task first\.|80% humor|Outcome: \.\.\./)
  const otherPrompt = await send(other)
  assert.match(otherPrompt, policy)
  assert.doesNotMatch(otherPrompt, /dry humor at 30%/)
  assert.equal(ownerConversationReplyStyle(p, member, other), '')
  setPackAlpha(p, otherMember)
  assert.match(await send(thread), policy)
  assert.match(await send(other), policy)
})
