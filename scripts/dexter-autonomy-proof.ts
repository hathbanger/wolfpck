// Signed-in smoke test. Drive a disposable Pack and let the actual Dexter provider make both decisions.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const profile = mkdtempSync(join(tmpdir(), 'dexter-autonomy-proof-'))
const base = join(profile, 'packs'),
  id = randomUUID()
const p = new Pack(base, id, 'Desktop proof team')
const thread = p.agent('Rivet', 'Desktop engineer', 'R', {
  provider: 'ollama',
  model: 'fixture',
})
const { owner } = p.one('select owner from threads where id=?', thread)
function fixture(request: string, reply: string) {
  const task = p.message(thread, request, true)
  p.event(thread, task, owner, 'text', { text: reply })
  p.run("update tasks set state='waiting_for_input' where id=?", task)
  return task
}
const first = fixture(
      'Rebuild the renderer and verify the sent attachment in the disposable Electron window. Include the capture and the renderer build identity.',
      'I repeated this verification three times because my screenshots omitted the renderer build. On the fourth pass I rebuilt the renderer, checked the image and caption, and copied both the capture ID and the build fingerprint from the same desktop.verify receipt. That linked the evidence to the tested build.',
    )
const second = fixture('What is two plus two?', 'Four.')
p.db.close()
const app = await _electron.launch({
  args: [resolve('.')],
  env: {
    ...process.env,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_NODE: process.execPath,
    WOLFPACK_TEST_WINDOW: 'hidden',
  },
})
const db = new DatabaseSync(join(base, id, 'state.sqlite'))
try {
  const page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const cmd = (action: string, args: Record<string, unknown> = {}) =>
    page.evaluate(([action, args]) => window.wolfpack.command(action, args), [
      action,
      args,
    ] as const)
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', id)
  await button('Workshop').click()
  await button('Create Workshop').click()
  await page.getByText(/Autonomous reviews ·/).click()
  const choice = page.getByRole('checkbox', { name: 'Desktop proof team' })
  await choice.check()
  const info = await cmd('workshopInfo'),
    context = { pack: info.id, thread: info.thread }
  await expect
    .poll(
      async () =>
        (await cmd('workshopState', context)).sources.find(
          (s: any) => s.id === id,
        )?.enabled,
    )
    .toBe(true)
  for (const [task, status] of [
    [first, 'published'],
    [second, 'no-change'],
  ]) {
    db.prepare("update tasks set state='completed' where id=?").run(task)
    await expect
      .poll(
        async () => {
          const state = await cmd('workshopState', context)
          const r = state.reviews.find((r: any) => r.source === task)
          if (
            r?.status !== 'submitted' &&
            r?.status !== undefined &&
            r.status !== status
          )
            throw Error('Unexpected review decision ' + r.status)
          return r?.taskState === 'completed' && r.status
        },
        { timeout: 180_000, intervals: [1000] },
      )
      .toBe(status)
  }
  const state = await cmd('workshopState', context)
  const snap = await cmd('snapshot', { pack: info.id })
  assert.equal(state.news.length, 1)
  assert.equal(
    snap.events.filter((e: any) =>
      state.reviews.some((r: any) => e.task === r.task),
    ).length,
    1,
  )
  assert.equal(
    snap.inboxUpdates.filter((u: any) => u.source === 'workshop.release')
      .length,
    1,
  )
    assert.ok(
      (await cmd('agentSkills', { pack: id, member: owner })).some(
        (k: any) => k.name === state.proposals[0].name,
      ),
    )
  await button('Mark read').click()
  await expect
    .poll(async () => (await cmd('snapshot', { pack: id })).workshopNews)
    .toBe(0)
  await choice.uncheck()
  await expect
    .poll(
      async () =>
        (await cmd('workshopState', context)).sources.find(
          (s: any) => s.id === id,
        )?.enabled,
    )
    .toBe(false)
  console.log(
    'Published ' +
      state.proposals[0].name +
      ' autonomously, observed one chat and inbox update, completed the next review silently, and paused the source in Electron.',
  )
} finally {
  db.close()
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
