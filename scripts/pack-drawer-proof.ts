import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { saveWorkspace, resolveWorkspace } from '../runtime/pack-config.ts'
import { gameIconFile } from '../runtime/game-icon-path.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-drawer-'))),
  project = join(root, 'Tidelands'),
  profile = join(root, 'profile'),
  packs = join(profile, 'packs')
mkdirSync(project)
writeFileSync(join(project, 'main.ts'), 'export const prototype = true\n')
writeFileSync(
  join(project, 'package.json'),
  JSON.stringify({
    name: 'tidelands',
    scripts: { dev: 'vite --port 4117' },
    dependencies: { 'demo-kit': '1.2.3' },
  }),
)
const ids = [randomUUID(), randomUUID()]
for (const [i, name] of ['Field Studio', 'Archive'].entries()) {
  const p = new Pack(packs, ids[i], name)
  p.agent('Scout', 'Research', 'S', {
    provider: 'ollama',
    model: 'qwen2.5:14b',
  })
  if (!i)
    saveWorkspace(
      p,
      name,
      resolveWorkspace({ homebase: project }, packs).settings,
    )
  p.db.close()
}
const bundle = process.env.WOLFPACK_APP
const launch = () =>
  _electron.launch({
    ...(bundle
      ? { executablePath: join(bundle, 'Contents/MacOS/Electron'), args: [] }
      : { args: [resolve('.')] }),
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      ...(bundle ? {} : { WOLFPACK_NODE: process.execPath }),
    },
  })
