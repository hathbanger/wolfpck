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

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-page-'))
const packId = randomUUID()
const p = new Pack(join(profile, 'packs'), packId, 'Test Pack')
p.agent('Rowan','Coordinate delivery','R',{provider:'ollama',model:'fixture'})
p.db.close()
let received=false
const server = createServer(async (req, res) => {
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fixture' }] }))
  if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } }))
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
  let raw = ''
  for await (const part of req) raw += part
  const body = JSON.parse(raw)
  let message: Record<string, unknown>
  if (body.response_format?.type==='json_object') {
    const prompt=JSON.stringify(body.messages)
    received=prompt.includes('Fixture launch is on Tuesday') && prompt.includes('When is launch?')
    message={role:'assistant',content:JSON.stringify(received ? {action:'reply',text:'Tuesday, according to this page. [Launch checklist](https://github.com/hathbanger/wolfpck/issues/21)'} : {action:'work'})}
  } else {
    message={role:'assistant',content:'# Status report\\n\\nFixture launch is on Tuesday.'}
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
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    Object.assign(shell, { openExternal: async (url: string) => { opened.push(url) }, opened })
  })
  const page = await app.firstWindow()
  await page.getByRole('button',{name:'Chat with Rowan',exact:true}).first().click()
  const input = page.getByRole('textbox',{name:'Message',exact:true})
  await input.fill('Write a report about our launch.')
  await input.press('Enter')
  const open=page.getByRole('button',{name:/Open the full result/}).first()
  await expect(open).toBeVisible({timeout:30000})
  await open.click()
  const chat=page.getByRole('region',{name:'Private page chat'})
  await expect(chat).toContainText('Ask Rowan')
  const log = chat.getByRole('log', { name: 'Page comments' })
  const cards = log.getByRole('article')
  for (const [index, issue] of [31, 32, 33].entries()) {
    await chat.getByRole('textbox').fill(`When is launch? [Question ${issue}](https://github.com/hathbanger/wolfpck/issues/${issue})`)
    await chat.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(cards.nth(index)).toContainText('Tuesday, according to this page.', { timeout: 30000 })
  }
  const targets: string[] = []
  for (const width of [1440, 620]) {
    await page.setViewportSize({ width, height: 940 })
    await expect.poll(() => log.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
    for (const [index, issue] of [31, 32, 33].entries()) {
      await cards.nth(index).evaluate(el => el.scrollIntoView({ block: 'nearest', inline: 'start' }))
      const links = cards.nth(index).getByRole('link')
      await expect(links).toHaveCount(2)
      for (const [linkIndex, target] of [issue, 21].entries()) {
        await expect(links.nth(linkIndex)).toBeInViewport()
        await links.nth(linkIndex).click()
        targets.push(`https://github.com/hathbanger/wolfpck/issues/${target}`)
      }
    }
    const bounds = (await log.boundingBox())!
    const composer = (await chat.getByRole('textbox').boundingBox())!
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= composer.y + 1)
  }
  await expect.poll(() => app.evaluate(({ shell }) => Reflect.get(shell, 'opened'))).toEqual(targets)
  assert.ok(received)
  await page.getByRole('button',{name:'Close Page'}).click()
  await open.click()
  await expect(chat).toContainText('Tuesday, according to this page.')
  assert.equal(db.prepare('select * from page_dialogue').all().length,3)
  assert.equal(db.prepare('select * from pages').all().length,0)
  console.log('Verified private owner Page, isolated question and reply, and reopen.')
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
