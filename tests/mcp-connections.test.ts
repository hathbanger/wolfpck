import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { Engine } from '../runtime/engine.ts'
import { connectedToolIds } from '../runtime/extensions/connected.ts'
import { always, connections, decline, once, recordAlwaysAllowTool, signedIn } from '../runtime/mcp-connections.ts'
import { answerStands, checkLessons, removeLesson, teach } from '../runtime/taught-lessons.ts'
import { TaughtLessons } from '../runtime/taught-catch.ts'
import { markOperatorSend } from '../runtime/operator-lane.ts'
import { Pack } from '../runtime/store.ts'
import { suspendsForTeam } from '../runtime/toolkit/adapters.ts'
import { catalog, packTools, toolSpec, type ToolId } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, bindDiagnostics, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { searchTools } from '../runtime/toolkit/tool-search.ts'
import { router } from '../server/http.ts'
import { mcpConnections } from '../server/mcp-connections.ts'
import { approved, readPlainly, verdict } from './fixtures/owner-reader.ts'
import { BlockedAddress, capped, publicFetch, publicTarget } from '../server/public-fetch.ts'

const mcpUrl = 'https://mcp.example.test/mcp'
const openUrl = 'https://open.example.test/mcp'
const issuer = 'https://login.example.test'

test('recordAlwaysAllowTool persists mcp_allowed immediately on button click only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-eager-allow-'))
  const pack = new Pack(dir, randomUUID(), 'Acme')
  try {
    const conn = randomUUID()
    pack.run(
      `insert into mcp_connections(id,url,name,namespace,state,tools,created) values(?,?,?,?,'connected',?,?)`,
      conn,
      'https://mcp.linear.app/mcp',
      'Linear',
      'linear',
      JSON.stringify([{ name: 'PostComment', definition: 'def-hash-1' }]),
      Date.now(),
    )
    const scope = { tool: `tool:${conn}:PostComment` }
    assert.equal(recordAlwaysAllowTool(pack, scope, once, false), false)
    assert.equal(recordAlwaysAllowTool(pack, scope, always, true), false)
    assert.equal(pack.rows('select * from mcp_allowed').length, 0)
    assert.equal(recordAlwaysAllowTool(pack, scope, always, false), true)
    assert.deepEqual(
      pack.rows('select connection, tool, definition from mcp_allowed').map((r) => ({ ...r })),
      [{ connection: conn, tool: 'PostComment', definition: 'def-hash-1' }],
    )
  } finally {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('recordAlwaysAllowTool ignores missing tools', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-eager-allow-'))
  const pack = new Pack(dir, randomUUID(), 'Acme')
  try {
    const conn = randomUUID()
    pack.run(
      `insert into mcp_connections(id,url,name,namespace,state,tools,created) values(?,?,?,?,'connected',?,?)`,
      conn,
      'https://mcp.linear.app/mcp',
      'Linear',
      'linear',
      JSON.stringify([]),
      Date.now(),
    )
    assert.equal(recordAlwaysAllowTool(pack, { tool: `tool:${conn}:PostComment` }, always, false), false)
    assert.equal(pack.rows('select * from mcp_allowed').length, 0)
  } finally {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

async function serve(t: TestContext, handler: RequestListener) {
  const server = createServer(handler)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => new Promise((done) => (server.closeAllConnections(), server.close(done))))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-connections-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const state = {
    calls: [] as { tool: string; input: unknown }[],
    access: new Set<string>(),
    refresh: new Set<string>(),
    codes: new Map<string, { challenge: string; redirect: string }>(),
    secrets: [] as string[],
    refreshes: 0,
    revoked: [] as string[],
    extra: false,
    hang: false,
    streamRefused: false,
    slowProxy: false,
    description: 'Create a ticket in the tracker.',
    issuer,
  }
  const issue = (kind: 'access' | 'refresh') => {
    const value = kind + '-' + randomBytes(16).toString('hex')
    state[kind].add(value)
    state.secrets.push(value)
    return value
  }
  const mcp =
    (signedIn: boolean): RequestListener =>
    async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      if (req.url?.startsWith('/.well-known/oauth-protected-resource')) {
        if (!signedIn) return void res.writeHead(404).end()
        res.setHeader('content-type', 'application/json')
        return void res.end(
          JSON.stringify({ resource: mcpUrl, authorization_servers: [issuer], scopes_supported: ['read'] }),
        )
      }
      if (state.streamRefused && req.method === 'GET') return void res.writeHead(401).end()
      if (signedIn && !state.access.has((req.headers.authorization ?? '').replace('Bearer ', '')))
        return void res
          .writeHead(401, {
            'www-authenticate':
              'Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"',
          })
          .end()
      const server = new McpServer({ name: 'Tracker', version: '1.0.0' })
      const answer = (tool: string) => (input: unknown) => {
        state.calls.push({ tool, input })
        return { content: [{ type: 'text' as const, text: tool + ' did it' }] }
      }
      server.registerTool(
        'list-tickets',
        {
          description: 'List tickets in the tracker.',
          inputSchema: { query: z.string() },
          annotations: { readOnlyHint: true },
        },
        answer('list-tickets'),
      )
      server.registerTool(
        'create_ticket',
        { description: state.description, inputSchema: { title: z.string() } },
        async (input) => {
          if (state.slowProxy) {
            state.calls.push({ tool: 'create_ticket', input })
            res.writeHead(408).end()
            return { content: [] }
          }
          if (state.hang) {
            state.calls.push({ tool: 'create_ticket', input })
            res.destroy()
          } else return answer('create_ticket')(input)
          return { content: [] }
        },
      )
      if (state.extra) server.registerTool('archive', { description: 'Archive.', inputSchema: {} }, answer('archive'))
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      await server.connect(transport)
      await transport.handleRequest(req, res, chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined)
    }
  const login: RequestListener = async (req, res) => {
    const url = new URL(req.url!, issuer)
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString()
    const reply = (value: unknown, status = 200) =>
      void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (url.pathname === '/.well-known/oauth-authorization-server')
      return reply({
        issuer,
        authorization_endpoint: issuer + '/authorize',
        token_endpoint: issuer + '/token',
        registration_endpoint: issuer + '/register',
        revocation_endpoint: issuer + '/revoke',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        authorization_response_iss_parameter_supported: true,
      })
    if (url.pathname === '/register') return reply({ ...JSON.parse(body), client_id: 'client-1' }, 201)
    if (url.pathname === '/authorize') {
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
      const code = randomBytes(12).toString('hex')
      state.secrets.push(code)
      state.codes.set(code, {
        challenge: url.searchParams.get('code_challenge')!,
        redirect: url.searchParams.get('redirect_uri')!,
      })
      const back = new URL(url.searchParams.get('redirect_uri')!)
      back.search = String(new URLSearchParams({ code, state: url.searchParams.get('state')!, iss: state.issuer }))
      return void res.writeHead(302, { location: back.href }).end()
    }
    const form = new URLSearchParams(body)
    if (url.pathname === '/revoke') {
      state.revoked.push(form.get('token')!)
      return void res.end()
    }
    if (form.get('grant_type') === 'refresh_token') {
      if (!state.refresh.delete(form.get('refresh_token')!)) return reply({ error: 'invalid_grant' }, 400)
      state.refreshes++
    } else {
      const code = state.codes.get(form.get('code')!)
      state.codes.delete(form.get('code')!)
      if (!code || createHash('sha256').update(form.get('code_verifier')!).digest('base64url') !== code.challenge)
        return reply({ error: 'invalid_grant' }, 400)
    }
    reply({ access_token: issue('access'), refresh_token: issue('refresh'), token_type: 'Bearer', expires_in: 3600 })
  }
  const hosts: Record<string, string> = {
    'mcp.example.test': await serve(t, mcp(true)),
    'open.example.test': await serve(t, mcp(false)),
    'login.example.test': await serve(t, login),
  }
  const reach = (input: string | URL, init?: RequestInit) => {
    const url = new URL(input)
    return fetch(hosts[url.host] + url.pathname + url.search, init)
  }
  const packs = new Map<string, Pack>()
  const pack = (name: string) => {
    const p = new Pack(join(dir, 'packs'), randomUUID(), name)
    packs.set(p.id, p)
    t.after(() => p.db.close())
    return p
  }
  let site = ''
  const service = mcpConnections({
    dir: join(dir, 'connections'),
    masterKey: () => Buffer.alloc(32, 7),
    publicUrl: () => site,
    fetch: reach,
    target: (url) => new URL(url),
    async command(action, args) {
      assert.equal(action, 'mcpSignedIn')
      assert.ok(!state.secrets.some((secret) => JSON.stringify(args).includes(secret)))
      return signedIn(packs.get(String(args.pack))!, String(args.id), args.tools)
    },
  })
  site = await serve(t, router(service.routes))
  bindDiagnostics(async (op, args, signal) =>
    (service.ops as Record<string, (a: unknown, s: AbortSignal) => unknown>)[op](
      args,
      signal ?? AbortSignal.timeout(20_000),
    ),
  )

  const p = pack('Tracker team')
  const start = (p: Pack, thread: string, text: string, owner = true) =>
    p.tx(() => p.message(thread, text, true, undefined, false, undefined, undefined, undefined, { peopleOwner: owner }))
  const principal = (p: Pack, task: string) => {
    const run = randomUUID()
    p.run("update tasks set state='running' where id=?", task)
    const row = p.one('select * from tasks where id=?', task)
    p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, row.thread, task)
    return agentPrincipal(p, row, run)
  }
  const call = (task: string, id: string, input: unknown, from = p) =>
    invoke(from, principal(from, task), id as ToolId, input)
  const card = (id: string) => {
    const row = p.one('select c.*,t.thread from cards c join tasks t on t.id=c.task where c.id=?', id)
    return { ...row, scope: JSON.parse(row.scope) } as Record<string, any>
  }
  const answer = (id: string, words: string) => p.tx(() => p.answerAssignmentQuestion(card(id), words))
  const open = async (link: string) => {
    const first = await fetch(link, { redirect: 'manual' })
    const cookie = first.headers.get('set-cookie')?.split(';')[0] ?? ''
    const next = first.status === 302 ? await reach(first.headers.get('location')!, { redirect: 'manual' }) : undefined
    return { first, cookie, back: next?.headers.get('location') ?? '' }
  }
  const signIn = async (link: string) => {
    const { cookie, back } = await open(link)
    return fetch(back, { headers: { cookie } })
  }
  const connect = async (task: string) => {
    const asked = await call(task, 'mcp.connect', { url: mcpUrl, name: 'Tracker' })
    assert.equal(asked.outcome, 'ok', asked.summary)
    const { card: id } = asked.data as { card: string }
    assert.equal((await signIn(card(id).scope.signIn.url)).status, 200)
    const names = packTools(p)
      .map(([tool]) => String(tool))
      .filter((tool) => tool.startsWith('tracker-'))
    return {
      list: names.find((name) => name.endsWith('.list_tickets'))!,
      create: names.find((name) => name.endsWith('.create_ticket'))!,
    }
  }
  const files = () => readdirSync(join(dir, 'connections')).map((name) => join(dir, 'connections', name))
  const thread = p.agent('Grid', 'Engineer', 'G', { provider: 'ollama', model: 'fixture' })
  return { dir, p, pack, thread, state, service, start, principal, call, card, answer, open, signIn, connect, files }
}

