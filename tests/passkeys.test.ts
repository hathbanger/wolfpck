import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { relyingParty } from '../server/passkeys.ts'
import { wolfpackd } from './fixtures/wolfpackd.ts'

test('passkeys accept localhost and configured HTTPS subdomains, never an IP address or plain HTTP', () => {
  const domains = ['example.com']
  assert.deepEqual(relyingParty('http://localhost:4318', domains), { rpId: 'localhost', origin: 'http://localhost:4318' })
  assert.deepEqual(relyingParty('https://api.example.com', domains), { rpId: 'example.com', origin: 'https://api.example.com' })
  assert.deepEqual(relyingParty('https://example.com', domains), { rpId: 'example.com', origin: 'https://example.com' })
  for (const origin of ['http://127.0.0.1:4318', 'http://api.example.com', 'https://evilexample.com', 'https://example.com.evil.com', 'null', undefined])
    assert.equal(relyingParty(origin, domains), null, String(origin))
  assert.equal(relyingParty('https://api.example.com', []), null)
})

test('passkey sign-in refuses requests without an allowed origin and replayed or unknown flows', async (t) => {
  const s = await wolfpackd(t)
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(s.url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  let res = await post('/v1/passkeys/login/options', {})
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error, 'origin_not_allowed')
  res = await post('/v1/passkeys/login/options', {}, { origin: 'http://127.0.0.1:1' })
  assert.equal(res.status, 400)
  res = await post('/v1/passkeys/login/verify', { flow: 'nope', response: {} }, { origin: 'http://localhost:1' })
  assert.equal(res.status, 401)
  assert.equal((await res.json()).error, 'flow_expired')
  res = await post('/v1/passkeys/register/options', {}, { origin: 'http://localhost:1' })
  assert.equal(res.status, 401)
  const list = await fetch(s.url + '/v1/passkeys', { headers: { authorization: 'Bearer ' + s.token } })
  assert.deepEqual(await list.json(), [])
})

const launch = () => chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }))
const browser = await launch().then((b) => b.close().then(() => true), () => false)
test('an owner registers a passkey, signs a new browser in with it, and revoking it signs that browser out', { skip: !browser && 'Chromium is not installed' }, async (t) => {
  const s = await wolfpackd(t)
  const origin = s.url.replace('127.0.0.1', 'localhost')
  const b = await launch()
  t.after(() => b.close())
  const page = await (await b.newContext()).newPage()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
  await page.goto(origin + '/healthz')

  const call = (path: string, body: unknown, token?: string) =>
    page.evaluate(async ({ path, body, token }) => {
      const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) }, body: JSON.stringify(body) })
      return { status: res.status, body: await res.json() }
    }, { path, body, token })

  const options = await call('/v1/passkeys/register/options', { name: 'Owner laptop', role: 'operator' }, s.token)
  assert.equal(options.status, 200, JSON.stringify(options.body))
  assert.equal(options.body.options.rp.id, 'localhost')
  const credential = await page.evaluate(async (json) => {
    const created = (await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(json) })) as PublicKeyCredential
    return created.toJSON()
  }, options.body.options)
  const registered = await call('/v1/passkeys/register/verify', { flow: options.body.flow, response: credential }, s.token)
  assert.equal(registered.status, 200, JSON.stringify(registered.body))
  assert.equal(registered.body.role, 'operator')
  assert.equal(registered.body.rpId, 'localhost')
  const replayRegistration = await call('/v1/passkeys/register/verify', { flow: options.body.flow, response: credential }, s.token)
  assert.equal(replayRegistration.status, 400)

  const signIn = async () => {
    const login = await call('/v1/passkeys/login/options', {})
    assert.equal(login.status, 200, JSON.stringify(login.body))
    const assertion = await page.evaluate(async (json) => {
      const got = (await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(json) })) as PublicKeyCredential
      return got.toJSON()
    }, login.body.options)
    return { flow: login.body.flow, assertion, result: await call('/v1/passkeys/login/verify', { flow: login.body.flow, response: assertion, name: 'Phone browser' }) }
  }
  const first = await signIn()
  assert.equal(first.result.status, 200, JSON.stringify(first.result.body))
  assert.equal(first.result.body.role, 'operator')
  assert.equal(first.result.body.name, 'Phone browser')
  assert.ok(first.result.body.refresh)
  assert.equal(first.result.body.token, undefined)
  const session = await page.evaluate(async (token) => (await fetch('/v1/session', { headers: { authorization: 'Bearer ' + token } })).json(), first.result.body.access)
  assert.equal(session.device.role, 'operator')
  assert.equal(session.device.control, false)

  const replay = await call('/v1/passkeys/login/verify', { flow: first.flow, response: first.assertion, name: 'Replay' })
  assert.equal(replay.status, 401)
  assert.equal(replay.body.error, 'flow_expired')
  const second = await signIn()
  assert.equal(second.result.status, 200, JSON.stringify(second.result.body))

  const revoke = await fetch(s.url + '/v1/passkeys/' + registered.body.id, { method: 'DELETE', headers: { authorization: 'Bearer ' + s.token } })
  assert.equal(revoke.status, 200)
  assert.deepEqual(new Set((await revoke.json()).devices), new Set([first.result.body.id, second.result.body.id]))
  const after = await page.evaluate(async (token) => (await fetch('/v1/session', { headers: { authorization: 'Bearer ' + token } })).status, first.result.body.access)
  assert.equal(after, 401)
  const refused = await signIn()
  assert.equal(refused.result.status, 401)
  assert.equal(refused.result.body.error, 'passkey_unknown')

  const audit = await (await fetch(s.url + '/v1/audit', { headers: { authorization: 'Bearer ' + s.token } })).json()
  assert.equal(audit.verified.ok, true)
  const events = audit.entries.map((e: { event: string }) => e.event)
  assert.equal(events.filter((e: string) => e === 'passkey.register').length, 1)
  assert.equal(audit.entries.filter((e: { event: string; detail: Record<string, unknown> }) => e.event === 'device.paired' && e.detail.passkey === registered.body.id).length, 2)
  assert.equal(events.filter((e: string) => e === 'passkey.revoke').length, 1)
  assert.deepEqual(audit.entries.filter((e: { event: string }) => e.event === 'passkey.failed').map((e: { detail: { error: string } }) => e.detail.error), ['flow_expired', 'passkey_unknown'])
})

