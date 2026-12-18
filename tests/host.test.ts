import test from 'node:test'
import assert from 'node:assert/strict'
import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'

const script = join(import.meta.dirname, 'fixtures/host-child.ts')

async function start(t: test.TestContext, timeout?: number) {
  const child = fork(script, timeout ? [String(timeout)] : [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  const seen: any[] = []
  const waiting: [(m: any) => boolean, (m: any) => void][] = []
  child.on('message', (m) => {
    seen.push(m)
    for (const w of [...waiting]) if (w[0](m)) (waiting.splice(waiting.indexOf(w), 1), w[1](m))
  })
  const next = (match: (m: any) => boolean) =>
    new Promise<any>((resolve) => {
      const hit = seen.find(match)
      if (hit) resolve(hit)
      else waiting.push([match, resolve])
    })
  t.after(() => void child.kill())
  await next((m) => m.ready)
  let n = 0
  const call = async (action: string, args?: Record<string, any>) => {
    const id = 'c' + n++
    child.send({ id, action, args })
    return next((m) => m.id === id)
  }
  return { child, seen, next, call }
}

test('the fork host announces readiness and answers commands in the desktop wire format', async (t) => {
  const { seen, call } = await start(t)
  assert.deepEqual(seen[0], { ready: true })
  assert.deepEqual(await call('echo', { a: 1 }), { id: 'c0', result: { a: 1 } })
  assert.deepEqual(await call('echo'), { id: 'c1', result: {} })
})

test('command failures are reduced to safe text', async (t) => {
  const { call } = await start(t)
  assert.equal((await call('invalid', { n: 'x' })).error, 'Invalid request')
  assert.equal((await call('fail')).error, 'Nope')
  assert.equal((await call('weird')).error, 'Runtime error')
})

test('broker requests round-trip, fail, cancel and time out', async (t) => {
  const { child, next, call } = await start(t, 60)
  const answered = call('ask', { q: 'hi' })
  const request = await next((m) => m.broker && m.args?.q === 'hi')
  assert.deepEqual(request, { broker: request.broker, op: 'provider', args: { q: 'hi' } })
  child.send({ reply: request.broker, result: 'ok' })
  assert.equal((await answered).result, 'ok')

  const refused = call('ask', { q: 'no' })
  child.send({ reply: (await next((m) => m.broker && m.args?.q === 'no')).broker, error: 'Declined' })
  assert.equal((await refused).error, 'Declined')

  const aborted = call('askAbort')
  const cancel = await next((m) => m.cancelBroker)
  assert.equal(typeof cancel.cancelBroker, 'string')
  assert.equal((await aborted).error, 'Stopped')

  assert.equal((await call('ask', { q: 'slow' })).error, 'Broker timed out')
})

test('notices, resume events and shutdown reach the runtime', async (t) => {
  const { child, next, call } = await start(t)
  await call('notice', { title: 'Hello' })
  assert.deepEqual(await next((m) => m.desktopNotice), { desktopNotice: { title: 'Hello' } })
  child.send({ hostEvent: 'resume' })
  assert.equal((await call('resumed')).result, 1)
  let err = ''
  child.stderr!.on('data', (d) => (err += d))
  child.disconnect()
  const [code] = await once(child as ChildProcess, 'exit')
  assert.equal(code, 0)
  assert.equal(err, 'shutdown')
})
