import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-den-'))
const packId = randomUUID()
const p = new Pack(join(profile, 'packs'), packId, 'Test Pack')
p.agent('Rowan','Coordinate delivery','R',{provider:'ollama',model:'fixture'})
p.db.close()
const plan = {name:'Daily UX',mission:'Exercise each customer journey.',
  wolves:[{name:'Lens',role:'Check phone and desktop workflows'},{name:'Relay',role:'Check contributor flows'}]}
const server = createServer(async (req, res) => {
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fixture' }] }))
  if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } }))
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
  let raw = ''
  for await (const part of req) raw += part
  const body = JSON.parse(raw)
  const messages = body.messages as { role: string; content: string | { text?: string }[] }[]
  const lastUser = messages.findLastIndex(m => m.role === 'user')
  const content = messages[lastUser]?.content
  const latest = typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('\n')
  const available = (body.tools ?? []).map((t: any) => t.function?.name)
  const hasResult = messages.slice(lastUser + 1).some(m => m.role === 'tool')
  let message: Record<string, unknown>
  if (body.response_format?.type === 'json_object') {
    message = { role: 'assistant', content: JSON.stringify({ action: 'work' }) }
  } else if (!hasResult && latest.includes('Propose a Den')) {
    const direct = available.includes('pack_team_den')
    message = {role:'assistant',content:'',tool_calls:[{id:randomUUID(),type:'function',function:{
      name:direct?'pack_team_den':'pack_tools_call', arguments: JSON.stringify(direct?plan:{tool:'team.den',input:plan})
    }}]}
  } else {
    message = { role: 'assistant', content: 'Here is the proposed Den.' }
  }
  const finish = message.tool_calls ? 'tool_calls' : 'stop'
  if (body.stream === false) {
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: randomUUID(), object: 'chat.completion', created: 1, model: 'fixture', choices: [{ index: 0, message, finish_reason: finish }],
    }))
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (delta: object, reason: string | null) => 'data: ' + JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n'
  const delta = message.tool_calls ? { ...message, tool_calls: (message.tool_calls as object[]).map(call => ({ index: 0, ...call })) } : message
  res.end(chunk(delta, null) + chunk({}, finish) + 'data: [DONE]\n\n')
})
await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
const app = await _electron.launch({ args: [resolve('.')], env: {
  HOME: profile, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile, WOLFPACK_NODE: process.execPath,
  WOLFPACK_TEST_WINDOW: process.argv.includes('--visible') ? '' : 'hidden', WOLFPACK_OLLAMA_URL: url,
  WOLFPACK_FAST_CONVERSATION: '1',
} })
const db = new DatabaseSync(join(profile, 'packs', packId, 'state.sqlite'), { readOnly: true })
try {
  const page = await app.firstWindow()
  await page.getByRole('button',{name:'Chat with Rowan',exact:true}).first().click()
  const input = page.getByRole('textbox',{name:'Message',exact:true})
  await input.fill('Propose a Den for testing customer journeys.')
  await input.press('Enter')
  const create = page.getByRole('button',{name:'Create Den',exact:true})
  await expect(create).toBeVisible({timeout:30000})
  assert.equal(db.prepare('select * from dens').all().length,0)
  await create.click()
  const card = page.locator('.rail-den-group').filter({has:page.locator('.rail-den[title="Exercise each customer journey."]')})
  await expect(card).toBeVisible({timeout:12000})
  await expect(card.locator('[data-rail-wolf]')).toHaveCount(2)
  const icon = card.locator('.rail-den .pack-symbol-tinted')
  await expect(icon).toBeVisible()
  const mask = await icon.evaluate(node => getComputedStyle(node).maskImage.slice(5, -2))
  assert.match(mask, /-gi-hut\.svg$/)
  assert.ok(await page.evaluate(src => new Promise(done => {
    const image = new Image()
    image.onload = () => done(true)
    image.onerror = () => done(false)
    image.src = src
  }), mask))
  if (process.env.DEN_PROOF_SHOT) await page.screenshot({ path: process.env.DEN_PROOF_SHOT })
  await card.getByRole('button',{name:'Chat with Lens',exact:true}).click()
  assert.equal(db.prepare('select * from dens').all().length,1)
  assert.equal(db.prepare('select * from den_members').all().length,2)
  console.log('Verified Alpha proposal, owner action, separate Den, and personal chat.')
} catch(e) {
  console.error(db.prepare('select tool,outcome from kit_activity').all())
  console.error(db.prepare("select substr(body,1,240) from events order by rowid desc limit 4").all())
  throw e
} finally {
  db.close()
  await app.close()
  server.closeAllConnections()
  server.close()
  rmSync(profile,{recursive:true,force:true})
}
