import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { exited, launch, serverEnv } from './fixtures/wolfpackd.ts'
import { Pack } from '../runtime/store.ts'
import { markOperatorSend, operatorReplyGuidance, readOperatorLane } from '../runtime/operator-lane.ts'
import { terminalChat } from '../runtime/terminal-chat.ts'
import { operatorLaneLabel, operatorLanes, operatorLaneSummary } from '../ui/operator-lane.ts'

const ctl = join(import.meta.dirname, '../server/ctl.ts')

type Prompt = { json: boolean; text: string }

async function scriptedOllama(t: { after: (fn: () => unknown) => void }, prompts: Prompt[]) {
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
      const json = body.response_format?.type === 'json_object'
      prompts.push({ json, text: (body.messages ?? []).map(text).join('\n') })
      const last = text((body.messages ?? []).findLast((m: { role: string }) => m.role === 'user'))
      if (json) return send(res, body, JSON.stringify(/please build/i.test(last) ? { action: 'work' } : { action: 'reply', text: 'Pong from the fixture.' }))
      return send(res, body, 'Built it: parser handles empty input.')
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

type Event = { id: string; task: string | null; author: string; kind: string; body: Record<string, unknown> }

test('wolfpackctl chat steers as a labelled operator, gets quiet receipts and leaves owner sends unchanged', { timeout: 150_000 }, async t => {
  const prompts: Prompt[] = []
  const ollama = await scriptedOllama(t, prompts)
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-operator-lane-'))
  const server = launch(root, { ...serverEnv, WOLFPACK_OLLAMA_URL: ollama })
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  await server.listening
  const cli = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve =>
    execFile(process.execPath, [ctl, '--root', root, ...args], { encoding: 'utf8', timeout: 120_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr })))
  const ok = async (...args: string[]) => {
    const r = await cli(...args)
    assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}`)
    return r.stdout
  }
  const json = async (...args: string[]) => JSON.parse(await ok('--json', ...args))
  const events = async (thread: string): Promise<Event[]> =>
    (await json('snapshot', '--pack', 'Harness', '--only', 'events')).events
      .filter((e: { thread: string }) => e.thread === thread)
      .map((e: Event & { body: unknown }) => ({ ...e, body: typeof e.body === 'string' ? JSON.parse(e.body) : e.body }))

  await json('pack', 'create', '--name', 'Harness')
  await ok('agent', 'create', '--pack', 'Harness', '--name', 'Ada', '--role', 'Builds the parser.', '--provider', 'ollama', '--model', 'fixture')
  const ada = (await json('agent', 'list', '--pack', 'Harness')).find((a: { name: string }) => a.name === 'Ada')

  const ping = await json('chat', '--pack', 'Harness', '--agent', 'Ada', '--as', 'Claude Code', '--text', 'ping', '--wait', '--timeout', '60')
  assert.equal(ping.code, 0)
  assert.equal(ping.reply, 'Pong from the fixture.')
  assert.deepEqual(ping.messages.map((m: { author: string; lane: string | null; operator: string | null }) => [m.author, m.lane, m.operator]),
    [['operator', 'operator', 'Claude Code'], ['Ada', 'operator', 'Claude Code']])
  const fast = prompts.findLast(p => p.json && /\bping\b/.test(p.text))
  assert.match(fast!.text, /Operator lane: The current message came from "Claude Code", an automated operator session/)
  assert.doesNotMatch(fast!.text, /Owner reply policy/)

  const work = await json('chat', '--pack', 'Harness', '--agent', 'Ada', '--text', 'Please build empty-input handling', '--wait', '--timeout', '90')
  assert.equal(work.code, 0)
  assert.equal(work.reply, 'Built it: parser handles empty input.')
  const task = (await json('tasks', '--pack', 'Harness', '--agent', 'Ada')).find((x: { id: string }) => x.id === work.task)
  assert.equal(task.state, 'completed')
  const worker = prompts.findLast(p => !p.json && /Please build empty-input handling/.test(p.text))
  assert.match(worker!.text, /Operator lane: The current message came from "Operator"/)
  const steered = await events(ada.thread)
  const request = steered.find(e => e.author === 'owner' && e.body.text === 'Please build empty-input handling')!
  assert.deepEqual([request.body.lane, request.body.operator], ['operator', 'Operator'])
  const built = steered.find(e => e.kind === 'text' && e.body.text === 'Built it: parser handles empty input.')!
  assert.deepEqual([built.author, built.body.lane, built.body.operator], [ada.id, 'operator', 'Operator'])

  await ok('agent', 'message', '--pack', 'Harness', '--agent', 'Ada', '--as', 'nightly script', '--text', 'status ping')
  const scripted = (await events(ada.thread)).find(e => e.author === 'owner' && e.body.text === 'status ping')!
  assert.deepEqual([scripted.body.lane, scripted.body.operator], ['operator', 'nightly script'])

  const blank = await cli('chat', '--pack', 'Harness', '--agent', 'Ada', '--as', '  ', '--text', 'hi')
  assert.equal(blank.code, 1)
  assert.match(blank.stderr, /--as needs a label/)

  const before = prompts.length
  const key = randomUUID()
  await ok('run', 'message', '--pack', 'Harness', '--arg', 'thread=' + ada.thread, '--arg', 'key=' + key, '--arg', 'text=hello from the desktop')
  let sent: Event | undefined, reply: Event | undefined
  for (let i = 0; i < 100 && !reply; i++) {
    const all = await events(ada.thread)
    sent = all.find(e => e.author === 'owner' && e.body.text === 'hello from the desktop')
    reply = sent && all.find(e => e.author === ada.id && e.kind === 'text' && (e.body.conversationTurn === sent!.id || !!sent!.task && e.task === sent!.task))
    if (!reply) await new Promise(resolve => setTimeout(resolve, 300))
  }
  assert.ok(sent && reply)
  assert.equal(sent.body.text, 'hello from the desktop')
  assert.equal(sent.body.lane, undefined)
  assert.equal(sent.body.operator, undefined)
  assert.equal(reply.body.lane, undefined)
  const desktop = prompts.slice(before).find(p => /hello from the desktop/.test(p.text))
  assert.doesNotMatch(desktop!.text, /Operator lane/)
})

test('an operator send marks its message and the direct reply in the same transaction', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-operator-mark-'))
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Operator proof')
  try {
    const thread = p.agent('Dispatch', 'Lead', 'D', { provider: 'ollama', model: 'fixture' })
    const member = p.one('select owner from threads where id=?', thread).owner
    const key = randomUUID()
    const owner = p.tx(() => markOperatorSend(p, 'message', { thread, key, operator: ' Codex ' }, () => {
      const id = p.event(thread, null, 'owner', 'text', { text: '/status', requestKey: key })
      p.event(thread, null, member, 'text', { text: 'No tracked tasks.', conversationTurn: id })
      return id
    }))
    const rows = p.rows('select author,body from events where thread=? order by rowid', thread).map(r => ({ author: r.author, body: JSON.parse(r.body) }))
    assert.deepEqual(rows.filter(r => r.body.text === '/status' || r.body.text === 'No tracked tasks.').map(r => readOperatorLane(r.body)),
      [{ lane: 'operator', operator: 'Codex' }, { lane: 'operator', operator: 'Codex' }])
    assert.ok(owner)
    const plain = randomUUID()
    p.tx(() => markOperatorSend(p, 'message', { thread, key: plain }, () => p.event(thread, null, 'owner', 'text', { text: 'mine', requestKey: plain })))
    assert.equal(readOperatorLane(JSON.parse(p.one("select body from events where json_extract(body,'$.requestKey')=?", plain).body)), undefined)
    assert.throws(() => markOperatorSend(p, 'message', { thread, key, operator: '' }, () => 1))
    assert.match(operatorReplyGuidance({ lane: 'operator', operator: 'Codex' }), /short receipt[\s\S]*Do not write an owner-facing summary/)
  } finally { p.db.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('only the command route labels a terminal send as an operator', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-operator-terminal-'))
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Terminal proof')
  try {
    const thread = p.agent('Dispatch', 'Lead', 'D', { provider: 'ollama', model: 'fixture' })
    const sent: Record<string, unknown>[] = []
    const command = async (_: string, args: Record<string, unknown>) => { sent.push(args) }
    await terminalChat(p, thread, { action: 'send', key: randomUUID(), text: 'from the terminal' }, command)
    await terminalChat(p, thread, { action: 'send', key: randomUUID(), text: 'from a script' }, command, 'operator')
    await terminalChat(p, thread, { action: 'send', key: randomUUID(), text: 'labelled', as: 'Codex' }, command, 'operator')
    await assert.rejects(terminalChat(p, thread, { action: 'send', key: randomUUID(), text: 'x', as: 'Codex' }, command), /Only an operator send/)
    assert.deepEqual(sent.map(args => args.operator), [undefined, 'Operator', 'Codex'])
  } finally { p.db.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('desktop chat folds consecutive operator-lane messages into one expandable activity row', () => {
  const operator = (id: string, label?: string) => ({ id, kind: 'text', author: 'owner', body: { text: id, lane: 'operator', ...(label && { operator: label }) } })
  const reply = (id: string, label?: string) => ({ ...operator(id, label), author: 'agent' })
  const owner = { id: 'mine', kind: 'text', author: 'owner', body: { text: 'Can you summarize?' } }
  const runs = operatorLanes([operator('a', 'Claude Code'), reply('b', 'Claude Code'), owner, operator('c'), reply('d'), operator('e', 'Codex')])
  assert.equal(runs.get('mine'), undefined)
  assert.deepEqual(runs.get('b'), { head: 'a', label: 'Claude Code', ids: ['a', 'b'] })
  assert.deepEqual(runs.get('d'), { head: 'c', label: 'Operator', ids: ['c', 'd'] })
  assert.equal(runs.get('e')!.head, 'e')
  assert.equal(operatorLaneSummary(runs.get('a')!), 'Claude Code · 2 updates')
  assert.equal(operatorLaneSummary(runs.get('e')!), 'Codex · 1 update')
  assert.equal(operatorLaneLabel({ id: 'x', kind: 'outcome', body: { lane: 'operator' } }), undefined)

  const chat = readFileSync(new URL('../ui/app/Transcript.tsx', import.meta.url), 'utf8') +
    readFileSync(new URL('../ui/app/operatorLanes.tsx', import.meta.url), 'utf8') +
    readFileSync(new URL('../ui/app/entryFrame.tsx', import.meta.url), 'utf8')
  assert.match(chat, /chatTimeline\s*\.slice\(visibleStart\)\s*\.map\(\(slot, visibleIndex\) =>\s*operatorLaneSlot\(slot, visibleIndex === 0, \(\) => \{/)
  assert.match(chat, /if \(slot\.id !== run\.head && !first\) return open \? detail\(\) : null/)
  assert.match(chat, /e\.author === 'owner'\s*\? \(operatorLaneLabel\(e\) \?\?/)
  const row = readFileSync(new URL('../ui/OperatorLane.tsx', import.meta.url), 'utf8')
  assert.match(row, /<button type="button" className="activity" aria-expanded=\{open\} onClick=\{toggle\}/)
})
