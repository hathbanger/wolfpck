import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { broker, brokerOps } from '../runtime/broker.ts'
import { providerRequest } from '../runtime/providers.ts'
import { withRetries } from '../runtime/provider-retry.ts'

const binding = { provider: 'openai', model: 'fixture' } as const
const body = JSON.stringify({ model: 'fixture' })
const realFetch = globalThis.fetch
const close: (() => void)[] = []
afterEach(() => {
  globalThis.fetch = realFetch
  while (close.length) close.pop()!()
})

async function provider(...replies: RequestListener[]) {
  const seen: number[] = []
  const server = createServer((req, res) => {
    const reply = replies[Math.min(seen.length, replies.length - 1)]
    seen.push(Date.now())
    reply(req, res)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  close.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  globalThis.fetch = (_input, init) => realFetch(url, init)
  return seen
}
const status =
  (code: number, text = '', headers: Record<string, string> = {}): RequestListener =>
  (_req, res) =>
    res.writeHead(code, headers).end(text)
const done = status(200, 'PASS')
const half: RequestListener = (_req, res) => {
  res.writeHead(200, { 'content-length': '100' })
  res.write('half of a reply', () => res.destroy())
}
const ask = (beforeRetry?: () => void, signal?: AbortSignal) =>
  withRetries(() => providerRequest(binding, body, 'fixture-key', signal), beforeRetry, signal, 5)

test('a brief outage or a reply dropped halfway is retried, and every retry is counted', async () => {
  const seen = await provider(status(503), half, done)
  let counted = 0
  assert.equal((await ask(() => counted++)).content, 'PASS')
  assert.equal(seen.length, 3)
  assert.equal(counted, 2)
})

test('retries stop after five attempts and keep the provider reason', async () => {
  const seen = await provider(status(429))
  await assert.rejects(
    ask(() => {}),
    /rate limit was reached/,
  )
  assert.equal(seen.length, 5)
})

test('the provider decides how long to wait, unless it asks for longer than a minute', async () => {
  const seen = await provider(status(429, '', { 'retry-after-ms': '300' }), done)
  await ask(() => {})
  assert.ok(seen[1] - seen[0] >= 295, String(seen[1] - seen[0]))
  const long = await provider(status(503, '', { 'retry-after': '3600' }), done)
  await assert.rejects(ask(() => {}))
  assert.equal(long.length, 1)
})

test('sign-in, access, quota, certificate and unknown failures are never retried', async () => {
  for (const reply of [status(401), status(403), status(402), status(400), status(429, 'insufficient_quota')]) {
    const seen = await provider(reply, done)
    await assert.rejects(ask(() => assert.fail('retried')))
    assert.equal(seen.length, 1)
  }
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } })
  }
  await assert.rejects(
    ask(() => assert.fail('retried')),
    /reach the provider/,
  )
  assert.equal(calls, 1)
})

test('a spent job allowance or a cancelled job ends the retries', async () => {
  const seen = await provider(status(503), done)
  await assert.rejects(
    ask(() => {
      throw Error('Job budget reached')
    }),
    /could not complete/,
  )
  assert.equal(seen.length, 1)
  const stopped = await provider(status(503, '', { 'retry-after': '20' }), done)
  const controller = new AbortController()
  const started = Date.now()
  setTimeout(() => controller.abort(), 100)
  await assert.rejects(
    ask(() => {}, controller.signal),
    { name: 'AbortError' },
  )
  assert.ok(Date.now() - started < 5000)
  assert.equal(stopped.length, 1)
})

test('the broker retries only for callers that count attempts', async () => {
  const run = broker(brokerOps(() => ({ value: 'fixture-key' })))
  const args = { pack: 'p', member: 'm', ref: 'r', binding, body }
  const once = await provider(status(503), done)
  await assert.rejects(run('provider', args), /could not complete/)
  assert.equal(once.length, 1)
  const twice = await provider(status(503, '', { 'retry-after-ms': '1' }), done)
  assert.equal(((await run('provider', { ...args, beforeRetry() {} })) as { content: string }).content, 'PASS')
  assert.equal(twice.length, 2)
})