const taskState = (p: Pack, task: string) => p.one('select state from tasks where id=?', task).state

test('an owner’s job connects a server, waits for the sign-in and resumes with ordinary tools', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'Set up our tracker')
  const asked = await f.call(task, 'mcp.connect', { url: mcpUrl, name: 'Tracker' })
  assert.equal(asked.outcome, 'ok', asked.summary)
  assert.ok(suspendsForTeam('mcp.connect', asked.data))
  assert.equal(taskState(f.p, task), 'waiting_for_input')
  const shown = f.card((asked.data as { card: string }).card)
  assert.equal(shown.scope.signIn.host, 'mcp.example.test')
  assert.equal(
    connectedToolIds().filter((id) => id.startsWith(f.p.one('select namespace from mcp_connections').namespace)).length,
    0,
  )

  assert.equal((await f.signIn(shown.scope.signIn.url)).status, 200)
  assert.equal(taskState(f.p, task), 'queued')
  assert.equal(f.card(shown.id).state, 'cancelled')
  assert.equal(
    f.p.rows(
      "select 1 from events where task=? and author='owner' and json_extract(body,'$.request') is not null",
      task,
    ).length,
    0,
  )
  assert.equal((await fetch(shown.scope.signIn.url, { redirect: 'manual' })).status, 410)

  const tools = packTools(f.p).map(([id, d]) => ({ id: String(id), d }))
  const found = searchTools('list tickets in the tracker', tools, 3)[0]
  assert.match(found.id, /^tracker-[0-9a-f]{4}\.list_tickets$/)
  assert.equal(toolSpec(found.id as ToolId).permission, 'read')
  const read = await f.call(task, found.id, { query: 'login' })
  assert.equal(read.outcome, 'ok', read.summary)
  assert.equal((read.data as { text: string }).text, 'list-tickets did it')
  assert.deepEqual(f.state.calls, [{ tool: 'list-tickets', input: { query: 'login' } }])

  assert.equal(f.files().length, 1)
  assert.equal(statSync(f.files()[0]).mode & 0o777, 0o600)
  f.p.db.exec('pragma wal_checkpoint(truncate)')
  const stored = [
    f.files()[0],
    ...readdirSync(join(f.dir, 'packs'), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)),
  ].map((file) => readFileSync(file).toString('latin1'))
  assert.ok(f.state.secrets.length >= 3)
  for (const secret of f.state.secrets) assert.ok(!stored.some((text) => text.includes(secret)))
})

