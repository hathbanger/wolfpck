import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { dispatchRoutine, runTriage, saveRoutine } from '../runtime/routines.ts'
import {
  manageWatches,
  dispatchWatch,
  runWatchCheck,
} from '../runtime/github-watches.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { reviewUpdates } from '../runtime/pack-inbox.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-inbox-')),
  base = join(profile, 'packs')
const pack = randomUUID(),
  other = randomUUID(),
  url = 'https://demo.sentry.io/issues/12/'
const p = new Pack(base, pack, 'Delivery'),
  second = new Pack(base, other, 'Empty Pack')
const binding = { provider: 'ollama' as const, model: 'fixture' }
const t = p.agent('Triage', 'Track incidents', 'T', binding),
  patch = p.agent('Patch', 'Investigate regressions', 'P', binding)
const member = (thread: string) =>
  p.one('select owner from threads where id=?', thread).owner
const engineer = member(patch),
  triage = member(t)
second.agent('Scout', 'Monitor', 'S', binding)
const single = new Pack(base, randomUUID(), 'Single Update')
const singleThread = single.agent('Reporter', 'Post updates', 'R', binding)
const reporter = single.one('select owner from threads where id=?', singleThread).owner
single.event(singleThread, null, reporter, 'text', { text: 'Single unread fixture', residentWin: true })
single.db.close()
for (let i = 0; i < 20; i++) {
  p.event(t, null, triage, 'text', { text: `Scroll fixture ${i}`, residentWin: true })
}
const current = (task: string) => {
  p.run(
    "update tasks set state='running',started=?,epoch=epoch+1 where id=?",
    Date.now(),
    task,
  )
  return p.one('select * from tasks where id=?', task)
}
saveRoutine(p, { member: triage, clock: '09:00', zone: 'UTC', weekdays: true })
for (const offline of [true, false]) {
  const task = dispatchRoutine(p, Date.now(), randomUUID())!
  await runTriage(
    p,
    current(task),
    new AbortController().signal,
    async (_p, c, tool) => {
      c.guard()
      return {
        id: randomUUID(),
        outcome: offline ? 'failed' : 'ok',
        summary: 'Fixture',
        provenance: [],
        next: null,
        artifacts: [],
        data:
          tool === 'sentry.issues'
            ? {
                scope: 'demo',
                items: [{ url, title: 'APP-12 · Sign-in retry', detail: '' }],
              }
            : { repository: 'org/repo', issues: [], next: null },
      }
    },
  )
}
const pr = {
  number: 42,
  kind: 'pull_request',
  title: 'Fix retry',
  labels: [],
  url: 'https://github.com/org/repo/pull/42',
  state: 'OPEN',
  tracking: {
    ci: 'SUCCESS',
    draft: false,
    head: 'a'.repeat(40),
    linked: [],
    review: '',
    reviews: 0,
    comments: 0,
    mergeable: 'MERGEABLE',
    failed: [] as string[],
    assignees: [],
  },
}
const gh = async () => ({ issues: [pr], configuredRepository: 'org/repo' })
const c = ownerPrincipal(p, engineer)
await manageWatches(p, c, { action: 'start', target: '#42' }, gh, c.guard)
pr.tracking.ci = 'FAILURE'
pr.tracking.failed = ['CLI smoke test']
const next = dispatchWatch(
  p,
  Date.now(),
  p.one('select id from github_watches').id,
)
assert.ok(next, 'The fixture must dispatch its GitHub watch')
await runWatchCheck(
  p,
  current(next),
  new AbortController().signal,
  async () => ({
    id: randomUUID(),
    outcome: 'ok',
    summary: '',
    data: await gh(),
    next: null,
    artifacts: [],
    provenance: [],
  }),
)
const watchEvent = p.one("select id from events where task=? and thread=? and kind='text'", next, patch).id
const watchText = `[#42](${pr.url}) · **CI failed:** \`CLI smoke test\`. [Read logs](${pr.url}/checks) ${'diagnostic context '.repeat(24)}\n\nhttps://github.com/org/repo/pull/42/files`
p.run("update events set body=json_set(body,'$.text',?) where id=?", watchText, watchEvent)
const retryPoll = dispatchWatch(p, Date.now(), p.one('select id from github_watches').id)!
await runWatchCheck(p, current(retryPoll), new AbortController().signal, async () => ({
  id: randomUUID(), outcome: 'failed', summary: 'Fixture connection unavailable.', data: null,
  next: null, provenance: [], artifacts: [],
}))
const root = randomUUID()
p.run('insert into roots(id,objective) values(?,?)', root, 'Fixture')
const task = p.task(
  root,
  engineer,
  patch,
  'Ask about rollout',
  'waiting_for_input',
)
p.card(p.one('select * from tasks where id=?', task), 'input', {
  question: 'Which rollout should I check?',
})
p.run('update pack set paused=1')
const event = p.one(
  "select id from events where task=? and kind='card'",
  task,
).id
const notice = p.one(
  "select id from events where thread=? and json_type(body,'$.digest')='object'",
  t,
).id
reviewUpdates(second, [notice], true)
reviewUpdates(p, [event], true)
assert.equal(p.rows('select * from inbox_reviewed').length, 0)
assert.equal(second.rows('select * from inbox_reviewed').length, 0)
const taskCount = p.one('select count(*) n from tasks').n
p.db.close()
second.db.close()
async function launch() {
  const local = process.env.WOLFPACK_APP
  return _electron.launch({
    ...(local
      ? { executablePath: join(local, 'Contents/MacOS/Electron'), args: [] }
      : { args: ['.'] }),
    env: {
      HOME: homedir(),
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      ...(local ? {} : { WOLFPACK_NODE: process.execPath }),
    },
  })
}
let app = await launch()
try {
  let page = await app.firstWindow()
  const drawer = () => page.getByRole('navigation', { name: 'Pack management' })
  const packs = page.getByRole('navigation', { name: 'Packs', exact: true })
  const rail = page.getByRole('complementary', { name: 'Pack sidebar' })
  const workspace = page.locator('.app > main')
  const menu = rail.getByRole('button', { name: 'Pack menu' })
  const delivery = packs.getByRole('button', { name: 'Delivery', exact: true })
  const empty = packs.getByRole('button', { name: 'Empty Pack', exact: true })
  const notices = packs.getByRole('button', { name: 'Notifications for Delivery', exact: true })
  const settings = packs.getByRole('button', { name: 'App Settings', exact: true })
  const inbox = workspace.locator('.pack-notifications')
  const openSettings = async () => {
    await settings.click()
    await expect(settings).toHaveAttribute('aria-current', 'page')
    await expect(inbox).toHaveCount(0)
    for (const name of ['Settings', 'Appearance', 'Desktop notifications', 'Server connection']) {
      await expect(workspace.getByRole('heading', { name, exact: true })).toBeVisible()
    }
  }
  const expectInboxOnly = async (name: string) => {
    const heading = inbox.getByRole('heading', { name: `${name} notifications`, exact: true })
    await expect(heading).toBeVisible()
    await expect(workspace.getByRole('heading', { name: 'Settings', exact: true })).toHaveCount(0)
    await expect(workspace.getByRole('tablist', { name: 'Settings sections' })).toHaveCount(0)
    await expect(workspace.locator('.titlebar')).toHaveCount(0)
    await expect(inbox.locator('header .pack-symbol')).toBeVisible()
    const [panelBox, headerBox] = await Promise.all([
      workspace.locator('.pack-notifications-panel').boundingBox(), inbox.locator('header').boundingBox(),
    ])
    assert(panelBox && headerBox)
    const gap = headerBox.y - panelBox.y
    assert(gap >= 0 && gap <= 40, `Inbox header should begin near the top of the panel; gap was ${gap}px`)
  }
  const openDrawer = async () => {
    if (!(await drawer().isVisible())) await menu.click()
    await expect(drawer()).toBeVisible()
  }
  await expect(delivery).toBeVisible()
  for (const width of [1200, 700]) {
    await app.evaluate(({ BrowserWindow }, width) => {
      BrowserWindow.getAllWindows()[0].setContentSize(width, 720)
    }, width)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    if (width === 700) await packs.getByRole('button', { name: 'Expand Packs rail' }).click()
    await empty.click()
    await expect(empty).toHaveAttribute('aria-current', 'true')
    await expect(rail.getByRole('button', { name: 'Chat with Scout' })).toBeVisible()
    await openDrawer()
    await expect(drawer().locator('.pack-drawer-identity')).toHaveText('Empty Pack')
    await expect(drawer().getByRole('button', { name: /Switch Pack|New Pack|Notifications/ })).toHaveCount(0)
    await expect(drawer().getByRole('heading', { name: 'Manage Pack' })).toBeVisible()
    await expect(drawer().getByRole('heading', { name: 'Workspace' })).toBeVisible()
    const [left, middle, right] = await Promise.all([packs.boundingBox(), rail.boundingBox(), workspace.boundingBox()])
    assert(left && middle && right && left.x < middle.x && middle.x < right.x)

    await delivery.press('Enter')
    await expect(delivery).toHaveAttribute('aria-current', 'true')
    await expect(rail.getByRole('button', { name: 'Chat with Triage' })).toBeVisible()
    await expect(drawer().locator('.pack-drawer-identity')).toHaveText('Delivery')
    await drawer().getByRole('button', { name: 'Pack settings', exact: true }).click()
    await expect(page.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true')
    await openDrawer()
    await drawer().getByRole('button', { name: 'Agents', exact: true }).click()
    await expect(page.getByRole('tab', { name: 'Agents' })).toHaveAttribute('aria-selected', 'true')
    await openDrawer()
    await drawer().getByRole('button', { name: 'Routines', exact: true }).click()
    await expect(workspace.locator('.page-title')).toHaveText('Routines')

    await packs.getByRole('button', { name: 'New Pack', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'New Pack' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'New Pack' })).toHaveCount(0)
    await empty.press('Space')
    await expect(empty).toHaveAttribute('aria-current', 'true')
    await expect(packs.getByRole('button', { name: 'Notifications for Empty Pack' })).toHaveCount(0)
    const counts = await page.evaluate(() => window.wolfpack.command('packNotificationCounts'))
    assert(counts[pack] > 0)
    await expect(notices).toHaveText(String(counts[pack]))
    await rail.getByRole('button', { name: 'Chat with Scout' }).click()
    await notices.click()
    await expect(delivery).toHaveAttribute('aria-current', 'true')
    await expectInboxOnly('Delivery')
    await openSettings()
    await notices.click()
    await expectInboxOnly('Delivery')
  }
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(700, 460)
  })
  const panel = workspace.locator('.pack-notifications-panel')
  await expect.poll(() => panel.evaluate(el => {
    el.scrollTop = el.scrollHeight
    return el.scrollTop
  })).toBeGreaterThan(0)
  const decisions = inbox.getByRole('region', { name: 'Needs a decision', exact: true })
  const updates = inbox.getByRole('region', { name: 'Unread updates', exact: true })
  const answer = decisions.getByRole('button', { name: 'Answer in chat' })
  const markUpdates = updates.getByRole('button', { name: 'Mark updates read' })
  const github = updates.getByRole('listitem').filter({ hasText: 'CI failed: CLI smoke test' })
  for (const theme of ['light', 'dark']) {
    // Exercise both CSS palettes in the hidden disposable Electron window.
    await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' })
    await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark')
    await expect(inbox.getByRole('status')).toHaveText(/1 decision [1-9]\d* unread/)
    const [above, below] = await Promise.all([decisions.boundingBox(), updates.boundingBox()])
    assert(above && below && above.y < below.y)
    await expect(github).toContainText('GitHub')
    await expect(github.getByText('Blocker', { exact: true })).toBeVisible()
    await expect(github.getByText('Open the PR to see which checks failed and what to fix.')).toBeVisible()
    const first = updates.getByRole('listitem').first()
    const last = updates.getByRole('listitem').last()
    await expect(first.getByText('Win', { exact: true })).toBeVisible()
    await expect(last.getByText('Routine retry', { exact: true })).toBeVisible()
    for (const row of [first, github, last]) await expect(row.locator('.pack-notification-kind svg')).toBeVisible()
    await expect(github).not.toContainText(/https?:|\*\*|`|\]\(/)
    await expect(github.getByRole('button', { name: 'Open PR #42' })).toBeVisible()
    await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await inbox.getByRole('heading', { name: 'Delivery notifications' }).focus()
    await page.keyboard.press('Tab')
    await expect(answer).toBeFocused()
    await expect(answer).toBeInViewport()
    await page.keyboard.press('Tab')
    await expect(markUpdates).toBeFocused()
    await expect(markUpdates).toBeInViewport()
  }
  const unreadBefore = await updates.getByRole('listitem').count()
  await answer.press('Enter')
  const question = page.locator(`[id="${event}"]`)
  await expect(question.getByRole('heading', { name: 'Which rollout should I check?' })).toBeVisible()
  await question.getByRole('textbox', { name: 'Response shared with the model' }).fill('Canary first')
  await question.getByRole('button', { name: 'Submit response' }).click()
  await expect(question.getByText('Canary first')).toBeVisible()
  await expect(notices).toHaveText(String(unreadBefore), { timeout: 15_000 })
  for (const [colorScheme, reducedMotion] of [['light', 'no-preference'], ['dark', 'reduce']] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion })
    await notices.click()
    await expect(inbox.getByRole('status')).toHaveText(`0 decisions ${unreadBefore} unread`)
    const allClear = decisions.getByText('You’re all caught up on decisions', { exact: true })
    await expect(allClear).toBeVisible()
    await expect(allClear).toHaveCSS('animation-name', reducedMotion === 'reduce' ? 'none' : 'pack-decisions-clear-in')
    await expect(markUpdates).toBeEnabled()
    const [above, below] = await Promise.all([decisions.boundingBox(), updates.boundingBox()])
    assert(above && below && above.y < below.y)
    await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await openSettings()
  }
  await notices.click()
  await markUpdates.press('Enter')
  await expect(inbox.getByRole('status')).toHaveText('0 decisions 0 unread')
  await expect(notices).toHaveCount(0, { timeout: 15_000 })
  const singleBadge = packs.getByRole('button', { name: 'Notifications for Single Update', exact: true })
  await expect(singleBadge).toHaveText('1')
  await singleBadge.click()
  await expectInboxOnly('Single Update')
  await expect(inbox.getByRole('status')).toHaveText('0 decisions 1 unread')
  await expect(inbox.locator('.pack-notification-avatar .face')).toBeVisible()
  await inbox.getByRole('button', { name: 'Open update in chat' }).press('Enter')
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveAttribute('data-thread', singleThread)
  await expect(packs.getByRole('button', { name: 'Single Update', exact: true })).toHaveAttribute('aria-current', 'true')
  await singleBadge.click()
  await inbox.getByRole('button', { name: 'Mark updates read', exact: true }).press('Enter')
  await expect(inbox.getByRole('status')).toHaveText('0 decisions 0 unread')
  await expect(singleBadge).toHaveCount(0, { timeout: 15_000 })
  await expectInboxOnly('Single Update')
  await expect(inbox.getByText('No unread updates.')).toBeVisible()
  await expect(inbox.getByText('You’re all caught up on decisions', { exact: true })).toBeVisible()
  await page.keyboard.press('Meta+k')
  const search = page.getByRole('dialog').getByRole('combobox')
  await search.fill('Notifications')
  await expect(page.getByRole('option', { name: /^Notifications/ })).toHaveCount(0)
  console.log('PASS Pack rail navigation, separate App Settings and notifications, inbox scrolling, chat links and unread counts.')
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
