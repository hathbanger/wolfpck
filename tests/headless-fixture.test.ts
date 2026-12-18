import test from 'node:test'
import assert from 'node:assert/strict'
import { forkRuntime, type BrokerReply } from './fixtures/headless.ts'

const entry = new URL('./fixtures/headless-protocol-child.ts', import.meta.url)

test('the headless fixture correlates commands and scripts broker replies by operation', { timeout: 5000 }, async (t) => {
  const deferred = Promise.withResolvers<(response: BrokerReply) => void>()
  const runtime = forkRuntime('4000', {
    provider(args, reply) {
      if (args.q === 'defer') deferred.resolve(reply)
      else reply({ error: `Rejected ${args.q}` })
    },
  }, { entry })
  t.after(() => runtime.close())
  await runtime.ready

  const pending = runtime.call('ask', { q: 'defer' })
  const reply = await deferred.promise
  assert.deepEqual(await runtime.call('echo', { number: 2 }), { number: 2 })
  await assert.rejects(runtime.call('ask', { q: 'now' }), /Rejected now/)
  reply({ result: 'later' })
  assert.equal(await pending, 'later')
})
