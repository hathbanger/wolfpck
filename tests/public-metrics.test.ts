import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { AgentCheck, AgentVerifier } from '../runtime/extensions/api.ts'
import { Pack } from '../runtime/store.ts'
import { router } from '../server/http.ts'
import { pageRoutes, pageStore } from '../server/pages/routes.ts'
import { publicMetrics } from '../server/public-metrics.ts'
import { roomRoutes } from '../server/rooms.ts'
import { viewerAuth } from '../server/viewer-auth/routes.ts'
import { viewerAuthStore } from '../server/viewer-auth/store.ts'

test('public metrics count the verification decision once across rooms, before dispatch, and persist UTC buckets', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-public-metrics-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  let now = Date.parse('2026-03-01T23:59:30Z')
  let enabled = true
  const open = () =>
    publicMetrics(
      join(root, 'metrics.sqlite'),
      { activity: () => ({ publicHttpResponses: 17, modelCalls: 8 }), tapEnabled: () => enabled },
      () => now,
    )
  let metrics = open()
  t.after(() => metrics.close())
  const pack = new Pack(root, randomUUID(), 'Metrics fixture')
  t.after(() => pack.db.close())
  const pages = pageStore(root)
  const viewers = viewerAuthStore(root, () => Buffer.alloc(32, 1))
  t.after(() => {
    pages.close()
    viewers.close()
  })
  const origin = () => 'https://example.test'
  const auth = viewerAuth(viewers, { publicUrl: origin })
  let decision: AgentCheck = {
    ok: true,
    identity: { agent: 'private-wolf', name: 'Private Wolf', keyId: 'private-id', source: 'private-registry' },
  }
  const verifier: AgentVerifier = {
    protocol: 'tap',
    verify: async () => decision,
    verifyRegistered: async () => decision,
  }
  const command = async () => ({ ok: true })
  const routes = router([
    ...metrics.routes,
    ...roomRoutes(command, origin, verifier, metrics.record),
    ...pageRoutes(pages, origin, undefined, auth, command, verifier, metrics.record),
  ])
  const server = createServer(routes)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const room = '/v1/rooms/' + randomUUID() + '/' + randomUUID()
  const send = (path: string, signed = true) =>
    fetch(base + path, {
      method: 'POST',
      headers: signed ? { signature: 'fixture-private-value' } : {},
      body: '{}',
    })
  const read = async () => {
    const response = await fetch(base + '/v1/metrics')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('access-control-allow-origin'), '*')
    assert.match(response.headers.get('cache-control')!, /public/)
    return response.json()
  }
  assert.equal((await send(room)).status, 200)
  now += 60_000
  assert.equal((await send('/p/' + 'a'.repeat(48) + '/agent/' + 'b'.repeat(48))).status, 404)
  decision = { ok: false, code: 'tap_rejected' }
  assert.equal((await send(room)).status, 401)
  assert.equal((await send(room, false)).status, 401)
  decision = { ok: false, code: 'tap_trust_unavailable' }
  assert.equal((await send(room)).status, 503)
  delete verifier.protocol
  assert.equal((await send(room)).status, 503)
  const data = await read()
  assert.deepEqual(data.activity, { publicHttpResponses: 17, modelCalls: 8 })
  assert.deepEqual(data.tap.sinceRecording, { verified: 2, rejected: 1, unavailable: 1, unsigned: 1 })
  assert.equal(data.tap.bySurface.groupChatSeats.verified, 1)
  assert.equal(data.tap.bySurface.hostedAgentRooms.verified, 1)
  assert.equal(data.tap.verifierEnabled, true)
  assert.equal(data.tap.signedRequests, 4)
  assert.equal(data.tap.verificationRate, 2 / 3)
  assert.equal(data.tap.daily.length, 7)
  assert.equal(data.tap.hourly.length, 24)
  assert.deepEqual(data.tap.hourly[0].counts, null)
  assert.equal(data.tap.last24CompletedHours.counts.verified, 1)
  assert.equal(data.tap.last24CompletedHours.coverage, 'observed')
  assert.equal(data.tap.last24CompletedHours.observedMinutes, 1)
  assert.equal(data.tap.daily.at(-1).bySurface.hostedAgentRooms.verified, 1)
  assert.equal(data.tap.daily.at(-1).bySurface.groupChatSeats.verified, 0)
  assert.equal(data.tap.daily.at(-2).counts.verified, 1)
  assert.equal(data.tap.daily.at(-1).counts.verified, 1)
  assert.doesNotMatch(JSON.stringify(data), /private-|fixture-private-value|tap_trust_unavailable/)
  const head = await fetch(base + '/v1/metrics', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  metrics.close()
  metrics = open()
  const restored = createServer(router(metrics.routes))
  await new Promise<void>((resolve) => restored.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => restored.close(() => resolve())))
  const after = await (
    await fetch('http://127.0.0.1:' + (restored.address() as AddressInfo).port + '/v1/metrics')
  ).json()
  assert.deepEqual(after.tap, data.tap)
  const restoredUrl = 'http://127.0.0.1:' + (restored.address() as AddressInfo).port + '/v1/metrics'
  now += 3 * 3_600_000
  enabled = false
  const offline = (await (await fetch(restoredUrl)).json()).tap
  assert.equal(offline.hourly.at(-2).coverage, 'unobserved')
  assert.equal(offline.hourly.at(-2).counts, null)
  assert.equal(offline.hourly.at(-1).observedMinutes, 0)
  assert.equal(offline.hourly.at(-1).counts, null)
  now += 60_000
  enabled = true
  const quiet = (await (await fetch(restoredUrl)).json()).tap.hourly.at(-1)
  assert.equal(quiet.coverage, 'observed')
  assert.equal(quiet.observedMinutes, 1)
  assert.deepEqual(quiet.counts, { verified: 0, rejected: 0, unavailable: 0, unsigned: 0 })
})

test('wolfpackd serves metrics on its public listener without a device or TAP extension', async (t) => {
  const { wolfpackd } = await import('./fixtures/wolfpackd.ts')
  const { publicUrl } = await wolfpackd(t)
  const response = await fetch(publicUrl + '/v1/metrics')
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.equal(data.schemaVersion, 1)
  assert.equal(data.tap.verifierEnabled, false)
  assert.equal(data.tap.verificationRate, null)
  assert.deepEqual(data.tap.bySurface.groupChatSeats, { verified: 0, rejected: 0, unavailable: 0, unsigned: 0 })
  assert.equal(data.tap.hourly.at(-1).coverage, 'unobserved')
  assert.equal(data.tap.last24CompletedHours.counts, null)
})