test('a paired device adds its own passkey at its role, sign-in offers only this server’s passkeys, and revoking the device revokes them', { skip: !browser && 'Chromium is not installed' }, async (t) => {
  const s = await wolfpackd(t)
  const origin = s.url.replace('127.0.0.1', 'localhost')
  const b = await launch()
  t.after(() => b.close())
  const page = await (await b.newContext()).newPage()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
  await page.goto(origin + '/healthz')
  const call = (path: string, body: unknown, token?: string) =>
    page.evaluate(async ({ path, body, token }) => {
      const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) }, body: JSON.stringify(body) })
      return { status: res.status, body: await res.json() }
    }, { path, body, token })
  const create = (json: unknown) => page.evaluate(async (json) =>
    ((await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(json as PublicKeyCredentialCreationOptionsJSON) })) as PublicKeyCredential).toJSON(), json)

  const code = await call('/v1/pairing-codes', { role: 'operator' }, s.token)
  const phone = await call('/v1/pair', { code: code.body.code, name: 'Phone' })
  assert.equal(phone.body.role, 'operator')
  assert.equal((await call('/v1/passkeys/register/options', { role: 'admin' }, phone.body.access)).status, 403)
  const options = await call('/v1/passkeys/register/options', { name: 'My phone' }, phone.body.access)
  assert.equal(options.status, 200, JSON.stringify(options.body))
  const registered = await call('/v1/passkeys/register/verify', { flow: options.body.flow, response: await create(options.body.options) }, phone.body.access)
  assert.equal(registered.status, 200, JSON.stringify(registered.body))
  assert.equal(registered.body.role, 'operator')

  const stale = await call('/v1/passkeys/register/options', { name: 'Never finished' }, s.token)
  await create({ ...stale.body.options, excludeCredentials: [] })

  const login = await call('/v1/passkeys/login/options', {})
  assert.deepEqual(login.body.options.allowCredentials.map((c: { id: string }) => c.id), [registered.body.id])
  const assertion = await page.evaluate(async (json) =>
    ((await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(json) })) as PublicKeyCredential).toJSON(), login.body.options)
  const signed = await call('/v1/passkeys/login/verify', { flow: login.body.flow, response: assertion, name: 'Phone again' })
  assert.equal(signed.status, 200, JSON.stringify(signed.body))
  assert.equal(signed.body.role, 'operator')

  const revoke = await fetch(`${s.url}/v1/devices/${phone.body.id}`, { method: 'DELETE', headers: { authorization: 'Bearer ' + s.token } })
  assert.equal(revoke.status, 200)
  const list = await (await fetch(s.url + '/v1/passkeys', { headers: { authorization: 'Bearer ' + s.token } })).json()
  assert.ok(list.find((k: { id: string; revoked: number | null }) => k.id === registered.body.id).revoked)
  const after = await page.evaluate(async (token) => (await fetch('/v1/session', { headers: { authorization: 'Bearer ' + token } })).status, signed.body.access)
  assert.equal(after, 401, 'a device signed in with the revoked device’s passkey loses access too')
})