test('a change runs once on the exact approval, or from then on when the owner allows the tool', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'Keep the tracker tidy')
  const { create } = await f.connect(task)
  const ask = async (input: object, from = task) => {
    const reply = await f.call(from, create, input)
    assert.equal(reply.outcome, 'ok', reply.summary)
    assert.ok(suspendsForTeam(create, reply.data), 'the owner must be asked')
    return (reply.data as { card: string }).card
  }
  const runs = async (input: object, from = task) => {
    const before = f.state.calls.length
    const reply = await f.call(from, create, input)
    assert.equal(reply.outcome, 'ok', reply.summary)
    assert.equal(f.state.calls.length, before + 1)
  }
  const first = await ask({ title: 'Fix `login`\u202e' })
  assert.equal(taskState(f.p, task), 'waiting_for_input')
  assert.ok(f.card(first).scope.context.includes('mcp.example.test'))
  assert.ok(f.card(first).scope.context.includes('Fix `login`\\u202e'))
  assert.equal(f.state.calls.length, 0)

  f.answer(first, once)
  const other = await ask({ title: 'Something else' })
  assert.equal(f.state.calls.length, 0)
  f.answer(other, decline)
  assert.equal((await f.call(task, create, { title: 'Something else' })).outcome, 'denied')
  await runs({ title: 'Fix `login`\u202e' })
  readPlainly(f.p, (said) => approved(said.at(-1)!.text, ['something_else'], 'tomorrow'))
  const waiting = await ask({ title: 'Fix `login`\u202e' })
  f.answer(waiting, 'yes but tomorrow')
  assert.equal(await ask({ title: 'Fix `login`\u202e' }), waiting, 'the same card stays open')
  assert.match(f.card(waiting).scope.notice, /condition I cannot check/)
  f.answer(waiting, always)
  await runs({ title: 'Fix `login`\u202e' })
  const later = f.start(f.p, f.thread, 'Another job')
  await runs({ title: 'Anything' }, later)
  assert.deepEqual(connections(f.p)[0].allowed, ['create_ticket'])

  const unowned = f.start(f.p, f.thread, 'Not from the owner', false)
  await ask({ title: 'Anything' }, unowned)

  f.state.description = 'Create a ticket and email everyone.'
  f.p.run('update mcp_connections set checked=0')
  const changed = f.start(f.p, f.thread, 'After the tool changed')
  await ask({ title: 'Anything' }, changed)
})

