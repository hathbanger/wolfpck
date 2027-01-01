// Asks a made-up wolf to change how it behaves in a throwaway profile, watches it edit its own profile beside the chat,
// presses the button and checks that the next message already comes from the new profile.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { readAgentProfile } from '../runtime/teammate-profile.ts'

const shots = resolve('.build/profile-tuning-proof')
mkdirSync(shots, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-profile-tuning-'))
const old = 'Explains every step at length, with the history of each decision.'
const next = 'Answers in one plain sentence first. Adds detail only when asked.'
const role = `Test engineer for Widgets. ${old} Runs the tests before calling anything done. Never merges on a red check.`

// The model is scripted. It reads the same instructions a real one gets, and its tone follows what they say.
const steps = [
  { action: 'show', field: 'role' },
  { action: 'write', field: 'role', find: old, text: next },
  { action: 'write', field: 'description', text: 'Short answers, tested work.' },
  { action: 'ready', why: 'I answer in one plain sentence and add detail only when you ask.' },
]
const problems: string[] = []
const model = createServer(async (req, res) => {
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fixture' }] }))
  if (req.url === '/api/show')
    return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } }))
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  const request = JSON.parse(body) as {
    messages: { role: string; content: unknown }[]
    tools?: any[]
    stream?: boolean
  }
  const system = JSON.stringify(request.messages.filter((row) => row.role === 'system'))
  const short = system.includes(next)
  const names = (request.tools ?? []).map((spec) => spec.function.name as string)
  if (process.env.PROOF_TRACE) console.log('request', names.length, names.join(' ').slice(0, 1500))
  const edit = names.find((name) => /profile[._]edit$/.test(name))
  const results = request.messages.filter((row) => row.role === 'tool')
  for (const row of results)
    if (/"outcome":"(failed|denied)"/.test(String(row.content))) problems.push(String(row.content))
  const input = !short && edit ? steps[results.length] : undefined
  await new Promise((done) => setTimeout(done, input ? 1100 : 100))
  const text = short
    ? 'All 214 pass.'
    : 'I rewrote my role so I lead with the answer. Press Use this if it reads right to you. It came up in https://github.com/example/widgets/pull/12.'
  const message = input
    ? {
        role: 'assistant',
        content: null,
        tool_calls: [
          { index: 0, id: randomUUID(), type: 'function', function: { name: edit, arguments: JSON.stringify(input) } },
        ],
      }
    : { role: 'assistant', content: text }
  const finish = input ? 'tool_calls' : 'stop'
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
  if (!request.stream)
    return res.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: finish }], usage }))
  res.setHeader('content-type', 'text/event-stream')
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`)
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }], usage })}\n\n`)
  res.end('data: [DONE]\n\n')
})
await new Promise<void>((done) => model.listen(0, '127.0.0.1', done))
const port = (model.address() as { port: number }).port

const pack = new Pack(join(profile, 'packs'), randomUUID(), 'Widgets')
const thread = pack.agent('Anvil', role, 'A', { provider: 'ollama', model: 'fixture' })
const member = pack.one('select owner from threads where id=?', thread).owner as string

const app = await _electron.launch({
  args: [resolve('.')],
  env: {
    HOME: process.env.HOME!,
    PATH: process.env.PATH!,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_NODE: process.execPath,
    WOLFPACK_TEST_WINDOW: 'hidden',
    WOLFPACK_FAST_CONVERSATION: '0',
    CODEX_HOME: join(profile, 'no-account'),
    WOLFPACK_OLLAMA_URL: 'http://127.0.0.1:' + port,
  },
})
const shoot = async (name: string) =>
  writeFileSync(
    join(shots, name + '.png'),
    Buffer.from(
      await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true }))
          .toPNG()
          .toString('base64'),
      ),
      'base64',
    ),
  )
