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

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-access-'))
const packId = randomUUID()
const p = new Pack(join(profile, 'packs'), packId, 'Test Pack')
p.agent('Rowan', 'Coordinate delivery', 'R', { provider: 'ollama', model: 'fixture' })
p.agent('Lens', 'Check workflows', 'L', { provider: 'ollama', model: 'fixture' })
p.run("insert or ignore into pack_alpha(member,singleton) select id,1 from agents where name='Rowan'")
p.db.close()
const prompts: string[] = []
const server = createServer(async (req, res) => {
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fixture' }] }))
  if (req.url === '/api/show')
    return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } }))
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
  let raw = ''
  for await (const part of req) raw += part
  const body = JSON.parse(raw)
  const messages = body.messages as { role: string; content: string | { text?: string }[] }[]
  const lastUser = messages.findLastIndex((m) => m.role === 'user')
  const content = messages[lastUser]?.content
  const latest = typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('\n')
  const available = (body.tools ?? []).map((t: any) => t.function?.name)
  prompts.push(latest)
  const hasResult = messages.slice(lastUser + 1).some((m) => m.role === 'tool')
  let message: Record<string, unknown>
  if (body.response_format?.type === 'json_object') {
    message = { role: 'assistant', content: JSON.stringify({ action: 'work' }) }
  } else if (!hasResult && latest.includes('Open every permission')) {
    const direct = available.includes('pack_team_access')
    message = {
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: randomUUID(),
          type: 'function',
          function: {
            name: direct ? 'pack_team_access' : 'pack_tools_call',
            arguments: JSON.stringify(direct ? {} : { tool: 'team.access', input: {} }),
          },
        },
      ],
    }
  } else {
    message = {
      role: 'assistant',
      content: latest.includes('and continue ·')
        ? 'Everything is open. Continuing the review now.'
        : 'These let us finish the pull requests.',
    }
  }
  const finish = message.tool_calls ? 'tool_calls' : 'stop'
  if (body.stream === false) {
    return res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        id: randomUUID(),
        object: 'chat.completion',
        created: 1,
        model: 'fixture',
        choices: [{ index: 0, message, finish_reason: finish }],
      }),
    )
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (delta: object, reason: string | null) =>
    'data: ' + JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n'
  const delta = message.tool_calls
    ? { ...message, tool_calls: (message.tool_calls as object[]).map((call) => ({ index: 0, ...call })) }
    : message
  res.end(chunk(delta, null) + chunk({}, finish) + 'data: [DONE]\n\n')
})
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
const app = await _electron.launch({
  args: [resolve('.')],
  env: {
    HOME: profile,
    PATH: process.env.PATH!,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_NODE: process.execPath,
    WOLFPACK_TEST_WINDOW: process.argv.includes('--visible') ? '' : 'hidden',
    WOLFPACK_OLLAMA_URL: url,
    WOLFPACK_FAST_CONVERSATION: '1',
  },
})
const db = new DatabaseSync(join(profile, 'packs', packId, 'state.sqlite'), { readOnly: true })
try {
  const page = await app.firstWindow()
  await page.locator(`[data-pack-choice="${packId}"]`).click()
  await page.getByRole('button', { name: 'Chat with Rowan', exact: true }).first().click()
  const input = page.getByRole('textbox', { name: 'Message', exact: true })
  const closed = () =>
    Number(
      db
        .prepare(
          `select (select count(*) from kit_disabled)+
    (select count(*) from kit_denials d join active_agents a on a.id=d.member) n`,
        )
        .get()!.n,
    )
  const before = closed()
  assert.ok(before > 1, 'the fixture starts with settings off')
  await input.fill('Open every permission in this Pack.')
  await input.press('Enter')
  const open = page.getByRole('button', { name: `Open all ${before} and continue`, exact: true })
  await expect(open).toBeVisible({ timeout: 30000 })
  await expect(page.getByText(`${before} settings to open`)).toBeVisible()
  assert.equal(closed(), before)
  if (process.env.ACCESS_PROOF_SHOT) await page.screenshot({ path: process.env.ACCESS_PROOF_SHOT + '-card.png' })
  await open.click()
  await expect(page.getByText('Everything is open. Continuing the review now.')).toBeVisible({ timeout: 30000 })
  await expect(page.getByText(`${before} settings opened. Rowan is picking the work back up.`)).toBeVisible()
  assert.equal(closed(), 0)
  await expect(page.getByText(/and continue · [a-f0-9]{8}/)).toHaveCount(0)
  assert.ok(prompts.some((text) => text.includes(`Open all ${before} and continue ·`)))
  if (process.env.ACCESS_PROOF_SHOT) await page.screenshot({ path: process.env.ACCESS_PROOF_SHOT + '-open.png' })
  console.log('Verified one access card, one tap, every listed setting open, and the chat continuing.')
} catch (e) {
  console.error(db.prepare('select tool,outcome from kit_activity').all())
  console.error(db.prepare('select substr(body,1,240) from events order by rowid desc limit 4').all())
  throw e
} finally {
  db.close()
  await app.close()
  server.closeAllConnections()
  server.close()
  rmSync(profile, { recursive: true, force: true })
}
