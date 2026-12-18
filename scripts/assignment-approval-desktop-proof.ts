import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { saveWorkspace, storedWorkspace } from '../runtime/pack-config.ts'

const account = process.argv.includes('--account')
const receipts = process.env.WOLFPACK_APPROVAL_RECEIPTS
if (receipts) mkdirSync(receipts, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-assignment-approval-'))
const project = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-approval-project-')))
writeFileSync(join(project, 'README.md'), 'Disposable queue fixture. Use only built-in Node APIs.\n')
const packId = randomUUID()
const p = new Pack(join(profile, 'packs'), packId, 'Assignment approval proof')
const local = { provider: 'ollama', model: 'fixture' } as const
p.agent('Dibs', 'Coordinate the requested assignment.', 'D', local)
const worker = p.agent('Bolt', 'Implement the requested change in the mounted disposable project and run its tests.', 'B',
  account ? { provider: 'codex-account', model: 'gpt-6.2-sol' } : local)
saveWorkspace(p, 'Assignment approval proof', { ...storedWorkspace(p), homebase: project, location: 'local' })
p.db.close()

const brief = 'Implement readyIssues in queue.mjs and add queue.test.mjs. Given rows with number, blockedBy, and closed, return sorted open issue numbers with all blockers closed. Test open, closed, blocked, and out-of-order cases with node --test.'
const simple = 'Return the architecture of the current machine.'
const toolName = 'pack_team_consult'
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
  } else if (available.includes(toolName) && latest.includes('\nCurrent instruction: Use team.consult in assign mode') && !hasResult) {
    message = { role: 'assistant', content: '', tool_calls: [{ id: randomUUID(), type: 'function', function: {
      name: toolName,
      arguments: JSON.stringify({ member: 'Bolt', topic: account ? brief : simple, mode: 'assign', approval: true, focus: account ? 'implement' : 'fact' }),
    } }] }
  } else if (!account && available.includes('pack_computer_run') && !hasResult && latest.includes('architecture')) {
    message = { role: 'assistant', content: '', tool_calls: [{ id: randomUUID(), type: 'function', function: {
      name: 'pack_computer_run', arguments: JSON.stringify({ command: 'uname', args: ['-m'], location: 'inputs' }),
    } }] }
  } else {
    message = { role: 'assistant', content: 'Verified background assignment result.' }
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
  HOME: homedir(), PATH: process.env.PATH!, WOLFPACK_PROFILE: profile, WOLFPACK_NODE: process.execPath,
  WOLFPACK_TEST_WINDOW: process.argv.includes('--visible') ? '' : 'hidden', WOLFPACK_OLLAMA_URL: url,
  WOLFPACK_FAST_CONVERSATION: '1', WOLFPACK_CODEX_ACCOUNT_HOME: join(homedir(), '.codex'),
} })
const db = new DatabaseSync(join(profile, 'packs', packId, 'state.sqlite'), { readOnly: true })
try {
  const page = await app.firstWindow()
  const dibs = page.getByRole('button', { name: 'Chat with Dibs', exact: true })
  await dibs.first().click()
  const input = page.getByRole('textbox', { name: 'Message', exact: true })
  const cards = page.getByRole('region', { name: 'Background assignment approval' })
  const launched = () => Number(db.prepare('select count(*) n from background_assignments').get()!.n)
  const send = async (topic: string) => {
    await input.fill('Use team.consult in assign mode to give Bolt one background assignment. Review before launch. ' + topic)
    await input.press('Enter')
  }
  const observe = async (before: number) => {
    const card = cards.last()
    await expect(card.getByRole('button', { name: 'Allow once', exact: true })).toBeVisible({ timeout: 60_000 })
    assert.equal(launched(), before, 'no worker runs before owner approval')
    return card
  }
  const waitFor = async (count: number) => {
    await expect.poll(launched, { timeout: 60_000 }).toBe(count)
    await expect.poll(() => db.prepare('select t.state from background_assignments b join tasks t on t.id=b.child order by b.rowid desc limit 1').get()?.state,
      { timeout: 180_000 }).toBe('completed')
  }
  if (account) {
    await send(brief)
    const card = await observe(0)
    if (receipts) await card.screenshot({ path: join(receipts, 'approval.png') })
    console.log('Native desktop approval card verified with zero background workers.')
    await card.getByRole('button', { name: 'Allow once', exact: true }).click()
    await expect(card.getByText('Approved', { exact: true })).toBeVisible()
    if (receipts) await card.screenshot({ path: join(receipts, 'approved.png') })
    console.log('Allow once clicked in the desktop. Waiting for Bolt’s real implementation.')
    await waitFor(1)
    const test = spawnSync(process.execPath, ['--test', 'queue.test.mjs'], { cwd: project, encoding: 'utf8' })
    assert.equal(test.status, 0, test.stdout + test.stderr)
    assert.match(readFileSync(join(project, 'queue.mjs'), 'utf8'), /readyIssues/)
    const reply = () => db.prepare('select e.body from work_handoffs h join events e on e.id=h.answer join tasks t on t.id=h.child where t.owner=(select owner from threads where id=?) order by e.rowid desc limit 1').get(worker)
    await expect.poll(reply, { timeout: 30_000 }).toBeTruthy()
    const evidence = { completed: launched(), workerReply: JSON.parse(String(reply()?.body)).text, independentlyVerified: test.stdout }
    if (receipts) {
      writeFileSync(join(receipts, 'result.json'), JSON.stringify(evidence, null, 2) + '\n')
      writeFileSync(join(receipts, 'queue.mjs'), readFileSync(join(project, 'queue.mjs')))
      writeFileSync(join(receipts, 'queue.test.mjs'), readFileSync(join(project, 'queue.test.mjs')))
    }
    console.log(JSON.stringify(evidence))
  } else {
    await send(simple)
    let card = await observe(0)
    await card.getByRole('button', { name: 'Deny', exact: true }).click()
    await expect(card.getByText('Denied', { exact: true })).toBeVisible()
    assert.equal(launched(), 0)
    await send(simple)
    card = await observe(0)
    await card.getByRole('button', { name: 'Allow once', exact: true }).click()
    await waitFor(1)
    await send(simple)
    card = await observe(1)
    await card.getByRole('button', { name: 'Always allow this assignment', exact: true }).click()
    await waitFor(2)
    await send(simple)
    await expect(cards.last().getByText('Allowed by your rule', { exact: true })).toBeVisible({ timeout: 60_000 })
    await waitFor(3)
    assert.equal(Number(db.prepare('select count(*) n from assignment_approval_rules').get()!.n), 1)
    console.log('PASS Deny started no worker, Allow once started one, and the exact saved rule covered the next identical assignment.')
  }
} catch (error) {
  const open = app.windows()[0]
  if (open && !open.isClosed()) console.log((await open.locator('body').ariaSnapshot()).slice(0, 2200))
  console.log(db.prepare('select a.name,t.state from tasks t join agents a on a.id=t.owner order by t.rowid desc limit 10').all())
  throw error
} finally {
  db.close()
  await app.close()
  server.closeAllConnections()
  server.close()
  if (process.env.WOLFPACK_KEEP_APPROVAL_PROOF) {
    console.log({ profile, project })
  } else {
    rmSync(profile, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
}
