import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { exited, launch, serverEnv } from './fixtures/wolfpackd.ts'

const ctl = join(import.meta.dirname, '../server/ctl.ts')
const longReply = 'Outcome: The zebra inventory stopped.\n\n' + Array.from({ length: 200 }, (_, i) => 'stripe' + i).join(' ') + '\n\nBlocker: the count is still open.'

async function scriptedOllama(t: { after: (fn: () => unknown) => void }) {
  const read = async (req: IncomingMessage) => {
    let body = ''
    for await (const chunk of req) body += chunk
    return body ? JSON.parse(body) : {}
  }
  const text = (m: { content?: unknown }) => typeof m?.content === 'string' ? m.content : ((m?.content ?? []) as { text?: string }[]).map(x => x.text ?? '').join('\n')
  const send = (res: ServerResponse, body: { stream?: boolean; model: string }, content: string) => {
    const message = { role: 'assistant', content }
    if (body.stream === false) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ id: 'scripted', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message, finish_reason: 'stop' }] }))
    }
    const chunk = (delta: object, finish: string | null) => 'data: ' + JSON.stringify({ id: 'scripted', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n'
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(chunk(message, null) + chunk({}, 'stop') + 'data: [DONE]\n\n')
  }
  const provider = createServer(async (req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ models: [{ name: 'fixture' }] }))
    }
    if (req.url === '/api/show') {
      await read(req)
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } }))
    }
    if (req.url === '/v1/chat/completions') {
      const body = await read(req)
      const last = text((body.messages ?? []).findLast((m: { role: string }) => m.role === 'user'))
      if (body.response_format?.type === 'json_object')
        return send(res, body, JSON.stringify(/please (?:build|write a report)/i.test(last) ? { action: 'work' } : { action: 'reply', text: 'Pong from the fixture.' }))
      return send(res, body, /zebra inventory/i.test(last) ? longReply : 'Built it: parser handles empty input.')
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    provider.closeAllConnections()
    await new Promise<void>(resolve => provider.close(() => resolve()))
  })
  return 'http://127.0.0.1:' + (provider.address() as { port: number }).port
}

