import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { router } from '../server/http.ts'
import { rendererRoutes } from '../server/renderer.ts'

test('renderer serves only the entry and build assets with same-origin CSP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-renderer-'))
  try {
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'browser.html'), '<title>Wolfpack</title>')
    writeFileSync(join(dir, 'assets/main-Test1234.js'), 'export {}')
    writeFileSync(join(dir, 'assets/private.txt'), 'not a renderer asset')
    writeFileSync(join(dir, 'manifest.webmanifest'), '{"name":"Wolfpack"}')
    mkdirSync(join(dir, 'icons'))
    writeFileSync(join(dir, 'icons/wolfpack-192.png'), 'png')
    const serve = router(rendererRoutes(dir))
    async function request(url: string, method = 'GET') {
      const req = new IncomingMessage(new Socket())
      req.url = url
      req.method = method
      req.headers.host = 'untrusted.example'
      const res = new ServerResponse(req)
      let body: unknown
      res.end = ((data?: unknown) => { body = data; return res }) as typeof res.end
      await serve(req, res)
      return { status: res.statusCode, head: Reflect.get(res, '_header') ?? '', body }
    }
    const html = await request('/')
    assert.equal(html.status, 200)
    assert.match(html.head, /cache-control: no-cache/i)
    assert.match(html.head, /connect-src 'self'; frame-src untrusted\.example\/v1\/apps\//)
    assert.match(html.head, /frame-ancestors 'none'/)
    assert.doesNotMatch(html.head, /access-control-allow-origin/i)
    assert.equal(String(html.body), '<title>Wolfpack</title>')
    assert.equal((await request('/', 'HEAD')).body, undefined)
    assert.match(html.head, /manifest-src 'self'/)
    const manifest = await request('/manifest.webmanifest')
    assert.equal(manifest.status, 200)
    assert.match(manifest.head, /content-type: application\/manifest\+json/)
    const icon = await request('/icons/wolfpack-192.png')
    assert.equal(icon.status, 200)
    assert.match(icon.head, /content-type: image\/png/)
    assert.equal((await request('/icons/../browser.html')).status, 404)
    const asset = await request('/assets/main-Test1234.js')
    assert.equal(asset.status, 200)
    assert.match(asset.head, /max-age=31536000, immutable/)
    assert.match(asset.head, /text\/javascript/)
    for (const path of ['/v1/command', '/assets/private.txt', '/server/control.token', '/assets/%2e%2e%2fcontrol.token', '/notification-face.html']) {
      assert.equal((await request(path)).status, 404, path)
    }
    assert.equal((await request('/', 'POST')).status, 405)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