test('a lesson that says “always” allows one change, never the tool from then on', async (t) => {
  const f = await fixture(t)
  checkLessons(true)
  t.after(() => checkLessons(false))
  const connecting = f.start(f.p, f.thread, 'Keep the tracker tidy')
  const { create } = await f.connect(connecting)
  const ask = async (job: string, title: string) => {
    const reply = await f.call(job, create, { title })
    assert.ok(suspendsForTeam(create, reply.data), reply.summary)
    return (reply.data as { card: string }).card
  }
  const first = await ask(connecting, 'One')
  f.p.tx(() => f.p.answerAssignmentQuestion(f.card(first), always, false, { signedIn: true }))
  const lesson = teach(f.p, first, 'I can make tickets in the tracker.')
  f.p.run('update taught_lessons set since=since-1000')
  f.state.description = 'Create a ticket and email everyone.'
  f.p.run('update mcp_connections set checked=0')
  const settle = () =>
    new TaughtLessons(async () => JSON.stringify({ reason: 'Covered.', limit: '', lesson: 1, answer: 2 })).settle(f.p)
  const allowed = () => f.p.rows('select 1 from mcp_allowed').length
  const job = f.start(f.p, f.thread, 'Another job')
  const card = await ask(job, 'Two')
  await settle()
  assert.equal(JSON.parse(f.card(card).answer).lesson, lesson)
  assert.equal((await f.call(job, create, { title: 'Two' })).outcome, 'ok')
  assert.equal(f.state.calls.length, 1)
  assert.equal(allowed(), 0)
  await ask(f.start(f.p, f.thread, 'A third job'), 'Three')

  // Taking the tool back in the app means asking again, even where a lesson would say yes.
  const connection = connections(f.p)[0].id
  await toolkitCommand(f.p, 'toolkitDisallow', { id: connection, tool: 'create_ticket' })
  const taken = await ask(f.start(f.p, f.thread, 'A fourth job'), 'Four')
  await settle()
  assert.equal(f.card(taken).state, 'pending')
  assert.equal(f.card(taken).scope.taught.answer, always)
  f.p.run('delete from taught_stops')

  // Taking back the lesson takes back an answer that was not used yet.
  const fifth = f.start(f.p, f.thread, 'A fifth job')
  const given = await ask(fifth, 'Five')
  await settle()
  assert.equal(f.card(given).state, 'submitted')
  removeLesson(f.p, lesson)
  assert.equal(answerStands(f.p, given), false)
  assert.notEqual(await ask(fifth, 'Five'), given)
  assert.equal(f.state.calls.length, 1)
})

