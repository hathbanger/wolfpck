const assert = require('node:assert/strict')
const { test } = require('node:test')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { origin, pairedProfile, deviceConnection } = require('../desktop/pairing.cjs')
const url = 'https://wolfpack.example'
const token = 't'.repeat(43) // synthetic

test('pairing only accepts HTTPS origins or HTTP loopback and rejects ambiguous URLs', () => {
  assert.equal(origin(url + '/'), url)
  assert.equal(origin('http://127.0.0.1:4318'), 'http://127.0.0.1:4318')
  for (const invalid of ['http://wolfpack.example', url + '/path', url + '?', url + '#', 'https://a:b@host', 'file:///etc', 'https://host\\bad']) {
    assert.throws(() => origin(invalid), /Enter an HTTPS server URL/)
  }
})

test('pairing persists only sealed bytes, retains remote selection when locked, and forgets it explicitly', async t => {
  const root = mkdtempSync(join(process.cwd(), '.pairing-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let available = false
  const storage = { isEncryptionAvailable: () => available, encryptString: value => {
    assert.equal(value, token)
    return Buffer.from('sealed-test-value')
  }, decryptString: value => {
    assert.equal(value.toString(), 'sealed-test-value')
    return token
  } }
  const profile = pairedProfile(root, storage)
  const file = join(root, 'desktop-server.json')
  const fetch = t.mock.method(globalThis, 'fetch', async (address, options) => {
    assert.equal(address, url + '/v1/pair')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.authorization, undefined)
    return Response.json({ id: 'synthetic', token })
  })
  assert.equal(profile.load(), null)
  await assert.rejects(profile.pair(url, 'ABCD-EFGH', new AbortController().signal), /Secure credential storage/)
  assert.equal(fetch.mock.callCount(), 0)
  available = true
  await profile.pair(url, 'ABCD-EFGH', new AbortController().signal)
  assert.equal(readFileSync(file, 'utf8').includes(token), false)
  assert.deepEqual(profile.load(), { url, token })
  const cursor = profile.noticeCursor({ url, token })
  assert.equal(cursor.read(), undefined)
  assert.equal(profile.noticeCursor({ url, token }, true).read(), undefined)
  cursor.write('123456789abc.9')
  assert.equal(pairedProfile(root, storage).noticeCursor({ url, token }).read(), '123456789abc.9')
  assert.equal(profile.noticeCursor({ url, token: 'x'.repeat(43) }).read(), undefined)
  const managedCursor = profile.noticeCursor({ url, token }, true)
  managedCursor.write('123456789abc.3')
  assert.equal(cursor.read(), '123456789abc.9')
  assert.equal(managedCursor.read(), '123456789abc.3')
  available = false
  assert.deepEqual(profile.load(), { url })
  profile.invalidated(url)
  assert.equal(cursor.read(), undefined)
  available = true
  assert.deepEqual(profile.load(), { url })
  writeFileSync(file, '!')
  assert.deepEqual(profile.load(), { url: '' })
  profile.clear()
  assert.equal(profile.load(), null)
})

test('rotating pairing keeps only a sealed refresh credential and fences an interrupted rotation', async t => {
  const root = mkdtempSync(join(process.cwd(), '.pairing-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = '11111111-2222-4333-8444-555555555555'
  const refresh = 'r'.repeat(43)
  const nextRefresh = 's'.repeat(43)
  const access = 'a'.repeat(43)
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value.split('').reverse().join('')),
    decryptString: value => value.toString().split('').reverse().join(''),
  }
  const profile = pairedProfile(root, storage)
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id, token, access, refresh, expiresIn: 900 }))
  const paired = await profile.pair(url, 'ABCD-EFGH', new AbortController().signal)
  assert.deepEqual(paired, { url, id, token: access, refresh })
  const file = join(root, 'desktop-server.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  assert(!JSON.stringify(record).includes(access))
  assert(!JSON.stringify(record).includes(refresh))
  assert.deepEqual(JSON.parse(storage.decryptString(Buffer.from(record.sealed, 'base64'))), { id, refresh })
  profile.noticeCursor(paired).write('123456789abc.9')
  assert.deepEqual(profile.load(), { url, id, refresh })
  profile.refreshPending({ url, id })
  assert.deepEqual(pairedProfile(root, storage).load(), { url })
  assert.throws(() => profile.refreshPending({ url, id }), /unavailable/)
  profile.finishRefresh({ url, id, refresh: nextRefresh })
  assert.deepEqual(profile.load(), { url, id, refresh: nextRefresh })
  assert.equal(profile.noticeCursor(profile.load()).read(), '123456789abc.9')
  profile.refreshPending({ url, id })
  profile.clear()
  assert.throws(() => profile.finishRefresh({ url, id, refresh }), /ENOENT/)
  assert.equal(profile.load(), null)
})

