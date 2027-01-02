// Desktop proof for the owner's Dibs flow: while Dibs's first task waits on Cairn, a second owner
// message's conversation model times out. Expect the second message to become exactly one separate
// tracked task and the first task to resume exactly once after Cairn answers. The earlier handoff
// and both replies should stay in arrival order, including after reload.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { setConversationModel } from '../runtime/fast-conversation.ts'

const first = 'Improve the Issues page so I can ask any agent about an issue from its header.'
const passage = 'ask any agent about an issue'
const second = 'Add more realistic animations to these wolves.'
const cairnAnswer = 'CAIRN: put a small composer under the issue header and pass the issue context.'
const firstDone = 'Issues preview ready, using Cairn’s composer guidance.'
const secondDone = 'Added ear-perk and glance animations to the wolves.'

type Logged = { at: number; who: string; structured: boolean; tool: boolean; text: string }
const log: Logged[] = []
const started = Date.now()
let releaseCairn!: () => void
const cairnGate = new Promise<void>((ok) => (releaseCairn = ok))
const held: ServerResponse[] = []

const read = async (req: IncomingMessage) => {
  let body = ''
  for await (const chunk of req) body += chunk
  return body ? JSON.parse(body) : {}
}
const text = (m: any) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((x: any) => x.text ?? '').join('\n'))
const send = (res: ServerResponse, body: any, message: any, finish: string) => {
  if (body.stream === false) {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ id: 'scripted', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message, finish_reason: finish }] }))
  }
  const chunk = (delta: object, f: string | null) => 'data: ' + JSON.stringify({ id: 'scripted', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: f }] }) + '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(chunk(message, null) + chunk({}, finish) + 'data: [DONE]\n\n')
}