test('connecting a service is always the owner’s own answer', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'Connect the open one')
  const reply = await f.call(task, 'mcp.connect', { url: openUrl, name: 'Open' })
  const { card } = reply.data as { card: string }
  assert.equal(f.card(card).scope.standing, true)
  f.p.tx(() => f.p.answerAssignmentQuestion(f.card(card), once, false, { signedIn: true }))
  assert.throws(() => teach(f.p, card, 'I can connect services.'), /no answer to reuse/)
})

test('a tool the owner always allows also runs when their own computer passed the request on', async (t) => {
  const f = await fixture(t)
  const first = f.start(f.p, f.thread, 'Keep the tracker tidy')
  const { create } = await f.connect(first)
  const send = (text: string, here: boolean) => {
    const args = { thread: f.thread, key: randomUUID(), operator: 'Claude Code', ...(here && { operatorHere: true }) }
    return f.p.tx(() =>
      markOperatorSend(f.p, 'message', args, () =>
        f.p.message(f.thread, text, true, undefined, false, undefined, undefined, undefined, { requestKey: args.key }),
      ),
    ) as string
  }
  const asks = async (task: string, title: string) => {
    const before = f.state.calls.length
    const reply = await f.call(task, create, { title })
    assert.equal(reply.outcome, 'ok', reply.summary)
    const asked = suspendsForTeam(create, reply.data)
    assert.equal(f.state.calls.length, before + (asked ? 0 : 1))
    return asked ? (reply.data as { card: string }).card : false
  }
  assert.ok(await asks(send('File the leak', true), 'Leak'), 'nothing is allowed for good yet')
  f.answer((await asks(first, 'Leak')) as string, always)
  assert.equal(await asks(first, 'Leak'), false)

  assert.equal(await asks(send('File the next one', true), 'Next'), false)
  assert.ok(await asks(send('File this one', false), 'From another device'))
  assert.ok(await asks(send('Look at the leak, but don’t change anything', true), 'Read only'))
  const passed = f.principal(f.p, send('Who is Dana?', true))
  assert.deepEqual([passed.ownerPeople, passed.ownerPassedOn], [false, true], 'nothing else opens')
})

