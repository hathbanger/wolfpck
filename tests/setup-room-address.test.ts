import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { type TestContext } from 'node:test'
import type { AgentVerifier } from '../runtime/extensions/api.ts'
import { router } from '../server/http.ts'
import { setupRoomRoutes } from '../server/setup-rooms.ts'

const base = 'https://wolfpack.example.test'
const identity = (keyId: string) => ({
  agent: 'agent-' + keyId,
  name: 'Scout',
  keyId,
  source: 'https://registry.example.test',
})

async function listen(t: TestContext, routes: ReturnType<typeof setupRoomRoutes>) {
  const server = createServer(router(routes))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/setup/${'a'.repeat(48)}`
  return (headers: Record<string, string>, body = '{"action":"read"}') => fetch(url, { method: 'POST', headers, body })
}

test('the public address accepts only a registered TAP identity', async (t) => {
  const calls: string[] = []
  const serve = (verifier?: AgentVerifier) => {
    const command = async (action: string, args: Record<string, unknown>) => {
      calls.push(action + ':' + (args.identity as { keyId: string }).keyId)
      return { state: 'open', replying: calls.length < 3, messages: [] }
    }
    return listen(
      t,
      setupRoomRoutes(command, () => base, verifier, undefined, 5000),
    )
  }
  const looseIdentity = async () => ({ ok: true as const, identity: identity('sandbox') })
  const tap = await serve({
    protocol: 'tap',
    verify: looseIdentity,
    verifyRegistered: async (request) =>
      request.headers.get('signature') === 'good' && request.url.startsWith(base)
        ? { ok: true, identity: identity('registered') }
        : { ok: false, code: 'tap_signature_missing' },
  })
  assert.equal((await tap({})).status, 401)
  assert.equal((await tap({ 'x-wolfpack-agent-key': 'k'.repeat(40) })).status, 401)
  assert.deepEqual(calls, [])
  assert.equal((await tap({ signature: 'good' }, '{"action":"build"}')).status, 400)
  assert.deepEqual(calls, [])
  const read = await tap({ signature: 'good' })
  assert.equal(read.status, 200)
  assert.equal(((await read.json()) as { replying: boolean }).replying, false)
  assert.deepEqual(new Set(calls), new Set(['hostedSetupAgent:registered']))
  assert.equal(calls.length, 3)
  for (const other of [undefined, { verify: looseIdentity }, { protocol: 'tap', verify: looseIdentity }] as (
    AgentVerifier | undefined
  )[]) {
    const closed = await serve(other)
    assert.equal((await closed({ signature: 'good', 'x-wolfpack-agent-key': 'k'.repeat(40) })).status, 503)
  }
  assert.equal(calls.length, 3)
})

test('the public address sends why a room closed with the refusal', async (t) => {
  const closed = { state: 'closed', reason: 'approved', pack: 'pack-1', error: 'This setup room has closed.' }
  const verified = async () => ({ ok: true as const, identity: identity('registered') })
  const verifier: AgentVerifier = { protocol: 'tap', verify: verified, verifyRegistered: verified }
  const routes = setupRoomRoutes(
    async () => closed,
    () => base,
    verifier,
  )
  const send = await listen(t, routes)
  const response = await send({})
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), closed)
})
