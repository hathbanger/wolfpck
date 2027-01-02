import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { mkdirSync, rmSync } from 'node:fs'
import { expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('wolfpack-chat-groups-')
const capture = process.argv[2]
if (capture) mkdirSync(capture, { recursive: true })
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Message groups')
let app: Awaited<ReturnType<typeof launchDesktop>> | undefined
try {
  p.run('update pack set paused=1')
  const thread = p.agent('Ada', 'Tester', 'A', { provider: 'ollama', model: 'fixture' })
  const { owner } = p.one('select owner from threads where id=?', thread)
  p.event(thread, null, 'owner', 'text', { text: 'First message.' })
  p.event(thread, null, 'owner', 'text', { text: 'Another message.' })
  p.event(thread, null, owner, 'text', { text: 'Here is the agent reply.' })
  const request =
    'Please compare all the draft changes and let me know which ones still need a round of review before I can test the new layout on both my laptop and my phone.'
  const task = p.tx(() => p.message(thread, request))
  trackConversationWork(p, thread, task, request)
  p.event(thread, null, 'owner', 'text', { text: 'Include the charts.' })
  p.event(thread, null, 'owner', 'text', { text: 'Thanks.' })
  app = await launchDesktop(profile, { WOLFPACK_DEV_RENDERER: resolve('dist') })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.error(e))
  page.setDefaultTimeout(20000)
  const open = async () => {
    await page.locator('[data-pack-choice="' + p.id + '"]').click({ timeout: 60000 })
    await page.getByRole('button', { name: 'Chat with Ada', exact: true }).first().click()
    await expect(page.getByText('Thanks.', { exact: true })).toBeVisible()
  }
  await open()
  p.run("update tasks set state='running',started=? where id=?", Date.now() - 4000, task)
  await page.evaluate((pack) => window.wolfpack.command('pause', { pack, paused: false }), p.id)
  await page.reload()
  await page.getByRole('button', { name: 'Chat with Ada', exact: true }).first().click()
  const chat = page.locator('.chat-stage .transcript')
  const running = chat.locator('.conversation-task[data-activity=running]')
  await expect(running).toBeVisible({ timeout: 15000 })
  const phrase = running.locator('.task-phrase')
  const thought = running.locator('.task-activity-current')
  const elapsed = running.locator('.task-elapsed')
  const entries = chat.locator(':scope > .entry')
  const composer = page.locator('.chat-composer-dock textarea').first()
  await expect(composer).toBeEditable()
  const failures: string[] = []
  for (const [width, theme] of [
    [1280, 'light'],
    [700, 'dark'],
  ] as const) {
    await page.setViewportSize({ width, height: 960 })
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'no-preference' })
    await composer.focus()
    await page.mouse.move(10, 10)
    await expect(phrase).toHaveText('Thinking it through', { timeout: 17000 })
    await page.waitForTimeout(400)
    if (capture) await page.screenshot({ path: join(capture, theme + '.png'), scale: 'css' })
    const rows = await entries.evaluateAll((entries) =>
      entries.flatMap((el) => {
        const body = el.querySelector(':scope > .markdown')?.getBoundingClientRect()
        if (!body) return []
        const by = el.querySelector<HTMLElement>(':scope > .by')!
        const header = by.getBoundingClientRect()
        return [
          {
            mine: el.classList.contains('mine'),
            labeled: header.height > 0 && by.innerText.includes('You'),
            bottom: body.bottom,
            top: body.top,
            right: body.right,
            headerRight: header.right,
            headerBottom: header.bottom,
          },
        ]
      }),
    )
    assert.deepEqual(
      rows.map((row) => row.mine),
      [true, true, false, true, true, true],
    )
    const check = (pass: boolean, message: string) => {
      if (!pass) failures.push(theme + ' ' + message)
    }
    assert.deepEqual(
      rows.map((row) => row.labeled),
      [true, false, false, true, false, false],
      theme + ' one You per outgoing group',
    )
    const mine = rows.filter((row) => row.mine)
    check(
      mine.every((row) => Math.abs(row.right - mine[0].right) < 1),
      'outgoing bubbles share a right edge',
    )
    const gap = (i: number) => rows[i].top - rows[i - 1].bottom
    for (const i of [1, 4, 5]) {
      check(
        gap(i) > 0 && gap(i) < gap(2) && Math.abs(gap(i) - gap(1)) < 1,
        'compact, consistent gap before bubble ' + i,
      )
    }
    for (const row of rows.filter((row) => row.labeled))
      check(
        row.headerBottom <= row.top && Math.abs(row.headerRight - row.right) < 1,
        'label above and aligned with bubble',
      )
    assert.ok(rows[3].bottom - rows[3].top > rows[4].bottom - rows[4].top, 'the pending request wraps')
    await expect(running.locator('.task-dots i')).toHaveCount(3)
    await expect(running.locator('.task-dots')).not.toHaveCSS('animation-name', 'none')
    await expect(entries.filter({ hasText: 'Thanks.' })).toHaveAttribute('title', /.+/)
    const style = await running.evaluate((el) => {
      const css = getComputedStyle(el)
      return {
        border: css.borderTopWidth,
        image: css.backgroundImage,
        fill: css.backgroundColor,
        color: css.color,
        phrase: getComputedStyle(el.querySelector('.task-phrase')!).color,
      }
    })
    check(
      style.border === '0px' && style.image === 'none' && style.fill === 'rgba(0, 0, 0, 0)',
      'no resting activity border or fill',
    )
    check(style.phrase === style.color, 'secondary thinking text')
    await expect(elapsed).toBeVisible()
    const before = await elapsed.innerText()
    await expect(elapsed).not.toHaveText(before, { timeout: 3500 })
    await thought.focus()
    await thought.press('Enter')
    await expect(thought).toHaveAttribute('aria-expanded', 'true')
    await expect(thought).toHaveCSS('outline-style', 'solid')
    await thought.press('Escape')
    await expect(thought).toBeFocused()
    await expect(thought).toHaveAttribute('aria-expanded', 'false')
  }
  p.run("update tasks set state='completed' where id=?", task)
  p.event(thread, task, owner, 'text', { text: 'The charts are ready.' })
  await page.evaluate((pack) => window.wolfpack.command('pause', { pack, paused: false }), p.id)
  await expect(chat.getByText('The charts are ready.', { exact: true })).toBeVisible({ timeout: 15000 })
  await expect(running).toHaveCount(0)
  await expect(composer).toBeEditable()
  assert.deepEqual(failures, [])
  console.log(
    'PASS wrapped consecutive messages, sender changes, pending work, thinking style, timer, keyboard focus and completion in light and dark',
  )
} finally {
  await app?.close()
  p.db.close()
  rmSync(profile, { recursive: true, force: true })
}
