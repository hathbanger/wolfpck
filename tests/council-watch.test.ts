import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createCouncil, startAssessment } from '../runtime/council.ts'
import { createCouncilWatch, hashWatchToken, listCouncilWatches, revokeCouncilWatch } from '../runtime/council-watch.ts'
import { Pack } from '../runtime/store.ts'
import { councilWatch, projectCouncilWatch, watchCsp } from '../server/council/watch.ts'
import { router } from '../server/http.ts'
import { exited, launch } from './fixtures/wolfpackd.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }
const secrets = {
  brief: 'PRIVATE-BRIEF-not-for-viewers',
  home: '/Users/owner/code/secret-checkout',
  pubkey: 'SEAT-SECRET-pubkey-material',
  other: 'OTHER-CONVERSATION-marker',
  tool: '/Users/owner/code/secret-checkout/runtime/engine.ts',
  credential: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  upload: 'UPLOAD-internal-name.pdf',
  hidden: 'HIDDEN-MESSAGE-marker',
}

function seed(packs: string) {
  const p = new Pack(packs, uuid(), 'Watch fixture')
  for (const name of ['Gavel', 'Atlas', 'Ward']) p.agent(name, name, name[0], binding)
  const [chair, architecture, security] = p.rows('select id from agents order by rowid').map((a) => a.id as string)
  const council = createCouncil(p, {
    name: 'Acme CLI',
    chair,
    members: [
      { agent: chair, lens: 'Chair' },
      { agent: architecture, lens: 'Architecture', brief: secrets.brief },
      { agent: security, lens: 'Security' },
    ],
  })
  p.run('update council_members set home=?,pubkey=? where council=? and id=?', secrets.home, secrets.pubkey, council, security)
  const personal = p.one('select id from threads where owner=? and id!=? order by rowid limit 1', architecture, council).id
  p.event(personal, null, 'owner', 'text', { text: secrets.other })
  const session = startAssessment(p, council, 'Should we pursue the agent payments PRD?')
  p.run('insert into council_assessments values(?,?,?,?,?,?)', session, architecture, 'revise', JSON.stringify({
    summary: 'The existing token service covers most of this. See ' + secrets.tool + ' for the shape.',
    findings: [{ claim: 'The vault API supports scoped credentials today.', basis: 'confirmed', ref: 'prd.md L40-52', internal: secrets.pubkey }],
    risks: ['A second token service doubles the audit surface.'],
    questions: ['Who owns refunds?'],
    task: 'leaky-task-id',
  }), null, Date.now())
  p.run('insert into council_temperatures values(?,?,?,?,?)', session, architecture, 62, 'Reusable', Date.now())
  p.run('insert into council_positions values(?,?,?,?,?,?,?)', session, security, architecture, 1, 'dispute', 'Scopes are coarse.', Date.now())
  p.event(council, null, 'owner', 'text', { text: 'Weigh the PRD. Token ' + secrets.credential })
  p.event(council, null, architecture, 'text', { text: 'ARCH-REPLY reuse the vault, not ' + secrets.tool, tool: secrets.tool })
  p.event(council, null, architecture, 'coding_tool', { tool: 'coding.ast_grep', id: uuid(), summary: secrets.tool })
  p.event(council, null, 'owner', 'upload', { files: [{ name: secrets.upload, path: secrets.home }] })
  const hidden = p.event(council, null, 'owner', 'text', { text: secrets.hidden })
  p.run('insert into hidden_messages values(?)', hidden)
  p.event(council, null, security, 'council_position', {
    target: architecture, finding: 1, position: 'dispute', reason: 'Scopes are coarse.', claim: 'The vault API supports scoped credentials today.', pack: p.id,
  })
  p.event(council, null, 'system', 'council_assessments', { session })
  return { p, council, session, chair, architecture, security, personal }
}