try {
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 900))
  const chat = page.getByRole('button', { name: 'Chat with Anvil', exact: true }).first()
  const openPack = page.getByRole('button', { name: 'Widgets', exact: true }).first()
  await expect(chat.or(openPack).first()).toBeVisible({ timeout: 40_000 })
  if (!(await chat.isVisible())) await openPack.click()
  await chat.click()
  const composer = page.getByPlaceholder('Message Anvil…')
  await composer.fill('You explain way too much. Just tell me the answer from now on.')
  await composer.press('Enter')

  // The owner keeps typing while the panel opens beside them. Not a letter may go missing.
  await expect(composer).toHaveValue('')
  await composer.pressSequentially('and be kind about it', { delay: 170 })
  const panel = page.getByRole('complementary', { name: 'Agent details' })
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await expect(panel.getByRole('tab', { name: 'Edit', exact: true })).toHaveAttribute('aria-selected', 'true')
  const field = panel.locator('[data-field="role"]')
  await expect(field).toHaveAttribute('data-here', 'true')
  await expect(field.locator('.live-cursor')).toBeVisible({ timeout: 15_000 })
  await expect(composer).toHaveValue('and be kind about it')
  await shoot('typing')
  const use = panel.getByRole('button', { name: 'Use this', exact: true })
  await expect(use).toBeDisabled()
  console.log('Anvil opened its own profile beside the chat, moved to its role and is typing in it')

  await expect(use).toBeEnabled({ timeout: 30_000 })
  await expect(field.locator('ins').first()).toBeVisible()
  await expect(panel.locator('[data-field="description"] ins')).toHaveText('Short answers, tested work.')
  assert.equal(readAgentProfile(pack, member).profile.role, role)
  await expect(page.getByText('Press Use this if it reads right to you.').first()).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(500)
  await shoot('ready')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(400)
  await shoot('ready-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  console.log('The change is marked and waiting, and the saved profile is still the old one')

  await use.click()
  await expect(panel.getByText('In use', { exact: true })).toBeVisible()
  assert.equal(readAgentProfile(pack, member).profile.role, role.replace(old, next))
  await composer.fill('How are the tests?')
  await composer.press('Enter')
  await expect(page.locator('.transcript').getByText('All 214 pass.')).toBeVisible({ timeout: 30_000 })
  await shoot('used')
  console.log('One press put it to use, and the next message already followed it')

  await panel.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(panel.getByText('Undone', { exact: true })).toBeVisible()
  assert.equal(readAgentProfile(pack, member).profile.role, role)
  await panel.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(panel.locator('textarea[name=role]')).toHaveValue(role)
  await panel.getByRole('button', { name: 'Close agent details' }).click()
  await page.getByRole('button', { name: 'Show it', exact: true }).click()
  await expect(panel.getByText('Undone', { exact: true })).toBeVisible()
  assert.deepEqual(problems, [])
  console.log('Undo brought the old profile back, and the card in the chat reopens the change')

  // Something the owner opened beside the chat stays there. The card still opens the profile.
  await panel.getByRole('button', { name: 'Done', exact: true }).click()
  await panel.getByRole('button', { name: 'Close agent details' }).click()
  await page.locator('.transcript a[href="https://github.com/example/widgets/pull/12"]').first().click()
  const beside = page.locator('.item-drawer')
  await expect(beside).toBeVisible()
  await composer.fill('Still too long. Try again.')
  await composer.press('Enter')
  const cards = page.getByRole('button', { name: 'Show it', exact: true })
  await expect(cards).toHaveCount(2, { timeout: 30_000 })
  await page.waitForTimeout(1500)
  await expect(beside).toBeVisible()
  await expect(panel).toBeHidden()
  await shoot('beside-app')
  await cards.last().click()
  await expect(panel).toBeVisible()
  console.log('An item open beside the chat stayed open, and the card opened the profile when asked')
} catch (error) {
  await shoot('failed').catch(() => {})
  console.error(problems.join('\n').slice(0, 2000))
  throw error
} finally {
  await app.close()
  model.close()
  if (pack.db.isOpen) pack.db.close()
  rmSync(profile, { recursive: true, force: true })
}
