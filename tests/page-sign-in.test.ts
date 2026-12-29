import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer, get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { operatorRoom, pageInteract } from '../runtime/page-interactions.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { ownerNotificationAllowed } from '../runtime/notification-policy.ts'
import { Pack } from '../runtime/store.ts'
import { agentPageAccess, announceAccessRequest, grantPageAccess, listPages, publishPage, setPackPageAccess, setPageAccess } from '../runtime/pages.ts'
import { allows, matchesRule, narrows, pageAccess, type Viewer } from '../runtime/page-access.ts'
import { router } from '../server/http.ts'
import { pageRoutes, pageStore } from '../server/pages/routes.ts'
import { viewerAuth } from '../server/viewer-auth/routes.ts'
import { viewerAuthStore } from '../server/viewer-auth/store.ts'
import { verifyIdToken, type Endpoints } from '../server/viewer-auth/providers.ts'
import { adoptViewer, claimPersonInvite, createPersonInvite, dossierInterview, lookupDossiers, memberPacks, peopleDirectory, rememberPerson, reviewPerson } from '../runtime/people.ts'
import type { InterviewClient } from '../server/viewer-auth/dossier-interview.ts'

const report = {
  title: 'Q4 launch readiness',
  summary: 'Two blockers remain, both owned and scheduled for this week before the launch review.',
  sections: [{ heading: 'Blockers', body: 'Billing migration and the iOS review.' }],
}
const key = Buffer.alloc(32, 7)

function fakeProviders() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const kid = 'test-' + randomBytes(4).toString('hex')
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }
  const people: Record<string, { google?: Record<string, unknown>; github?: { user: Record<string, unknown>; emails: unknown[]; orgs: unknown[] } }> = {}
  const challenges = new Map<string, { challenge: string; nonce?: string; redirect: string }>()
  const calls: string[] = []
  const idToken = (claims: Record<string, unknown>) => {
    const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const input = part({ alg: 'RS256', kid, typ: 'JWT' }) + '.' + part(claims)
    return input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')
  }
  const endpoints: Endpoints = {
    google: { authorize: 'https://idp.test/google/authorize', token: 'https://idp.test/google/token', jwks: 'https://idp.test/google/jwks', issuers: ['https://accounts.google.com'] },
    github: { authorize: 'https://idp.test/github/authorize', token: 'https://idp.test/github/token', api: 'https://idp.test/github/api' },
  }
  const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    calls.push(`${init.method ?? 'GET'} ${url.pathname}`)
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'max-age=600' } })
    if (url.pathname === '/google/jwks') return reply({ keys: [jwk] })
    if (url.pathname.endsWith('/token') && init.method === 'POST' && !url.pathname.startsWith('/github/api')) {
      const form = new URLSearchParams(String(init.body))
      const flow = challenges.get(form.get('code')!)
      if (!flow) return reply({ error: 'bad_verification_code' })
      if (createHash('sha256').update(form.get('code_verifier')!).digest('base64url') !== flow.challenge) return reply({ error: 'invalid_grant' })
      if (form.get('redirect_uri') !== flow.redirect || form.get('client_secret') !== 'shhh-very-secret') return reply({ error: 'invalid_client' })
      const person = people[form.get('code')!]
      if (url.pathname.startsWith('/google'))
        return reply({ id_token: idToken({ iss: 'https://accounts.google.com', aud: 'google-client-id-123', exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000), nonce: flow.nonce, ...person.google }) })
      return reply({ access_token: 'gho_' + form.get('code') })
    }
    const who = String((init.headers as Record<string, string>)?.authorization ?? '').replace('Bearer gho_', '')
    if (url.pathname === '/github/api/user') return reply(people[who].github!.user)
    if (url.pathname === '/github/api/user/emails') return reply(people[who].github!.emails)
    if (url.pathname === '/github/api/user/orgs') return reply(people[who].github!.orgs)
    if (url.pathname.startsWith('/github/api/applications/')) return new Response(null, { status: 204 })
    return reply({ error: 'unexpected' }, 404)
  }) as typeof fetch
  return { endpoints, fetcher, people, challenges, calls, idToken, jwk }
}