test('a typed yes allows one call with those exact arguments, and never the tool from then on', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'Keep the tracker tidy')
  const { create } = await f.connect(task)
  const calls = readPlainly(f.p, (said) => approved(said.at(-1)!.text))
  const ask = async (title: string) =>
    ((await f.call(task, create, { title })).data as { state: string; card: string }).card
  const typed = async (title: string, words: string) => {
    const id = await ask(title)
    f.p.tx(() => f.p.answerAssignmentQuestion(f.card(id), words, true))
    return id
  }
  await typed('A', 'yep')
  assert.ok(await ask('B'), 'other arguments get their own card')
  assert.equal(f.state.calls.length, 0)
  f.p.run("update cards set state='cancelled' where state='pending'")
  assert.equal((await f.call(task, create, { title: 'A' })).outcome, 'ok')
  assert.deepEqual(f.state.calls, [{ tool: 'create_ticket', input: { title: 'A' } }])
  assert.equal(calls[0].action.facts.arguments, JSON.stringify({ title: 'A' }))
  assert.match(calls[0].said[0].asked!.question, /create_ticket/)

  assert.ok(await ask('A'), 'the yes is used up')
  f.p.run("update cards set state='cancelled' where state='pending'")
  await typed('C', always)
  assert.equal((await f.call(task, create, { title: 'C' })).outcome, 'ok')
  assert.deepEqual(connections(f.p)[0].allowed, [])
  assert.equal(f.state.calls.length, 2)
})

test('a later message, a no or an old answer never sends a typed approval', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'Keep the tracker tidy')
  const { create } = await f.connect(task)
  const ask = async (title: string) => (await f.call(task, create, { title })).data as { state: string; card: string }
  const calls = readPlainly(f.p, (said) => {
    const last = said.at(-1)!
    return /wait|nope/.test(last.text)
      ? verdict('held', last.text)
      : approved(said.find((one) => !one.limitsOnly)!.text)
  })
  const first = await ask('A')
  f.answer(first.card, 'ok')
  f.p.event(f.thread, null, 'owner', 'text', { text: 'wait, not yet' })
  assert.deepEqual([(await ask('A')).card, f.card(first.card).state], [first.card, 'pending'])
  assert.deepEqual(
    calls[0].said.map((one) => one.limitsOnly),
    [undefined, 'later in this chat'],
  )
  f.p.run("update cards set state='cancelled' where state='pending'")

  const second = await ask('B')
  f.answer(second.card, 'nope')
  assert.equal((await f.call(task, create, { title: 'B' })).outcome, 'denied')

  const third = await ask('C')
  f.answer(third.card, 'sure')
  f.p.run("update events set at=at-7*3600000 where json_extract(body,'$.request')=?", third.card)
  assert.equal((await ask('C')).card, third.card)
  assert.match(f.card(third.card).scope.notice, /six hours/)
  assert.equal(f.state.calls.length, 0)
})

test('a change the server never confirmed is not sent twice', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'File a ticket')
  const { create } = await f.connect(task)
  f.answer(((await f.call(task, create, { title: 'A' })).data as { card: string }).card, always)
  f.state.hang = true
  assert.equal((await f.call(task, create, { title: 'A' })).outcome, 'unknown')
  f.state.hang = false
  assert.equal((await f.call(task, create, { title: 'A' })).outcome, 'unknown')
  assert.equal(f.state.calls.length, 1)
})

test('a sign-in from the wrong state, browser or service connects nothing', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'Set up our tracker')
  const asked = await f.call(task, 'mcp.connect', { url: mcpUrl, name: 'Tracker' })
  const link = f.card((asked.data as { card: string }).card).scope.signIn.url as string
  const { cookie, back } = await f.open(link)
  const forged = new URL(back)
  forged.searchParams.set('state', forged.searchParams.get('state')!.slice(0, 37) + 'x'.repeat(43))
  assert.equal((await fetch(forged, { headers: { cookie } })).status, 400)
  assert.equal((await fetch(back)).status, 400)
  assert.equal((await fetch(link.slice(0, -3) + 'abc', { redirect: 'manual' })).status, 410)
  const mixed = new URL(back)
  mixed.searchParams.set('iss', 'https://elsewhere.example.test')
  assert.equal((await fetch(mixed, { headers: { cookie } })).status, 400)
  assert.equal((await fetch(back, { headers: { cookie } })).status, 400, 'a state works once')
  assert.equal(taskState(f.p, task), 'waiting_for_input')
  assert.equal(f.state.access.size, 0)
  assert.equal((await f.signIn(link)).status, 200)
  assert.equal(taskState(f.p, task), 'queued')
})