async function completion(req: IncomingMessage, res: ServerResponse) {
  const body = await read(req)
  const messages: any[] = body.messages ?? []
  const last = text(messages.findLast((m) => m.role === 'user'))
  const structured = body.response_format?.type === 'json_object'
  const tool = messages.some((m) => m.role === 'tool')
  const all = messages.map(text).join('\n')
  const objective = /"objective":"((?:[^"\\]|\\.)*)"/.exec(all)?.[1] ?? ''
  const who = structured ? 'conversation' : last.includes(cairnAnswer) ? 'Dibs (resumed)' : objective.includes(second) ? 'Dibs (second)' : objective.includes(first) ? (all.includes(cairnAnswer) ? 'Dibs (resumed)' : 'Dibs') : last.includes(passage) ? 'Cairn' : '?'
  log.push({ at: Date.now() - started, who, structured, tool, text: (objective || last).slice(0, 80) })
  if (!structured) appendFileSync(process.env.PROMPT_DUMP ?? '/dev/null', JSON.stringify({ at: Date.now() - started, who, messages: messages.map((m) => ({ role: m.role, text: text(m) })) }) + '\n')
  const reply = (content: string) => send(res, body, { role: 'assistant', content }, 'stop')
  if (structured) {
    if (last.includes(second)) return void held.push(res)
    if (last.includes(first)) return reply(JSON.stringify({ action: 'work' }))
    return reply(JSON.stringify({ action: 'reply', text: 'Noted.' }))
  }
  if (who === 'Cairn') {
    await cairnGate
    return reply(cairnAnswer)
  }
  if (who === 'Dibs (resumed)') return reply(firstDone)
  if (who === 'Dibs (second)') return reply(secondDone)
  const consult = (body.tools ?? []).some((t: any) => t.function?.name === 'pack_team_consult')
  if (who === 'Dibs' && consult && !tool)
    return send(res, body, {
      role: 'assistant', content: '',
      tool_calls: [{ index: 0, id: 'call_cairn', type: 'function', function: { name: 'pack_team_consult', arguments: JSON.stringify({ member: 'Cairn', topic: passage, focus: 'recommendation', mode: 'ask' }) } }],
    }, 'tool_calls')
  return reply(tool ? 'Waiting for Cairn.' : 'Done.')
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ models: [{ name: 'fixture' }] }))
    }
    if (req.method === 'POST' && req.url === '/api/show') {
      await read(req)
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } }))
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') return await completion(req, res)
    res.writeHead(404).end()
  } catch (e) {
    if (!res.headersSent) res.writeHead(500).end(String(e))
  }
})
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-second-request-'))
const pack = randomUUID()
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
const fixture = { provider: 'ollama', model: 'fixture' } as const
try {
  const p = new Pack(join(profile, 'packs'), pack, 'Second request proof')
  const dibsThread = p.agent('Dibs', 'Builder for the Wolfpack UI', 'D', fixture)
  p.agent('Cairn', 'Layout reviewer for the Issues page', 'C', fixture)
  const dibs = p.one('select owner from threads where id=?', dibsThread).owner
  setConversationModel(p, dibs, 'fixture')
  p.db.close()

  app = await _electron.launch({ args: [resolve('.')], env: {
    HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile, WOLFPACK_NODE: process.execPath,
    WOLFPACK_DEV_RENDERER: resolve('dist'), WOLFPACK_TEST_WINDOW: 'hidden', WOLFPACK_FAST_CONVERSATION: '1', WOLFPACK_OLLAMA_URL: url,
  } })
  const page = await app.firstWindow()
  const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), { readOnly: true })
  const q = (sql: string, ...args: any[]) => db.prepare(sql).all(...args) as any[]
  const one = (sql: string, ...args: any[]) => db.prepare(sql).get(...args) as any

  const openChat = async () => {
    await page.locator(`[data-pack-choice="${pack}"]`).click({ timeout: 20_000 })
    await page.getByRole('button', { name: 'Chat with Dibs', exact: true }).first().click()
  }
  await openChat()
  const editor = page.getByRole('textbox', { name: /Message/ }).first()
  await editor.fill(first)
  await editor.press('Enter')
  await expect.poll(() => one("select count(*) n from tasks where thread=? and input=?", dibsThread, first).n, { timeout: 30_000 }).toBe(1)
  const firstTask = one('select id from tasks where thread=? and input=?', dibsThread, first).id
  await expect.poll(() => one('select count(*) n from consultations c join tasks t on t.id=c.child where t.parent=?', firstTask).n, { timeout: 60_000 }).toBe(1)
  await expect.poll(() => log.some((l) => l.who === 'Cairn'), { timeout: 60_000 }).toBe(true)
  const consultation = one('select c.child, c.continuation from consultations c join tasks t on t.id=c.child where t.parent=?', firstTask)
  const waitingState = one('select state from tasks where id=?', firstTask).state
  console.log(`first task ${firstTask} (${waitingState}) waiting on Cairn (child ${consultation.child})`)

  await editor.fill(second)
  await editor.press('Enter')
  const turnId = await expect.poll(() => one("select e.id from events e where e.thread=? and e.author='owner' and json_extract(e.body,'$.text')=?", dibsThread, second)?.id, { timeout: 15_000 }).not.toBeUndefined().then(() =>
    one("select e.id from events e where e.thread=? and e.author='owner' and json_extract(e.body,'$.text')=?", dibsThread, second).id)
  console.log('second message sent; waiting for the conversation model timeout (42 s)')
  await expect.poll(() => one('select state from conversation_turns where id=?', turnId)?.state, { timeout: 75_000, intervals: [1000] }).toBe('completed')
  const turn = one('select diagnostics from conversation_turns where id=?', turnId)
  assert.equal(JSON.parse(turn.diagnostics).profile, 'tracked work after conversation timeout')
  assert.equal(one('select answer from consultations where child=?', consultation.child).answer, null, 'Cairn has not answered yet')

  await expect(page.locator('.entry-text:not(.mine) p').filter({ hasText: secondDone })).toBeVisible({ timeout: 90_000 })
  releaseCairn()
  await expect(page.locator('.entry-text:not(.mine) p').filter({ hasText: firstDone })).toBeVisible({ timeout: 90_000 })

  const work = q('select task from conversation_work where origin=?', turnId)
  assert.equal(work.length, 1, 'the second message is tracked exactly once')
  const secondTask = work[0].task
  assert.notEqual(secondTask, firstTask)
  assert.equal(one('select input from tasks where id=?', secondTask).input, second)
  const resumed = one('select continuation from consultations where child=?', consultation.child).continuation
  const continuations = q('select id, state from tasks where id=?', resumed)
  const firstReplies = q("select id, task from events where thread=? and author=? and kind='text' and json_extract(body,'$.text')=?", dibsThread, dibs, firstDone)
  const secondReplies = q("select id, task from events where thread=? and author=? and kind='text' and json_extract(body,'$.text')=?", dibsThread, dibs, secondDone)
  assert.equal(firstReplies.length, 1, 'the first request is answered once')
  assert.equal(secondReplies.length, 1, 'the second request is answered once')
  assert.equal(secondReplies[0].task, secondTask)
  const contact = one("select id from events where thread=? and task=? and kind='contact'", dibsThread, consultation.child)
  const expectedOrder = [contact.id, turnId, secondReplies[0].id, firstReplies[0].id]
  const transcript = page.locator('.transcript')
  const readingOrder = () => transcript.locator('[id]').evaluateAll(
    (elements, ids) => elements.map(element => element.id).filter(id => ids.includes(id)),
    expectedOrder,
  )
  await expect.poll(readingOrder, { message: 'Keep handoffs and completed replies in event order' }).toEqual(expectedOrder)
  await page.reload()
  await openChat()
  await expect.poll(readingOrder, { message: 'Keep the same order after reload' }).toEqual(expectedOrder)
  assert.equal(q("select 1 from events where kind='error' and json_extract(body,'$.conversationTurn')=?", turnId).length, 0, 'no timeout error in the chat')
  const tasks = q('select id, parent, state, substr(input,1,60) input from tasks order by rowid')
  console.log(JSON.stringify({ firstTask, consultation, resumed, continuations, secondTask, firstReplies, secondReplies, tasks }, null, 2))
  console.log(JSON.stringify(log, null, 1))
  db.close()
  console.log('PASS second owner message tracked once; first task resumed once after Cairn; handoff and replies stayed in order after reload')
} catch (e) {
  console.log('SCRIPTED LOG', JSON.stringify(log, null, 1))
  throw e
} finally {
  for (const res of held) res.destroy()
  await app?.close().catch(() => {})
  server.closeAllConnections()
  server.close()
  if (process.env.KEEP_PROFILE) console.log('profile kept at', profile)
  else rmSync(profile, { recursive: true, force: true })
}