async function serve(t: TestContext, interviewClient?: () => InterviewClient) {
  const root = mkdtempSync(join(tmpdir(), 'wp-page-auth-'))
  const p = new Pack(join(root, 'packs'), randomUUID(), 'Launch')
  const member = p.one('select owner from threads where id=?', p.agent('Bastion', 'Reports', 'B', { provider: 'ollama', model: 'fixture' })).owner as string
  const idp = fakeProviders()
  const auth = viewerAuthStore(join(root, 'server'), () => key)
  let base = ''
  const viewers = viewerAuth(auth, { publicUrl: () => base, fetch: idp.fetcher, endpoints: idp.endpoints, interviewClient })
  const store = pageStore(join(root, 'packs'))
  const command = async (action: string, args: Record<string, unknown>) => {
    if (action === 'hostedPageInteract') {
      assert.equal(args.pack,p.id)
      return pageInteract(p,String(args.id),{ownerPage:false,viewer:args.viewer as Viewer,owner:args.owner===true},args.operation,
        async r=>{assert.equal(r.member,member);assert.match(r.page,/Q4 launch/);return 'A private reply'})
    }
    if (action === 'grantPageAccess') return grantPageAccess(p, String(args.token), String(args.rule))
    if (action === 'pageAccessRequested') return announceAccessRequest(p, String(args.token), String(args.who), args.name as string | undefined)
    if (action === 'setPageAccess') return setPageAccess(p, String(args.token), args.access)
    throw Error('unexpected ' + action)
  }
  const server = createServer(router([...pageRoutes(store, () => base, undefined, viewers, command), ...viewers.dossierRoutes(root), ...viewers.ownerRoutes(command)]))
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  t.after(() => { server.close(); store.close(); auth.close(); p.db.close(); rmSync(root, { recursive: true, force: true }) })

  async function signIn(provider: 'google' | 'github', code: string, next: string) {
    const start = await fetch(`${base}/auth/${provider}/start?next=${encodeURIComponent(next)}`, { redirect: 'manual' })
    assert.equal(start.status, 303)
    const authorize = new URL(start.headers.get('location')!)
    const flowCookie = start.headers.get('set-cookie')!.split(';')[0]
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')
    idp.challenges.set(code, { challenge: authorize.searchParams.get('code_challenge')!, nonce: authorize.searchParams.get('nonce') ?? undefined, redirect: authorize.searchParams.get('redirect_uri')! })
    const back = await fetch(`${base}/auth/${provider}/callback?code=${code}&state=${authorize.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: flowCookie } })
    const cookies = back.headers.getSetCookie()
    const session = cookies.find((c) => c.startsWith('wolfpack_viewer='))
    return { back, authorize, session: session?.split(';')[0], cookies }
  }
  return { base, p, member, idp, auth, signIn, root }
}

test('audience rules match verified identities and only narrow a Pack default', () => {
  const ada: Viewer = { provider: 'google', subject: '1', email: 'ada@acme.com', hostedDomain: 'acme.com' }
  const octo: Viewer = { provider: 'github', subject: '2', login: 'octocat', email: 'octo@gmail.com', orgs: ['acme'] }
  assert.ok(matchesRule('@acme.com', ada))
  assert.ok(!matchesRule('@acme.com', { ...ada, hostedDomain: 'evil.com' }))
  assert.ok(matchesRule('github-org:acme', octo) && !matchesRule('github-org:acme', ada))
  assert.ok(matchesRule('github:octocat', octo) && !matchesRule('github:octocat', { ...ada, login: 'octocat' }))
  assert.ok(allows(pageAccess.parse({ mode: 'signed-in', allow: [] }), octo, ['github:octocat']))
  assert.ok(!allows(pageAccess.parse({ mode: 'signed-in', allow: [] }), ada, ['github:octocat']))
  const team = pageAccess.parse({ mode: 'signed-in', allow: ['@acme.com', 'github:octocat'] })
  assert.ok(narrows(team, pageAccess.parse({ mode: 'signed-in', allow: ['ada@acme.com'] })))
  assert.ok(!narrows(team, pageAccess.parse({ mode: 'signed-in', allow: ['eve@evil.com'] })))
  assert.ok(!narrows(team, { mode: 'link' }))
  assert.throws(() => pageAccess.parse({ mode: 'signed-in', allow: ['not a rule'] }))
})

test('a signed-in page sends strangers to sign in, admits Google Workspace coworkers and records who viewed it', async (t) => {
  const s = await serve(t)
  s.auth.saveConfig({ google: { clientId: 'google-client-id-123' }, owner: ['github:acme-owner'] })
  s.auth.saveSecret('google', 'shhh-very-secret')
  const { token } = publishPage(s.p, s.member, null, report, agentPageAccess(s.p, ['@acme.com']))
  const page = `/p/${token}`

  const anonymous = await fetch(s.base + page, { redirect: 'manual' })
  assert.equal(anonymous.status,200)
  const gate=await anonymous.text()
  assert.match(gate,/property="og:title" content="Q4 launch readiness/)
  assert.match(gate,/Continue with Google/)
  assert.doesNotMatch(gate,/application\/ld\+json/)
  const md = await fetch(s.base + page + '.md')
  assert.equal(md.status, 401)
  assert.equal((await md.json()).error, 'sign_in_required')
  const card = await fetch(`${s.base}${page}/card-v5.jpg`)
  assert.equal(card.status, 200)
  const oldCard = await fetch(`${s.base}${page}/card-v2.jpg`)
  assert.equal(oldCard.status, 200)
  assert.deepEqual(Buffer.from(await oldCard.arrayBuffer()), Buffer.from(await card.arrayBuffer()))

  const screen = await fetch(`${s.base}/auth/signin?next=${encodeURIComponent(page)}`)
  const html = await screen.text()
  assert.match(html, /class="wolfpack-brand-mark"/)
  assert.match(html, /Continue with Google/)
  assert.doesNotMatch(html, /Continue with GitHub/)
  assert.doesNotMatch(html, /Q4 launch/)
  assert.match(screen.headers.get('content-security-policy')!, /default-src 'none'; style-src 'nonce-/)
  assert.doesNotMatch(html, / style="/)

  s.idp.people.ada = { google: { sub: 'g-ada', email: 'ada@acme.com', email_verified: true, hd: 'acme.com', name: 'Ada Lovelace' } }
  const ada = await s.signIn('google', 'ada', page)
  assert.equal(ada.back.status, 303)
  assert.equal(ada.back.headers.get('location'), page)
  assert.ok(ada.session)
  assert.match(ada.cookies.find((c) => c.startsWith('wolfpack_viewer='))!, /HttpOnly; SameSite=Lax/)
  assert.ok(ada.cookies.some((c) => /^wolfpack_signin=;.*Max-Age=0/.test(c)))

  const opened = await fetch(s.base + page, { headers: { cookie: ada.session! } })
  assert.equal(opened.status, 200)
  const body = await opened.text()
  assert.match(body, /Q4 launch readiness/)
  assert.match(body, /ada@acme\.com/)
  assert.match(body, /Only people it was shared with can open this link/)
  assert.match(opened.headers.get('content-security-policy')!, /form-action 'self'/)
  assert.equal(opened.headers.get('cache-control'), 'private, no-store')
  assert.equal(opened.headers.get('access-control-allow-origin'), null)
  assert.equal((await fetch(s.base + page + '.json', { headers: { cookie: ada.session! } })).status, 200)
  assert.equal(s.auth.views(token)[0].email, 'ada@acme.com')

  const replay = await fetch(`${s.base}/auth/google/callback?code=ada&state=${ada.authorize.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: 'wolfpack_signin=' + ada.authorize.searchParams.get('state') } })
  assert.equal(replay.status, 400)

  const signout = await fetch(`${s.base}/auth/signout?next=${encodeURIComponent(page)}`, { method: 'POST', headers: { cookie: ada.session!, origin: 'https://evil.example' } })
  assert.equal(signout.status, 403)
  const out = await fetch(`${s.base}/auth/signout?next=${encodeURIComponent(page)}`, { method: 'POST', headers: { cookie: ada.session!, origin: s.base } })
  assert.equal(out.status, 200)
  assert.match(await (await fetch(s.base + page, { redirect:'manual', headers:{cookie:ada.session!} })).text(),/Continue with Google/)
})

