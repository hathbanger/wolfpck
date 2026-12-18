import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { connect, createServer } from 'node:http2'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { iosPush, pushPayload, pushRegistrations } from '../server/apns.ts'
import { devices } from '../server/devices.ts'
import { startServer } from '../server/main.ts'

test('APNs gets private alerts and opaque links tied to the chat', () => {
  const notice = { pack: 'pack-a', thread: 'thread-b', event: 'event-c', body: 'Private reply', title: 'Private agent' }
  const { group, body } = pushPayload(notice)
  assert.equal(group.length, 64)
  assert.equal(pushPayload({ ...notice, event: 'different' }).group, group)
  assert.notEqual(pushPayload({ ...notice, thread: 'another' }).group, group)
  assert.ok(!body.includes('Private'))
  assert.deepEqual(JSON.parse(body).wolfpack, { pack: 'pack-a', thread: 'thread-b', event: 'event-c' })
})

test('APNs registrations survive restarts, move on re-pair, and expire or revoke', () => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-push-'))
  const file = join(root, 'server.sqlite')
  let now = Date.now()
  const d = devices(file, () => now)
  let registrations = pushRegistrations(file, () => now)
  try {
    const first = d.add('Phone')
    const second = d.add('Phone re-paired')
    registrations.register(first.id, 'aa', 'development')
    registrations.close()
    registrations = pushRegistrations(file, () => now)
    assert.deepEqual(registrations.active().map(row => ({ ...row })), [{ device: first.id, token: 'aa', environment: 'development' }])
    registrations.register(second.id, 'aa', 'development')
    registrations.forget({ device: second.id, token: 'old', environment: 'development' })
    assert.deepEqual(registrations.active().map(r => r.device), [second.id])
    d.revoke(second.id)
    assert.deepEqual(registrations.active(), [])
    registrations.register(first.id, 'bb', 'production')
    now += 31 * 86_400_000
    assert.deepEqual(registrations.active(), [])
  } finally {
    registrations.close()
    d.close()
    rmSync(root, { force: true, recursive: true })
  }
})

test('wolfpackd only accepts push enrollment on the authenticated device and removes it on sign-out or revoke', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-push-api-'))
  const dir = join(root, 'server')
  mkdirSync(dir)
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  writeFileSync(join(dir, 'apns-key.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  writeFileSync(join(dir, 'apns.json'), JSON.stringify({ teamId: 'DEMO123456', keyId: 'DEMO654321' }))
  const daemon = await startServer({ root, port: 0, publicPort: 0, runtime: false })
  const d = devices(join(dir, 'server.sqlite'))
  const registrations = pushRegistrations(join(dir, 'server.sqlite'))
  t.after(async () => { registrations.close(); d.close(); await daemon.close(); rmSync(root, { force: true, recursive: true }) })
  d.configure({ remote: true })
  const code = d.pairingCode('operator')
  const phone = d.pair(code.code, 'Phone')!
  const token = 'ab'.repeat(32)
  const enrollment = { token, environment: 'development' }
  const call = (path: string, method: string, access?: string, body?: object, port = daemon.port) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { ...(access ? { authorization: 'Bearer ' + access } : {}), 'content-type': 'application/json' },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(4_000),
    })
  const route = '/v1/device/push'
  assert.equal((await call(route, 'PUT', undefined, enrollment)).status, 401)
  assert.equal((await call(route, 'PUT', phone.access, enrollment, daemon.publicPort)).status, 404)
  assert.deepEqual(await (await call(route, 'GET', phone.access)).json(), { configured: true })
  assert.equal((await call(route, 'PUT', phone.access, { ...enrollment, token: 'invalid' })).status, 400)
  assert.equal((await call(route, 'PUT', phone.access, { ...enrollment, device: 'another-device' })).status, 200)
  assert.deepEqual(registrations.active().map(row => ({ ...row })), [{ device: phone.id, ...enrollment }])
  assert.equal((await call(route, 'DELETE', phone.access)).status, 200)
  assert.deepEqual(registrations.active(), [])
  assert.equal((await call(route, 'PUT', phone.access, enrollment)).status, 200)
  assert.equal((await call('/v1/devices/' + phone.id, 'DELETE', daemon.token)).status, 200)
  assert.deepEqual(registrations.active(), [])
  assert.equal((await call(route, 'PUT', phone.access, enrollment)).status, 401)
})


test('APNs provider delivers a signed and private alert for eligible live events', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-push-http2-'))
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  writeFileSync(join(root, 'apns-key.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  writeFileSync(join(root, 'apns.json'), JSON.stringify({ teamId: 'DEMO123456', keyId: 'DEMO654321' }))
  const http = createServer()
  const listening = once(http, 'listening')
  http.listen(0, '127.0.0.1')
  await listening
  const port = (http.address() as { port: number }).port
  const d = devices(join(root, 'server.sqlite'))
  const errors: string[] = []
  let authority = ''
  const push = iosPush(root, d, (event) => errors.push(event), target => {
    authority = target
    return connect('http://127.0.0.1:' + port)
  })
  t.after(() => { push.close(); d.close(); http.close(); rmSync(root, { force: true, recursive: true }) })
  const phone = d.add('Phone')
  const token = 'ab'.repeat(32)
  push.register(phone.id, token, 'development')
  const destination = { pack: 'pack-a', thread: 'thread-a', event: 'event-a', title: 'Private agent', body: 'Private message' }
  push.notify(destination) // Remote access is off.
  d.configure({ remote: true, lockdown: true })
  push.notify(destination)
  d.configure({ lockdown: false })
  push.notify({ ...destination, push: false })
  assert.equal(authority, '')
  const received = once(http, 'stream', { signal: AbortSignal.timeout(2000) })
  push.notify(destination)
  const [stream, headers] = await received
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk)
  stream.respond({ ':status': 200 })
  stream.end()
  assert.equal(authority, 'https://api.sandbox.push.apple.com')
  assert.equal(headers[':path'], '/3/device/' + token)
  assert.equal(headers['apns-topic'], 'dev.wolfpck.app')
  const [head, claims, signature] = headers.authorization.slice(7).split('.')
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'ES256', kid: 'DEMO654321' })
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url').toString()).iss, 'DEMO123456')
  assert.ok(verify('sha256', Buffer.from(head + '.' + claims), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')))
  assert.equal(Buffer.concat(chunks).toString(), pushPayload(destination).body)
  await delay(15)
  assert.deepEqual(errors, [])
})
