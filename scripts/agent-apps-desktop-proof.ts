// Drive the shipping Electron UI against a temporary, paused Pack. No model or remote provider is used.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect, type Page } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { agentApps } from '../runtime/apps/runtime.ts'
import { templates } from '../runtime/apps/templates.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'

const root = mkdtempSync(join(tmpdir(), 'agent-apps-desktop-'))
const screenshots = resolve('.proof/agent-apps')
mkdirSync(screenshots, { recursive: true })
const id = randomUUID()
const pack = new Pack(join(root, 'packs'), id, 'App workshop')
const first = pack.agent('Mina', 'Review images', 'M', {
  provider: 'ollama',
  model: 'test',
})
const second=pack.agent('Pax', 'Look after issues', 'P', {
  provider: 'ollama',
  model: 'test',
})
pack.run('update pack set paused=1')
// Use a separate lead so Builders does not auto-open over Pax's later Issue Queue preview.
const lead = pack.agent('Bolt', 'Coordinate builds', 'B', { provider: 'ollama', model: 'test' })
const batch = pack.tx(() => pack.message(first, 'Fixture issue batch'))
pack.run("update tasks set state='completed' where id=?", batch)
pack.run('insert into issue_batches values(?,?,?,?,?,?,null)', batch, root, 'example/wolfpack', 'merge', 'main', Date.now())
pack.run('insert into serial_issue_batches values(?,?)', batch, pack.one('select owner from threads where id=?', lead).owner)
pack.run('insert into issue_batch_parallel values(?,?)', batch, 2)
// Item links exercise the actual drawer and its access-error state without a provider.
pack.run("insert into kit_denials(member,resource) values(?, 'github.issues')",pack.one('select owner from threads where id=?',second).owner)
pack.event(second,null,'owner','text',{text:'Compare [issue seven](https://github.com/example/fixture/issues/7) with [PR eight](https://github.com/example/fixture/pull/8).'})

// Keep this offline UI fixture independent of the host's embedding-model discovery.
pack.run("update kit_preferences set search_mode='manual'")
const builder = ownerPrincipal(pack, pack.one('select owner from threads where id=?', second).owner)
const editQueue = (args: Record<string, unknown>) =>
  agentApps(pack, builder, 'apps.author', args, new AbortController().signal)
const queue = await editQueue({ action: 'draft', app: 'issue-queue', template: 'issue-queue' })
const issues = Array.from({ length: 19 }, (_, index) => ({
  ...templates['issue-queue'].fixtures[0],
  id: 'fixture:queue-' + index,
  label: '#' + (index + 1),
  title: 'Report ' + (index + 1),
  source: index < 16 ? 'GitHub' : 'Sentry',
  ...(index < 2 && {
    title: 'Sentry [web/prod]: SignInFailure on /route-' + index + ' — SAMPLE-WEB-' + index,
    detail: '<!-- sentry-case sample-web:123:production -->\n### Triage: level 3 (identity)\n\n**Needs a person.**\n\n**Why**\n- level 3: user sign-in failed.\n- raised 1: 12 people affected.',
  }),
}))
await editQueue({ action: 'edit', draft: queue.draft, file: 'fixtures', content: JSON.stringify(issues) })
await editQueue({ action: 'edit', draft: queue.draft, file: 'tests', content: JSON.stringify([{ tool: 'count', input: {}, expected: issues.length }]) })
pack.db.close()
const launch = () =>
  _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: root,
      WOLFPACK_DEV_RENDERER: resolve('dist'),
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_NODE: process.execPath,
    },
  })