let app = await launch()
try {
  let page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const drawer = () => page.getByRole('navigation', { name: 'Pack management' })
  const choosePack = async (id: string) => {
    if (!(await drawer().isVisible())) await button('Pack menu').click()
    await drawer().getByRole('button',{name:/^Switch Pack/}).click()
    await drawer().locator('[data-pack-choice="'+id+'"]').click()
    await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', id)
  }
  await button('Chat with Scout').waitFor()
  await choosePack(ids[0])
  await drawer()
    .getByRole('button', { name: 'Change Pack icon', exact: true })
    .click()
  const picker = page.getByRole('dialog', { name: 'Choose a Pack icon' })
  await expect(picker.getByText(/4,040 icons/)).toBeVisible()
  assert((await picker.locator('.pack-icon-grid button').count()) < 90)
  const first = await picker
    .locator('.pack-icon-grid button')
    .first()
    .getAttribute('aria-label')
  await picker
    .locator('.pack-icon-grid-scroll')
    .evaluate((el) => (el.scrollTop = el.scrollHeight / 2))
  await expect
    .poll(() =>
      picker
        .locator('.pack-icon-grid button')
        .first()
        .getAttribute('aria-label'),
    )
    .not.toBe(first)
  await picker.getByLabel('Search Game Icons').fill('wolf head')
  const tile = picker.getByRole('button', { name: 'Wolf Head', exact: true })
  await expect
    .poll(() =>
      tile
        .locator('img')
        .evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0)
  await tile.click()
  const iconSrc = './game-icons/' + gameIconFile('GiWolfHead')
  await expect(page.locator('#pack-toggle img')).toHaveAttribute('src', iconSrc)
  await choosePack(ids[1])
  await expect(page.locator('#pack-toggle img')).toHaveAttribute(
    'src',
    './game-icons/' + gameIconFile('GiCircleForest'),
  )
  await choosePack(ids[0])
  for (const name of ['New Pack']) {
    await drawer().getByRole('button', { name, exact: true }).click()
    const dialog = page.getByRole('dialog', { name, exact: true })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(drawer()).toBeVisible()
  }
  const switcher = drawer().getByRole('button',{name:/^Switch Pack/})
  await switcher.focus()
  assert.equal(await switcher.evaluate(el => getComputedStyle(el).outlineStyle), 'none')
  await drawer().getByRole('button', {name:'Edit Pack',exact:true}).click()
  const editor = page.getByRole('article', {name:'Edit Pack'})
  await expect(editor.getByLabel('Homebase directory')).toHaveValue(project)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await editor.getByLabel('Pack name').fill('Name in progress')
  await editor.getByRole('button', {name:'Knowledge sources'}).click()
  await expect(page.getByRole('tab', {name:'Sources'})).toHaveAttribute('aria-selected','true')
  if (!(await drawer().isVisible())) await button('Pack menu').click()
  await drawer().getByRole('button', {name:'Edit Pack'}).click()
  await expect(editor.getByLabel('Pack name')).toHaveValue('Name in progress')
  await editor.getByRole('button', {name:'Discard'}).click()
  await expect(editor.getByLabel('Pack name')).toHaveValue('Field Studio')
  await editor.getByText('Project and environment details').click()
  await expect(editor.getByRole('definition').filter({hasText:'tidelands'})).toBeVisible()
  if (process.env.WOLFPACK_EDITOR_SCREENSHOT) await page.screenshot({path:process.env.WOLFPACK_EDITOR_SCREENSHOT})
  if (!(await drawer().isVisible())) await button('Pack menu').click()
  await expect(drawer().getByRole('button',{name:'Pause Pack'})).toHaveCount(0)
  await editor.getByRole('button',{name:'Pause Pack'}).click()
  await editor.getByRole('button',{name:'Resume Pack'}).click()
  await drawer().getByRole('button', { name: 'Memory', exact: true }).click()
  await expect(page.getByRole('status')).toContainText(
    'No memories in this scope yet.',
  )
  await choosePack(ids[0])
  await drawer()
    .getByRole('button', { name: 'Manage agents', exact: true })
    .click()
  await expect(
    page.getByRole('tab', { name: 'Agents', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  await choosePack(ids[0])
  await drawer().getByRole('button', { name: 'Toolkit', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Pack toolkit' }),
  ).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Tidelands' })).toBeVisible()
  // Opening a Pack with a homebase automatically enrolls it in the shared index.
  await expect(button('Manage sources')).toBeVisible()
  const code = page
    .locator('.kit-capability')
    .filter({ hasText: 'Code navigation' })
  await expect(code.locator('.kit-status')).toHaveText('Ready', {
    timeout: 90000,
  })
  await code.locator('summary').click()
  await code.getByRole('button', { name: 'Test' }).click()
  await expect(page.getByLabel('File', { exact: true })).toHaveValue('main.ts')
  await page
    .locator('form.kit-panel')
    .getByRole('button', { name: 'Close' })
    .click()
  const docs = page
    .locator('.kit-capability')
    .filter({ hasText: 'Project documentation' })
  await docs.locator('summary').click()
  await docs.getByRole('button', { name: 'Test' }).click()
  await expect(page.getByLabel('Dependency', { exact: true })).toHaveValue(
    'demo-kit',
  )
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
  await expect(page.getByLabel('Search configuration')).toHaveValue('auto')
  await expect
    .poll(
      () =>
        page.evaluate(
          async (pack) =>
            (await window.wolfpack.command('toolkitState', { pack })).embedding
              .model,
          ids[0],
        ),
      { timeout: 90000 },
    )
    .toBeTruthy()
  await page.locator('#kit-preview summary').click()
  await button('Use project preview · http://127.0.0.1:4117').click()
  await expect(page.locator('input[name=origin]')).toHaveValue(
    'http://127.0.0.1:4117',
  )
  assert.equal(
    await page.evaluate(
      async (pack) =>
        (await window.wolfpack.command('toolkitState', { pack })).settings
          .origin,
      ids[0],
    ),
    '',
  )
  await page.getByLabel('Search configuration').selectOption('keyword')
  await expect
    .poll(() =>
      page.evaluate(
        async (pack) =>
          (await window.wolfpack.command('toolkitState', { pack })).searchMode,
        ids[0],
      ),
    )
    .toBe('manual')
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await button('Chat with Scout').waitFor()
  await expect(page.locator('#pack-toggle img')).toHaveAttribute('src', iconSrc)
  await choosePack(ids[0])
  await drawer().getByRole('button', { name: 'Sources', exact: true }).click()
  await expect(
    page.getByRole('tab', { name: 'Sources', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  const state = await page.evaluate(
    async (pack) => window.wolfpack.command('toolkitState', { pack }),
    ids[0],
  )
  assert.equal(state.searchMode, 'manual')
  assert.equal(
    state.sources.filter((s: { kind: string }) => s.kind === 'disk').length,
    1,
  )
  assert.equal(
    state.sources.some((s: { kind: string }) => s.kind === 'history'),
    false,
  )
  if (!(await drawer().isVisible())) await button('Pack menu').click()
  await drawer().getByRole('button', { name: 'Toolkit', exact: true }).click()
  if (process.env.WOLFPACK_PROOF_SCREENSHOT)
    await page.screenshot({ path: process.env.WOLFPACK_PROOF_SCREENSHOT })
  if (!(await drawer().isVisible())) await button('Pack menu').click()
  await page.keyboard.press('Escape')
  await expect(drawer()).toHaveCount(0)
  console.log(
    'PASS Pack switcher, virtualized collection, real SVG, persistent isolated icon, management shortcuts, automatic model selection, one-click indexing, scoped test defaults, suggested preview and opt-out after restart.',
  )
} finally {
  await app.close().catch(() => {})
  rmSync(root, { recursive: true, force: true })
}