test('a GitHub viewer outside the audience can request access and the owner approves it into the page', async (t) => {
  const s = await serve(t)
  s.auth.saveConfig({ github: { clientId: 'github-client-id-123' } })
  s.auth.saveSecret('github', 'shhh-very-secret')
  setPackPageAccess(s.p, { mode: 'signed-in', allow: ['github-org:acme'] })
  const { token } = publishPage(s.p, s.member, null, report)
  const page = `/p/${token}`
  assert.deepEqual(listPages(s.p)[0].access, { mode: 'signed-in', allow: ['github-org:acme'] })

  s.idp.people.mem = { github: { user: { id: 7, login: 'Member', name: 'Org Member' }, emails: [{ email: 'm@acme.com', verified: true, primary: true }], orgs: [{ login: 'Acme' }] } }
  const member = await s.signIn('github', 'mem', page)
  assert.match(member.authorize.searchParams.get('scope')!, /read:org/)
  assert.equal((await fetch(s.base + page, { headers: { cookie: member.session! } })).status, 200)
  assert.ok(s.idp.calls.includes('DELETE /github/api/applications/github-client-id-123/token'))

  s.idp.people.guest = { github: { user: { id: 9, login: 'guest' }, emails: [{ email: 'guest@other.dev', verified: true, primary: true }, { email: 'unverified@acme.com', verified: false, primary: false }], orgs: [] } }
  const guest = await s.signIn('github', 'guest', page)
  const denied = await fetch(s.base + page, { headers: { cookie: guest.session! } })
  assert.equal(denied.status, 403)
  assert.match(await denied.text(), /Request access/)

  const feed = desktopMessages()
  feed.watch(s.p)
  const sent = await fetch(`${s.base}/auth/request?next=${encodeURIComponent(page)}`, {
    method: 'POST', headers: { cookie: guest.session!, origin: s.base, 'content-type': 'application/x-www-form-urlencoded' }, body: 'note=Reviewing+for+launch',
  })
  assert.equal(sent.status, 200)
  const requests = await (await fetch(`${s.base}/v1/viewer-auth/requests`)).json()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].note, 'Reviewing for launch')
  await fetch(`${s.base}/auth/request?next=${encodeURIComponent(page)}`, {
    method: 'POST', headers: { cookie: guest.session!, origin: s.base, 'content-type': 'application/x-www-form-urlencoded' }, body: 'note=Again',
  })
  const alerts = feed.collect(s.p)
  assert.equal(alerts.length, 1)
  assert.match(alerts[0].body, /^guest@other\.dev asked to open “Q4 launch readiness”\. Reply “let guest@other\.dev in”, or \[?approve or decline/)
  assert.equal(alerts[0].attention, true)
  assert.notEqual(alerts[0].push, false)
  assert.ok(ownerNotificationAllowed(s.p, alerts[0]))
  const [saved] = s.p.rows("select body from events where json_extract(body,'$.pageAccessRequest') is not null")
  assert.doesNotMatch(saved.body, /Reviewing|Again/)
  assert.match(saved.body, /#requests/)
  const pending = await fetch(s.base + page, { headers: { cookie: guest.session! } })
  assert.match(await pending.text(), /waiting for the owner/)

  const approve = await fetch(`${s.base}/v1/viewer-auth/requests/${requests[0].id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approved' }) })
  assert.equal(approve.status, 200)
  assert.deepEqual(listPages(s.p)[0].access, { mode: 'signed-in', allow: ['github-org:acme', 'guest@other.dev'] })
  assert.equal((await fetch(s.base + page, { headers: { cookie: guest.session! } })).status, 200)

  const sessions = await (await fetch(`${s.base}/v1/viewer-auth/sessions`)).json()
  assert.equal(sessions.length, 2)
  const revoked = await (await fetch(`${s.base}/v1/viewer-auth/sessions/${sessions[0].id}`, { method: 'DELETE' })).json()
  assert.equal(revoked.revoked, 1)
})

test('signing in lands on a home that lists what each account may open, and the owner approves requests from it', async (t) => {
  const s = await serve(t)
  s.auth.saveConfig({ github: { clientId: 'github-client-id-123' }, owner: ['github:acme-owner'] })
  s.auth.saveSecret('github', 'shhh-very-secret')
  const shared = publishPage(s.p, s.member, null, { ...report, title: 'Shared with the guest' }, agentPageAccess(s.p, ['github:guest']))
  const secret = publishPage(s.p, s.member, null, { ...report, title: 'Owner only plan' }, agentPageAccess(s.p, ['owner']))
  const open = publishPage(s.p, s.member, null, { ...report, title: 'Public link page' })

  const anonymous = await fetch(s.base + '/')
  assert.equal(anonymous.status, 200)
  assert.match(await anonymous.text(), /Sign in to Wolfpack[\s\S]*\/auth\/github\/start\?next=%2F/)

  s.idp.people.owner = { github: { user: { id: 1, login: 'acme-owner', name: 'Andrew H' }, emails: [{ email: 'owner@example.com', verified: true, primary: true }], orgs: [] } }
  const owner = await s.signIn('github', 'owner', '/')
  assert.equal(owner.back.headers.get('location'), '/')
  const ownerHome = await (await fetch(s.base + '/', { headers: { cookie: owner.session! } })).text()
  assert.match(ownerHome, /Welcome back, Andrew/)
  assert.match(ownerHome, /class="chip owner">Owner/)
  for (const page of [shared, secret, open]) assert.ok(ownerHome.includes(`href="/p/${page.token}"`))
  assert.match(ownerHome, /Anyone with the link/)

  s.idp.people.guest = { github: { user: { id: 9, login: 'guest', name: 'Guest Person' }, emails: [{ email: 'guest@other.dev', verified: true, primary: true }], orgs: [] } }
  const guest = await s.signIn('github', 'guest', '/')
  const guestHome = await (await fetch(s.base + '/', { headers: { cookie: guest.session! } })).text()
  assert.ok(guestHome.includes(`href="/p/${shared.token}"`))
  assert.ok(!guestHome.includes(secret.token) && !guestHome.includes(open.token), 'guests see only pages shared with them')
  assert.doesNotMatch(guestHome, /chip owner|Access requests/)

  const page = `/p/${secret.token}`
  const badge = await (await fetch(s.base + `/p/${shared.token}`, { headers: { cookie: guest.session! } })).text()
  assert.match(badge, /class="h" href="\/"/)
  assert.match(await (await fetch(s.base + page, { headers: { cookie: guest.session! } })).text(), /href="\/">Pages shared with you/)
  await fetch(`${s.base}/auth/request?next=${encodeURIComponent(page)}`, {
    method: 'POST', headers: { cookie: guest.session!, origin: s.base, 'content-type': 'application/x-www-form-urlencoded' }, body: 'note=Please',
  })
  const withRequest = await (await fetch(s.base + '/', { headers: { cookie: owner.session! } })).text()
  const id = withRequest.match(/action="\/auth\/requests\/([0-9a-f-]{36})"/)?.[1]
  assert.ok(id, 'the owner home lists the open request')
  assert.match(withRequest, /Guest Person[\s\S]*wants <a href="\/p\/[a-f0-9]{48}">Owner only plan/)

  const form = { 'content-type': 'application/x-www-form-urlencoded', origin: s.base }
  assert.equal((await fetch(`${s.base}/auth/requests/${id}`, { method: 'POST', headers: { ...form, cookie: guest.session! }, body: 'decision=approved' })).status, 403)
  assert.equal((await fetch(`${s.base}/auth/requests/${id}`, { method: 'POST', headers: { ...form, origin: 'https://evil.example', cookie: owner.session! }, body: 'decision=approved' })).status, 403)
  const approved = await fetch(`${s.base}/auth/requests/${id}`, { method: 'POST', redirect: 'manual', headers: { ...form, cookie: owner.session! }, body: 'decision=approved' })
  assert.equal(approved.status, 303)
  assert.equal(approved.headers.get('location'), '/#requests')
  assert.equal((await fetch(s.base + page, { headers: { cookie: guest.session! } })).status, 200)
  assert.ok((await (await fetch(s.base + '/', { headers: { cookie: guest.session! } })).text()).includes(page))
})

test('link pages stay public, agents cannot widen a private Pack, and client secrets are sealed at rest', async (t) => {
  const s = await serve(t)
  const open = publishPage(s.p, s.member, null, report)
  const res = await fetch(`${s.base}/p/${open.token}`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('access-control-allow-origin'), '*')

  setPackPageAccess(s.p, { mode: 'signed-in', allow: ['@acme.com'] })
  assert.throws(() => agentPageAccess(s.p, ['eve@evil.com']), /limits who can open/)
  assert.throws(() => agentPageAccess(s.p, { mode: 'link' }), /limits who can open/)
  assert.deepEqual(agentPageAccess(s.p, ['ada@acme.com']), { mode: 'signed-in', allow: ['ada@acme.com'] })
  const unconfigured = publishPage(s.p, s.member, null, report)
  const screen = await fetch(`${s.base}/auth/signin?next=/p/${unconfigured.token}`)
  assert.match(await screen.text(), /isn’t set up on this server/)

  s.auth.saveSecret('google', 'shhh-very-secret')
  const sealed = join(s.root, 'server', 'viewer-auth.sealed')
  assert.ok(existsSync(sealed))
  assert.equal(statSync(sealed).mode & 0o077, 0)
  assert.ok(!readFileSync(sealed).includes('shhh-very-secret'))
  assert.equal(viewerAuthStore(join(s.root, 'server'), () => key).secret('google'), 'shhh-very-secret')
  assert.throws(() => viewerAuthStore(join(s.root, 'server'), () => Buffer.alloc(32, 1)).secret('google'))

  const unsafe = await fetch(`${s.base}/auth/google/start?next=https://evil.example/phish`, { redirect: 'manual' })
  assert.equal(unsafe.status, 404)
})

test('Google identities are rejected on a bad signature, audience, issuer, expiry or nonce', async () => {
  const idp = fakeProviders()
  const good = { iss: 'https://accounts.google.com', aud: 'cid', sub: 's', nonce: 'n', exp: Math.floor(Date.now() / 1000) + 60 }
  const key = async () => idp.jwk
  const check = (claims: Record<string, unknown>, nonce = 'n') => verifyIdToken(idp.idToken(claims), { key, clientId: 'cid', nonce, issuers: ['https://accounts.google.com'] })
  assert.equal((await check(good)).sub, 's')
  await assert.rejects(check({ ...good, aud: 'other' }), /another app/)
  await assert.rejects(check({ ...good, iss: 'https://evil' }), /unexpected issuer/)
  await assert.rejects(check({ ...good, exp: 1 }), /expired/)
  await assert.rejects(check(good, 'other'), /replayed/)
  const forged = idp.idToken(good).split('.')
  forged[1] = Buffer.from(JSON.stringify({ ...good, sub: 'admin' })).toString('base64url')
  await assert.rejects(verifyIdToken(forged.join('.'), { key, clientId: 'cid', nonce: 'n', issuers: ['https://accounts.google.com'] }), /invalid signature/)
})

test('a running wolfpackd serves sign-in publicly and keeps its setup behind owner credentials, end to end through wolfpackctl auth', async (t) => {
  const { wolfpackd, serverEnv } = await import('./fixtures/wolfpackd.ts')
  const { execFileSync } = await import('node:child_process')
  const d = await wolfpackd(t)
  const ctl = (args: string[], input?: string) => execFileSync(process.execPath, [join(import.meta.dirname, '..', 'server', 'ctl.ts'), '--root', d.root, ...args],
    { env: { ...serverEnv, HOME: d.root }, input, encoding: 'utf8' })

  assert.equal((await fetch(d.url + '/v1/viewer-auth')).status, 401)
  assert.equal((await fetch(d.publicUrl + '/v1/viewer-auth')).status, 404)
  const screen = await fetch(d.publicUrl + '/auth/signin')
  assert.equal(screen.status, 200)
  assert.match(await screen.text(), /Sign in to Wolfpack/)

  assert.match(ctl(['auth']), /GitHub  not set up[\s\S]*redirect URI: http:\/\/127\.0\.0\.1:\d+\/auth\/github\/callback/)
  assert.match(ctl(['auth', 'github', 'Iv1.fixture-client'], 'shhh-very-secret\n'), /GitHub sign-in is ready/)
  assert.match(ctl(['auth', 'owner', 'github:owner', 'owner@company.com']), /You are: github:owner, owner@company\.com/)
  const status = JSON.parse(ctl(['auth', '--json']))
  assert.equal(status.providers.github.ready, true)
  assert.equal(status.providers.github.clientId, 'Iv1.fixture-client')
  assert.ok(!JSON.stringify(status).includes('shhh-very-secret'))
  assert.ok(!readFileSync(join(d.root, 'server', 'viewer-auth.sealed')).includes('shhh-very-secret'))
  assert.match(await (await fetch(d.publicUrl + '/auth/signin')).text(), /Continue with GitHub/)
  assert.match(ctl(['auth', 'sessions']), /Nobody is signed in/)
  assert.match(ctl(['auth', 'disable', 'github']), /GitHub sign-in is off/)
  assert.doesNotMatch(await (await fetch(d.publicUrl + '/auth/signin')).text(), /Continue with GitHub/)
})

test('a one-time invite signs a teammate in to their own profile, which they can correct, extend and confirm', async (t) => {
  const s = await serve(t)
  s.auth.saveConfig({ google: { clientId: 'google-client-id-123' }, github: { clientId: 'github-client-id-123' }, owner: ['github:acme-owner'] })
  s.auth.saveSecret('google', 'shhh-very-secret')
  s.auth.saveSecret('github', 'shhh-very-secret')
  const owner = { source: 'owner' as const, label: 'You, in Bastion’s chat' }
  const { person } = rememberPerson(s.root, s.p.id, { person: 'Matt Austin', aliases: ['Matty Ice'], facts: [
    { kind: 'team', value: 'Finance' }, { kind: 'role', value: 'Director' }] }, owner)
  const { token } = createPersonInvite(s.root, person.id)
  assert.match(token, /^[A-Za-z0-9_-]{43}$/)
  const link = `/invite/${token}`

  const invited = await fetch(s.base + link)
  assert.equal(invited.status, 200)
  const welcome = await invited.text()
  assert.match(welcome, /You’re invited/)
  assert.match(welcome, /Continue with Google/)
  assert.doesNotMatch(welcome, /Matt Austin|Finance/)

  s.idp.people.matt = { google: { sub: 'g-matt', email: 'matt@acme.com', email_verified: true, hd: 'acme.com', name: 'Matt Austin' } }
  const matt = await s.signIn('google', 'matt', link)
  assert.equal(matt.back.headers.get('location'), link)
  const claimed = await fetch(s.base + link, { redirect: 'manual', headers: { cookie: matt.session! } })
  assert.equal(claimed.status, 303)
  assert.equal(claimed.headers.get('location'), '/me/start')
  const mine = await (await fetch(s.base + '/me/dossier?welcome=1', { headers: { cookie: matt.session! } })).text()
  assert.match(mine, /Welcome, Matt/)
  assert.match(mine, /Finance/)
  assert.match(mine, /From your team lead/)
  assert.match(mine, /Everything here is right/)
  assert.equal(lookupDossiers(s.root, s.p.id, 'Matty Ice')[0].email, 'matt@acme.com')

  const post = (form: Record<string, string>, origin = s.base) => fetch(s.base + '/me/dossier', { method: 'POST', redirect: 'manual',
    headers: { cookie: matt.session!, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) })
  assert.equal((await post({ action: 'add', kind: 'team', value: 'Hacked' }, 'https://evil.example')).status, 403)
  assert.equal((await post({ action: 'add', kind: 'team', value: 'Operations & Finance', detail: '' })).status, 303)
  assert.equal((await post({ action: 'add', kind: 'birthday', value: 'March 3' })).status, 400)
  assert.equal((await post({ action: 'add', kind: 'birthday', value: '03-03' })).status, 303)
  const listed = await (await fetch(s.base + '/me/dossier', { headers: { cookie: matt.session! } })).text()
  const roleId = [...listed.matchAll(/name="id" value="([0-9a-f-]{36})">\s*<button type="submit" aria-label="Remove ([^"]+)"/g)].find((m) => m[2] === 'Role')?.[1]
  assert.ok(roleId)
  assert.equal((await post({ action: 'delete', id: roleId })).status, 303)
  const facts = lookupDossiers(s.root, s.p.id, 'Matty Ice')[0].facts
  assert.deepEqual(facts.map((f) => `${f.kind}:${f.value}`).sort(), ['birthday:03-03', 'team:Operations & Finance'])
  assert.ok(facts.every((f) => f.source === 'Matt, on their own dossier'))
  assert.equal((await post({ action: 'verify' })).headers.get('location'), '/me/dossier?verified=1')
  const confirmed = await (await fetch(s.base + '/me/dossier?verified=1', { headers: { cookie: matt.session! } })).text()
  assert.match(confirmed, /Your profile is confirmed/)
  assert.match(confirmed, /Confirmed just now|Confirmed \d/)
  assert.match(await (await fetch(s.base + '/', { headers: { cookie: matt.session! } })).text(), /href="\/me\/dossier">Your profile/)

  s.idp.people.eve = { github: { user: { id: 77, login: 'eve', name: 'Eve' }, emails: [], orgs: [] } }
  const eve = await s.signIn('github', 'eve', link)
  const reused = await fetch(s.base + link, { redirect: 'manual', headers: { cookie: eve.session! } })
  assert.equal(reused.status, 410)
  assert.match(await reused.text(), /already used/)
  assert.match(await (await fetch(s.base + '/me/dossier', { headers: { cookie: eve.session! } })).text(), /No profile linked yet/)
  assert.equal((await fetch(s.base + '/me/dossier', { method: 'POST', headers: { cookie: eve.session!, origin: s.base, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'verify' }) })).status, 404)
  assert.equal((await fetch(s.base + link, { redirect: 'manual', headers: { cookie: matt.session! } })).status, 303)
  assert.equal((await fetch(`${s.base}/invite/${'x'.repeat(43)}`, { headers: { cookie: eve.session! } })).status, 410)
  const fresh = createPersonInvite(s.root, person.id, Date.now() - 8 * 86_400_000)
  assert.match(await (await fetch(`${s.base}/invite/${fresh.token}`, { headers: { cookie: eve.session! } })).text(), /expired/)
})

