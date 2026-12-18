import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

const { nativeXDirectMessage } = createRequire(import.meta.url)('../desktop/native-x-dm.cjs')

test('native X distinguishes an ineligible send from one with unconfirmed readback', async () => {
  const steps: string[] = []
  const window = {}
  let eligible = true
  const run = nativeXDirectMessage({
    windowFor: () => eligible ? window : null,
    windowDenial: () => 'Start a new message directly in the Mac app rather than continuing this run.',
    ensureAccessibility: async () => {},
    reserve: () => true,
    nativeRequest: async ({ action }: { action: string }) => {
      steps.push(action)
      if (action === 'readback') return { outcome: 'stale' }
      return { outcome: 'ok', tab: 'a'.repeat(64), conversation: 'b'.repeat(64), count: 0 }
    },
  })
  const signal = AbortSignal.timeout(5000)
  const args = { account: 'fixture', target: '@recipient', pack: 'pack', thread: 'personal', run: 'turn', origin: 'owner' }
  const open = await run({ ...args, action: 'open_dm' }, signal)
  assert.equal(open.outcome, 'ok')
  const send = { ...args, action: 'send', ref: open.snapshot.elements[0].ref, text: 'Fixture message' }
  eligible = false
  const denied = await run(send, signal)
  assert.equal(denied.outcome, 'denied')
  assert.match(denied.message, /did not start the X DM.*new message directly in the Mac app/)
  assert.doesNotMatch(denied.message, /codex login/i)
  assert.deepEqual(steps, ['observe', 'open'])

  eligible = true
  const uncertain = await run(send, signal)
  assert.equal(uncertain.outcome, 'unknown')
  assert.match(uncertain.message, /delivery is unconfirmed.*Check X Chat/)
  assert.equal((await run(send, signal)).outcome, 'stale')
  assert.deepEqual(steps, ['observe', 'open', 'stage', 'send', 'readback'])
})
