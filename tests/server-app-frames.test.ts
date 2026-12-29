import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { appFrames } from '../server/app-frames.ts'
import { router, HttpError } from '../server/http.ts'

const day = 24 * 60 * 60 * 1000
const view = { app: 'fixture', token: 'not-a-frame-id', title: 'Fixture', bundle: 'globalThis.fixture = true' }
function request(serve: ReturnType<typeof router>, path: string, headers: Record<string, string> = {}) {
  const req = new IncomingMessage(new Socket())
  req.url = path
  req.method = 'GET'
  req.headers = { host: 'localhost:4318', ...headers }
  const res = new ServerResponse(req)
  let body: unknown
  res.end = ((data?: unknown) => { body = data; return res }) as typeof res.end
  return serve(req, res).then(() => ({ status: res.statusCode, header: String(Reflect.get(res, '_header')), body: String(body) }))
}

test('frame capability separates the guest resources from the authenticated runtime view', async () => {
  let now = 0
  const frames = appFrames({ now: () => now, loadBootstrap: async () => Buffer.from('fixture bootstrap') })
  const serve = router(frames.routes)
  const opened = frames.publish('device', 'pack', 'thread', view)
  assert.equal(Object.hasOwn(opened, 'bundle'), false)
  assert.equal(opened.token, view.token)
  assert.ok(!opened.src.includes(view.token))
  const html = await request(serve, opened.src, { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'iframe' })
  assert.equal(html.status, 200)
  assert.match(html.header, /cache-control: no-store/)
  assert.match(html.header, /connect-src 'none'; frame-src 'none'; worker-src 'none'/)
  assert.match(html.header, /frame-ancestors 'self'; sandbox allow-scripts/)
  assert.doesNotMatch(html.header, /allow-same-origin|access-control-allow-origin/i)
  assert.ok(html.header.includes(`script-src localhost:4318${opened.src}frame.js localhost:4318${opened.src}bundle.js;`))
  assert.ok(!html.body.includes(view.token))
  assert.equal((await request(serve, opened.src + 'bundle.js')).body, view.bundle)
  assert.equal((await request(serve, opened.src + 'frame.js')).body, 'fixture bootstrap')
  for (const [headers, expected] of [
    [{ 'sec-fetch-site': 'cross-site' }, 404], [{ 'sec-fetch-dest': 'document' }, 404], [{ host: 'localhost; script-src *' }, 404],
  ] as const) assert.equal((await request(serve, opened.src, headers)).status, expected)
  assert.equal((await request(serve, '/v1/apps/' + view.token + '/')).status, 404)
  now = day - 1
  assert.equal((await request(serve, opened.src)).status, 200)
  now++
  for (const suffix of ['', 'frame.js', 'bundle.js']) assert.equal((await request(serve, opened.src + suffix)).status, 404)
})

test('bundle byte cap and view/credential invalidation fail closed', async () => {
  const frames = appFrames()
  const serve = router(frames.routes)
  const exact = frames.publish('one', 'pack', 'thread', { ...view, bundle: 'é'.repeat(384_000) })
  assert.throws(() => frames.publish('one', 'pack', 'thread', { ...view, bundle: 'é'.repeat(384_001) }),
    (error: unknown) => error instanceof HttpError && error.status === 400)
  const other = frames.publish('two', 'pack', 'other-thread', { ...view, token: 'other' })
  frames.changed('appsManage', { action: 'unpin', pack: 'pack', thread: 'thread', app: view.app })
  assert.equal((await request(serve, exact.src)).status, 404)
  assert.equal((await request(serve, other.src)).status, 200)
  frames.revoke('two')
  assert.equal((await request(serve, other.src)).status, 404)
  const closed = frames.publish('one', 'pack', 'thread', view)
  frames.changed('appsClose', { pack: 'pack', token: view.token })
  assert.equal((await request(serve, closed.src)).status, 404)
})

test('the browser frame endpoint requires a paired device and cannot run other commands', async () => {
  const { apiRoutes } = await import('../server/api.ts')
  const { backups } = await import('../server/backup.ts')
  const { devices } = await import('../server/devices.ts')
  const { eventHub } = await import('../server/events.ts')
  const { desktopRelay } = await import('../server/relay.ts')
  const { interviewStore } = await import('../server/interviews/store.ts')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-frame-route-'))
  const db = devices(':memory:')
  const frames = appFrames(), calls: string[] = []
  const control = db.add('control'), ordinary = db.add('browser'), other = db.add('another browser')
  const serve = router([...apiRoutes({ frames, backup: backups(dir), version: 'test', started: 0, devices: db, controlDeviceId: control.id,
    events: eventHub(), relay: desktopRelay(() => undefined), interviews: interviewStore(dir), resume: () => {},
    publicUrl: () => undefined, health: () => 'ready', command: async (action, args) => { calls.push(action); return args.app === 'retired' ? { retired: 'It moved.' } : view },
  }), ...frames.routes])
  async function command(action: string, token?: string, path = '/v1/apps/frame', args: object = { pack: 'pack', thread: 'thread' }) {
    const req = new IncomingMessage(new Socket())
    req.url = path
    req.method = 'POST'
    req.headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
    req.push(Buffer.from(JSON.stringify({ action, args })))
    req.push(null)
    const res = new ServerResponse(req)
    let body: unknown
    res.end = ((data?: unknown) => { body = data; return res }) as typeof res.end
    await serve(req, res)
    return { status: res.statusCode, payload: JSON.parse(String(body)) }
  }
  try {
    assert.equal((await command('appsOpen')).status, 401)
    assert.equal((await command('appsList', ordinary.token)).status, 403)
    assert.deepEqual(calls, [])
    const opened = await command('appsOpen', ordinary.token)
    assert.equal(opened.status, 200)
    assert.equal(Object.hasOwn(opened.payload.result, 'bundle'), false)
    assert.deepEqual(calls, ['appsOpen'])
    assert.equal((await request(serve, opened.payload.result.src)).status, 200)
    assert.deepEqual((await command('appsOpen', ordinary.token, undefined, { pack: 'pack', thread: 'thread', app: 'retired' })).payload,
      { result: { retired: 'It moved.' } })
    const follow = '/v1/apps/command', args = { pack:'pack', thread:'thread', token:view.token, method:'snapshot' }
    assert.equal((await command('appsList', ordinary.token, follow)).status, 200)
    assert.equal((await command('appsCall', ordinary.token, follow, args)).status, 200)
    assert.equal((await command('appsCall', other.token, follow, args)).status, 404)
    assert.equal((await command('appsCall', ordinary.token, follow, {...args, thread:'other'})).status, 404)
    assert.equal((await command('appsCall', ordinary.token, '/v1/command', args)).status, 403)
    assert.equal((await command('appsClose', ordinary.token, follow, args)).status, 200)
    assert.equal((await command('appsCall', ordinary.token, follow, args)).status, 404)
    assert.deepEqual(calls, ['appsOpen','appsOpen','appsList','appsCall','appsClose'])
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }) }
})