test('wolfpackctl drives a Pack end to end: chat --wait, tasks, trace, groups, profile edits and raw actions', { timeout: 120_000 }, async t => {
  const ollama = await scriptedOllama(t)
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-ctl-pack-'))
  const server = launch(root, { ...serverEnv, WOLFPACK_OLLAMA_URL: ollama })
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  await server.listening
  const cli = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve =>
    execFile(process.execPath, [ctl, '--root', root, ...args], { encoding: 'utf8', timeout: 100_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })))
  const ok = async (...args: string[]) => {
    const r = await cli(...args)
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}`)
    return r.stdout
  }
  const json = async (...args: string[]) => JSON.parse(await ok('--json', ...args))

  const pack = (await json('pack', 'create', '--name', 'Harness')).id
  assert.deepEqual((await json('pack', 'list')).map((p: { name: string }) => p.name), ['Harness'])
  await ok('agent', 'create', '--pack', 'harness', '--name', 'Ada', '--role', 'Builds the parser.', '--provider', 'ollama', '--model', 'fixture')
  await ok('agent', 'create', '--pack', 'Harness', '--name', 'Bea', '--role', 'Reviews changes.')

  assert.equal((await ok('chat', '--pack', 'Harness', '--agent', 'Ada', '--text', 'ping', '--wait', '--timeout', '60')).trim(), 'Pong from the fixture.')

  // Only the boundary knows which device sent it, so what a client claims about that is replaced.
  const passedOn = () => {
    const db = new DatabaseSync(join(root, 'packs', pack, 'state.sqlite'), { readOnly: true })
    try { return db.prepare("select json_extract(body,'$.operatorHere') here from events where author='owner' and kind='text' order by rowid desc limit 1").get()?.here } finally { db.close() }
  }
  assert.equal(passedOn(), 1)
  const { port } = await server.listening
  const post = (path: string, token: string, body: object) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) } })
  const { code } = await json('pair', '--role', 'member')
  const { access } = await (await post('/v1/pair', '', { code, name: 'Phone' })).json() as { access: string }
  const [chat] = (await json('agent', 'list', '--pack', 'Harness')).filter((a: { name: string }) => a.name === 'Ada')
  const sent = await post('/v1/command', access, { action: 'personalChat', args: { pack, thread: chat.thread, operatorHere: true, operation: { action: 'send', key: randomUUID(), text: 'ping' } } })
  assert.equal(sent.status, 200, await sent.text())
  assert.equal(passedOn(), null)

  const work = await json('chat', '--pack', 'Harness', '--agent', 'Ada', '--text', 'Please build empty-input handling', '--wait', '--timeout', '90')
  assert.equal(work.code, 0)
  assert.equal(work.reply, 'Built it: parser handles empty input.')
  assert.ok(work.task)

  const tasks = await json('tasks', '--pack', 'Harness', '--agent', 'Ada')
  assert.deepEqual(tasks.map((x: { id: string; state: string }) => [x.id, x.state]), [[work.task, 'completed']])
  const trace = await json('trace', work.task, '--pack', 'Harness')
  assert.equal(trace.task, work.task)
  assert.equal(trace.state, 'completed')
  assert.equal(trace.usage.calls >= 1, true)
  assert.match(await ok('tasks', '--pack', 'Harness', '--agent', 'Ada', '--watch', '--timeout', '5'), new RegExp(`${work.task}\\s+completed`))

  const group = (await json('group', 'create', '--pack', 'Harness', '--members', 'Ada,Bea', '--title', 'Parser crew')).thread
  assert.deepEqual(await json('group', 'list', '--pack', 'Harness'), [{ id: group, title: 'Parser crew', members: ['Ada', 'Bea'] }])
  assert.equal((await json('group', 'message', '--pack', 'Harness', '--group', 'parser crew', '--text', 'Sync up.')).thread, group)

  await ok('agent', 'edit', '--pack', 'Harness', '--agent', 'Bea', '--name', 'Bee', '--specialties', 'Parser review')
  const snapshot = await json('snapshot', '--pack', 'Harness', '--only', 'agents,pack')
  assert.deepEqual(Object.keys(snapshot), ['agents', 'pack'])
  assert.equal(snapshot.agents.find((a: { name: string }) => a.name === 'Bee').specialties, 'Parser review')
  await ok('agent', 'archive', '--pack', 'Harness', '--agent', 'Bee')
  assert.equal((await json('agent', 'list', '--pack', 'Harness')).some((a: { name: string }) => a.name === 'Bee'), false)

  const actions = await json('actions')
  assert.deepEqual(actions.find((a: { action: string }) => a.action === 'personalChat'), { action: 'personalChat', role: 'member', route: 'command' })
  assert.deepEqual(actions.find((a: { action: string }) => a.action === 'reviewProof'), { action: 'reviewProof', role: 'member', route: 'desktop' })
  const ada = (await json('agent', 'list', '--pack', pack)).find((a: { name: string }) => a.name === 'Ada')
  const state = await json('run', 'conversationState', '--pack', 'Harness', '--arg', 'thread=' + ada.thread)
  assert.deepEqual(state.tasks.map((x: { id: string }) => x.id), [work.task])
  assert.equal((await json('run', 'packs')).length, 1)

  const missing = await cli('chat', '--pack', 'Harness', '--agent', 'Nobody', '--text', 'hi')
  assert.equal(missing.code, 1)
  assert.match(missing.stderr, /No agent "Nobody"/)
})

test('wolfpackctl prints a Page-backed reply in full from chat --wait, snapshot and trace', { timeout: 120_000 }, async t => {
  const ollama = await scriptedOllama(t)
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-ctl-page-'))
  const server = launch(root, { ...serverEnv, WOLFPACK_OLLAMA_URL: ollama })
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  await server.listening
  const exec = (file: string, args: string[]) => new Promise<{ stdout: string; stderr: string }>((resolve, reject) =>
    execFile(file, args, { encoding: 'utf8', timeout: 100_000 }, (error, stdout, stderr) =>
      error ? reject(Error(stderr || error.message)) : resolve({ stdout, stderr })))
  const cli = (...args: string[]) => exec(process.execPath, [ctl, '--root', root, ...args])
  const json = async (...args: string[]) => JSON.parse((await cli('--json', ...args)).stdout)

  await cli('pack', 'create', '--name', 'Harness')
  await cli('agent', 'create', '--pack', 'Harness', '--name', 'Ada', '--role', 'Counts.', '--provider', 'ollama', '--model', 'fixture')
  const request = (text: string) => ['chat', '--pack', 'Harness', '--agent', 'Ada', '--text', text, '--wait', '--timeout', '90']
  // Length alone no longer turns an ordinary chat reply into a Page.
  const inline = await json(...request('Please build the zebra inventory in plain text'))
  assert.equal(inline.reply, longReply)
  assert.equal(inline.pages?.length ?? 0, 0)
  const ask = request('Please write a report on the zebra inventory on a private Wolfpack Page.')
  const sent = await json(...ask)
  assert.equal(sent.reply, longReply)
  assert.equal(sent.pages.length, 1)
  assert.equal(JSON.stringify(sent.messages).includes('#owner-page/'), false)

  const snapshot = await json('snapshot', '--pack', 'Harness', '--only', 'events', '--history', 'full')
  const shown = snapshot.events.find((e: { body: { pageCommand?: string } }) => e.body.pageCommand)
  assert.equal(shown.body.text, longReply)
  assert.equal((await json('trace', sent.task, '--pack', 'Harness')).reply, longReply)

  const printed = JSON.parse((await exec('/bin/sh', ['-c', sent.pages[0].command])).stdout)
  assert.equal(printed.result, longReply)

  const plain = await cli(...ask)
  assert.equal(plain.stdout.trim(), longReply)
  assert.match(plain.stderr, /ownerPageRead/)
})

test('wolfpackctl chat and answer find the Workshop by name or id, while other commands keep the project Pack list', { timeout: 120_000 }, async t => {
  const ollama = await scriptedOllama(t)
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-ctl-workshop-'))
  const projects = mkdtempSync(join(tmpdir(), 'wolfpack-ctl-projects-'))
  const server = launch(root, { ...serverEnv, WOLFPACK_OLLAMA_URL: ollama, WOLFPACK_OWNER_PROJECTS: projects })
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
    rmSync(projects, { recursive: true, force: true })
  })
  await server.listening
  const cli = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve =>
    execFile(process.execPath, [ctl, '--root', root, ...args], { encoding: 'utf8', timeout: 100_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })))
  const ok = async (...args: string[]) => {
    const r = await cli(...args)
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}`)
    return r.stdout
  }
  const json = async (...args: string[]) => JSON.parse(await ok('--json', ...args))

  await ok('pack', 'create', '--name', 'Harness')
  // Creating a Workshop saves it before installing Babysitting, which needs a browser that not every test machine has.
  await cli('workshop', 'create')
  const workshop = (await json('workshop', 'info')).id
  assert.ok(workshop)
  await ok('run', 'agent', '--json-args', JSON.stringify({ pack: workshop, request: randomUUID(), name: 'Ada', role: 'Answers pings.', avatar: 'A', binding: { provider: 'ollama', model: 'fixture' } }))

  for (const ref of ['workshop', workshop]) {
    const sent = await json('chat', '--pack', ref, '--agent', 'Ada', '--text', 'ping', '--wait', '--timeout', '60')
    assert.deepEqual([sent.pack, sent.code, sent.reply], [workshop, 0, 'Pong from the fixture.'])
    assert.deepEqual(await json('answer', '--pack', ref, '--agent', 'Ada'), [], 'answer reaches the same chats as chat')
  }

  const unknown = await cli('chat', '--pack', 'Nowhere', '--agent', 'Ada', '--text', 'hi')
  assert.equal(unknown.code, 1)
  assert.match(unknown.stderr, /No Pack "Nowhere"\. Packs: Harness .*, Workshop /)
  assert.deepEqual((await json('pack', 'list')).map((p: { name: string }) => p.name), ['Harness'])
  const listed = await cli('agent', 'list', '--pack', 'Workshop')
  assert.equal(listed.code, 1)
  assert.match(listed.stderr, /No Pack "Workshop"/)
})
