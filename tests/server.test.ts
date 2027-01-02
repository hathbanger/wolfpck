import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { request, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { broker } from '../runtime/broker.ts'
import { runtimeCommands, shellCommands } from '../runtime/command-surface.ts'
import { dispatchWatch, manageWatches } from '../runtime/github-watches.ts'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { devices } from '../server/devices.ts'
import { audit } from '../server/audit.ts'
import { limiter } from '../server/limits.ts'
import { mayRun, operatorCommands, readCommands } from '../server/roles.ts'
import { DatabaseSync } from 'node:sqlite'
import { eventHub } from '../server/events.ts'
import { exclusiveLock } from '../server/lock.ts'
import { supervisorStdout } from '../server/launch-agent.ts'
import { desktopRelay } from '../server/relay.ts'
import { exited, launch, serverEnv, wolfpackd } from './fixtures/wolfpackd.ts'
import { tempDir } from './fixtures/pack.ts'

const repo = join(import.meta.dirname, '..')

const env = serverEnv

test('wolfpackd compresses large snapshots for gzip clients and keeps conditional replies small', { timeout: 15000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-snapshot-gzip-'))
  const pack = new Pack(join(root, 'packs'), crypto.randomUUID(), 'Snapshot transport')
  const thread = pack.agent('Fixture agent', 'Fixture', 'F', { provider: 'ollama', model: 'fixture' })
  for (let index = 0; index < 12; index++)
    pack.event(thread, null, 'owner', 'text', { text: ('Example transcript ' + index + '\n').repeat(550) })
  const packId = pack.id
  pack.db.close()
  const server = launch(root)
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  const { port } = await server.listening
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()

  function snapshot(encoding: string, rev?: number) {
    return new Promise<{ headers: import('node:http').IncomingHttpHeaders, body: Buffer }>((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port, path: '/v1/command', method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'accept-encoding': encoding },
      }, async res => {
        try {
          assert.equal(res.statusCode, 200)
          const chunks: Buffer[] = []
          for await (const chunk of res) chunks.push(chunk)
          resolve({ headers: res.headers, body: Buffer.concat(chunks) })
        } catch (error) {
          reject(error)
        }
      })
      req.once('error', reject)
      req.setTimeout(4000, () => req.destroy(new Error('Snapshot request timed out')))
      req.end(JSON.stringify({ action: 'snapshot', args: { pack: packId, rev } }))
    })
  }

  // The first resident check ends shortly after startup and changes the snapshot. Compare two taken after it.
  while (!JSON.parse((await snapshot('identity')).body.toString()).result.resident.checked)
    await new Promise(resolve => setTimeout(resolve, 50))
  const plain = await snapshot('gzip;q=0, *;q=1')
  const compressed = await snapshot('br, gzip')
  assert.equal(plain.headers['content-encoding'], undefined)
  assert.equal(compressed.headers['content-encoding'], 'gzip')
  assert.equal(compressed.headers.vary, 'Accept-Encoding')
  assert.equal(compressed.headers['cache-control'], 'no-store')
  assert.ok(compressed.body.length < plain.body.length / 2)
  assert.deepEqual(gunzipSync(compressed.body), plain.body)
  const { result } = JSON.parse(plain.body.toString())
  const same = await snapshot('gzip', result.rev)
  assert.equal(same.headers['content-encoding'], undefined)
  assert.deepEqual(JSON.parse(same.body.toString()), { result: { unchanged: true, rev: result.rev } })
})

