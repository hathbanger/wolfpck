import { _electron } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-history-ui-'))
const capture = process.env.WOLFPACK_HISTORY_CAPTURE
const launch = () => _electron.launch({
  args: [resolve('.')],
  env: { HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile, WOLFPACK_TEST_WINDOW: 'hidden', WOLFPACK_NODE: process.execPath },
})
const pack = randomUUID()
const seeded = new Pack(join(profile, 'packs'), pack, 'History studio')
const thread = seeded.agent('Ada', 'History fixture', 'A', { provider: 'ollama', model: 'fixture' })
const member = seeded.one('select owner from threads where id=?', thread).owner
const start = Date.now() - 400 * 60_000
for (let n = 1; n <= 400; n++)
  seeded.run('insert into events(id,thread,task,author,kind,body,at) values(?,?,null,?,?,?,?)', randomUUID(), thread, n % 2 ? 'owner' : member, 'text', JSON.stringify({ text: `History message ${n}` }), start + n * 60_000)
seeded.run('update pack set paused=1')
seeded.db.close()
let app = await launch()
try {
  let page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  await page.evaluate((pack) => localStorage.setItem('pack', pack), pack)
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  await page.getByRole('button', { name: 'Chat with Ada' }).click()
  await page.getByText('History message 400', { exact: true }).waitFor()
  const snapshot = await page.evaluate((pack) => window.wolfpack.command('snapshot', { pack, history: 'window' }), pack)
  const windowed = snapshot.events.filter((e: { thread: string }) => e.thread === thread).length
  assert.ok(windowed <= 61, `snapshot carried ${windowed} events`)
  assert.ok(snapshot.eventHistory[thread])
  await page.getByText('History message 330', { exact: true }).waitFor({ state: 'attached' })
  const earlier = page.getByRole('button', { name: 'Load earlier messages' })
  let clicks = 0
  while (await page.getByText('History message 1', { exact: true }).count() === 0) {
    assert.ok(++clicks <= 12, 'older history did not load')
    await earlier.scrollIntoViewIfNeeded()
    await page.waitForTimeout(200)
    const anchor = page.getByText(/^History message \d+$/).first()
    const label = (await anchor.textContent())!
    const before = await anchor.boundingBox()
    await earlier.click()
    await page.waitForFunction((label) => document.body.innerText.split('\n').find(line => /^History message \d+$/.test(line)) !== label, label)
    await page.waitForTimeout(300)
    const after = await page.getByText(label, { exact: true }).first().boundingBox()
    if (before && after) assert.ok(Math.abs(before.y - after.y) < 40, `viewport moved ${Math.round(after.y - before.y)}px when ${label} gained earlier messages`)
  }
  await page.getByText('History message 1', { exact: true }).scrollIntoViewIfNeeded()
  if (capture) await page.screenshot({ path: capture })
  console.log(JSON.stringify({ pack, windowed, clicks, first: 'History message 1' }))
} finally {
  await app.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