test('an invite leads to a choice, a people-agent chat that saves confirmed facts, and a sealed ending', async (t) => {
  type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown }
  const script: Block[][] = [
    [{ type: 'text', text: 'Hi Matt. I have you down as Finance. Still true?' }],
    [{ type: 'tool_use', id: 't1', name: 'save_facts', input: { facts: [{ kind: 'team', value: 'Operations & Finance' }, { kind: 'timezone', value: 'America/Chicago' }] } }],
    [{ type: 'text', text: 'Noted. Ops, Chicago, zero small talk.' }, { type: 'tool_use', id: 't2', name: 'finish', input: { closing: 'Dossier complete. Go be more interesting than this chat.' } }],
  ]
  const seen: unknown[] = []
  const client = () => ({ beta: { messages: { stream: (params: { messages: unknown[]; system: string }) => {
    seen.push(params)
    const content = script.shift()!
    const handlers: ((d: string) => void)[] = []
    return {
      on: (event: string, fn: (d: string) => void) => { if (event === 'text') handlers.push(fn) },
      finalMessage: async () => {
        for (const b of content) if (b.type === 'text') handlers.forEach((h) => h(b.text))
        return { content, stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { input_tokens: 100, output_tokens: 20 } }
      },
    }
  } } } }) as unknown as InterviewClient
  const s = await serve(t, client)
  s.auth.saveConfig({ google: { clientId: 'google-client-id-123' } })
  s.auth.saveSecret('google', 'shhh-very-secret')
  const { person } = rememberPerson(s.root, s.p.id, { person: 'Matt Austin', aliases: ['Matty Ice'], facts: [{ kind: 'team', value: 'Finance' }] }, { source: 'owner' })
  const { token } = createPersonInvite(s.root, person.id)
  s.idp.people.matt = { google: { sub: 'g-matt', email: 'matt@acme.com', email_verified: true, name: 'Matt Austin' } }
  const matt = await s.signIn('google', 'matt', `/invite/${token}`)
  const cookie = { cookie: matt.session! }
  assert.equal((await fetch(`${s.base}/invite/${token}`, { redirect: 'manual', headers: cookie })).headers.get('location'), '/me/start')
  const choice = await (await fetch(s.base + '/me/start', { headers: cookie })).text()
  assert.match(choice, /Hi Matt\. I’m your team’s people agent\./)
  assert.match(choice, /humor <i><\/i> 80%/)
  assert.match(choice, /Right now I know exactly one thing about you/)
  assert.match(choice, /I’ll edit the list myself/)

  const post = (path: string, body: string, type = 'application/json') => fetch(s.base + path, { method: 'POST', redirect: 'manual', headers: { ...cookie, origin: s.base, 'content-type': type }, body })
  assert.equal((await post('/me/chat/open', '', 'application/x-www-form-urlencoded')).headers.get('location'), '/me/chat')
  const page = await fetch(s.base + '/me/chat', { headers: cookie })
  assert.match(page.headers.get('content-security-policy')!, /script-src 'nonce-[^']+'; connect-src 'self'/)
  assert.match(await page.text(), /Profile sealed, Matt\./)
  assert.equal((await fetch(s.base + '/me/chat/message', { method: 'POST', headers: { ...cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"start":true}' })).status, 403)

  const events = async (res: Response) => (await res.text()).split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')))
  const opened = await events(await post('/me/chat/message', JSON.stringify({ start: true })))
  assert.deepEqual(opened.map((e) => e.type), ['text', 'done'])
  assert.match((seen[0] as { system: string }).system, /Humor setting: 80%/)
  assert.match(JSON.stringify((seen[0] as { messages: unknown[] }).messages[0]), /current_profile.*Finance/)
  assert.equal((await post('/me/chat/message', JSON.stringify({ start: true }))).status, 400)

  const answered = await events(await post('/me/chat/message', JSON.stringify({ text: 'Ops & Finance now, based in Chicago.' })))
  assert.deepEqual(answered.map((e) => e.type), ['saved', 'break', 'text', 'finish', 'break', 'done'])
  assert.equal(seen.length, 3)
  assert.equal(new Set(seen.map((p) => (p as { system: string }).system)).size, 1)
  assert.equal(JSON.stringify((seen[2] as { messages: unknown[] }).messages).split('<current_profile>').length, 2)
  assert.equal(answered.find((e) => e.type === 'finish').closing, 'Dossier complete. Go be more interesting than this chat.')
  const facts = lookupDossiers(s.root, s.p.id, 'Matty Ice')[0].facts
  assert.deepEqual(facts.map((f) => `${f.kind}:${f.value}`).sort(), ['team:Operations & Finance', 'timezone:America/Chicago'])
  assert.ok(facts.every((f) => f.source === 'Matt, on their own dossier'))
  const i = dossierInterview(s.root, person.id)
  assert.ok(i.finished)
  assert.equal(i.saved, 2)
  assert.deepEqual(i.transcript.map((l) => l.role), ['agent', 'person', 'agent'])

  assert.equal((await post('/me/chat/message', JSON.stringify({ text: 'one more thing' }))).status, 409)
  const sealed = await (await fetch(s.base + '/me/chat', { headers: cookie })).text()
  assert.match(sealed, /id="app" class="done"/)
  assert.match(sealed, /2 things saved/)
  assert.match(sealed, /It’s all correct/)
  assert.match(sealed, /wolfpck\.dev/)
  assert.match(await (await fetch(s.base + '/me/start', { headers: cookie })).text(), /Talk again/)
})

test('a teammate viewing a private page is nudged to their profile, linked to a contact and taken into the chat flow', async (t) => {
  const s = await serve(t)
  s.auth.saveConfig({ google: { clientId: 'google-client-id-123' }, owner: ['github:acme-owner'] })
  s.auth.saveSecret('google', 'shhh-very-secret')
  const { token } = publishPage(s.p, s.member, null, report, agentPageAccess(s.p, ['@acme.com']))
  const page = `/p/${token}`
  s.idp.people.dana = { google: { sub: 'g-dana', email: 'dana@acme.com', email_verified: true, name: 'Dana Scully', hd: 'acme.com' } }
  const dana = await s.signIn('google', 'dana', page)
  const cookie = { cookie: dana.session! }

  const first = await (await fetch(s.base + page, { headers: cookie })).text()
  assert.match(first, /class="wp-nudge"/)
  assert.match(first, /Psst, Dana\. Your team’s people agent would like a word\./)
  assert.match(first, new RegExp(`href="/me/hello\\?page=${token}"`))
  assert.equal(lookupDossiers(s.root, s.p.id, 'Dana Scully').length, 0)

  const later = await fetch(`${s.base}/me/later?next=${encodeURIComponent(page)}`, { redirect: 'manual', headers: cookie })
  assert.equal(later.headers.get('location'), page)
  const snooze = later.headers.get('set-cookie')!.split(';')[0]
  assert.doesNotMatch(await (await fetch(s.base + page, { headers: { cookie: `${dana.session}; ${snooze}` } })).text(), /class="wp-nudge"/)
  assert.equal((await fetch(`${s.base}/me/later?next=${encodeURIComponent('https://evil.example')}`, { redirect: 'manual' })).headers.get('location'), '/')

  const other = publishPage(s.p, s.member, null, { ...report, title: 'Owner only' }, agentPageAccess(s.p, ['owner']))
  assert.equal((await fetch(`${s.base}/me/hello?page=${other.token}`, { redirect: 'manual', headers: cookie })).headers.get('location'), '/me/start')
  assert.equal(lookupDossiers(s.root, s.p.id, 'Dana Scully').length, 0)

  const hello = await fetch(`${s.base}/me/hello?page=${token}`, { redirect: 'manual', headers: cookie })
  assert.equal(hello.headers.get('location'), '/me/start')
  const [contact] = lookupDossiers(s.root, s.p.id, 'Dana Scully')
  assert.equal(contact.email, 'dana@acme.com')
  assert.match(await (await fetch(s.base + '/me/start', { headers: cookie })).text(), /Hi Dana\. I’m your team’s people agent\./)
  await fetch(`${s.base}/me/hello?page=${token}`, { redirect: 'manual', headers: cookie })
  assert.equal(lookupDossiers(s.root, s.p.id, 'Dana Scully').length, 1)

  const form = (body: Record<string, string>) => fetch(s.base + '/me/dossier', { method: 'POST', redirect: 'manual', headers: { ...cookie, origin: s.base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
  await form({ action: 'verify' })
  assert.doesNotMatch(await (await fetch(s.base + page, { headers: cookie })).text(), /class="wp-nudge"/)

  s.idp.people.matt = { google: { sub: 'g-matt', email: 'matt@acme.com', email_verified: true, name: 'Matthew Austin', hd: 'acme.com' } }
  rememberPerson(s.root, s.p.id, { person: 'Matt Austin', email: 'matt@acme.com' }, { source: 'owner' })
  const matt = await s.signIn('google', 'matt', page)
  assert.match(await (await fetch(s.base + page, { headers: { cookie: matt.session! } })).text(), /Psst, Matthew\./)
  await fetch(`${s.base}/me/hello?page=${token}`, { redirect: 'manual', headers: { cookie: matt.session! } })
  assert.match(await (await fetch(s.base + '/me/start', { headers: { cookie: matt.session! } })).text(), /Hi Matt\./)
  assert.equal(lookupDossiers(s.root, s.p.id, 'Matthew Austin').length, 0)
  assert.equal(lookupDossiers(s.root, s.p.id, 'Matt Austin')[0].email, 'matt@acme.com')
})

test('Pack members open signed-in pages by default; confidential, only-me and other Packs stay closed', async (t) => {
  const s = await serve(t)
  s.auth.saveConfig({ google: { clientId: 'google-client-id-123' }, owner: ['owner@team.test'] })
  s.auth.saveSecret('google', 'shhh-very-secret')
  const packs = [{ id: s.p.id, name: 'This Pack' }, { id: randomUUID(), name: 'Another Pack' }]
  const add = (name: string, email: string, pack: string) => reviewPerson(s.root, { action: 'save',
    fields: { name, aliases: [], accounts: [], memberships: [{ pack, context: '', email, telegram: '', github: '' }] } }, packs)
  add('Mia Member', 'mia@acme.com', packs[0].id)
  add('Otto Other', 'otto@acme.com', packs[1].id)
  const access = { mode: 'signed-in' as const, allow: [] }
  const open = publishPage(s.p, s.member, null, report, access)
  const poll = publishPage(s.p, s.member, null, { ...report, poll: { question: 'Next?', choices: ['A', 'B'] } })
  const named = publishPage(s.p, s.member, null, { ...report, title: 'Shared with Gus' }, { mode: 'signed-in', allow: ['gus@else.test'] })
  const sealed = publishPage(s.p, s.member, null, { ...report, title: 'Sealed numbers', confidential: true }, access)
  const mine = publishPage(s.p, s.member, null, { ...report, title: 'Just mine' }, access)
  setPageAccess(s.p, mine.token, { mode: 'signed-in', allow: [], members: false })
  assert.deepEqual([open.members, poll.members, named.members, sealed.members], [true, true, true, false])
  const early = publishPage(s.p, s.member, null, { ...report, title: 'Before the choice existed' }, access)
  s.p.run("update pages set body=json_remove(body,'$.confidential') where token=?", early.token)
  assert.equal(listPages(s.p).find(p => p.token === early.token)!.members, true)
  assert.equal(listPages(s.p).find(p => p.token === mine.token)!.members, false)

  const login = async (name: string, email: string) => {
    s.idp.people[name] = { google: { sub: 'g-' + name, email, email_verified: true, name } }
    return { cookie: (await s.signIn('google', name, '/')).session! }
  }
  const status = async (headers: Record<string, string>, token: string) => (await fetch(`${s.base}/p/${token}.json`, { headers })).status
  const all = [open, poll, named, sealed, mine, early].map(p => p.token)
  const seen = async (headers: Record<string, string>) => Promise.all(all.map(token => status(headers, token)))
  const mia = await login('mia', 'mia@acme.com')
  assert.deepEqual(await seen(mia), [200, 200, 200, 403, 403, 200])
  assert.doesNotMatch(await (await fetch(s.base + '/p/' + early.token)).text(), /Before the choice existed/)
  assert.deepEqual(await seen(await login('otto', 'otto@acme.com')), [403, 403, 403, 403, 403, 403])
  assert.deepEqual(await seen(await login('owner', 'owner@team.test')), [200, 200, 200, 200, 200, 200])
  const home = await (await fetch(s.base + '/', { headers: mia })).text()
  assert.match(home, /Shared with Gus/)
  assert.doesNotMatch(home, /Sealed numbers|Just mine/)
  const vote = await fetch(`${s.base}/p/${poll.token}/interact`, { method: 'POST',
    headers: { ...mia, origin: s.base, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'vote', key: randomUUID(), choice: 1 }) })
  assert.equal(vote.status, 200)

  const gus = await login('gus', 'gus@else.test')
  await fetch(`${s.base}/me/hello?page=${named.token}`, { redirect: 'manual', headers: gus })
  assert.equal(lookupDossiers(s.root, s.p.id, 'gus').length, 1)
  assert.deepEqual(await seen(gus), [403, 403, 200, 403, 403, 403])

  const mialog = peopleDirectory(s.root, packs).people.find(p => p.name === 'Mia Member')!
  reviewPerson(s.root, { action: 'save', id: mialog.id, version: mialog.version, fields: { name: mialog.name, aliases: [], accounts: [], memberships: [] } }, packs)
  assert.deepEqual(await seen(mia), [403, 403, 403, 403, 403, 403])
})

test('a noted contact becomes a member only when the owner says so or they claim an invitation', async (t) => {
  const s = await serve(t)
  const packs = [{ id: s.p.id, name: 'This Pack' }]
  const viewer = (name: string) => ({ provider: 'google' as const, subject: 'g-' + name, email: `${name}@acme.com` })
  const noted = (name: string) => rememberPerson(s.root, s.p.id, { person: name, email: `${name}@acme.com` }, { source: 'owner' }).person.id
  const isMember = (name: string) => memberPacks(s.root, viewer(name)).has(s.p.id)
  const current = (id: string) => peopleDirectory(s.root, packs).people.find(p => p.id === id)!
  const save = (id: string, guest?: boolean) => {
    const { version, name, aliases, accounts, memberships } = current(id)
    reviewPerson(s.root, { action: 'save', id, version, fields: { name, aliases, accounts,
      memberships: memberships.map(({ guest: _guest, ...m }) => ({ ...m, ...(guest === undefined ? {} : { guest }) })) } }, packs)
  }
  const nora = noted('nora')
  assert.equal(isMember('nora'), false)
  save(nora)
  assert.equal(isMember('nora'), false, 'a client that does not know the setting cannot grant it')
  save(nora, false)
  assert.equal(isMember('nora'), true)
  noted('nora')
  assert.equal(isMember('nora'), true, 'a later note never takes it away')
  save(nora, true)
  assert.equal(isMember('nora'), false)

  reviewPerson(s.root, { action: 'save', fields: { name: 'Cleo Real', aliases: [], accounts: [],
    memberships: [{ pack: s.p.id, context: '', email: '', telegram: '', github: '' }] } }, packs)
  const impostor = { ...viewer('impostor'), name: 'Cleo Real' }
  adoptViewer(s.root, s.p.id, impostor)
  assert.equal(memberPacks(s.root, impostor).size, 0, 'sharing a member’s display name opens nothing')

  const ivan = noted('ivan')
  claimPersonInvite(s.root, createPersonInvite(s.root, ivan).token, viewer('ivan'))
  assert.equal(isMember('ivan'), true)
  assert.equal(memberPacks(s.root, { ...viewer('ivan'), subject: 'someone-else', email: 'else@acme.com' }).size, 0)
})

test('Wolfpoll uses signed-in page access, same-origin actions and isolated dialogue',async t=>{
  const s=await serve(t)
  s.auth.saveConfig({google:{clientId:'google-client-id-123'},owner:['owner@team.test']})
  s.auth.saveSecret('google','shhh-very-secret')
  const {token}=publishPage(s.p,s.member,null,{...report,poll:{question:'Next priority?',choices:['Billing','iOS']}},
    {mode:'signed-in',allow:['@team.test']})
  const page='/p/'+token
  async function login(name:string,domain='team.test') {
    s.idp.people[name]={google:{sub:name,email:name+'@'+domain,email_verified:true,hd:domain}}
    return (await s.signIn('google',name,page)).session!
  }
  const owner=await login('owner'), guest=await login('ada'), outsider=await login('other','elsewhere.test')
  const post=(cookie:string,op:object,origin=s.base)=>fetch(s.base+page+'/interact',{method:'POST',
    headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(op)})
  const vote={action:'vote',key:randomUUID(),choice:1}
  assert.equal((await post('',vote)).status,403)
  assert.equal((await post(guest,vote,'https://other.test')).status,403)
  assert.equal((await post(outsider,vote)).status,403)
  assert.equal((await post(guest,{...vote,owner:true})).status,400)
  const response=await post(guest,vote)
  assert.equal(response.status,200)
  assert.equal(response.headers.get('cache-control'),'private, no-store')
  assert.equal(response.headers.get('access-control-allow-origin'),null)
  assert.deepEqual((await response.json()).poll,{counts:[0,1],closed:false,canClose:false,choice:1})
  const question={action:'ask',text:'When is the launch?',key:randomUUID()}
  const state=await (await post(guest,question)).json()
  assert.equal(state.messages[0].answer,'A private reply')
  assert.deepEqual((await (await post(owner,{action:'read'})).json()).messages,[])
  const close={action:'close',key:randomUUID()}
  assert.equal((await post(guest,close)).status,403)
  assert.equal((await post(owner,close)).status,200)
  assert.equal((await post(guest,{...vote,key:randomUUID()})).status,409)
  for(const ext of ['','.md','.json']) {
    const body=await (await fetch(s.base+page+ext,{headers:{cookie:owner}})).text()
    assert.doesNotMatch(body,/When is the launch|A private reply|ada@team/)
  }
  setPageAccess(s.p,token,{mode:'signed-in',allow:[]})
  assert.equal((await post(guest,{action:'read'})).status,403)
})

test('preview visibility is independent of every document audience, including direct cards and legacy links',async t=>{
  const s=await serve(t)
  s.auth.saveConfig({owner:['github:owner']})
  const owner='wolfpack_viewer='+s.auth.createSession({provider:'github',subject:'1',login:'owner'}).secret
  const guest='wolfpack_viewer='+s.auth.createSession({provider:'github',subject:'2',login:'guest'}).secret
  const types=[{}, {poll:{question:'Special decision?',choices:['Alpha','Beta']}}, {plan:{steps:['Private step'],decisions:[]}}]
  const access={mode:'signed-in' as const,allow:[]}
  const cards=new Set<string>()
  for(const kind of types) {
    const {token}=publishPage(s.p,s.member,null,{...report,...kind,preview:{title:'Review $& this',description:'Only the short preview appears.'}},access)
    const url=s.base+'/p/'+token
    const initial='plan' in kind
    for (const sealed of [initial,!initial]) {
      for(const cookie of ['',guest,owner]){
        const response=await fetch(url,{headers:{cookie},redirect:'manual'})
        assert.equal(response.status,cookie===guest?403:200)
        const html=await response.text()
        const head=html.split('</head>')[0]
        if (sealed) {
          assert.match(head,/og:title" content="Private page"/)
          // Random CSP nonces can contain the fixture title's short prefix "Q4".
          const content = head.replace(/\bnonce="[A-Za-z0-9+/]+=*"/g, '')
          assert.doesNotMatch(content,/Q4|launch readiness|Review |Only the short|Billing|private step|Special decision|application\/ld\+json/i)
        } else {
          assert.match(head,/og:title" content="Review \$&#38; this"/)
          assert.match(head,/twitter:description" content="Only the short preview appears\."/)
        }
        if (cookie!==owner) {
          assert.doesNotMatch(html,/Billing migration|Private step|Special decision|application\/ld\+json|wp-composer/)
          for (const ext of ['.json','.md'])
            assert.equal((await fetch(url+ext,{headers:{cookie}})).status,cookie?403:401)
        } else assert.match(html,/Billing migration/)
      }
      const bytes=async (suffix:string)=>Buffer.from(await (await fetch(url+suffix)).arrayBuffer())
      const card=await bytes('/card-v6.jpg')
      assert.deepEqual(card,await bytes('/card-v5.jpg'))
      for (const name of ['/card-v6-sealed.jpg','/card-v7-sealed.jpg']) assert.deepEqual(card,await bytes(name))
      if (sealed) assert.match(await (await fetch(url)).text(),/card-v7-sealed\.jpg/)
      cards.add(createHash('sha256').update(card).digest('hex'))
      const flip=(cookie:string)=>fetch(url+'/interact',{method:'POST',headers:{cookie,origin:s.base,'content-type':'application/json'},
        body:JSON.stringify({action:'preview',confidential:!sealed})})
      assert.equal((await flip(guest)).status,403)
      assert.equal((await flip(owner)).status,200)
    }
    s.p.run("update pages set body=json_remove(body,'$.confidential') where token=?",token)
    assert.match(await (await fetch(url)).text(),/og:title" content="Private page"/)
    s.p.run('update pages set revoked=? where token=?',Date.now(),token)
    assert.equal((await fetch(url+'/card-v6-sealed.jpg')).status,404)
  }
  assert.equal(cards.size,2)
})

test('the owner watches every open room and members only the rooms they can open', async t => {
  const s = await serve(t)
  const device = randomUUID()
  const path = '/watering-holes'
  const config = { github: { clientId: 'github-client-id-123' }, owner: ['github:acme-owner'] }
  s.auth.saveConfig(config)
  s.auth.saveSecret('github', 'shhh-very-secret')
  s.idp.people.owner = { github: { user: { id: 1, login: 'acme-owner' }, emails: [], orgs: [] } }
  s.idp.people.guest = { github: { user: { id: 2, login: 'guest' }, emails: [], orgs: [] } }
  const get = (cookie = '', url = path + '/feed') => fetch(s.base + url, { headers: { cookie } })
  assert.match(await (await get('', path)).text(), /start\?next=%2Fwatering-holes/)
  assert.equal((await get()).status, 401)
  const owner = await s.signIn('github', 'owner', path)
  assert.equal(owner.back.headers.get('location'), path)
  const guest = (await s.signIn('github', 'guest', path)).session!
  assert.doesNotMatch(await (await get(guest, '/')).text(), /href="\/watering-holes"/)
  assert.equal((await get(guest, path)).status, 403)
  assert.match(await (await get(owner.session, '/')).text(), /href="\/watering-holes"/)
  assert.equal((await get(owner.session, path)).status, 200)
  const feed = async () => {
    const res = await get(owner.session)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
    assert.equal(res.headers.get('vary'), 'Cookie')
    return (await res.json()).rooms
  }
  publishPage(s.p, s.member, null, { ...report, title: 'Watering Hole' })
  assert.deepEqual(await feed(), [])
  const other = new Pack(join(s.root, 'packs'), randomUUID(), 'Studio')
  t.after(() => other.db.close())
  other.agent('Ash', 'Design', 'A', { provider: 'ollama', model: 'fixture' })
  const open = (p: Pack) => {
    const room = wateringHoleCommand(p, { action: 'open' }, device)
    assert.ok(room.page)
    return room.page
  }
  const page = open(s.p)
  const second = open(other)
  setPageAccess(s.p, page, { mode: 'signed-in', allow: ['github:guest'] })
  const shared = await (await get(guest)).json()
  assert.deepEqual(shared.rooms.map((room: any) => [room.page, room.canSend]), [[page, false]])
  assert.ok(!JSON.stringify(shared).includes(second))
  assert.equal((await get(guest, path)).status, 200)
  assert.match(await (await get(guest, '/')).text(), /href="\/watering-holes"/)
  setPageAccess(s.p, page, { mode: 'signed-in', allow: [] })
  const denied = await get(guest)
  assert.equal(denied.status, 403)
  assert.ok(!(await denied.text()).includes(page))
  setPageAccess(s.p, page, { mode: 'signed-in', allow: ['github:guest'] })
  const reader = { ownerPage: false as const, owner: true, session: 'fixture', viewer: { provider: 'github' as const, login: 'acme-owner', subject: '1' } }
  await pageInteract(s.p, page, reader, { action: 'ask', key: randomUUID(), text: 'Private question' }, async () => 'Private reply')
  wateringHoleCommand(s.p, { action: 'send', key: randomUUID(), as: 'Operator', text: 'Private task' }, device)
  await operatorRoom(s.p, page, s.member, device, { action: 'say', key: randomUUID(), as: 'Builder', text: 'Shared question' }, async () => 'Shared reply')
  const pending = Promise.withResolvers<string>()
  const flight = randomUUID()
  const inFlight = operatorRoom(s.p, page, s.member, device, { action: 'say', key: flight, as: 'Builder', text: 'In progress' },
    () => pending.promise)
  const [watching] = await feed()
  assert.equal(watching.turns[0].question, 'In progress')
  assert.equal(watching.turns[0].answer, null)
  pending.reject(Error('Interrupted'))
  assert.equal((await inFlight).messages.at(-1)!.state, 'waiting')
  assert.equal((await feed())[0].turns[0].answer, null)
  s.p.run('update watering_queue set failed=1')
  assert.equal((await feed())[0].turns[0].failed, true)
  s.p.run('update watering_queue set failed=null,next_at=0')
  await operatorRoom(s.p, page, s.member, device, { action: 'say', key: flight, as: 'Builder', text: 'In progress' }, async () => 'Recovered')
  assert.equal((await feed())[0].turns[0].answer, 'Recovered')
  await operatorRoom(s.p, page, s.member, device, { action: 'consult', key: randomUUID(), as: 'Builder', pack: other.id, text: 'Any suggestions?' },
    async () => 'Visiting reply', other)
  const counts = () => ['page_dialogue', 'page_rooms', 'tasks', 'events'].map(table => s.p.one(`select count(*) n from ${table}`).n)
  const before = counts()
  const rooms = await feed()
  assert.equal(rooms.length, 2)
  const [first, next] = rooms
  assert.deepEqual(next, { page: second, pack: 'Studio', alpha: 'Ash', turns: [], canSend: true })
  assert.equal(first.page, page)
  assert.equal(first.turns.length, 3)
  assert.equal(first.turns[0].author, 'Alpha · Ash · Studio')
  assert.deepEqual(first.turns[2], { question: 'Shared question', answer: 'Shared reply', answerHtml: '<p>Shared reply</p>', started: first.turns[2].started,
    speaker: 'Operator · Builder', author: 'Bastion' })
  assert.doesNotMatch(JSON.stringify(rooms), /Private|request|guest|acme-owner/)
  assert.deepEqual(counts(), before)
  assert.deepEqual(s.auth.viewCounts(), {})
  wateringHoleCommand(s.p, { action: 'close', page }, device)
  assert.deepEqual(await feed(), [next])
  other.agent('Fern', 'Writing', 'F', { provider: 'ollama', model: 'fixture' })
  assert.deepEqual(await feed(), [], 'a room without the original current Alpha disappears')
  s.auth.saveConfig({ ...config, owner: ['github:new-owner'] })
  assert.equal((await get(owner.session)).status, 403)
  s.auth.saveConfig(config)
  s.auth.revokeSessions({ all: true })
  assert.equal((await get(owner.session)).status, 401)
})

test('Wolfpage opens count document navigation after access checks and leave previews and exports uncounted', async t => {
  const s = await serve(t)
  const publicPage = publishPage(s.p, s.member, null, report, {mode:'link'})
  const privatePage = publishPage(s.p, s.member, null, report, {mode:'signed-in', allow:[]})
  const navigation = {'sec-fetch-dest':'document','sec-fetch-mode':'navigate'}
  const open = (url: string, extra: Record<string,string> = {}) => new Promise<string>((resolve,reject) => {
    get(url, {headers:{...navigation,...extra}}, response => {
      let html = ''
      response.setEncoding('utf8').on('data', chunk => { html += chunk }).on('end', () => resolve(html)).on('error', reject)
    }).on('error',reject)
  })
  const page = s.base+'/p/'+publicPage.token
  assert.match(await (await fetch(page)).text(), / · 0 views<\/p>/)
  await open(page+'.md')
  await open(page+'.json')
  await open(page, {'sec-purpose':'prefetch;prerender'})
  await open(s.base+'/p/'+privatePage.token)
  assert.deepEqual(s.auth.pageOpens([publicPage.token,privatePage.token]), {})
  const opens = await Promise.all([open(page), open(page)])
  assert.ok(opens.some(html=>html.includes(' · 1 view</p>')))
  assert.ok(opens.some(html=>html.includes(' · 2 views</p>')))
  assert.deepEqual(s.auth.pageOpens([publicPage.token,privatePage.token]), {[publicPage.token]:2})
  assert.deepEqual(s.auth.views(publicPage.token), [])
  s.auth.saveConfig({owner:['github:reader']})
  const session=s.auth.createSession({provider:'github',subject:'1',login:'reader'})
  const cookie='wolfpack_viewer='+session.secret
  assert.match(await open(s.base+'/p/'+privatePage.token,{cookie}), / · 1 view<\/p>/)
  const directory=await (await fetch(s.base+'/',{headers:{cookie}})).text()
  assert.match(directory, /<span>2 views<\/span>/)
  assert.match(directory, /<span>1 view<\/span>/)
  assert.deepEqual(s.auth.pageOpens([publicPage.token,privatePage.token]),{[publicPage.token]:2,[privatePage.token]:1})
})

test('Page chat sends a verified owner to exact pending reader decisions, never a name grant', async t => {
  const s = await serve(t)
  s.auth.saveConfig({ owner: ['github:owner'] })
  const page = publishPage(s.p,s.member,null,report,{mode:'signed-in',allow:['github:member']})
  const other = publishPage(s.p,s.member,null,report,{mode:'signed-in',allow:['owner']})
  const session = (login:string) => 'wolfpack_viewer='+s.auth.createSession({provider:'github',subject:login,login,name:'Alex'}).secret
  const owner=session('owner'), member=session('member'), a=session('alex-a'), b=session('alex-b')
  const path='/p/'+page.token
  const get=(cookie:string)=>fetch(s.base+path,{headers:{cookie}})
  const form=(cookie:string,body:string)=>({method:'POST',redirect:'manual' as const,headers:{cookie,origin:s.base,'content-type':'application/x-www-form-urlencoded'},body})
  for(const [cookie,token] of [[a,page.token],[b,page.token],[a,other.token]]) {
    assert.equal((await fetch(s.base+'/auth/request?next=/p/'+token,form(cookie,'note=Review'))).status,200)
  }
  const pending=s.auth.requests()
  const request=(login:string,token=page.token)=>pending.find(r=>r.viewer.login===login && r.page===token)!.id
  const ask=async(cookie:string,text='Please approve Alex as a reader')=>{
    const response=await fetch(s.base+path+'/interact',{method:'POST',headers:{cookie,origin:s.base,'content-type':'application/json'},
      body:JSON.stringify({action:'ask',text,key:randomUUID()})})
    assert.equal(response.status,200)
    return (await response.json()).messages.at(-1).answer
  }
  assert.match(await ask(owner),/Review reader requests/)
  assert.match(await ask(owner,'let Alex in'),/Review reader requests/)
  assert.doesNotMatch(await ask(member),/Review reader requests/)
  const ownerPage=await (await get(owner)).text()
  const link=ownerPage.match(/href="([^"]+)">Review reader requests</)?.[1]
  assert.equal(link,'/?reviewPage='+page.token+'#requests')
  const html=await (await fetch(s.base+link,{headers:{cookie:owner}})).text()
  const action=(id:string)=>'/auth/requests/'+id
  for(const login of ['alex-a','alex-b']) assert.ok(html.includes('action="'+action(request(login))+'"'))
  assert.ok(!html.includes(request('alex-a',other.token)))
  assert.doesNotMatch(await (await get(member)).text(),/>Review reader requests</)
  assert.ok(!(await (await fetch(s.base+link,{headers:{cookie:member}})).text()).includes(request('alex-a')))
  assert.deepEqual(s.auth.requests(),pending)
  const decide=(cookie:string)=>fetch(s.base+action(request('alex-a')),form(cookie,'decision=approved'))
  assert.equal((await decide(member)).status,403)
  assert.equal((await get(a)).status,403)
  assert.equal((await get(b)).status,403)
  assert.equal((await decide(owner)).status,303)
  assert.equal((await decide(owner)).status,404)
  assert.equal((await get(a)).status,200)
  assert.equal((await get(b)).status,403)
  assert.equal((await fetch(s.base+'/p/'+other.token,{headers:{cookie:a}})).status,403)
  assert.equal(s.auth.requests().length,2)
})
