// Use a disposable profile and real Markdown files. No model or network is needed.
import { queue, mount, tick } from '../runtime/toolkit/sources.ts'
import { _electron, expect } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { Pack } from '../runtime/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-knowledge-proof-')))
const profile = join(root,'profile')
const model = process.env.WOLFPACK_PROOF_KNOWLEDGE_MODEL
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
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Editorial')
const folder = p.knowledgeDir(),
  database = join(p.dir, 'state.sqlite')
const agentThread = p.agent('Vox', 'Research', 'V', {
  provider: 'ollama',
  model: model ?? 'fixture',
})
const proofWord = 'DESK-'+randomUUID().slice(0,8)
const project = join(root, 'Studio')
mkdirSync(project)
writeFileSync(join(project, 'README.md'), '# Editorial desk\n\nThe editorial team publishes a field guide for contributors.\n\n## Reference\n\n'+'Reference line.\n'.repeat(50))
writeFileSync(join(project,'package.json'),JSON.stringify({name:'studio',packageManager:'pnpm@10.0.0',scripts:{test:'node --test'}}))
p.run('update pack_workspace set homebase=?',project)
const source = await mount(p,project)
queue(p,source)
await tick(p)
p.db.close()
let app = await launch()
try {
  let page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const library = () => page.getByRole('navigation', { name: 'Shared notes' })
  async function workspace() {
    page.setDefaultTimeout(12000)
    await button('Chat with Vox').waitFor()
    if (!await page.getByRole('navigation',{name:'Workspace navigation'}).isVisible()) await button('Workspace tools').click()
    await button('Knowledge').click()
    await library().waitFor()
  }
  await workspace()
  const guide = page.getByRole('region',{name:'Pack guide'})
  await expect(guide.getByRole('heading',{name:'Editorial desk'})).toBeVisible()
  await guide.getByRole('button',{name:'README.md',exact:true}).click()
  await expect(guide.locator('pre')).toContainText('field guide for contributors')
  await guide.getByRole('button',{name:'Next lines'}).click()
  await expect(guide).toContainText('Lines 31')
  await guide.getByRole('button',{name:'Draft shared note'}).click()
  await expect(page.getByRole('textbox',{name:'Markdown',exact:true})).toHaveValue(/README.md \(indexed hash/)
  await button('Save note').click()
  await expect(page.locator('.kb-title h2')).toHaveText('Editorial desk')
  await expect(page.getByText('Guide sources match this snapshot.')).toBeVisible()
  await button('Open guide entry').click()
  await guide.getByRole('button',{name:/Development commands/}).click()
  await expect(guide).toContainText('pnpm run test')
  if (process.env.WOLFPACK_GUIDE_SCREENSHOT) await page.screenshot({path:process.env.WOLFPACK_GUIDE_SCREENSHOT,scale:'css'})
  await guide.getByRole('button',{name:'Explore graph'}).click()
  await expect(page.getByRole('region',{name:'Pack knowledge graph'})).toBeVisible()
  await workspace()
  // Update the disposable project's source through its normal indexer and compare the kept snapshot.
  const updater = new Pack(join(profile,'packs'),p.id)
  try {
    writeFileSync(join(project,'README.md'),'# Editorial desk\n\nThe editorial team now publishes a daily digest for contributors. The edition code is '+proofWord+'.')
    queue(updater,source)
    await tick(updater)
  } finally { updater.db.close() }
  await library().getByRole('button',{name:'Editorial desk',exact:true}).click()
  await expect(page.getByText('The guide has changed since this snapshot.')).toBeVisible({timeout:20000})
  await button('Open guide entry').click()
  await expect(guide).toContainText('daily digest')
  async function create(name: string, body: string) {
    await button('New note').click()
    await page.getByLabel('Note title').fill(name)
    await page
      .getByRole('textbox', { name: 'Markdown', exact: true })
      .fill(body)
    await button('Save note').click()
    await expect(page.locator('.kb-title h2')).toHaveText(name)
    assert.equal(readFileSync(join(folder, name + '.md'), 'utf8'), body)
  }
  await create('Direction', 'Keep it simple.')
  await create('Brief', 'See [[Direction]].')
  await page
    .locator('.kb-preview')
    .getByRole('button', { name: 'Direction' })
    .click()
  await expect(page.locator('.kb-related')).toContainText('Linked from')
  await expect(page.locator('.kb-related')).toContainText('Brief')
  await button('Edit note').click()
  await page
    .getByRole('textbox', { name: 'Markdown', exact: true })
    .fill('Owner draft about cobalt.')
  writeFileSync(join(folder, 'Direction.md'), 'External edit about indigo.')
  await button('Save note').click()
  await library()
    .getByRole('button', { name: /Review draft/ })
    .waitFor()
  assert.equal(
    readFileSync(join(folder, 'Direction.md'), 'utf8'),
    'External edit about indigo.',
  )
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await workspace()
  await library()
    .getByRole('button', { name: /Review draft/ })
    .click()
  await expect(
    page.getByRole('textbox', { name: 'Your resolution', exact: true }),
  ).toHaveValue('Owner draft about cobalt.')
  await expect(page.locator('.kb-compare pre')).toHaveText(
    'External edit about indigo.',
  )
  await page
    .getByRole('textbox', { name: 'Your resolution', exact: true })
    .fill('Use cobalt and indigo.')
  await button('Save resolution').click()
  await expect(page.locator('.kb-preview')).toHaveText('Use cobalt and indigo.')
  if (process.env.WOLFPACK_PROOF_SCREENSHOT)
    await page.screenshot({
      path: process.env.WOLFPACK_PROOF_SCREENSHOT,
      scale: 'css',
    })
  await button('Version history').click()
  await page
    .locator('.kb-history button')
    .filter({ hasText: 'Version 1' })
    .click()
  await expect(page.locator('.kb-preview')).toHaveText('Keep it simple.')
  await button('Return to current').click()
  await page.getByLabel('Search shared notes').fill('indigo')
  await expect(
    library().getByRole('button', { name: 'Direction', exact: true }),
  ).toBeVisible()
  await expect(
    library().getByRole('button', { name: 'Brief', exact: true }),
  ).toHaveCount(0)
  assert.equal(
    readFileSync(join(folder, 'Direction.md'), 'utf8'),
    'Use cobalt and indigo.',
  )
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    for (const table of ['tasks', 'events', 'outbox', 'segments'])
      assert.equal(db.prepare('select count(*) n from ' + table).get()!.n, 0)
    const versions = db
      .prepare('select author from knowledge_versions order by rowid')
      .all()
      .map((r) => r.author)
    assert.deepEqual(versions, ['Owner', 'Owner', 'Owner', 'On disk', 'Owner'])
  } finally {
    db.close()
  }
  console.log(
    'Passed: live indexed guide, source pagination, curated shared note, graph navigation, create, Markdown files, backlinks, external edit conflict, relaunch, merge, revision history and lexical search. No tasks, messages or model runs.',
  )
  if (process.env.WOLFPACK_GUIDE_AGENT) {
    await page.evaluate(async ({pack,thread})=>{
      await window.wolfpack.command('bind',{pack,thread,binding:{provider:'codex-account',model:'gpt-6.2-sol'}})
    },{pack:p.id,thread:agentThread})
    await button('Chat with Vox').click()
    const field=page.getByPlaceholder('Message Vox…')
    await field.fill('Open the Pack knowledge guide with knowledge.guide, entry overview. What edition code is in the current indexed project overview? Reply with the code.')
    await field.press('Enter')
    await expect(page.locator('.entry-text .markdown').filter({hasText:proofWord}).first()).toBeVisible({timeout:120000})
    const log=new DatabaseSync(database,{readOnly:true})
    try { assert(log.prepare("select 1 from kit_activity where actor='agent' and tool='knowledge.guide' and outcome='ok'").get()) } finally {log.close()}
    console.log('Passed: signed-in agent returned the unique code from knowledge.guide with a recorded successful invocation.')
  }
  if (model) {
    const marker = 'cobalt-' + randomUUID().slice(0, 8)
    await create('Dispatch', 'The dispatch code is ' + marker + '.')
    await button('Chat with Vox').click()
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    await composer.fill(
      'Search the shared Pack notes with knowledge_search for Dispatch. What is the exact dispatch code written there?',
    )
    await composer.press('Enter')
    await expect(
      page.locator('.entry-text .markdown').filter({ hasText: marker }).first(),
    ).toBeVisible({ timeout: 120000 })
    const db = new DatabaseSync(database, { readOnly: true })
    try {
      const ref = db
        .prepare(
          "select d.id, d.head from knowledge_docs d where d.name='Dispatch.md' and active=1",
        )
        .get()!
      const cited = db
        .prepare('select manifest from segments')
        .all()
        .flatMap((s) => JSON.parse(String(s.manifest)).knowledge ?? [])
      assert(cited.some((c) => c.id === ref.id && c.version === ref.head))
      console.log(
        'Passed: live Pi / Ollama ' +
          model +
          ' retrieved the random code and cited the exact document revision in the run manifest.',
      )
    } finally {
      db.close()
    }
  }
} catch (error) {
  const page = await app.firstWindow()
  console.error((await page.locator('main').ariaSnapshot()).slice(-3200))
  throw error
} finally {
  await app.close()
  rmSync(root, { recursive: true, force: true })
}