test('expired commands share one rotation and the next event connection uses its access token and cursor', async t => {
  const id = '11111111-2222-4333-8444-555555555555'
  const refresh = 'r'.repeat(43)
  const nextRefresh = 's'.repeat(43)
  const nextToken = 'n'.repeat(43)
  const cursorId = '123456789abc.9'
  const cursors = []
  const refreshWrites = []
  const commands = []
  let streams = 0, refreshes = 0, stream
  let finishRotation
  const release = new Promise(resolve => { finishRotation = resolve })
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const bearer = options.headers.authorization
    if (address.endsWith('/v1/devices/refresh')) {
      refreshes++
      assert.equal(bearer, undefined)
      assert.deepEqual(JSON.parse(options.body), { refresh })
      await release
      return Response.json({ access: nextToken, refresh: nextRefresh, expiresIn: 900 })
    }
    if (address.endsWith('/v1/session')) return Response.json({ device: { id, role: 'operator' } })
    if (address.endsWith('/v1/events')) {
      streams++
      if (streams === 1) assert.equal(bearer, 'Bearer ' + token)
      else assert.equal(bearer, 'Bearer ' + nextToken)
      cursors.push(options.headers['last-event-id'])
      return new Response(new ReadableStream({ start(controller) {
        let closed = false
        stream = { close() { if (!closed) { closed = true; controller.close() } } }
        options.signal.addEventListener('abort', stream.close, { once: true })
        controller.enqueue(new TextEncoder().encode('id: ' + cursorId + '\ndata: {"type":"hello"}\n\n'))
      } }), { headers: { 'content-type': 'text/event-stream' } })
    }
    commands.push({ bearer, request: JSON.parse(options.body) })
    if (bearer === 'Bearer ' + token) return Response.json({ error: 'token_expired' }, { status: 401 })
    assert.equal(bearer, 'Bearer ' + nextToken)
    return Response.json({ result: 'ok' })
  })
  const device = deviceConnection({ url, id, token, refresh }, () => assert.fail('Unexpected revocation'), undefined, {
    refreshPending(value) { refreshWrites.push(value) },
    finishRefresh(value) { refreshWrites.push(value) },
  })
  t.after(() => { device.stop(); finishRotation() })
  for (let i = 0; !device.connected && i < 20; i++) await sleep(10)
  assert.equal(device.role, 'operator')
  const calls = [device.command('packs', { request: 1 }), device.command('packs', { request: 2 })]
  const result = Promise.all(calls)
  for (let i = 0; commands.length < 2 && i < 20; i++) await sleep(10)
  assert.equal(commands.length, 2)
  assert.equal(refreshes, 1)
  finishRotation()
  assert.deepEqual(await result, ['ok', 'ok'])
  assert.equal(refreshes, 1)
  assert.deepEqual(refreshWrites, [{ url, id }, { url, id, refresh: nextRefresh }])
  assert.deepEqual(commands.slice(2).map(call => call.request.args.request).sort(), [1, 2])
  stream.close()
  for (let i = 0; streams < 2 && i < 30; i++) await sleep(100)
  assert.deepEqual(cursors, [undefined, cursorId])
  assert.equal(refreshes, 1)
})

test('ordinary connection retries offline, never requests control or broker routes, and stops on 401', async t => {
  let revoked = 0, calls = [], available = false
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    assert.equal(options.redirect, 'error')
    calls.push(address)
    if (address.endsWith('/v1/events')) {
      if (!available) throw Error('offline')
      const eventStream = new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"hello"}\n\n'))
        options.signal.addEventListener('abort', () => controller.close(), { once: true })
      } })
      return new Response(eventStream, { headers: { 'content-type': 'text/event-stream' } })
    }
    if (address.endsWith('/v1/session')) return Response.json({ device: { role: 'viewer' } })
    return Response.json({}, { status: 401 })
  })
  const device = deviceConnection({ url, token }, () => revoked++)
  t.after(() => device.stop())
  await sleep(0)
  assert.equal(device.state, 'offline')
  assert.equal(revoked, 0)
  await assert.rejects(device.command('appsOpen', {}), /Unavailable with a paired device/)
  await assert.rejects(device.command('packs', {}), /not connected/)
  assert.equal(calls.length, 1)
  available = true
  for (let i = 0; device.state !== 'connected' && i < 30; i++) await sleep(100)
  assert.equal(device.state, 'connected')
  await assert.rejects(device.command('packs', {}), /Pair this device again/)
  assert.equal(device.state, 'pairing')
  assert.equal(revoked, 1)
  assert.deepEqual(calls, [url + '/v1/events', url + '/v1/events', url + '/v1/session', url + '/v1/command'])
})