test('wolfpackd stdout and wolfpackctl logs expose only safe lifecycle and failure fields', { timeout: 15000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-log-'))
  const body = 'synthetic-private-message'
  const rejectedCredential = 'synthetic-authorization-value'
  const childMessage = 'synthetic-child-output'
  // The daemon uses its real runtime scope. Inject one harmless child there
  // without depending on an installed provider or a signed-in account.
  const fixture = `
    import { spawn } from 'node:child_process';
    import { RuntimeChildren, runtimeChild } from ${JSON.stringify(pathToFileURL(join(repo, 'runtime/runtime-children.ts')).href)};
    const run = RuntimeChildren.prototype.run;
    let injected = false;
    RuntimeChildren.prototype.run = function (start) {
      return run.call(this, () => {
        // Runtime commands re-enter this scope. Only startup gets a fixture child.
        if (!injected) {
          injected = true;
          runtimeChild(() => ({ child: spawn(process.execPath, ['-e', ${JSON.stringify(`console.log(${JSON.stringify(childMessage)}); process.exit(23)`)}], { env: {}, stdio: ['ignore', 'pipe', 'ignore'] }) }));
        }
        return start();
      });
    };
  `
  const server = launch(root, { ...serverEnv, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(fixture)}` })
  t.after(async () => {
    if (server.child.exitCode === null && server.child.signalCode === null) {
      server.child.kill('SIGKILL')
      await exited(server.child)
    }
    rmSync(root, { recursive: true, force: true })
  })
  let stdout = ''
  server.child.stdout!.on('data', chunk => (stdout += chunk))
  const { port } = await server.listening
  const base = `http://127.0.0.1:${port}`
  const signal = AbortSignal.timeout(5000)
  const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const command = async (credential: string, action: string, args: unknown) => {
    const reply = await fetch(base + '/v1/command', {
      method: 'POST', signal,
      headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' },
      body: JSON.stringify({ action, args }),
    })
    await reply.arrayBuffer()
    return reply.status
  }
  while (!stdout.includes('"event":"ready"')) await once(server.child.stdout!, 'data', { signal })
  const health = await fetch(base + '/healthz', { signal })
  assert.equal(health.status, 200)
  await health.arrayBuffer()
  assert.equal(await command(rejectedCredential, 'message', { text: body }), 401)
  assert.equal(await command(control, body, { text: body }), 403)
  assert.equal(await command(control, 'snapshot', { pack: body }), 400)
  assert.equal(await command(control, 'packs', {}), 200)

  while (!stdout.includes('"event":"runtime.child.exit","code":23}')) {
    await once(server.child.stdout!, 'data', { signal })
  }
  server.child.kill('SIGTERM')
  assert.equal(await exited(server.child), 0)
  if (!server.child.stdout!.readableEnded) await once(server.child.stdout!, 'end', { signal })
  const records = stdout.trim().split('\n').map(line => JSON.parse(line))
  for (const { at } of records) assert.equal(new Date(at).toISOString(), at)
  assert.equal(records[0].event, 'start')
  assert.ok(records.findIndex(row => row.event === 'listening') < records.findIndex(row => row.event === 'ready'))
  assert.deepEqual(records.filter(row => row.event !== 'runtime.child.exit').map(({ at, ...row }) => row), [
    { event: 'start' },
    { event: 'runtime.start', pid: server.child.pid },
    { event: 'listening', port, publicPort: (await server.listening).publicPort },
    { event: 'ready' },
    { event: 'auth.failed', status: 401 },
    { event: 'command.failed', status: 403 },
    { event: 'command.failed', status: 400 },
    { event: 'stopping' },
  ])
  const childExits = records.filter(row => row.event === 'runtime.child.exit')
  assert.equal(childExits.filter(row => row.code === 23).length, 1)
  for (const { at, ...row } of childExits) {
    assert.deepEqual(Object.keys(row).sort(), ['code', 'event'])
    assert.ok(row.code === null || Number.isSafeInteger(row.code))
  }

  writeFileSync(supervisorStdout(root), stdout)
  const ctl = (...args: string[]) => execFileSync(process.execPath,
    [join(repo, 'server/ctl.ts'), '--root', root, 'logs', ...args], { encoding: 'utf8', timeout: 5000 })
  const text = ctl()
  const json = ctl('--json')
  const visible = records.filter(row => row.event !== 'stopping' && row.event !== 'runtime.start')
  assert.deepEqual(json.trim().split('\n').map(line => JSON.parse(line)),
    visible.map(({ port, publicPort, ...record }) => record))
  assert.deepEqual(text.trim().split('\n'), visible.map(row => `${row.at} ${row.event}`))
  for (const output of [stdout, text, json]) {
    for (const secret of [control, rejectedCredential, body, childMessage, serverEnv.WOLFPACK_MASTER_KEY]) {
      assert.ok(!output.includes(secret), 'private input must not appear in logs')
    }
  }
})

test('wolfpackd serves authenticated commands, pairing, interviews and a clean single-writer lifecycle', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpackd-'))
  const server = launch(root)
  t.after(() => {
    server.child.kill('SIGKILL')
    rmSync(root, { recursive: true, force: true })
  })
  const { port, publicPort } = await server.listening
  const api = `http://127.0.0.1:${port}`
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const call = (path: string, body?: unknown, auth = token, method = body === undefined ? 'GET' : 'POST') =>
    fetch(api + path, {
      method,
      headers: { ...(auth ? { authorization: 'Bearer ' + auth } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  const health = await (await call('/healthz', undefined, '')).json()
  assert.equal(health.ok, true)
  assert.equal(typeof health.lagMs, 'number')
  assert.equal((await call('/v1/perf', undefined, '')).status, 401)
  const perf = await (await call('/v1/perf')).json()
  assert.equal(perf.runtime, 'ready')
  assert.equal(typeof perf.gauges['process.event_loop.delay_p99'], 'number')
  assert.ok(Array.isArray(perf.commands))
  assert.ok(Array.isArray(perf.failing))
  assert.ok(Array.isArray(perf.slowQueries))
  assert.equal((await call('/v1/command', { action: 'packs' }, '')).status, 401)
  assert.equal((await call('/v1/command', { action: 'packs' }, 'wrong')).status, 401)
  assert.equal((await call('/v1/command', { action: 'secretStored', args: {} })).status, 403)
  assert.equal((await call('/v1/command', { action: 'appsList', args: {} })).status, 403)
  assert.equal((await call('/v1/desktop/command', { action: 'appsList', args: {} })).status, 400)
  assert.equal((await call('/v1/desktop/command', { action: 'packs', args: {} })).status, 403)
  const packs = await call('/v1/command', { action: 'packs', args: {} })
  assert.deepEqual(await packs.json(), { result: [] })
  const invalid = await call('/v1/command', { action: 'snapshot', args: { pack: 'not-a-pack' } })
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).error, 'Invalid request')
  assert.equal((await call('/v1/nothing')).status, 404)
  assert.equal((await call('/v1/command')).status, 405)

  const saved = await call('/v1/secrets', { pack: crypto.randomUUID(), id: crypto.randomUUID(), value: 'x' })
  assert.equal(saved.status, 400)
  assert.match((await saved.json()).error, /Secure save unavailable/)

  const envKeys = async (body: unknown) => {
    const res = await call('/v1/secrets/env', body)
    return [res.status, (await res.json()).error]
  }
  assert.deepEqual(await envKeys({ action: 'scan', pack: 'x', id: crypto.randomUUID() }), [400, 'Select a Pack.'])
  assert.deepEqual(await envKeys({ action: 'scan', pack: crypto.randomUUID(), id: 'x' }), [400, 'Select a credential request.'])
  assert.equal((await envKeys({ action: 'validate', pack: crypto.randomUUID(), id: crypto.randomUUID() }))[0], 400)

  const events = await call('/v1/events')
  const reader = events.body!.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"hello"/)
  await reader.cancel()

  assert.equal((await call('/v1/pair', { code: 'AAAA-AAAA', name: 'Phone' }, '')).status, 403)
  const { code } = await (await call('/v1/pairing-codes', {})).json()
  const phone = await (await call('/v1/pair', { code, name: 'Phone' }, '')).json()
  assert.equal((await call('/v1/session', undefined, '')).status, 401)
  assert.equal((await call('/v1/session', undefined, phone.token)).status, 200)
  assert.equal((await call('/v1/pairing-codes', {}, phone.token)).status, 403)
  assert.equal((await call('/v1/devices', undefined, phone.token)).status, 403)
  assert.equal((await call(`/v1/devices/${phone.id}`, undefined, phone.token, 'DELETE')).status, 403)
  assert.equal((await call('/v1/broker/00000000-0000-0000-0000-000000000000', {}, phone.token)).status, 403)
  assert.equal((await call('/v1/secrets/env', { action: 'list' }, phone.token)).status, 403)
  assert.equal((await call('/v1/command', { action: 'packs', args: {} }, phone.token)).status, 200)
  assert.equal((await call('/v1/command', { action: 'appsList', args: {} }, phone.token)).status, 403)
  assert.equal((await call('/v1/desktop/command', { action: 'appsList', args: {} }, phone.token)).status, 403)
  const localProof = { action: 'reviewProof', args: { pack: crypto.randomUUID(), proof: {} } }
  assert.equal((await call('/v1/command', localProof, phone.token)).status, 403)
  assert.equal((await call('/v1/desktop/command', localProof, phone.token)).status, 403)
  assert.equal((await call('/v1/desktop/command', localProof)).status, 400)
  assert.equal((await call('/v1/pair', { code, name: 'Again' }, '')).status, 403, 'a pairing code works once')
  const listed = await (await call('/v1/devices')).json()
  assert.deepEqual(listed.map((d: any) => d.name).sort(), ['Phone', 'wolfpackctl'])
  const pairedEvents = await fetch(api + '/v1/events', {
    headers: { authorization: 'Bearer ' + phone.token },
    signal: AbortSignal.timeout(3_000),
  })
  const pairedReader = pairedEvents.body!.getReader()
  try {
    assert.match(new TextDecoder().decode((await pairedReader.read()).value), /"type":"hello"/)
    assert.equal((await call(`/v1/devices/${phone.id}`, undefined, token, 'DELETE')).status, 200)
    assert.equal((await pairedReader.read()).done, true, 'revoking a device ends its open stream')
  } finally {
    await pairedReader.cancel().catch(() => {})
  }
  assert.equal((await call('/v1/command', { action: 'packs', args: {} }, phone.token)).status, 401)
  assert.equal((await call('/v1/command', { action: 'packs', args: {} })).status, 200)

  const ctl = (...args: string[]) => execFileSync(process.execPath, [join(repo, 'server/ctl.ts'), '--root', root, ...args], { env, encoding: 'utf8' })
  assert.match(ctl('status'), /wolfpackd .* running/)
  const link = /http:\/\/127\.0\.0\.1:\d+\/i\/([a-f0-9]{48})/.exec(ctl('invite', 'May'))
  assert.ok(link, 'invite prints a link')
  const site = `http://127.0.0.1:${publicPort}`
  const page = await fetch(`${site}/i/${link[1]}`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/)
  assert.equal(page.headers.get('x-robots-tag'),'noindex, nofollow')
  const interview = await page.text()
  assert.match(interview, /May/)
  const head = interview.split('</head>')[0]
  assert.match(head, /<meta property="og:title" content="Wolfpack Council Seat Interview">/)
  assert.doesNotMatch(head, /May|og:url|rel="canonical"/)
  assert.ok(!head.includes(link[1]))
  const imagePath = '/share-assets/wolfpack-interview-v5.jpg'
  assert.ok(head.includes(`<meta property="og:image" content="${site}${imagePath}">`))
  const image = await fetch(site+imagePath)
  assert.equal(image.headers.get('content-type'),'image/jpeg')
  const bytes = Buffer.from(await image.arrayBuffer())
  assert.equal(bytes.readUInt16BE(0),0xffd8)
  assert.equal((await fetch(site+imagePath,{method:'HEAD'})).headers.get('content-length'),String(bytes.length))
  assert.equal((await fetch(site+'/share-assets/wolfpack-interview-v1.jpg',{method:'HEAD'})).status,200)
  assert.equal((await fetch(site+'/share-assets/private.jpg')).status,404)
  assert.deepEqual(await (await fetch(`${site}/i/${link[1]}/state`)).json(), { name: 'May', minutes: null, started: false, transcript: [], busy: false, seat: null })
  assert.equal((await fetch(`${site}/i/${'0'.repeat(48)}`)).status, 404)
  assert.equal((await fetch(`${site}/v1/command`)).status, 404, 'the public port serves interviews only')
  assert.equal((await call(`/i/${link[1]}`)).status, 404, 'the API port does not serve interview pages')
  const notStarted = await fetch(`${site}/i/${link[1]}/message`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"hi"}' })
  assert.equal(notStarted.status, 409)

  const second = launch(root)
  await assert.rejects(second.listening, /already running/)

  server.child.kill('SIGTERM')
  assert.equal(await exited(server.child), 0)
  assert.equal(existsSync(join(root, 'server/server.json')), false)
  assert.equal(existsSync(join(root, 'server/wolfpackd.lock')), false)

  const again = launch(root)
  t.after(() => again.child.kill('SIGKILL'))
  await again.listening
  assert.equal(readFileSync(join(root, 'server/control.token'), 'utf8').trim(), token, 'the control token survives a restart')
  again.child.kill('SIGTERM')
  assert.equal(await exited(again.child), 0)
})

test('pairing codes expire, are single use and lock out after repeated failures', (t) => {
  const dir = tempDir(t, 'wolfpackd-devices-')
  let now = 1_000_000
  const d = devices(join(dir, 'server.sqlite'), () => now)
  const late = d.pairingCode()
  now += 11 * 60_000
  assert.equal(d.pair(late.code, 'Late'), null)
  const good = d.pairingCode()
  for (let i = 0; i < 10; i++) assert.equal(d.pair('ZZZZ-ZZZZ', 'Guess', '203.0.113.9'), null)
  assert.equal(d.pair(good.code, 'Owner', '203.0.113.9'), null, 'ten failures lock out that source')
  assert.equal(d.pair(good.code, 'Owner', 'local')?.name, 'Owner', 'other sources keep pairing')
  now += 11 * 60_000
  const again = d.pairingCode()
  assert.equal(d.pair(again.code, 'Back', '203.0.113.9')?.name, 'Back', 'the lockout expires')
  const fresh = d.pairingCode()
  const device = d.pair(fresh.code.toLowerCase().replace('-', ' '), '  Laptop  ')!
  assert.equal(d.authenticate(device.token)?.name, 'Laptop')
  assert.equal(d.authenticate(undefined), null)
  assert.equal(d.revoke(device.id), true)
  assert.equal(d.authenticate(device.token), null)
  d.close()
})

test('wolfpackd enforces roles, remote access, lockdown, refresh rotation and the audit trail over HTTP', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpackd-access-'))
  const server = launch(root)
  t.after(() => {
    server.child.kill('SIGKILL')
    rmSync(root, { recursive: true, force: true })
  })
  const { port } = await server.listening
  const api = `http://127.0.0.1:${port}`
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const call = (path: string, body?: unknown, auth = token, o: { method?: string; headers?: Record<string, string> } = {}) =>
    fetch(api + path, {
      method: o.method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { ...(auth ? { authorization: 'Bearer ' + auth } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...o.headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const error = async (res: Response) => [res.status, (await res.json()).error]
  const remote = { headers: { 'cf-connecting-ip': '203.0.113.7' } }

  assert.deepEqual((await (await call('/v1/session')).json()).device.role, 'admin')
  assert.deepEqual(await (await call('/v1/access')).json(), { remote: false, lockdown: false, legacyTokens: true })

  const viewerCode = await (await call('/v1/pairing-codes', { role: 'viewer' })).json()
  assert.equal(viewerCode.role, 'viewer')
  const viewer = await (await call('/v1/pair', { code: viewerCode.code, name: 'Tablet' }, '')).json()
  assert.equal(viewer.role, 'viewer')
  assert.equal((await call('/v1/command', { action: 'packs', args: {} }, viewer.access)).status, 200)
  assert.deepEqual(await error(await call('/v1/command', { action: 'message', args: {} }, viewer.access)), [403, "This device's role (viewer) cannot run message"])
  assert.equal((await call('/v1/pairing-codes', {}, viewer.access)).status, 403)

  const phone = await (await call('/v1/pair', { code: (await (await call('/v1/pairing-codes', {})).json()).code, name: 'Phone' }, '')).json()
  assert.equal(phone.role, 'operator')
  assert.equal((await (await call('/v1/session', undefined, phone.access)).json()).device.role, 'operator')
  const lesson = { action: 'taughtLesson', args: { connectedOwner: true, change: { do: 'remove', id: crypto.randomUUID() } } }
  assert.deepEqual(await error(await call('/v1/command', lesson, phone.access)), [403, "This device's role (operator) cannot run taughtLesson"])
  // A session on this computer holds the control credential too. Only the app, or the owner's paired device, counts as them.
  const owned = await (await call('/v1/command', { action: 'createPack', args: { name: 'Lessons', starters: false } })).json()
  const change = { action: 'taughtLesson', args: { pack: owned.result?.id ?? owned.result, signedInOwner: true, change: { do: 'remove', id: crypto.randomUUID() } } }
  const own = await (await call('/v1/pair', { code: (await (await call('/v1/pairing-codes', { role: 'admin' })).json()).code, name: 'My iPhone' }, '')).json()
  const app = { headers: { 'x-wolfpack-client': 'desktop' } }
  assert.match((await error(await call('/v1/command', change))).join(' '), /Only the owner can teach/)
  assert.equal((await call('/v1/command', change, token, app)).status, 200)
  assert.equal((await call('/v1/command', change, own.access)).status, 200)
  assert.match((await error(await call('/v1/command', { ...change, args: { ...change.args, operator: 'Codex' } }, token, app))).join(' '), /Only the owner can teach/)
  const workshop = await (await call('/v1/command', { action: 'workshopCreate', args: {} })).json()
  const dashboard = { action: 'workshopHome', args: { pack: workshop.result } }
  const feed = {action:'workshopDeliverables',args:{pack:workshop.result,connectedOwner:true}}
  assert.ok(Array.isArray((await (await call('/v1/command',feed)).json()).result.items))
  const scores = { action: 'workshopEvidence', args: { pack: workshop.result, connectedOwner: true, days: 14 } }
  const points = (await (await call('/v1/command', scores)).json()).result
  assert.equal(points.days, 14)
  assert.ok(Array.isArray(points.wolves))
  assert.ok(Array.isArray((await (await call('/v1/command', dashboard)).json()).result.routines))
  assert.ok(Array.isArray((await (await call('/v1/command', dashboard)).json()).result.runRate.packs))
  for (const device of [viewer, phone]) {
    assert.equal((await call('/v1/command', feed, device.access)).status,403)
    assert.equal((await call('/v1/command', {...feed,action:'workshopDeliveryReview'}, device.access)).status,403)
    assert.equal((await call('/v1/command', scores, device.access)).status,403)
    const view = await call('/v1/command', dashboard, device.access)
    assert.equal(view.status, 200)
    const { result } = await view.json()
    assert.equal(result.routines, undefined)
    assert.equal(result.runRate, undefined)
  }
  const costView={action:'commandCenterCost',args:{}}
  assert.equal((await call('/v1/command',costView)).status,200)
  for(const device of [viewer,phone]) {
    const response=await call('/v1/command',costView,device.access)
    assert.equal(response.status,403)
    assert.equal((await response.json()).result,undefined)
  }
  const operatorHome=await call('/v1/command',{action:'commandCenterHome',args:{home:true}},phone.access)
  assert.equal(operatorHome.status,200)
  assert.equal((await operatorHome.json()).result.pool,undefined)
  assert.deepEqual(await error(await call('/v1/command', { action: 'toolkitTest', args: { tool: 'desktop.verify', input: { showPreview: true } } }, phone.access)), [403, 'Only the owner can open an interactive desktop preview.'])
  assert.equal((await call('/v1/command', { action: 'peopleDirectory', args: {} })).status, 200)
  assert.deepEqual(await (await call('/v1/command', { action: 'externalConversations', args: {} })).json(),
    {result:{conversations:[],messages:[],before:null}})
  for (const device of [viewer,phone])
    assert.equal((await call('/v1/command', { action: 'externalConversations', args: {recipient:'202'} }, device.access)).status,403)
  assert.equal((await call('/v1/command', { action: 'peopleDirectory', args: {} }, phone.access)).status, 403)
  assert.equal((await call('/v1/command', { action: 'peopleReview', args: {} }, phone.access)).status, 403)
  assert.equal((await call('/v1/command', { action: 'packs', args: {} }, phone.token)).status, 200, 'the legacy token still works')

  assert.deepEqual(await error(await call('/v1/command', { action: 'packs', args: {} }, phone.access, remote)), [403, 'remote_disabled'])
  assert.deepEqual(await error(await call('/v1/pair', { code: 'AAAA-AAAA', name: 'x' }, '', remote)), [403, 'remote_disabled'])
  assert.deepEqual(await error(await call('/v1/command', { action: 'packs', args: {} }, token, remote)), [403, 'control_local_only'])
  assert.deepEqual(await (await call('/v1/access', { remote: true })).json(), { remote: true, lockdown: false, legacyTokens: true })
  assert.equal((await call('/v1/command', { action: 'packs', args: {} }, phone.access, remote)).status, 200)
  assert.deepEqual(await error(await call('/v1/command', { action: 'packs', args: {} }, token, remote)), [403, 'control_local_only'], 'the control credential stays on this computer even with remote on')
  assert.deepEqual(await error(await call('/v1/access', { lockdown: true }, token, remote)), [403, 'control_local_only'])
  assert.deepEqual(await error(await call('/v1/session', undefined, token, { headers: { 'x-forwarded-for': '198.51.100.4' } })), [403, 'control_local_only'])
  assert.equal((await call('/v1/command', { action: 'packs', args: {} })).status, 200, 'locally the control credential still works')

  const rotated = await (await call('/v1/devices/refresh', { refresh: phone.refresh }, '')).json()
  assert.equal(typeof rotated.access, 'string')
  assert.equal(rotated.expiresIn, 900)
  assert.equal((await call('/v1/command', { action: 'packs', args: {} }, rotated.access)).status, 200)
  assert.deepEqual(await error(await call('/v1/devices/refresh', { refresh: 'nope' }, '')), [401, 'refresh_invalid'])

  assert.equal((await (await call(`/v1/devices/${viewer.id}`, { role: 'member' }, token, { method: 'PATCH' })).json()).role, 'member')
  assert.equal((await call('/v1/command', { action: 'message', args: {} }, viewer.access)).status, 400, 'a member may send messages')
  assert.equal((await call(`/v1/devices/${viewer.id}`, { role: 'admin' }, viewer.access, { method: 'PATCH' })).status, 403)

  const stream = await call('/v1/events', undefined, rotated.access)
  const reader = stream.body!.getReader()
  try {
    assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"hello"/)
    assert.equal((await (await call('/v1/access', { lockdown: true })).json()).lockdown, true)
    assert.equal((await reader.read()).done, true, 'lockdown ends paired streams')
  } finally {
    await reader.cancel().catch(() => {})
  }
  assert.deepEqual(await error(await call('/v1/command', { action: 'packs', args: {} }, rotated.access)), [403, 'lockdown'])
  assert.deepEqual(await error(await call('/v1/devices/refresh', { refresh: rotated.refresh }, '')), [403, 'lockdown'])
  assert.equal((await call('/v1/command', { action: 'packs', args: {} })).status, 200, 'the desktop keeps working in lockdown')
  await call('/v1/access', { lockdown: false })

  assert.deepEqual(await error(await call('/v1/devices/refresh', { refresh: phone.refresh }, '')), [401, 'refresh_reused'])
  assert.equal((await call('/v1/command', { action: 'packs', args: {} }, rotated.access)).status, 401, 'reuse revokes the phone')

  const trail = await (await call('/v1/audit')).json()
  assert.deepEqual(trail.verified, { ok: true, count: trail.entries.length })
  const kinds = trail.entries.map((e: { event: string }) => e.event)
  for (const kind of ['pairing_code', 'device.paired', 'command.denied', 'access', 'device.refreshed', 'device.role', 'command', 'device.refresh_reused', 'device.revoked'])
    assert.ok(kinds.includes(kind), kind + ' is audited')
  assert.equal(kinds.filter((k: string) => k === 'device.role').length, 1, 'a role change is audited once')
  const roleEntry = trail.entries.find((e: { event: string }) => e.event === 'device.role')
  assert.equal(roleEntry.device, (await (await call('/v1/session')).json()).device.id, 'the actor is recorded')
  assert.equal(roleEntry.detail.target, viewer.id)
  const revoked = await (await call('/v1/pair', { code: (await (await call('/v1/pairing-codes', {})).json()).code, name: 'Spare' }, '')).json()
  assert.equal((await call(`/v1/devices/${revoked.id}`, undefined, token, { method: 'DELETE' })).status, 200)
  const after = (await (await call(`/v1/audit?after=${trail.head.seq}`)).json()).entries.map((e: { event: string }) => e.event)
  assert.deepEqual(after.filter((k: string) => k.includes('revoke')), ['device.revoke'], 'a manual revoke is audited once')
  assert.ok(!trail.entries.some((e: { detail: { action?: string } }) => e.detail.action === 'packs'), 'reads are not audited')
  assert.ok(!JSON.stringify(trail).includes(phone.refresh), 'tokens never reach the audit log')
})

test('stale control credentials and idle devices are prunable, paired ones are not', (t) => {
  const dir = tempDir(t, 'wolfpackd-prune-')
  let clock = 1_000_000
  const d = devices(join(dir, 'server.sqlite'), () => clock)
  t.after(() => d.close())
  const old = [d.add('wolfpackctl', 'admin'), d.add('wolfpackctl', 'admin')]
  const control = d.add('wolfpackctl', 'admin')
  const named = d.pair(d.pairingCode('admin').code, 'wolfpackctl')!
  const phone = d.pair(d.pairingCode().code, 'Phone')!
  const legacy = d.add('Old laptop', 'operator')
  assert.deepEqual(d.prunable(control.id).map((x) => [x.id, x.reason]), old.map((x) => [x.id, 'superseded_control']))
  clock += 3 * 86_400_000
  assert.ok(d.authenticate(phone.access) === null, 'the phone access token has expired')
  d.refresh(phone.refresh)
  assert.deepEqual(d.prunable(control.id, 2 * 86_400_000).map((x) => [x.id, x.reason]), [
    ...old.map((x) => [x.id, 'superseded_control']),
    [named.id, 'idle'],
    [phone.id, 'idle'],
    [legacy.id, 'idle'],
  ])
  d.authenticate(legacy.token)
  assert.ok(!d.prunable(control.id, 2 * 86_400_000).some((x) => x.id === legacy.id), 'a device seen recently is not idle')
  d.revoke(old[0].id)
  assert.ok(!d.prunable(control.id).some((x) => x.id === old[0].id), 'revoked devices are not listed again')
  assert.ok(!d.prunable(control.id).some((x) => x.id === control.id))
})

test('wolfpackctl prune revokes superseded control credentials, and a new control.token retires the old one', { timeout: 30000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpackd-prune-'))
  let server = launch(root)
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  let { port } = await server.listening
  const tokenPath = join(root, 'server/control.token')
  const token = readFileSync(tokenPath, 'utf8').trim()
  const get = async (path: string, credential = readFileSync(tokenPath, 'utf8').trim()) =>
    fetch('http://127.0.0.1:' + port + path, { headers: { authorization: 'Bearer ' + credential } })
  const store = devices(join(root, 'server/server.sqlite'))
  const stale = [store.add('wolfpackctl', 'admin'), store.add('wolfpackctl', 'admin')]
  const keys = new DatabaseSync(join(root, 'server/server.sqlite'))
  const insertKey = keys.prepare("insert into passkeys (id, public_key, counter, transports, name, role, rp_id, user_id, created, device) values (?, x'00', 0, '[]', ?, 'admin', 'localhost', ?, 0, ?)")
  insertKey.run('shared-key', 'My iPhone', 'u1', stale[0].id)
  insertKey.run('orphan-key', 'Old laptop', 'u2', stale[1].id)
  keys.close()
  const phone = store.signIn('iPhone', 'admin', 'shared-key')
  store.close()
  const ctl = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [join(repo, 'server/ctl.ts'), '--root', root, ...args], { encoding: 'utf8' }))

  const preview = ctl('prune', '--dry-run', '--json')
  assert.equal(preview.revoked, false)
  assert.deepEqual(preview.devices.map((x: { id: string }) => x.id), stale.map((x) => x.id))
  assert.equal((await get('/v1/session', stale[0].token)).status, 200, 'a dry run revokes nothing')
  assert.deepEqual(preview.passkeys, [
    { id: 'shared-key', registeredBy: stale[0].id, kept: true },
    { id: 'orphan-key', registeredBy: stale[1].id, kept: false },
  ], 'a dry run shows which passkeys go with the pruned devices')

  const pruned = ctl('prune', '--json')
  assert.equal(pruned.revoked, true)
  assert.equal(pruned.devices.length, 2)
  assert.equal((await get('/v1/session', stale[0].token)).status, 401)
  assert.equal((await (await get('/v1/session')).json()).device.control, true, 'the control credential stays')
  assert.equal((await get('/v1/session', phone.access)).status, 200, 'pruning a stale device keeps a live device signed in with its passkey')
  const left = new DatabaseSync(join(root, 'server/server.sqlite'))
  assert.deepEqual(left.prepare('select id, revoked is not null gone from passkeys order by id').all().map((r: any) => [r.id, r.gone]), [['orphan-key', 1], ['shared-key', 0]])
  left.close()
  assert.deepEqual(ctl('prune', '--json').devices, [])
  const { entries } = await (await get('/v1/audit?after=0&limit=1000')).json()
  assert.equal(entries.filter((e: { event: string; detail: { cause?: string } }) => e.event === 'device.revoke' && e.detail.cause === 'superseded_control').length, 2)

  server.child.kill('SIGTERM')
  await exited(server.child)
  rmSync(tokenPath)
  server = launch(root)
  port = (await server.listening).port
  const next = readFileSync(tokenPath, 'utf8').trim()
  assert.notEqual(next, token)
  assert.equal((await get('/v1/session', token)).status, 401, 'the replaced control credential is revoked')
  const list = await (await get('/v1/devices', next)).json()
  assert.deepEqual(list.filter((x: { name: string; revoked: number | null }) => x.name === 'wolfpackctl' && x.revoked === null).length, 1)
})

test('paired devices get roles and short-lived access tokens with rotating refresh tokens', (t) => {
  const dir = tempDir(t, 'wolfpackd-sessions-')
  let now = 1_000_000
  const events: string[] = []
  const d = devices(join(dir, 'server.sqlite'), () => now, { accessTtl: 60_000, refreshIdle: 600_000, refreshAbsolute: 3_600_000, onEvent: e => events.push(e.type) })
  const phone = d.pair(d.pairingCode().code, 'Phone')!
  assert.equal(phone.role, 'operator')
  assert.equal(phone.expiresIn, 60)
  assert.equal(d.authenticate(phone.access)?.role, 'operator')
  assert.equal(d.authenticate(phone.token)?.id, phone.id, 'legacy tokens work until turned off')
  const viewer = d.pair(d.pairingCode('viewer').code, 'Tablet')!
  assert.equal(viewer.role, 'viewer')

  now += 61_000
  assert.deepEqual(d.check(phone.access), { expired: true })
  const next = d.refresh(phone.refresh)
  assert.ok('access' in next)
  assert.equal(d.authenticate(next.access)?.id, phone.id)
  assert.notEqual(next.refresh, phone.refresh)

  assert.deepEqual(d.refresh(phone.refresh), { error: 'refresh_reused' }, 'a spent refresh token is reuse')
  assert.equal(d.authenticate(next.access), null, 'reuse revokes the device')
  assert.deepEqual(d.refresh(next.refresh), { error: 'refresh_invalid' })
  assert.deepEqual(events, ['paired', 'paired', 'refreshed', 'refresh_reused', 'revoked'])

  const idle = d.pair(d.pairingCode().code, 'Idle')!
  now += 601_000
  assert.deepEqual(d.refresh(idle.refresh), { error: 'refresh_invalid' }, 'idle refresh tokens expire')

  const long = d.pair(d.pairingCode().code, 'Long')!
  let refresh = long.refresh
  for (let i = 0; i < 7; i++) {
    now += 500_000
    const r = d.refresh(refresh)
    assert.ok('refresh' in r, 'refresh ' + i)
    refresh = r.refresh
  }
  now += 500_000
  assert.deepEqual(d.refresh(refresh), { error: 'refresh_invalid' }, 'the family expires at the absolute limit')

  d.configure({ legacyTokens: false })
  assert.equal(d.authenticate(viewer.token), null)
  assert.equal(d.check(viewer.token, viewer.id) !== null, true, 'the control credential keeps its legacy token')
  const late = d.pair(d.pairingCode().code, 'Late')!
  assert.equal(late.token, undefined)
  assert.equal(d.setRole(late.id, 'member'), true)
  assert.equal(d.get(late.id)?.role, 'member')
  d.close()
})

test('the audit log chains entries and detects tampering', (t) => {
  const dir = tempDir(t, 'wolfpackd-audit-')
  const file = join(dir, 'server.sqlite')
  const log = audit(file)
  log.record('device.paired', 'a', { role: 'operator' })
  log.record('command', 'a', { action: 'message', ok: true })
  log.record('access', 'b', { remote: true })
  assert.deepEqual(log.verify(), { ok: true, count: 3 })
  assert.deepEqual(log.list(1).map(e => e.event), ['command', 'access'])
  const raw = new DatabaseSync(file)
  raw.prepare("update audit_log set detail = ? where seq = 2").run(JSON.stringify({ action: 'snapshot', ok: true }))
  raw.close()
  assert.deepEqual(log.verify(), { ok: false, seq: 2 })
  log.close()
})

test('roles gate commands and the limiter refills', () => {
  assert.equal(mayRun('viewer', 'snapshot'), true)
  assert.equal(mayRun('viewer', 'runbookCatalog'), true)
  assert.equal(mayRun('viewer', 'runbookPlan'), true)
  assert.equal(mayRun('viewer', 'startRunbook'), false)
  assert.equal(mayRun('member', 'startRunbook'), true)
  assert.equal(mayRun('viewer', 'message'), false)
  assert.equal(mayRun('member', 'message'), true)
  assert.equal(mayRun('member', 'createPack'), false)
  assert.equal(mayRun('operator', 'createPack'), true)
  assert.equal(mayRun('member', 'routineCreate'), false)
  assert.equal(mayRun('operator', 'routineCreate'), true)
  assert.equal(mayRun('member', 'chatRoutineControl'), false)
  assert.equal(mayRun('operator', 'chatRoutineControl'), true)
  for (const action of [...readCommands, ...operatorCommands]) assert.ok(runtimeCommands.has(action), action + ' is a runtime command')
  let now = 0
  const l = limiter({ capacity: 3, perSecond: 1, now: () => now })
  assert.equal(l.take('a').ok && l.take('a').ok && l.take('a').ok, true)
  assert.deepEqual(l.take('a'), { ok: false, retryAfter: 1 })
  assert.equal(l.take('b').ok, true, 'buckets are per key')
  now += 1000
  assert.equal(l.take('a').ok, true)
})

test('the lock refuses a live owner and replaces a stale one', (t) => {
  const dir = tempDir(t, 'wolfpackd-lock-')
  const file = join(dir, 'lock')
  const release = exclusiveLock(file)
  assert.throws(() => exclusiveLock(file), /already running/)
  release()
  writeFileSync(file, '999999')
  exclusiveLock(file)()
  assert.equal(existsSync(file), false)
})

test('a crash during lock acquisition releases the stale-owner gate', { timeout: 5000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpackd-gate-'))
  const file = join(dir, 'lock')
  writeFileSync(file, '999999')
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const gate = new DatabaseSync(process.argv[1]);
    gate.exec('BEGIN IMMEDIATE');
    process.stdout.write('locked');
    setInterval(() => {}, 1000);
  `, file + '.gate.sqlite'])
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = exited(child)
      child.kill('SIGKILL')
      await stopped
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const [marker] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(4000) })
  assert.equal(marker.toString(), 'locked')
  assert.throws(() => exclusiveLock(file), /database is locked/)
  assert.equal(readFileSync(file, 'utf8'), '999999')
  const stopped = exited(child)
  child.kill('SIGKILL')
  await stopped
  exclusiveLock(file)()
  assert.equal(existsSync(file), false)
})

test('desktop work stays with its original connection and fails promptly on disconnect', { timeout: 3000 }, async (t) => {
  const hub = eventHub()
  t.after(() => hub.close())
  const relay = desktopRelay(hub.latestDesktop)
  const connect = (desktop: boolean, presence = false) => {
    const sent: Record<string, any>[] = []
    const events = new EventEmitter()
    const response = Object.assign(events, {
      writeHead() {},
      flushHeaders() {},
      write(data: string) {
        const line = data.split('\n').find(line => line.startsWith('data: '))!
        sent.push(JSON.parse(line.slice(6)))
      },
      end() { events.emit('close') },
    })
    hub.subscribe(response as unknown as ServerResponse, { deviceId: desktop ? 'control' : 'paired', desktop, presence })
    return { sent, response }
  }
  const other = connect(false)
  const phone = connect(false, true)
  assert.deepEqual(phone.sent.at(-1), { type: 'desktopPresence', connected: false })
  await assert.rejects(relay.call('desktopCapture', {}), /No desktop connected/)
  assert.deepEqual(other.sent.map(event => event.type), ['hello'])

  const first = connect(true)
  assert.deepEqual(phone.sent.at(-1), { type: 'desktopPresence', connected: true })
  const ready = relay.call('appLayout', { views: [] })
  const readyId = first.sent.at(-1)!.id
  assert.equal(first.sent.at(-1)!.type, 'broker')
  assert.equal(relay.settle(readyId, { result: { ok: 1 } }), true)
  assert.deepEqual(await ready, { ok: 1 })
  assert.equal(relay.settle(readyId, { result: 1 }), false)

  const controller = new AbortController()
  const cancelled = relay.call('desktopCapture', {}, controller.signal)
  const second = connect(true)
  controller.abort()
  await assert.rejects(cancelled, /abort/i)
  assert.equal(first.sent.at(-1)!.type, 'brokerCancel')
  assert.deepEqual(second.sent.map(event => event.type), ['hello'])

  const failed = relay.call('desktopCapture', {})
  relay.settle(second.sent.at(-1)!.id, { error: 'Window unavailable' })
  await assert.rejects(failed, /Window unavailable/)

  const pending = relay.call('desktopCapture', {})
  const pendingId = second.sent.at(-1)!.id
  second.response.end()
  assert.deepEqual(phone.sent.filter(e => e.type === 'desktopPresence').map(e => e.connected), [false, true])
  assert.equal(relay.settle(pendingId, { result: 'late' }), false)
  await assert.rejects(pending, /No desktop connected/)
  assert.equal(relay.size, 0)
  assert.equal(first.sent.at(-1)!.type, 'brokerCancel', 'the pending capture was not replayed')

  const fresh = relay.call('desktopCapture', {})
  assert.equal(first.sent.at(-1)!.type, 'broker')
  assert.equal(relay.settle(first.sent.at(-1)!.id, { result: 'fresh' }), true)
  assert.equal(await fresh, 'fresh')
  first.response.end()
  assert.deepEqual(phone.sent.at(-1), { type: 'desktopPresence', connected: false })
  await assert.rejects(relay.call('desktopCapture', {}), /No desktop connected/)
})

test('the broker runs named operations only and withholds unexpected error text', async () => {
  const run = broker({
    ok: async (a) => a.n + 1,
    leak: async () => {
      throw Error('token sk-ant-secret rejected')
    },
    offline: async () => {
      throw Error('No desktop connected')
    },
  })
  assert.equal(await run('ok', { n: 1 }), 2)
  await assert.rejects(run('toString', {}), /Unsupported broker request/)
  await assert.rejects(run('leak', {}), /^Error: Connector unavailable or authorization declined$/)
  await assert.rejects(run('offline', {}), /No desktop connected/)
})

test('every command the desktop shell sends is one wolfpackd accepts', async () => {
  const { runtimeCommands, shellCommands } = await import('../runtime/command-surface.ts')
  const shell = readFileSync(join(repo, 'desktop/main.cjs'), 'utf8')
  const sent = new Set([...shell.matchAll(/rpc\(\s*'(\w+)'/g)].map((m) => m[1]))
  for (const m of shell.matchAll(/action === '(\w+)'[^\n]*\n?[^\n]*rpc\(action/g)) sent.add(m[1])
  for (const m of shell.matchAll(/\[([^\]]+)\]\.includes\(action\)\) return rpc\(action/g))
    for (const a of m[1].matchAll(/'(\w+)'/g)) sent.add(a[1])
  for (const a of ['appsOpen', 'appsInstall']) assert.match(shell, new RegExp(`action === '${a}'`))
  sent.add('appsOpen').add('appsInstall')
  const refused = [...sent].filter((a) => !runtimeCommands.has(a) && !shellCommands.has(a))
  assert.deepEqual(refused, [])
})

test('a logic change can be checked through wolfpackd without the desktop app', async (t) => {
  const { command } = await wolfpackd(t)
  const pack = await command('createPack', { name: 'Server check' })
  assert.ok(pack?.id ?? pack)
  const packs = await command('packs')
  assert.deepEqual(packs.map((p: any) => p.name), ['Server check'])
})

test('a Pack write pushes one changed event and snapshots skip work for an unchanged rev', { timeout: 30000 }, async (t) => {
  const s = await wolfpackd(t)
  const created = await s.command('createPack', { name: 'Revisions' })
  const pack = created?.id ?? created
  const first = await s.command('snapshot', { pack })
  assert.equal(typeof first.rev, 'number')
  const stream = await fetch(s.url + '/v1/events', { headers: { authorization: 'Bearer ' + s.token } })
  const reader = stream.body!.getReader()
  t.after(() => reader.cancel())
  const seen: { type: string; pack?: string; rev?: number }[] = []
  void (async () => {
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }))
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      for (let end; (end = buffer.indexOf('\n\n')) >= 0; buffer = buffer.slice(end + 2))
        if (buffer.startsWith('data: ')) seen.push(JSON.parse(buffer.slice(6, end)))
    }
  })()
  const settle = async () => {
    let rev = (await s.command('snapshot', { pack })).rev
    let stable = 0
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 250))
      const next = (await s.command('snapshot', { pack, rev })).rev
      stable = next === rev ? stable + 1 : 0
      if (stable >= 10) return rev
      rev = next
    }
    throw Error('The Pack never settled')
  }
  const steady = await settle()
  assert.deepEqual(await s.command('snapshot', { pack, rev: steady }), { unchanged: true, rev: steady })

  const quiet = seen.length
  await new Promise((r) => setTimeout(r, 2000))
  assert.deepEqual(seen.slice(quiet).filter((e) => e.type === 'changed' && e.pack === pack), [], 'an idle Pack sends no changed events')
  assert.deepEqual(seen.slice(quiet).filter((e) => e.type === 'data' && e.pack === pack), [], 'an idle Pack sends no data events')

  const draft = 'draft:' + first.threads[0].id
  const beforeDraft = seen.length
  await s.command('saveOwnerInput', { pack, entry: { key: draft, value: 'hello' } })
  await new Promise((r) => setTimeout(r, 1000))
  assert.deepEqual(seen.slice(beforeDraft).filter((e) => e.type === 'changed' && e.pack === pack), [], 'a draft is not in the snapshot, so it sends no changed event')
  assert.equal(seen.slice(beforeDraft).filter((e) => e.type === 'data' && e.pack === pack).length, 1, 'any committed write sends one data event for views outside the snapshot')
  assert.deepEqual(await s.command('snapshot', { pack, rev: steady }), { unchanged: true, rev: steady })
  const order = (first.agents as { id: string }[]).map((agent) => agent.id).reverse()
  await s.command('agentOrder', { pack, order })
  const deadline = Date.now() + 5000
  while (!seen.some((e) => e.type === 'changed' && e.pack === pack && (e.rev ?? 0) > steady) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
  const changed = seen.filter((e) => e.type === 'changed' && e.pack === pack && (e.rev ?? 0) > steady)
  assert.equal(changed.length, 1, 'one changed event for one write')
  const after = await s.command('snapshot', { pack, rev: steady })
  assert.notEqual(after.rev, steady)
  assert.equal(after.unchanged, undefined)
  assert.ok(Array.isArray(after.threads))
  assert.deepEqual(await s.command('snapshot', { pack, rev: after.rev }), { unchanged: true, rev: after.rev })
})

test('snapshots leave out quiet GitHub polls but keep ones that reported something', { timeout: 30000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpackd-quiet-checks-'))
  const packId = crypto.randomUUID()
  const repo = 'example/quiet-checks'
  const target = 'https://github.com/' + repo + '/pull/7'
  let server: ReturnType<typeof launch> | undefined
  t.after(async () => {
    if (server && server.child.exitCode === null && server.child.signalCode === null) {
      server.child.kill('SIGTERM')
      await exited(server.child)
    }
    rmSync(root, { recursive: true, force: true })
  })
  const pack = new Pack(join(root, 'packs'), packId, 'Quiet checks')
  const thread = pack.agent('Tally', 'Review', 'T', { provider: 'ollama', model: 'fixture' })
  const checks: string[] = []
  try {
    const owner = ownerPrincipal(pack, pack.one('select owner from threads where id=?', thread).owner)
    await manageWatches(pack, owner, { action: 'start', target, care: true }, async () => ({
      configuredRepository: repo,
      issues: [{ number: 7, kind: 'pull_request', state: 'OPEN', title: 'Quiet', baseBranch: 'main', url: target, labels: [],
        tracking: { head: 'b'.repeat(40), baseBranch: 'main', linked: [], tags: [], threads: 0, mergeable: 'MERGEABLE' } }],
    }), owner.guard)
    const watch = pack.one('select id from github_watches').id as string
    for (let i = 0; i < 3; i++) {
      const task = dispatchWatch(pack, Date.now(), watch)!
      checks.push(task)
      pack.run("update tasks set state='completed' where id=?", task)
    }
    pack.event(thread, checks[1], pack.one('select owner from tasks where id=?', checks[1]).owner, 'error', { text: 'GitHub refused the request.' })
    checks.push(dispatchWatch(pack, Date.now(), watch)!)
    pack.run('update pack set paused=1')
  } finally {
    pack.db.close()
  }
  server = launch(root)
  const { port } = await server.listening
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const response = await fetch(`http://127.0.0.1:${port}/v1/command`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'snapshot', args: { pack: packId } }),
  })
  const snapshot = (await response.json()).result
  const shown = new Set(snapshot.tasks.map((task: { id: string }) => task.id))
  assert.deepEqual(checks.map((id) => shown.has(id)), [false, true, false, false], 'only the poll that reported an error is shown')
  const roots = new Set(snapshot.roots.map((r: { id: string }) => r.id))
  assert.ok(snapshot.tasks.filter((task: { id: string }) => checks.includes(task.id)).every((task: { root: string }) => roots.has(task.root)))
  assert.ok(snapshot.githubTriage.watches[target.toLowerCase()], 'the watch itself is still shown')
})
