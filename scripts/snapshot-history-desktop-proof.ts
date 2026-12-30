import { _electron, expect, type ElectronApplication } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-history-ui-'))
const capture = process.env.WOLFPACK_HISTORY_CAPTURE
const pack = randomUUID()
const names = ['Ada', 'Bea', 'Casey', 'Drew']
const count = 200
const seeded = new Pack(join(profile, 'packs'), pack, 'History studio')
const insert = 'insert into events(id,thread,task,author,kind,body,at) values(?,?,null,?,?,?,?)'
const threads = names.map((name, index) => {
  const id = seeded.agent(name, 'History fixture', name[0], { provider: 'ollama', model: 'fixture' })
  const owner = seeded.one('select owner from threads where id=?', id).owner
  const ids = Array.from({ length: count }, () => randomUUID())
  const start = Date.now() - (count + 1) * 60_000
  ids.forEach((event, offset) => {
    const n = offset + 1
    seeded.run(insert, event, id, n % 2 ? 'owner' : owner, 'text', JSON.stringify({ text: `${name} history ${n}` }), start + n * 60_000 + index * 100)
  })
  return { name, id, owner, ids }
})
seeded.run('update pack set paused=1')
seeded.db.close()

type HistoryTrace = { thread: string; before: string; limit: number; completed: boolean }
type ObservedMain = typeof globalThis & { historyTrace: HistoryTrace[] }
let app: ElectronApplication | undefined
try {
  app = await _electron.launch({
    args: [resolve('.')],
    env: { HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile, WOLFPACK_TEST_WINDOW: 'hidden', WOLFPACK_NODE: process.execPath },
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  // Observe the real IPC round trip. The original handler still routes through the daemon.
  await app.evaluate(({ ipcMain }, pack) => {
    type Command = (event: unknown, action: string, args: { pack: string; thread: string; before: string; limit: number }) =>
      Promise<{ ok: boolean }>
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Command> })._invokeHandlers
    const command = handlers.get('wolfpack:command')!
    const trace: HistoryTrace[] = []
      ;(globalThis as ObservedMain).historyTrace = trace
    handlers.set('wolfpack:command', async (event, action, args) => {
      if (action !== 'history' || args.pack !== pack) return command(event, action, args)
      const entry: HistoryTrace = { thread: args.thread, before: args.before, limit: args.limit, completed: false }
      trace.push(entry)
      const reply = await command(event, action, args)
      entry.completed = reply.ok
      return reply
    })
  }, pack)
  const trace = () => app!.evaluate(() => (globalThis as ObservedMain).historyTrace)
  await page.evaluate((pack) => localStorage.setItem('pack', pack), pack)
  await page.reload()
  const sidebarChat = (name: string) => page.locator('.rail').getByRole('button', { name: `Chat with ${name}`, exact: true })
  await sidebarChat('Ada').waitFor()
  await expect.poll(async () => [...new Set((await trace()).filter((r) => r.limit === 20 && r.completed).map((r) => r.thread))].sort(),
    { timeout: 25000 }).toEqual(threads.slice(1).map((thread) => thread.id).sort())
  await sidebarChat('Ada').click()
  await page.locator('.transcript').getByText('Ada history 200', { exact: true }).waitFor()

  const recent = threads.find((thread) => thread.name === 'Casey')!
  const latest = `${recent.name} history ${count}`
  const opening = await sidebarChat(recent.name).evaluate((button, latest) => {
    const start = performance.now()
    ;(button as HTMLButtonElement).click()
    return new Promise<{ latest: boolean; loading: boolean; ms: number }>((done) => {
      requestAnimationFrame(() => {
        const transcript = document.querySelector<HTMLElement>('.transcript')
        const text = transcript?.innerText ?? ''
        done({ latest: text.includes(latest), loading: /loading (?:messages|chat)/i.test(text), ms: Math.round(performance.now() - start) })
      })
    })
  }, latest)
  assert.ok(opening.latest && !opening.loading, `recent chat did not paint its latest message first: ${JSON.stringify(opening)}`)
  const transcript = page.locator('.transcript')
  await transcript.getByText('Casey history 121', { exact: true }).waitFor({ state: 'attached' })
  const cursor = recent.ids[120]
  await expect.poll(async () => (await trace()).filter((r) => r.thread === recent.id && r.limit === 80 && r.completed).map((r) => r.before),
    { timeout: 25000 }).toEqual([cursor])
  assert.equal(await transcript.getByText('Casey history 41', { exact: true }).count(), 0, 'lookahead is not painted early')
  const anchor = await transcript.evaluate((viewport) => {
    viewport.scrollTop = 320
    const y = viewport.getBoundingClientRect().top
    const row = Array.from(viewport.children).find((child) => child.id && child.getBoundingClientRect().bottom > y)!
    return { id: row.id, offset: row.getBoundingClientRect().top - y }
  })
  await transcript.getByText('Casey history 41', { exact: true }).waitFor({ state: 'attached' })
  const displacement = await transcript.evaluate((viewport, anchor) =>
    document.getElementById(anchor.id)!.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.offset,
  anchor)
  assert.ok(Math.abs(displacement) < 40, `reading position jumped ${Math.round(displacement)}px`)
  assert.equal((await trace()).filter((r) => r.thread === recent.id && r.before === cursor).length, 1, 'no repeat fetch at the boundary')
  await transcript.getByRole('button', { name: 'Load earlier messages' }).evaluate((button) => (button as HTMLButtonElement).click())
  await transcript.getByText('Casey history 1', { exact: true }).waitFor({ state: 'attached' })

  const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'))
  try {
    db.prepare(insert).run(randomUUID(), recent.id, recent.owner, 'text', JSON.stringify({ text: 'Casey update from the server' }), Date.now())
  } finally {
    db.close()
  }
  await transcript.getByText('Casey update from the server', { exact: true }).waitFor({ state: 'attached' })
  assert.equal(await transcript.getByText(latest, { exact: true }).count(), 1)
  if (capture) await page.screenshot({ path: capture })
  console.log(JSON.stringify({ pack, warm: names.slice(1), opening, cachedBoundary: cursor, displacement, liveUpdate: true }))
} finally {
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
