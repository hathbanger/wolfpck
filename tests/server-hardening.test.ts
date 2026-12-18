import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { apiRoutes } from '../server/api.ts'
import { router } from '../server/http.ts'
import { failureFields, redactor } from '../server/redact.ts'

test('broker failure logs keep the diagnosis and drop secrets', () => {
  const r = redactor()
  const short = 'pw-91x'
  const key = 'sk-ant-api03-' + 'Zx7'.repeat(20)
  r.remember(short)
  r.remember(key)
  const pack = crypto.randomUUID()
  const e = Object.assign(new Error(`401 from https://alice:hunter2@api.example.com/v1/x?token=abc123&k=${short} for ${key}, pack ${pack}; Authorization: Bearer ghp_${'a1'.repeat(18)} password=${short}`), { code: 'ECONNRESET' })
  const fields = failureFields('provider', e, r)
  const line = JSON.stringify(fields)
  for (const secret of [short, key, 'hunter2', 'abc123', 'ghp_', 'alice:']) assert.ok(!line.includes(secret), `${secret} leaked: ${line}`)
  assert.equal(fields.op, 'provider')
  assert.equal(fields.code, 'ECONNRESET')
  assert.match(fields.message, /^401 from https:\/\/\[redacted\]@api\.example\.com\/v1\/x\?\[redacted\]/)
  assert.ok(fields.message.includes(pack), 'ids stay for diagnosis')
  assert.equal(failureFields('provider', new DOMException('The operation was aborted due to timeout', 'TimeoutError'), r).message, 'The operation was aborted due to timeout')
  assert.equal(failureFields('verify', 'plain text', r).message, 'plain text')
})

test('/healthz reports ok only while the runtime is ready', async (t) => {
  let state: 'starting' | 'ready' | 'failed' = 'starting'
  const deps = { version: '0.0.0', started: Date.now(), health: () => state } as unknown as Parameters<typeof apiRoutes>[0]
  const server = createServer(router(apiRoutes(deps)))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/healthz`
  const check = async () => {
    const res = await fetch(url)
    return [res.status, (await res.json()).runtime]
  }
  assert.deepEqual(await check(), [503, 'starting'])
  state = 'ready'
  assert.deepEqual(await check(), [200, 'ready'])
  state = 'failed'
  assert.deepEqual(await check(), [503, 'failed'])
})
