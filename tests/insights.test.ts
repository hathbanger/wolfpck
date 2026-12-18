import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { publishPage } from '../runtime/pages.ts'
import { router } from '../server/http.ts'
import { insights } from '../server/insights.ts'
import { pageRoutes, pageStore } from '../server/pages/routes.ts'

const beacon = 'd52a635fbd5941618d90e96622542909'
const report = {
  title: 'Daily traffic',
  summary: 'Three visits yesterday, aggregates only, from the landing page.',
  stats: [{ label: 'Visits', value: '3' }],
  sections: [{ heading: 'Landing', body: 'Three visits.' }],
  sources: [{ label: 'Cloudflare Web Analytics', url: 'https://dash.cloudflare.com' }],
  dataAsOf: '2026-12-19T08:00:00Z',
}

async function serve(t: TestContext, configured: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'wp-insights-'))
  const dir = join(root, 'server')
  mkdirSync(dir)
  if (configured) writeFileSync(join(dir, 'web-analytics.json'), JSON.stringify({ beacon }))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Insights')
  const member = p.one('select owner from threads where id=?', p.agent('Bastion', 'Reports', 'B', { provider: 'ollama', model: 'fixture' })).owner as string
  const store = pageStore(join(root, 'packs'))
  const insight = insights(dir)
  const server = createServer(router([...pageRoutes(store, () => 'https://pages.wolfpck.dev', insight), ...insight.routes]))
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
  t.after(() => { server.close(); store.close(); p.db.close(); rmSync(root, { recursive: true, force: true }) })
  const { token } = publishPage(p, member, null, report)
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token }
}

test('a configured server measures Pack pages through a fixed-path frame that never carries the page token', async t => {
  const { base, token } = await serve(t, true)
  const page = await fetch(`${base}/p/${token}`)
  const html = await page.text()
  assert.match(html, /<iframe src="\/insights\/pages" hidden[^>]*><\/iframe><\/body>/)
  assert.ok(!html.includes('cloudflareinsights'))
  const csp = page.headers.get('content-security-policy')!
  assert.match(csp, /frame-src 'self'$/)
  assert.match(csp, /script-src 'nonce-[^']+';/)

  const frame = await fetch(`${base}/insights/pages`)
  assert.equal(frame.status, 200)
  const body = await frame.text()
  assert.match(body, new RegExp(`data-cf-beacon='\\{"token":"${beacon}"\\}'`))
  assert.ok(!body.includes(token))
  assert.equal(frame.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(frame.headers.get('content-security-policy'),
    "default-src 'none'; script-src https://static.cloudflareinsights.com; connect-src https://cloudflareinsights.com; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  assert.equal((await fetch(`${base}/insights/${token}`)).status, 404)
})

test('without web-analytics.json pages carry no frame and the frame route is absent', async t => {
  const { base, token } = await serve(t, false)
  const page = await fetch(`${base}/p/${token}`)
  assert.ok(!(await page.text()).includes('<iframe'))
  assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'$/)
  assert.equal((await fetch(`${base}/insights/pages`)).status, 404)
})