async function manage(page: Page) {
  const drawer = page.getByRole('navigation', { name: 'Workspace navigation' })
  if (!(await drawer.isVisible()))
    await page.locator('#workspace-toggle').click()
  await drawer.getByRole('button', { name: 'Apps', exact: true }).click()
}
async function capture(page: Page, name: string) {
  await page.screenshot({
    path: join(screenshots, name + '.png'),
    animations: 'disabled',
  })
}
let app = await launch()
try {
  let page = await app.firstWindow()
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  const win = await app.browserWindow(page)
  await page.locator(`[data-pack-choice="${id}"]`).click()
  await page.getByRole('complementary', { name: 'Pack sidebar' }).getByRole('button', { name: 'Chat with Bolt', exact: true }).click()
  const header = page.locator('.titlebar')
  const manageApps = page.getByRole('button', { name: 'Manage apps', exact: true })
  const headerManage = header.getByRole('button', { name: 'Manage apps', exact: true })
  const find = header.getByRole('button', { name: 'Find in chat', exact: true })
  const model = header.locator('.engine-picker')
  const pins = page.getByRole('group', { name: 'Pinned apps', exact: true })
  const builders = pins.getByRole('button', { name: 'Builders', exact: true })
  const buildersPanel = page.getByRole('complementary', { name: 'Builders', exact: true })
  await expect(manageApps).toHaveCount(1)
  await expect(headerManage).toBeVisible()
  await capture(page, 'manage-apps-pinned')
  await expect(buildersPanel).toBeVisible()
  await buildersPanel.getByRole('button', { name: 'Close Builders' }).click()
  await expect(buildersPanel).toBeHidden()
  await builders.click()
  await expect(buildersPanel).toBeVisible({timeout: 10000})
  await capture(page, 'manage-apps-builders-open')
  await buildersPanel.getByRole('button', { name: 'Close Builders' }).click()
  const composer = page.locator('.composer textarea')
  const unsent = 'Keep this unsent draft in Bolt’s chat.'
  await composer.fill(unsent)
  await headerManage.click()
  await expect(page.getByRole('region', { name: 'Agent apps' })).toBeVisible()
  await expect(page.locator('.apps-thread select')).toHaveValue(lead)
  await capture(page, 'manage-apps-current-chat')
  await page.getByRole('button', { name: 'Chat with Bolt', exact: true }).click()
  await expect(composer).toHaveValue(unsent)
  await composer.fill('')
  await page.getByRole('button', { name: 'Chat with Mina', exact: true }).click()
  await expect(headerManage).toBeVisible()
  await expect(pins).toHaveCount(0)
  const unpinnedThread = page.locator('.apps-thread select')
  await headerManage.click()
  await expect(unpinnedThread).toHaveValue(first)
  await page.getByRole('button', { name: 'Chat with Mina', exact: true }).click()
  await capture(page, 'manage-apps-unpinned')

  const normalSize = await win.evaluate((w) => w.getContentSize())
  for (const width of [720, 560, 420]) {
    await win.evaluate((w, width) => w.setContentSize(Math.round(width * w.webContents.getZoomFactor()), 700), width)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    await expect(headerManage).toBeVisible()
    const boxes = await Promise.all([header, header.locator('.identity'), headerManage, find, model].map((l) => l.boundingBox()))
    const [bar, title, manageBox, findBox, modelBox] = boxes
    assert(bar && title && manageBox && findBox && modelBox)
    assert(title.x + title.width <= manageBox.x, 'The title must not overlap Manage apps')
    assert(manageBox.x + manageBox.width <= findBox.x && findBox.x + findBox.width <= modelBox.x,
      'Header controls must stay in order without overlap')
    for (const box of [manageBox, findBox, modelBox]) {
      assert(box.x >= bar.x && box.x + box.width <= bar.x + bar.width, 'The header button must fit in the titlebar')
      assert(box.y >= bar.y && box.y + box.height <= bar.y + bar.height, 'The header button must fit vertically')
    }
    await find.click({ trial: true })
    await model.click({ trial: true })
    await headerManage.click({ trial: true })
    await capture(page, 'manage-apps-narrow-' + width)
  }
  await win.evaluate((w, size) => w.setContentSize(size[0], size[1]), normalSize)
  console.log('PASS · Manage apps header, Builders pin, current chat and draft, unpinned chat, and narrow header')
  await headerManage.click()
  await page.locator('.apps-thread select').selectOption(first)
  await page.getByRole('button', { name: 'Image Gallery', exact: true }).click()
  const view = page.frameLocator('iframe')
  await expect(
    view.getByRole('heading', { name: 'Image Gallery' }),
  ).toBeVisible({ timeout: 20000 })
  await expect(
    page.getByRole('button', { name: 'Activate', exact: true }),
  ).toBeEnabled()
  const guest = page.frames().find((f) => f.url().startsWith('wolfpack-app:'))!
  assert.deepEqual(
    await guest.evaluate(() => ({
      origin: self.origin,
      node: typeof (globalThis as any).require,
      desktop: typeof (globalThis as any).wolfpack,
    })),
    { origin: 'null', node: 'undefined', desktop: 'undefined' },
  )
  await expect(page.locator('iframe')).toHaveAttribute(
    'sandbox',
    'allow-scripts',
  )
  await capture(page, 'gallery-preview')
  await page.getByRole('button', { name: 'Activate', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Unpin', exact: true }),
  ).toBeVisible()
  await view.getByRole('button', { name: /^Dawn studies.*v1/i }).click()
  await expect(
    page.getByRole('button', { name: 'Discuss', exact: true }),
  ).toBeVisible()
  await view
    .getByRole('button', { name: /^Favorite / })
    .first()
    .click()
  await expect(
    view.getByRole('button', { name: /^Remove favorite / }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Expand', exact: true }).click()
  await expect(
    view.getByRole('button', { name: /^Remove favorite / }),
  ).toBeVisible()
  await capture(page, 'gallery-expanded')
  await view.getByRole('heading', { name: 'Image Gallery' }).press('Escape')
  const resize = page.getByRole('separator', { name: /Resize right sidebar/ })
  await expect(resize).toBeVisible()
  const original = await resize.getAttribute('aria-valuenow')
  await resize.press('ArrowLeft')
  await expect(resize).not.toHaveAttribute('aria-valuenow', original!)
  await page.getByRole('button', { name: 'Inline', exact: true }).click()
  await expect(page.locator('.agent-app-inline iframe')).toBeVisible()
  await expect(
    view.getByRole('button', { name: /^Dawn studies.*v1/i }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Discuss', exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Discuss', exact: true }).click()
  await expect(page.locator('.composer textarea')).toHaveValue(/Dawn studies/)
  const draft = await page.locator('.composer textarea').inputValue()
  assert(
    !draft.includes('fixture:'),
    'Keep app metadata out of the composer text',
  )
  await expect(page.locator('.app-draft-chip')).toContainText('Dawn studies')
  await page.getByRole('button', { name: 'Dock', exact: true }).click()
  await expect(page.locator('.agent-app-sidebar iframe')).toBeVisible()
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await win.evaluate((w) => w.setContentSize(560, 700))
  await expect(view.locator('html')).toHaveAttribute('data-theme', 'dark')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  await capture(page, 'gallery-narrow-dark')
  await page.getByRole('button', { name: 'Collapse app', exact: true }).click()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('button', { name: 'Image Gallery', exact: true }).click()
  await expect(
    view.getByRole('heading', { name: 'Image Gallery' }),
  ).toBeVisible()
  await win.evaluate((w) => w.setContentSize(1220, 810))
  await page.getByRole('button', { name: 'Chat with Pax', exact: true }).click()
  await expect(page.locator('iframe')).toHaveCount(0)
  await expect(page.locator('.app-draft-chip')).toHaveCount(0)
  await expect(page.locator('.composer textarea')).toHaveValue('')
  await page
    .getByRole('button', { name: 'Chat with Mina', exact: true })
    .click()
  await expect(page.locator('.agent-app-sidebar iframe')).toBeVisible()
  await expect(page.locator('.app-draft-chip')).toContainText('Dawn studies')
  await page
    .locator('.composer textarea')
    .fill('Describe the selected version.')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.locator('.entry.mine').last()).toContainText(
    'Describe the selected version.',
  )
  await expect(
    page.locator('.entry.mine').last().locator('.app-event-source'),
  ).toContainText('Dawn studies')
  await page
    .getByRole('button', { name: 'Remove selected item from message' })
    .click()
  await expect(page.locator('.app-draft-chip')).toHaveCount(0)
  await view.getByRole('button',{name:/^Dawn studies.*v2/i}).click()
  await page.getByRole('button',{name:'Investigate',exact:true}).click()
  await expect(page.locator('.app-recent-work')).toContainText('Investigate')
  await manage(page)
  await page.getByRole('button', { name: 'Issue Queue', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Activate', exact: true }),
  ).toBeEnabled()
  // Another host caller activates this candidate while the human still has the preview open.
  await page.evaluate(
    async ({ pack, thread }) => {
      const inventory = await window.wolfpack.command('appsList', {
        pack,
        thread,
      })
      const build = inventory.drafts.find(
        (d: { app: string; status: string }) =>
          d.app === 'issue-queue' && d.status === 'previewed',
      )
      await window.wolfpack.command('appsManage', {
        pack,
        thread,
        app: build.app,
        version: build.version,
        action: 'activate',
      })
    },
    { pack: id, thread: first },
  )
  await expect(
    page.getByRole('button', { name: 'Activate', exact: true }),
  ).toHaveCount(0)
  await page
    .getByRole('button', { name: 'Chat with Mina', exact: true })
    .click()
  for (const title of ['Issue Queue', 'Image Gallery'])
    await expect(
      page
        .locator('.chat-app-list')
        .getByRole('button', { name: title, exact: true }),
    ).toBeVisible()
  const queuePin=page.locator('.chat-app-list').getByRole('button',{name:'Issue Queue',exact:true})
  await queuePin.click()
  await expect(queuePin).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Unpin', exact: true }).click()
  await expect(page.locator('iframe')).toHaveCount(0)
  await expect(
    page
      .locator('.chat-app-list')
      .getByRole('button', { name: 'Issue Queue', exact: true }),
  ).toHaveCount(0)
  await page.getByRole('button',{name:'Chat with Pax',exact:true}).click()
  await expect(page.locator('iframe')).toHaveCount(0)
  // A background build event should open a real candidate beside its originating chat.
  const builds = new Pack(join(root, 'packs'), id)
  try {
    const paxMember = builds.one('select owner from threads where id=?', second).owner
    await agentApps(builds, ownerPrincipal(builds, paxMember), 'apps.author', { action: 'build', draft: queue.draft }, new AbortController().signal)
  } finally {
    builds.db.close()
  }
  await expect(page.getByRole('complementary',{name:'Issue Queue panel'})).toBeVisible({timeout:12000})
  await expect(page.frameLocator('iframe').getByRole('heading',{name:'Issue Queue'})).toBeVisible()
  await expect(page.getByRole('button',{name:'Activate',exact:true})).toBeEnabled()
  const queueFrame = page.frameLocator('iframe')
  await expect(queueFrame.locator('article')).toHaveCount(8)
  await expect(queueFrame.getByRole('button', {name: 'Previous page'})).toBeDisabled()
  await queueFrame.getByRole('button', {name: 'Next page'}).click()
  await expect(queueFrame.locator('.pager')).toContainText('9–16 of 18')
  await queueFrame.getByRole('button', {name: 'Next page'}).click()
  await expect(queueFrame.locator('article')).toHaveCount(2)
  await expect(queueFrame.getByRole('button', {name: 'Next page'})).toBeDisabled()
  await queueFrame.getByRole('button', {name: 'GitHub', exact:true}).click()
  await expect(queueFrame.locator('.pager')).toContainText('1–8 of 15')
  await expect(queueFrame.locator('article details')).toHaveCount(0)
  await queueFrame.locator('article .row').first().click()
  await queueFrame.getByRole('button', {name: /GitHub #2 SignInFailure/}).click()
  await expect(queueFrame.getByRole('heading', {name:'Why this needs a person'})).toBeVisible()
  await expect(queueFrame.locator('.q-evidence')).toContainText('user sign-in failed. · 12 people affected')
  await expect(queueFrame.getByText('12 affected', {exact:true})).toBeVisible()
  await expect(queueFrame.locator('.q-evidence')).not.toContainText('<!--')
  await capture(page, 'issue-queue-review')
  await queueFrame.getByRole('button', {name:'Needs a person: 2 reports'}).click()
  await expect(queueFrame.locator('article')).toHaveCount(1)
  await queueFrame.getByRole('searchbox', {name: 'Search reports'}).fill('nonexistent')
  await expect(queueFrame.getByText('No matching reports')).toBeVisible()
  await queueFrame.getByRole('button', {name:'Clear filters'}).click()
  await queueFrame.getByRole('searchbox', {name: 'Search reports'}).fill('SAMPLE-WEB-1')
  await expect(queueFrame.locator('article')).toHaveCount(1)
  await queueFrame.locator('article .row').click()
  await expect(queueFrame.locator('.q-evidence')).toContainText('GitHub #2')
  await queueFrame.getByRole('searchbox', {name:'Search reports'}).fill('')
  await queueFrame.getByRole('button', {name: 'Sentry', exact:true}).click()
  await expect(queueFrame.locator('article')).toHaveCount(3)
  await expect(queueFrame.locator('.pager')).toHaveCount(0)
  await win.evaluate((w) => w.setContentSize(560, 700))
  assert(await queueFrame.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth))
  await capture(page, 'issue-queue-compact')
  await win.evaluate(w => w.setContentSize(1240,820))
  page.setDefaultTimeout(10000)
  await expect(page.locator('.entry .agent-app-build')).toHaveCount(0)
  await expect(page.locator('.entry').filter({hasText:'Preview ready · Issue Queue'})).toHaveCount(0)
  await page.getByRole('link',{name:/issue seven/i}).click()
  const single = page.getByRole('complementary',{name:'Issue #7 details'})
  await expect(single).toBeVisible()
  await expect(single.getByRole('alert')).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.getByRole('link',{name:/PR eight/i}).click()
  const pr = page.getByRole('complementary',{name:'Pull request #8 details'})
  await expect(pr).toBeVisible()
  await expect(single).toHaveCount(0)
  await pr.getByRole('button',{name:'Back to conversation'}).press('Escape')
  await expect(page.getByRole('complementary',{name:'Issue Queue panel'})).toBeVisible()

  await app.close()
  app = await launch()
  page = await app.firstWindow()
  const mina = page.getByRole('button', { name: 'Chat with Mina', exact: true })
  await mina.waitFor()
  if (!(await mina.evaluate((el) => el.classList.contains('selected'))))
    await mina.click()
  await expect(
    page
      .frameLocator('iframe')
      .getByRole('button', { name: /^Remove favorite / }),
  ).toBeVisible()
  await page.locator('.app-recent-work summary').click()
  await page.locator('.app-recent-work').getByRole('button',{name:/Investigate/}).click()
  await expect(page.locator('details').filter({hasText:/From Image Gallery[\s\S]*Investigate/}).first()).toBeInViewport()
  const p = new Pack(join(root, 'packs'), id)
  try {
    const receipt = p.one(
      "select body from events where author='owner' and json_extract(body,'$.text')='Describe the selected version.'",
    )
    const body = JSON.parse(receipt.body)
    assert.equal(body.appContext.id, 'fixture:poster@1')
    assert.equal(body.appContext.revision, '1')
    assert.equal(p.one('select count(*) n from app_pins').n, 1)
  } finally {
    p.db.close()
  }
  console.log(
    'PASS · actual generated preview, sandbox, activation, app-authored favorite, exact selection receipt, cross-chat isolation, multiple pins, resizing, inline, keyboard expansion, light/dark and restart.',
  )
} finally {
  await app.close()
  rmSync(root, { recursive: true, force: true })
}
