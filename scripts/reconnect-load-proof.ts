import { chromium, expect, type Page } from '@playwright/test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { scriptedOllama } from './fixtures/scripted-ollama.ts'

const shots = process.env.WOLFPACK_PROOF_DIR
const model = await scriptedOllama(({ text }, json) => /please build/i.test(text)
  ? json ? JSON.stringify({ action: 'work' }) : 'Built it: the parser handles empty input.'
  : undefined)
const fixture = mkdtempSync(join(tmpdir(), 'wolfpack-reconnect-'))
const root = join(fixture, 'daemon')
mkdirSync(root)
const serverFile = join(root, 'server/server.json')
let daemon: ChildProcess | undefined
let port = 0
const address = () => `http://127.0.0.1:${port}`
async function waitFor<T>(check: () => T | Promise<T>, label: string, tries = 300) {
  for (let i = 0; i < tries; i++) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  throw Error('Timed out: ' + label)
}
const cli = (...args: string[]) => execFileSync(process.execPath, ['server/ctl.ts', '--root', root, ...args], { encoding: 'utf8' })
async function command(action: string, args: Record<string, unknown>, route = '/v1/command') {
  const control = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const response = await fetch(address() + route, {
    method: 'POST', headers: { authorization: 'Bearer ' + control, 'content-type': 'application/json' },
    body: JSON.stringify({ action, args }),
  })
  const data = await response.json()
  assert.equal(response.status, 200, data.error)
  return data.result
}
async function startDaemon() {
  rmSync(serverFile, { force: true })
  daemon = spawn(process.execPath, ['server/main.ts', '--root', root, '--host', '127.0.0.1', '--port', String(port), '--public-port', '0'],
    { env: { PATH: process.env.PATH, HOME: fixture, WOLFPACK_OLLAMA_URL: model.url }, stdio: ['ignore', 'ignore', 'ignore'] })
  await waitFor(() => {
    if (daemon?.exitCode != null) throw Error(`Disposable daemon exited (${daemon.exitCode})`)
    return existsSync(serverFile)
  }, 'daemon server.json')
  port = JSON.parse(readFileSync(serverFile, 'utf8')).port
  await waitFor(async () => {
    try { return (await fetch(address() + '/healthz', { signal: AbortSignal.timeout(500) })).ok } catch { return false }
  }, 'daemon health')
}
async function stopDaemon() {
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
    const child = daemon
    const done = once(child, 'exit')
    const force = setTimeout(() => child.kill('SIGKILL'), 5000)
    child.kill('SIGTERM')
    try { await done } finally { clearTimeout(force) }
  }
  daemon = undefined
}
const counts = new Map<string, number>()
const tally = () => Object.fromEntries([...counts].sort())
const total = () => [...counts.values()].reduce((a, b) => a + b, 0)
async function window(page: Page, ms: number) {
  counts.clear()
  await page.waitForTimeout(ms)
  return { total: total(), byAction: tally() }
}
const report: Record<string, unknown> = {}
try {
  await startDaemon()
  const pack = await command('createPack', { name: 'Reconnect proof', starters: true })
  const snapshot = await command('snapshot', { pack, history: 'window' })
  const groups = new Set(snapshot.groups.map((g: { id: string }) => g.id))
  const personal = snapshot.threads.find((row: { id: string; owner: string; peer?: string; surface?: string }) =>
    snapshot.agents.some((a: { id: string }) => a.id === row.owner) && !row.peer && !row.surface && !groups.has(row.id))
  assert.ok(personal, JSON.stringify(snapshot.agents.map((a: { name: string }) => a.name)))
  const agent = snapshot.agents.find((a: { id: string }) => a.id === personal.owner)
  await command('bind', { pack, thread: personal.id, binding: { provider: 'ollama', model: 'fixture' } })
  const browser = await chromium.launch(process.env.WOLFPACK_PROOF_CHROME ? { executablePath: process.env.WOLFPACK_PROOF_CHROME } : {})
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(20000)
    page.on('request', request => {
      const url = request.url()
      if (url.endsWith('/v1/command')) {
        const action = request.postDataJSON()?.action ?? '?'
        counts.set(action, (counts.get(action) ?? 0) + 1)
      } else if (url.includes('/v1/events')) counts.set('(events)', (counts.get('(events)') ?? 0) + 1)
    })
    await page.goto(address())
    const code = cli('pair').match(/Pairing code: ([A-Z0-9-]+)/)?.[1]
    assert.ok(code)
    await page.getByLabel('Pairing code').fill(code)
    await page.getByRole('button', { name: 'Pair server', exact: true }).click()
    const chat = page.getByRole('button', { name: 'Chat with ' + agent.name, exact: true })
    await chat.click()
    report.idle = await window(page, 10_000)
    const input = page.getByRole('textbox', { name: 'Message', exact: true })
    await input.fill('please build the parser')
    await input.press('Enter')
    await expect(page.getByText('Built it: the parser handles empty input.').first()).toBeVisible({ timeout: 30000 })
    if (shots) await page.screenshot({ path: join(shots, 'chat.png') })
    const tasks = await command('snapshot', { pack, history: 'window' })
    const task = tasks.tasks.find((row: { thread: string; input: string }) => row.thread === personal.id && /please build/.test(row.input))
    assert.ok(task, 'the build request created a task')
    await page.locator('.conversation-task .task-activity-current').first().click()
    const view = page.getByRole('link', { name: 'View task' }).first()
    await view.click()
    const thinking = page.locator('details.task-thinking summary').first()
    await thinking.click()
    await expect(page.locator('details.task-thinking ol, details.task-thinking .task-thinking-note').first()).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'task.png') })
    report.taskActivityOpen = await window(page, 10_000)

    await page.locator('details.task-thinking summary').first().click({ timeout: 5000 }).catch(() => { report.closeActivity = 'detached while re-rendering' })
    const restartAt = performance.now()
    counts.clear()
    await stopDaemon()
    await page.waitForTimeout(5000)
    await startDaemon()
    const upAt = performance.now()
    const recovered = page.waitForResponse(r => r.url().endsWith('/v1/command') && r.ok() && r.request().postDataJSON()?.action === 'snapshot', { timeout: 60000 })
    await recovered
    const usable = Math.round(performance.now() - restartAt)
    const afterUp = Math.round(performance.now() - upAt)
    await page.waitForTimeout(10_000)
    report.restart = { downMs: 5000, usableAfterMs: usable, usableAfterServerReadyMs: afterUp, total: total(), byAction: tally() }
    await command('deploymentDrain', { mode: 'begin' }, '/v1/desktop/command')
    await waitFor(() => counts.get('snapshot'), 'a snapshot during the drain')
    report.drain = await window(page, 60_000)
    await command('deploymentDrain', { mode: 'cancel' }, '/v1/desktop/command')
    const sent = await command('snapshot', { pack, history: 'window' })
    report.ownerMessages = sent.events.filter((e: { thread: string; author?: string; kind: string; body: string }) => e.thread === personal.id && JSON.stringify(e).includes('please build the parser')).length
  } finally { await browser.close() }
  console.log(JSON.stringify(report, null, 2))
} finally {
  await stopDaemon()
  await model.close()
  rmSync(fixture, { recursive: true, force: true })
}