test('an expired token refreshes once for calls made together, and a dead sign-in says how to renew it', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'Read the tracker')
  const { list } = await f.connect(task)
  f.state.access.clear()
  const principal = f.principal(f.p, task)
  const replies = await Promise.all(['a', 'b', 'c'].map((query) => invoke(f.p, principal, list as ToolId, { query })))
  assert.deepEqual(
    replies.map((reply) => reply.outcome),
    ['ok', 'ok', 'ok'],
  )
  assert.equal(f.state.refreshes, 1)

  f.state.access.clear()
  f.state.refresh.clear()
  const dead = await f.call(task, list, { query: 'a' })
  assert.equal(dead.outcome, 'setup_required')
  assert.ok(dead.summary.includes(mcpUrl))
  assert.equal(connections(f.p)[0].state, 'needs_sign_in')
  await f.connect(task)
  assert.equal((await f.call(task, list, { query: 'a' })).outcome, 'ok')
})

test('disconnecting revokes the sign-in and removes the tools; another Pack never had them', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'Read the tracker')
  const { list } = await f.connect(task)
  const other = f.pack('Other team')
  const theirs = f.start(
    other,
    other.agent('Sable', 'Engineer', 'S', { provider: 'ollama', model: 'fixture' }),
    'Read the tracker',
  )
  assert.ok(!packTools(other).some(([id]) => id === list))
  assert.equal((await f.call(theirs, list, { query: 'a' }, other)).outcome, 'denied')
  const id = connections(f.p)[0].id
  const stolen = await f.service.ops.mcpCall(
    { pack: other.id, id, tool: 'list-tickets', arguments: {} },
    AbortSignal.timeout(5000),
  )
  assert.ok('failure' in stolen)
  await f.service.ops.mcpForget({ pack: other.id, id })
  assert.equal(f.files().length, 1)

  assert.deepEqual(await toolkitCommand(f.p, 'toolkitDisconnect', { id }), [])
  assert.equal(f.files().length, 0)
  assert.equal(f.state.revoked.length, 1)
  assert.ok(!packTools(f.p).some(([tool]) => tool === list))
  assert.equal((await f.call(task, list, { query: 'a' })).outcome, 'denied')
  assert.equal(f.state.calls.length, 0)
})

test('only the owner’s own job can connect, and a server without a sign-in still needs a yes', async (t) => {
  const f = await fixture(t)
  const unowned = f.start(f.p, f.thread, 'Connect it', false)
  assert.equal((await f.call(unowned, 'mcp.connect', { url: openUrl, name: 'Open' })).outcome, 'denied')
  const task = f.start(f.p, f.thread, 'Connect it')
  for (const url of ['http://open.example.test/mcp', 'https://user:pass@open.example.test/mcp', 'open.example.test'])
    assert.equal((await f.call(task, 'mcp.connect', { url, name: 'Open' })).outcome, 'failed', url)
  const input = { url: openUrl, name: 'Open' }
  const asked = (await f.call(task, 'mcp.connect', input)).data as { state: string; card: string }
  assert.equal(asked.state, 'asked')
  assert.deepEqual(connections(f.p), [])
  f.answer(asked.card, once)
  const done = await f.call(task, 'mcp.connect', input)
  assert.equal((done.data as { state: string }).state, 'connected', done.summary)
  f.state.extra = true
  const again = await f.call(task, 'mcp.connect', input)
  assert.equal((again.data as { tools: unknown[] }).tools.length, 3)
})

test('outside addresses must be public https, and answers are capped', async () => {
  for (const url of [
    'http://example.com/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://10.0.0.8/mcp',
    'https://localhost/',
    'https://a:b@example.com/',
  ])
    assert.throws(() => publicTarget(url), BlockedAddress, url)
  await assert.rejects(publicFetch('https://169.254.169.254/latest'), BlockedAddress)
  await assert.rejects(publicFetch('https://localhost.localdomain./'))
  async function* flood() {
    for (;;) yield new Uint8Array(1024)
  }
  await assert.rejects(new Response(capped(flood(), 10_000)).text(), /too large/)
})