function fixture(t: { after: (fn: () => unknown) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-watch-'))
  const packs = join(root, 'packs')
  const dist = join(root, 'dist')
  mkdirSync(join(dist, 'assets'), { recursive: true })
  writeFileSync(join(dist, 'council-watch.html'), '<!doctype html><html><head><title>Wolfpack Council Watch</title></head><body><script type="module" src="/w/assets/app.js"></script><div id="root"></div></body></html>')
  writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)')
  const seeded = seed(packs)
  let clock = Date.now()
  const watch = councilWatch({ packs, dist, now: () => clock, publicUrl: () => 'https://pages.wolfpck.dev', hosts: () => ['council.wolfpck.app', 'COUNCIL.wolfpck.dev'] })
  const server = createServer(router(watch.routes))
  t.after(async () => {
    watch.close()
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
    seeded.p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const listening = new Promise<string>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
  )
  return { ...seeded, root, packs, watch, listening, advance: (ms: number) => (clock += ms), now: () => clock }
}

const tokenOf = (url: string) => /\/w\/([A-Za-z0-9_-]{43})$/.exec(url)![1]

test('a watch link is created with an unguessable token, stored hashed, listed and revoked', (t) => {
  const f = fixture(t)
  const created = createCouncilWatch(f.p, { thread: f.council })
  const token = tokenOf(created.url)
  assert.equal(Buffer.from(token, 'base64url').length, 32)
  const row = f.p.one('select * from council_watches where id=?', created.id)
  assert.equal(row.token_hash, hashWatchToken(token))
  assert.ok(!JSON.stringify(f.p.rows('select * from council_watches')).includes(token), 'the token itself is never stored')
  assert.deepEqual(listCouncilWatches(f.p, f.council).map((l) => l.id), [created.id])
  assert.equal(revokeCouncilWatch(f.p, created.id), true)
  assert.equal(revokeCouncilWatch(f.p, created.id), false)
  assert.deepEqual(listCouncilWatches(f.p, f.council), [])
  assert.throws(() => createCouncilWatch(f.p, { thread: f.personal }), /Choose a Council/)
})

test('create, view, revoke, then a plain 404 that matches an unknown and an expired link', async (t) => {
  const f = fixture(t)
  const base = await f.listening
  const created = createCouncilWatch(f.p, { thread: f.council })
  const token = tokenOf(created.url)

  const page = await fetch(`${base}/w/${token}`)
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(page.headers.get('content-security-policy'), watchCsp)
  assert.doesNotMatch(watchCsp, /unsafe-inline|unsafe-eval/)
  assert.match(watchCsp, /script-src 'self'/)
  assert.equal(page.headers.get('set-cookie'), null)
  assert.match(await page.text(), /\/w\/assets\/app\.js/)
  const asset = await fetch(`${base}/w/assets/app.js`)
  assert.equal(asset.status, 200)
  assert.match(asset.headers.get('content-type') ?? '', /javascript/)
  assert.equal((await fetch(`${base}/w/assets/..%2Fcouncil-watch.html`)).status, 404)

  const state = await fetch(`${base}/w/${token}/state`)
  assert.equal(state.status, 200)
  assert.equal(state.headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.equal(state.headers.get('set-cookie'), null)
  const view = await state.json()
  assert.equal(view.name, 'Acme CLI')
  assert.deepEqual(view.members.map((m: any) => m.name), ['Gavel', 'Atlas', 'Ward'])
  assert.ok(view.events.some((e: any) => /ARCH-REPLY/.test(e.body.text ?? '')))

  const expired = createCouncilWatch(f.p, { thread: f.council, days: 1 }, f.now() - 2 * 86_400_000)
  revokeCouncilWatch(f.p, created.id)
  const answers = await Promise.all(
    [token, tokenOf(expired.url), 'A'.repeat(43)].flatMap((tk) => [`/w/${tk}`, `/w/${tk}/state`, `/w/${tk}/events`]).map(async (path) => {
      const res = await fetch(base + path)
      return { status: res.status, type: res.headers.get('content-type'), robots: res.headers.get('x-robots-tag'), body: await res.text() }
    }),
  )
  for (const answer of answers) assert.deepEqual(answer, answers[0])
  assert.deepEqual(answers[0], { status: 404, type: 'text/plain; charset=utf-8', robots: 'noindex, nofollow', body: 'Not found\n' })
})

test('the viewer is served at /<token> only on the council hosts', async (t) => {
  const f = fixture(t)
  const base = await f.listening
  const token = tokenOf(createCouncilWatch(f.p, { thread: f.council }).url)
  const { request } = await import('node:http')
  const get = (path: string, host: string) =>
    new Promise<{ status: number; csp?: string }>((resolve, reject) => {
      const url = new URL(base)
      request({ host: url.hostname, port: url.port, path, headers: { host } }, (res) => {
        res.resume()
        resolve({ status: res.statusCode!, csp: res.headers['content-security-policy'] as string | undefined })
      }).on('error', reject).end()
    })
  assert.deepEqual(await get(`/${token}`, 'council.wolfpck.app'), { status: 200, csp: watchCsp })
  assert.deepEqual(await get(`/${token}`, 'COUNCIL.wolfpck.dev:443'), { status: 200, csp: watchCsp })
  assert.equal((await get(`/${token}`, 'pages.wolfpck.dev')).status, 404)
  assert.equal((await get(`/${token}`, '127.0.0.1')).status, 404)
  assert.equal((await get(`/w/${token}`, 'pages.wolfpck.dev')).status, 200)
  const preview = await (await fetch(`${base}/w/${token}`, {headers:{host:'untrusted.example'}})).text()
  assert.match(preview, /<meta property="og:image" content="https:\/\/pages\.wolfpck\.dev\/share-assets\/wolfpack-council-v3\.jpg">/)
  assert.match(preview, /<meta name="twitter:card" content="summary_large_image">/)
  assert.doesNotMatch(preview, /untrusted\.example|Acme CLI|og:url|rel="canonical"/)
  assert.ok(!preview.includes(token))
  assert.equal((await get(`/${'B'.repeat(43)}`, 'council.wolfpck.app')).status, 404)
})

test('the projection carries only the allowlisted council fields', (t) => {
  const f = fixture(t)
  const db = new DatabaseSync(join(f.packs, f.p.id, 'state.sqlite'), { readOnly: true })
  t.after(() => db.close())
  const series = f.p.one("select coalesce(json_extract(config,'$.series'),id) s from councils where id=?", f.council).s
  const view: any = projectCouncilWatch(db, series)
  const text = JSON.stringify(view)
  const internalIds = [f.p.id, f.council, f.session, f.chair, f.architecture, f.security, f.personal,
    ...f.p.rows('select id from tasks').map((r) => r.id), ...f.p.rows('select id from events').map((r) => r.id),
    ...f.p.rows('select root from council_sessions').map((r) => r.root)]
  for (const id of internalIds) assert.ok(!text.includes(id), 'an internal id leaked: ' + id)
  for (const [name, value] of Object.entries(secrets)) assert.ok(!text.includes(value), 'leaked ' + name)
  assert.ok(!text.includes('leaky-task-id'))
  assert.ok(!/\/Users\//.test(text), 'a disk path leaked')
  assert.deepEqual(Object.keys(view).sort(), [
    'agents', 'artifacts', 'assessments', 'briefs', 'docket', 'events', 'hearings', 'members', 'murmurs', 'name',
    'positions', 'posts', 'reports', 'sessions', 'sittings', 'temperatures', 'turns',
  ])
  assert.deepEqual(Object.keys(view.members[0]).sort(), ['chair', 'council', 'id', 'kind', 'lens', 'name'])
  assert.deepEqual(Object.keys(view.agents[0]).sort(), ['avatar', 'color', 'glasses', 'id', 'name', 'pattern', 'portrait_index'])
  assert.deepEqual(Object.keys(view.assessments[0].body.findings[0]).sort(), ['basis', 'claim', 'ref'])
  assert.deepEqual(new Set(view.events.map((e: any) => e.kind)), new Set(['text', 'council_position', 'council_assessments']))
  for (const e of view.events) assert.deepEqual(Object.keys(e).filter((k) => !['id', 'thread', 'kind', 'author', 'body', 'at'].includes(k)), [])
  const position = view.events.find((e: any) => e.kind === 'council_position')
  assert.deepEqual(Object.keys(position.body).sort(), ['claim', 'finding', 'position', 'reason', 'target'])
  assert.equal(position.body.target, view.members.find((m: any) => m.name === 'Atlas').id)
  assert.match(view.events.find((e: any) => /Weigh the PRD/.test(e.body.text ?? '')).body.text, /Token \[redacted\]/)
  assert.match(view.assessments[0].body.summary, /\[path\]/)
  assert.equal(view.murmurs.find((m: any) => m.member === position.body.target).text, 'Assessment filed')
})

test('an open live stream gets updates and closes as soon as its link is revoked', async (t) => {
  const f = fixture(t)
  const base = await f.listening
  const created = createCouncilWatch(f.p, { thread: f.council })
  const token = tokenOf(created.url)
  const res = await fetch(`${base}/w/${token}/events`)
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/)
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow')
  const reader = res.body!.getReader()
  t.after(() => reader.cancel().catch(() => {}))
  const decoder = new TextDecoder()
  let buffer = ''
  const next = async (pattern: RegExp, ms = 4_000) => {
    const deadline = Date.now() + ms
    while (!pattern.test(buffer)) {
      if (Date.now() > deadline) throw Error('timed out waiting for ' + pattern)
      const { value, done } = await reader.read()
      if (done) return 'closed'
      buffer += decoder.decode(value, { stream: true })
    }
    return buffer
  }
  assert.match(await next(/event: state\ndata: .*ARCH-REPLY/), /"name":"Acme CLI"/)
  buffer = ''
  f.p.event(f.council, null, f.security, 'text', { text: 'WARD-LIVE scopes need work' })
  f.watch.changed(f.p.id)
  f.advance(1_000)
  await next(/WARD-LIVE/)
  const started = Date.now()
  revokeCouncilWatch(f.p, created.id)
  f.advance(1_000)
  for (;;) {
    const { done } = await reader.read()
    if (done) break
  }
  assert.ok(Date.now() - started < 3_000, 'the stream closed within the poll interval')
  assert.equal(f.watch.viewers(), 0)
})

test('viewers per link are capped and the public site has no write route', async (t) => {
  const f = fixture(t)
  const base = await f.listening
  const token = tokenOf(createCouncilWatch(f.p, { thread: f.council }).url)
  assert.ok(f.watch.routes.every(([method]) => method === 'GET'), 'every watch route is a read')
  for (const path of [`/w/${token}`, `/w/${token}/state`, `/w/${token}/events`, `/w/${token}/message`, `/w/${token}/command`, '/v1/command'])
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: '{"action":"message","args":{"text":"hi"}}' })
      assert.ok(res.status === 404 || res.status === 405, `${method} ${path} answered ${res.status}`)
    }
  assert.equal(f.p.one("select count(*) n from events where kind='text' and json_extract(body,'$.text')='hi'").n, 0)
  const open: ReadableStreamDefaultReader[] = []
  t.after(() => Promise.all(open.map((r) => r.cancel().catch(() => {}))))
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${base}/w/${token}/events`, { headers: { 'cf-connecting-ip': '198.51.100.' + i } })
    assert.equal(res.status, 200)
    open.push(res.body!.getReader())
  }
  assert.equal((await fetch(`${base}/w/${token}/events`, { headers: { 'cf-connecting-ip': '198.51.100.99' } })).status, 429)
})

test('requests from one address are rate limited', async (t) => {
  const f = fixture(t)
  const base = await f.listening
  const token = tokenOf(createCouncilWatch(f.p, { thread: f.council }).url)
  const statuses: number[] = []
  for (let i = 0; i < 70; i++) {
    const res = await fetch(`${base}/w/${token}/state`, { headers: { 'cf-connecting-ip': '203.0.113.7' } })
    await res.arrayBuffer()
    statuses.push(res.status)
  }
  assert.equal(statuses.filter((s) => s === 200).length, 60)
  assert.equal(statuses.at(-1), 429)
  assert.equal((await fetch(`${base}/w/${token}/state`, { headers: { 'cf-connecting-ip': '203.0.113.8' } })).status, 200)
})

test('wolfpackd creates and revokes a watch link that its public site serves', { timeout: 20_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpackd-watch-'))
  const { p, council } = seed(join(root, 'packs'))
  const pack = p.id
  p.db.close()
  const server = launch(root)
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  const { port, publicPort } = await server.listening
  const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const command = async (action: string, args: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/command`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + control, 'content-type': 'application/json' },
      body: JSON.stringify({ action, args: { pack, ...args } }),
    })
    const body = await res.json()
    if (!res.ok) throw Error(body.error)
    return body.result
  }
  const created = await command('councilWatchCreate', { thread: council })
  assert.match(created.url, new RegExp(`^http://127\\.0\\.0\\.1:${publicPort}/w/[A-Za-z0-9_-]{43}$`))
  const site = `http://127.0.0.1:${publicPort}`
  const token = tokenOf(created.url)
  const live = await fetch(`${site}/w/${token}/state`)
  assert.equal(live.status, 200)
  assert.equal((await live.json()).name, 'Acme CLI')
  assert.deepEqual((await command('councilWatchList', { thread: council })).map((l: any) => l.id), [created.id])
  assert.equal(await command('councilWatchRevoke', { id: created.id }), true)
  const gone = await fetch(`${site}/w/${token}/state`)
  assert.equal(gone.status, 404)
  assert.equal(await gone.text(), 'Not found\n')
  assert.ok(!server.output().includes(token), 'the token never reaches the daemon log')
})
