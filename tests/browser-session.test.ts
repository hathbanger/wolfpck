import assert from 'node:assert/strict'
import test from 'node:test'

const memory = (store: Map<string, string>) => ({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
const store = new Map<string, string>()
const oldTab = new Map<string, string>()
Object.assign(globalThis, { localStorage: memory(store), sessionStorage: memory(oldTab) })
const { browserSession } = await import('../ui/browser-session.ts')

const token = (c: string) => c.repeat(43)
type Call = { url: string; auth: string | null; body?: string }

function server(handle: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const call = { url, auth: new Headers(init.headers).get('Authorization'), body: init.body as string | undefined }
    calls.push(call)
    return handle(call)
  }) as typeof fetch
  return calls
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('concurrent requests with an expired access token share one refresh and retry once', async () => {
  store.clear()
  const session = browserSession('k', true)
  session.adopt({ access: token('a'), refresh: 'r1' })
  let refreshes = 0
  const calls = server(async (call) => {
    if (call.url === '/v1/devices/refresh') {
      refreshes++
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(JSON.parse(call.body!).refresh, 'r1')
      return json(200, { access: token('b'), refresh: 'r2', expiresIn: 900 })
    }
    return call.auth === 'Bearer ' + token('b') ? json(200, { ok: true }) : json(401, { error: 'token_expired' })
  })
  const results = await Promise.all([session.fetch('/v1/session'), session.fetch('/v1/devices'), session.fetch('/v1/access')])
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200])
  assert.equal(refreshes, 1)
  assert.equal(calls.filter((c) => c.url !== '/v1/devices/refresh').length, 6)
  assert.deepEqual(JSON.parse(store.get('k')!), { access: token('b'), refresh: 'r2' })
})

test('a revoked device or a reused refresh token signs the tab out', async () => {
  store.clear()
  const revoked = browserSession('k', true)
  revoked.adopt({ access: token('a'), refresh: 'r1' })
  server(() => json(401, { error: 'unauthorized' }))
  assert.equal((await revoked.fetch('/v1/session')).status, 401)
  assert.equal(revoked.access, null)
  assert.equal(store.has('k'), false)

  const reused = browserSession('k', true)
  reused.adopt({ access: token('a'), refresh: 'r1' })
  server((call) => call.url === '/v1/devices/refresh' ? json(401, { error: 'refresh_reused' }) : json(401, { error: 'token_expired' }))
  assert.equal((await reused.fetch('/v1/session')).status, 401)
  assert.equal(reused.access, null)
})

test('a legacy token keeps working and an outage during refresh keeps the session', async () => {
  store.clear()
  store.set('k', token('L'))
  const legacy = browserSession('k', true)
  assert.equal(legacy.access, token('L'))
  server((call) => json(call.auth === 'Bearer ' + token('L') ? 200 : 401, {}))
  assert.equal((await legacy.fetch('/v1/session')).status, 200)

  const session = browserSession('k', true)
  session.adopt({ access: token('a'), refresh: 'r1' })
  server((call) => call.url === '/v1/devices/refresh' ? json(503, {}) : json(401, { error: 'token_expired' }))
  await session.fetch('/v1/session')
  assert.throws(() => session.adopt({ access: 'short' }), /Invalid device credential/)
})

test('two tabs with an expired token renew once, because the server revokes a device that reuses a refresh token', async () => {
  store.clear()
  browserSession('k', true).adopt({ access: token('a'), refresh: 'r1' })
  const [first, second] = [browserSession('k', true), browserSession('k', true)]
  const spent: string[] = []
  server(async (call) => {
    if (call.url === '/v1/devices/refresh') {
      spent.push(JSON.parse(call.body!).refresh)
      await new Promise((r) => setTimeout(r, 20))
      return json(200, { access: token('b'), refresh: 'r2' })
    }
    return call.auth === 'Bearer ' + token('b') ? json(200, {}) : json(401, { error: 'token_expired' })
  })
  const replies = await Promise.all([first.fetch('/v1/session'), second.fetch('/v1/session')])
  assert.deepEqual(replies.map((r) => r.status), [200, 200])
  assert.deepEqual(spent, ['r1'])
})

test('a session from an earlier version moves over, and signing out leaves no copy behind', () => {
  store.clear()
  oldTab.set('k', JSON.stringify({ access: token('a'), refresh: 'r1' }))
  const session = browserSession('k', true)
  assert.equal(session.access, token('a'))
  session.adopt({ access: token('b'), refresh: 'r2' })
  assert.equal(oldTab.has('k'), false)
  assert.equal(browserSession('k', true).access, token('b'))
  session.forget()
  assert.equal(store.size + oldTab.size, 0)
  assert.equal(browserSession('k', true).access, null)
})

test('a session that is not kept, such as the console, stays in its own tab', () => {
  store.clear()
  oldTab.clear()
  browserSession('k').adopt({ access: token('a'), refresh: 'r1' })
  assert.equal(store.size, 0)
  assert.equal(oldTab.has('k'), true)
})