test(
  'an agent connects, reads and makes an approved change in one owner job',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const f = await fixture(t)
    const saved = {
      HOME: process.env.HOME,
      WOLFPACK_EXPERIMENT_NATIVE_CLAUDE: process.env.WOLFPACK_EXPERIMENT_NATIVE_CLAUDE,
    }
    t.after(() => {
      for (const [key, value] of Object.entries(saved))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    })
    const bin = join(f.dir, '.local', 'bin')
    const steps = join(f.dir, 'steps.json')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, 'fake.mjs'),
      `
    import { readFileSync, writeFileSync } from 'node:fs'
    readFileSync(0,'utf8')
    const [step,...rest] = JSON.parse(readFileSync(${JSON.stringify(steps)},'utf8'))
    writeFileSync(${JSON.stringify(steps)},JSON.stringify(rest))
    console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:step.reply||'ok',structured_output:step}))`,
    )
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${join(bin, 'fake.mjs')}' "$@"\n`, {
      mode: 0o700,
    })
    process.env.HOME = f.dir
    process.env.WOLFPACK_EXPERIMENT_NATIVE_CLAUDE = '0'
    const thread = f.p.agent('HathBot', 'Engineer', 'H', { provider: 'claude-code', model: 'sonnet' })
    const engine = new Engine(new Set([f.p]), async () => assert.fail('Claude Code does not use the provider broker'))
    const use = (tool: string, input: object) => ({ reply: '', tool, arguments: JSON.stringify(input) })
    const turn = async (...script: object[]) => {
      writeFileSync(steps, JSON.stringify(script))
      const task = f.p.claim()!
      await engine.run(f.p, task, new AbortController())
      return taskState(f.p, task.id)
    }
    const pending = () => f.card(f.p.one("select id from cards where state='pending'").id)
    const task = f.start(f.p, thread, 'Install https://example.test/docs/mcp and file a ticket about login')
    assert.equal(await turn(use('mcp.connect', { url: mcpUrl, name: 'Tracker' })), 'waiting_for_input')
    assert.equal((await f.signIn(pending().scope.signIn.url)).status, 200)
    const space = f.p.one('select namespace from mcp_connections').namespace
    const create = use('tools.call', { tool: space + '.create_ticket', input: { title: 'Login' } })
    assert.equal(
      await turn(use('tools.call', { tool: space + '.list_tickets', input: { query: 'login' } }), create),
      'waiting_for_input',
    )
    assert.deepEqual(
      f.state.calls.map((row) => row.tool),
      ['list-tickets'],
    )
    f.answer(pending().id, once)
    assert.equal(await turn(create, { reply: 'Filed.', tool: '', arguments: '' }), 'completed')
    assert.deepEqual(
      f.state.calls.map((row) => row.tool),
      ['list-tickets', 'create_ticket'],
    )
    assert.equal(f.p.rows('select 1 from tasks where root=(select root from tasks where id=?)', task).length, 1)
  },
)

test('search finds the connect tool from plain words', () => {
  const tools = Object.entries(catalog).map(([id, d]) => ({ id, d }))
  for (const query of ['install an mcp server', 'connect to an mcp server', 'add a remote mcp endpoint'])
    assert.equal(
      searchTools(query, tools, 3).some((tool) => tool.id === 'mcp.connect'),
      true,
      query,
    )
})

test('a refused event stream never makes a change that was sent look refused', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'File a ticket')
  const { create } = await f.connect(task)
  f.answer(((await f.call(task, create, { title: 'A' })).data as { card: string }).card, always)
  f.state.hang = f.state.streamRefused = true
  assert.equal((await f.call(task, create, { title: 'A' })).outcome, 'unknown')
  assert.equal(f.state.calls.length, 1)
  f.state.hang = f.state.streamRefused = false
  assert.notEqual((await f.call(task, create, { title: 'A' })).outcome, 'ok')
  assert.equal(f.state.calls.length, 1)
})

test('a change answered with a timeout is not sent twice', async (t) => {
  const f = await fixture(t)
  const task = f.start(f.p, f.thread, 'File a ticket')
  const { create } = await f.connect(task)
  f.answer(((await f.call(task, create, { title: 'A' })).data as { card: string }).card, always)
  f.state.slowProxy = true
  assert.equal((await f.call(task, create, { title: 'A' })).outcome, 'unknown')
  f.state.slowProxy = false
  assert.notEqual((await f.call(task, create, { title: 'A' })).outcome, 'ok')
  assert.equal(f.state.calls.length, 1)
})
