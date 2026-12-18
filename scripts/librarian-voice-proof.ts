import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { setupLibrarian } from '../runtime/librarian.ts'
import { Pack } from '../runtime/store.ts'

const shot = process.argv[2]
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-librarian-proof-'))
const home = join(profile, 'home')
mkdirSync(home)
writeFileSync(join(home, 'handoffs.md'), '# Handoffs\n\nA handoff waits in the outbox until the teammate reconnects, then resumes with the same request id.\n')
writeFileSync(join(home, 'relay.md'), '# Relay\n\nPeers retry delivery with backoff and record a receipt when the message lands.\n')
const pack = new Pack(join(profile, 'packs'), randomUUID(), 'Librarian proof')
pack.run('update pack_workspace set homebase=?', home)
setupLibrarian(pack)
const next = [
  { kind: 'deeper', text: 'What happens if the outbox fills up?' },
  { kind: 'sideways', text: 'How does Relay decide when to back off?' },
  { kind: 'tidy', text: 'Which retry notes quietly contradict each other?' },
  { kind: 'wild', text: 'Do receipts and request ids rhyme on purpose?' },
]
pack.run(
  'insert into librarian_chat(home,id,question,answer,notes,next,sources,context) values(?,?,?,?,?,?,?,?)',
  home, randomUUID(), 'What happens to a handoff when a teammate goes offline?',
  'It waits. The outbox is patient in a way people rarely are, and it remembers the request id even when you forget it.',
  '- The handoff stays queued in the outbox while the teammate is away.\n- On reconnect it resumes with the **same request id**, so nothing runs twice.\n- Verify by taking a teammate offline mid-handoff and checking the receipt.',
  JSON.stringify(next),
  JSON.stringify([{ key: 'doc/handoffs.md', kind: 'document', title: 'Handoffs', detail: '', paths: ['handoffs.md'] }]),
  '{}',
)
pack.run('update pack set paused=1')
pack.db.close()
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  app = await _electron.launch({ args: [resolve('.')], env: {
    HOME: homedir(), PATH: process.env.PATH!, WOLFPACK_NODE: process.execPath,
    WOLFPACK_PROFILE: profile, WOLFPACK_TEST_WINDOW: 'hidden',
  } })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1400, height: 1000 })
  await page.getByRole('button', { name: /Project library/ }).first().click()
  await page.getByRole('button', { name: /Continue conversation/ }).click()
  const drawer = page.getByRole('dialog', { name: 'Librarian chat' })
  await expect(drawer.getByText('It waits.', { exact: false })).toBeVisible()
  const chips = drawer.locator('.desk-next-questions button')
  await expect(chips).toHaveCount(4)
  assert.deepEqual(await chips.locator('small').allInnerTexts(), ['DEEPER', 'SIDEWAYS', 'TIDY UP', 'A HUNCH'])
  await drawer.getByText('From the stacks').click()
  await expect(drawer.getByText('same request id', { exact: false })).toBeVisible()
  if (shot) await page.screenshot({ path: shot })
  console.log('PASS short answer, notes under From the stacks, and four clickable next questions')
} finally {
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
}
