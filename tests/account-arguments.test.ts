import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { readAccountPacket } from '../runtime/account-packet.ts'
import { accountTurn, guardedCodexVersion, traceCodexEvent } from '../runtime/codex-account.ts'

test('the packaged Codex dependency matches the version accepted by the native guard', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.dependencies['@openai/codex'], guardedCodexVersion)
})

const search = { command: 'git', args: ['grep', '-E', String.raw`\.register\(`] }
const invalid = JSON.stringify({ reply: '', tool: 'computer.run', arguments: String.raw`{"command":"git","args":["grep","-E","\.register\("]}` })
const call = (tool: string, args: object) => JSON.stringify({ reply: '', tool, arguments: JSON.stringify(args) })
const answer = JSON.stringify({ reply: 'Here are the cleanup candidates.', tool: '', arguments: '' })

function replay(packets: string[], limit = Infinity) {
  const steps: {prior?: string; prompt: string; answerOnly?: boolean}[] = []
  const calls: {tool: string; args: unknown}[] = []
  const result = accountTurn({
    packDir: 'fixture', owner: 'Prune', thread: 'chat', model: 'fixture', system: '', prompt: 'Find cleanup candidates.',
    deadline: performance.now() + 30000, signal: new AbortController().signal, opened() {}, reserve() {},
    remainingRequests: () => limit - steps.length,
    toolkit: {
      tools: [], nonce: 'fixture',
      async call(tool, args) {
        calls.push({tool,args})
        return {id:'result',outcome:'ok',summary:'Found repository context.',provenance:[],artifacts:[],next:null,data:null}
      },
    },
  }, async step => {
    const text = packets[steps.length]
    assert.ok(text, 'unexpected extra model call')
    steps.push(step)
    step.opened('prune-session')
    return {id:'prune-session',text,draft:undefined}
  })
  return {result,steps,calls}
}

test('Prune corrects an escaped grep pattern once in the same session', async () => {
  const context = {directory:'.'}
  const {result,steps,calls} = replay([call('project.context', context), invalid, call('computer.run', search), answer])
  assert.equal((await result).text, 'Here are the cleanup candidates.')
  assert.deepEqual(steps.map(s=>s.prior), [undefined,'prune-session','prune-session','prune-session'])
  assert.match(steps[2].prompt, /computer\.run arguments contained an invalid JSON escape at character \d+/)
  assert.ok(!steps[2].prompt.includes('register'))
  assert.deepEqual(calls, [{tool:'project.context',args:context},{tool:'computer.run',args:search}])
})

test('a second invalid call ends the turn and the last reserved call stays available for an answer', async () => {
  const twice = replay([invalid,invalid])
  await assert.rejects(twice.result, /computer\.run arguments contained an invalid JSON escape/)
  assert.equal(twice.steps.length,2)
  assert.deepEqual(twice.calls,[])
  const last = replay([invalid,answer],2)
  assert.equal((await last.result).text,'Here are the cleanup candidates.')
  assert.equal(last.steps[1].answerOnly,true)
  assert.deepEqual(last.calls,[])
})

test('tool argument diagnostics enforce the size limit and object shape', () => {
  assert.throws(()=>readAccountPacket(call('computer.run',{command:'a'.repeat(12000)})), /12000 characters/)
  assert.throws(()=>readAccountPacket(call('computer.run',[])), /must encode a JSON object/)
})

// These lines are what Codex 0.179 printed when a local server answered its first request with a 429.
const limited = [
  [420, '{"type":"thread.started","thread_id":"01a2c2e3-ca24-77c0-9632-1a5e0d4ac902"}'],
  [420, '{"type":"turn.started"}'],
  [500, '{"type":"error","message":"Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)"}'],
  [4500, '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"private words"}}'],
] as const

test('a rate-limited turn records the status and the wait, and none of its words', () => {
  const trace = {}
  for (const [at, line] of limited) traceCodexEvent(trace, JSON.parse(line), at)
  assert.deepEqual(trace, { connected: 420, reconnects: 1, reconnectedAt: 500, status: 429, answered: 4500 })
  const plain = {}
  traceCodexEvent(plain, { type: 'item.completed', item: { type: 'agent_message' } }, 900.4)
  assert.deepEqual(plain, { answered: 900 })
})