test('paired events forward snapshot changes and resync after reconnect', async t => {
  const updates = []
  const encode = new TextEncoder()
  let connections = 0
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    if (address === url + '/v1/session') return Response.json({ device: { role: 'admin' } })
    assert.equal(address, url + '/v1/events')
    assert.equal(options.headers.authorization, 'Bearer ' + token)
    const rev = ++connections
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(encode.encode('id: boot.0\ndata: {"type":"hello"}\n\ndata: {"type":"cha'))
      controller.enqueue(encode.encode(`nged","pack":"example","rev":${rev}}\n\ndata: {"type":"broker"}\n\n`))
      if (rev === 1) controller.close()
      else options.signal.addEventListener('abort', () => controller.close(), { once: true })
    } }), { headers: { 'content-type': 'text/event-stream' } })
  })
  const device = deviceConnection({ url, token }, () => assert.fail('Unexpected revocation'), update => updates.push(update))
  t.after(() => device.stop())
  for (let i = 0; connections < 2 && i < 30; i++) await sleep(100)
  assert.equal(connections, 2)
  assert.deepEqual(updates, [{ resync: true }, { pack: 'example', rev: 1 }, { resync: true }, { pack: 'example', rev: 2 }])
})

test('a reopened paired client resumes notices from its own saved cursor', async t => {
  const boot = '123456789abc'
  let saved
  const cursor = { read:() => saved, write:id => { saved = id } }
  let client
  t.after(() => client?.stop())
  const requests = []
  const delivered = []
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    if (address === url + '/v1/session') return Response.json({ device: { role: 'admin' } })
    assert.equal(address, url + '/v1/events')
    const latest = options.headers['last-event-id']
    requests.push(latest)
    const notice = JSON.stringify({type:'notice', notice:{event:'reply while closed'}})
    return new Response(new ReadableStream({ start(controller) {
      const initial = 'id: '+boot+'.1\ndata: {"type":"hello"}\n\n'
      controller.enqueue(new TextEncoder().encode(latest ? initial + 'id: '+boot+'.2\ndata: '+notice+'\n\n' : initial))
      options.signal.addEventListener('abort', () => controller.close(), { once:true })
    } }), {headers:{'content-type':'text/event-stream'}})
  })
  const connect = () => deviceConnection({url, token}, () => assert.fail('Unexpected revocation'), undefined, {
    cursor,
    deliver:notice => delivered.push(notice.event),
  })
  client = connect()
  for (let i=0; i<20 && saved !== boot+'.1'; i++) await sleep(25)
  assert.equal(saved, boot+'.1')
  client.stop()
  client = connect()
  for (let i=0; i<20 && !delivered.length; i++) await sleep(25)
  assert.deepEqual(requests,[undefined,boot+'.1'])
  assert.deepEqual(delivered,['reply while closed'])
  assert.equal(saved,boot+'.2')
})


test('paired Command Center rechecks roles without reconnecting and drops stale or unknown authority', async t => {
  let value = 'admin', commandCalls = 0, sessionCalls = 0, connected = 0
  let sessionUnavailable = false
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    if (address.endsWith('/v1/session')) {
      sessionCalls++
      return sessionUnavailable ? Response.json({}, {status: 503}) : Response.json({ device: { role: value } })
    }
    if (address.endsWith('/v1/events')) {
      connected++
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"hello"}\n\n'))
        options.signal.addEventListener('abort', () => controller.close(), { once: true })
      } }), { headers: { 'content-type': 'text/event-stream' } })
    }
    commandCalls++
    return Response.json({ error: `This device's role (${value}) cannot run commandCenter` }, { status: 403 })
  })
  const device = deviceConnection({ url, token }, () => assert.fail('Unexpected revocation'))
  t.after(() => device.stop())
  for (let i = 0; !device.connected && i < 20; i++) await sleep(10)
  assert.equal(device.role, 'admin', 'startup exposes a verified role to initial navigation')
  value = 'operator'
  assert.deepEqual(await Promise.all([device.refreshRole(), device.refreshRole()]), ['operator', 'operator'])
  assert.equal(sessionCalls, 2, 'overlapping refreshes share one session request')
  value = 'viewer'
  await assert.rejects(device.command('commandCenter', {}), /Command Center access changed/)
  assert.equal(commandCalls, 1, 'a command racing the downgrade is not replayed')
  assert.equal(device.role, 'viewer')
  value = 'future-role'
  assert.equal(await device.refreshRole(), undefined)
  assert.equal(device.role, undefined)
  value = 'admin'
  assert.equal(await device.refreshRole(), 'admin')
  sessionUnavailable = true
  assert.equal(await device.refreshRole(), undefined)
  assert.equal(device.role, undefined)
  assert.equal(device.connected, true)
  assert.equal(connected, 1)
})
