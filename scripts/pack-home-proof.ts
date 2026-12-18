// Exercises the desktop with an isolated profile, the signed-in planner and a read-only GitHub status query.
import { _electron, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { saveWorkspace, resolveWorkspace } from '../runtime/pack-config.ts'
const base = realpathSync(mkdtempSync(join(tmpdir(), 'pack-home-proof-')))
const profile = join(base, 'profile'),
  project = join(base, 'project')
mkdirSync(project)
execFileSync('git', ['init', '-q', project])
execFileSync('git', [
  '-C',
  project,
  'remote',
  'add',
  'origin',
  'https://github.com/acme/wolfpack.git',
])
const id = randomUUID(),
  p = new Pack(join(profile, 'packs'), id, 'Studio')
saveWorkspace(
  p,
  'Studio',
  resolveWorkspace({ homebase: project }, join(profile, 'packs')).settings,
)
const binding = { provider: 'codex-account', model: 'gpt-6.2-sol' } as const
const scout = p.agent('Scout', 'Coordinate', 'S', binding),
  scribe = p.agent('Scribe', 'Write', 'S', binding)
const a = p.one('select owner from threads where id=?', scout).owner,
  b = p.one('select owner from threads where id=?', scribe).owner
const pair = randomUUID()
p.run(
  'insert into threads(id,owner,peer,binding) values(?,?,?,?)',
  pair,
  b,
  a,
  JSON.stringify(binding),
)
p.event(scout, null, a, 'contact', { pair, to: b })
p.event(pair, null, b, 'text', { text: 'Fixture reply' })
p.event(scout, null, a, 'text', {
  text: 'See [issue #1](https://github.com/acme/wolfpack/issues/1).',
})
const rec = {
  id: 'guide',
  name: 'Guide',
  title: 'Guide',
  role: 'Guide new members.',
  firstTask: 'Write a short welcome.',
  evidence: ['homebase'],
}
const rev = randomUUID()
p.run(
  "insert into team_audit(id,revision,homebase,state,phase,report,at,questions,answers) values(1,?,?,'ready','ready',?,?,?,?)",
  rev,
  project,
  JSON.stringify({
    description: 'Fixture',
    repos: [],
    team: [rec],
    stack: [],
    deployments: [],
    coverage: {
      indexed: 0,
      edges: 0,
      paths: 0,
      bytes: 0,
      skipped: 0,
      graphFiles: [],
    },
  }),
  Date.now(),
  '[]',
  JSON.stringify({ goal: 'A helpful team', answers: [] }),
)
p.run("insert into kit_disabled(tool) values('memory.write')")
const library = new Pack(join(profile, 'packs'), randomUUID(), 'Library')
library.agent('Atlas', 'Map incoming feature requests.', 'A', binding)
library.db.close()
p.db.close()
const bundle = process.env.WOLFPACK_APP
const app = await _electron.launch({
  ...(bundle
    ? { executablePath: join(bundle, 'Contents/MacOS/Electron'), args: [] }
    : { args: [resolve('.')] }),
  env: {
    HOME: process.env.HOME!,
    PATH: process.env.PATH!,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_NODE: process.execPath,
    WOLFPACK_TEST_WINDOW: 'hidden',
  },
})
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  await page.evaluate(id => localStorage.setItem('pack', id), id)
  await page.reload()
  await button('Chat with Scout').click()
  await expect(page.locator('a[href$="/issues/1"] .github-state')).toHaveText(
    /Open|Closed/,
    { timeout: 30000 },
  )
  await page.getByTitle('Open teammate conversation').click()
  await expect(button('Close chat')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByPlaceholder('Message Scout…')).toBeVisible()
  await button('Pack menu').click()
  const drawer = page.locator('#workspace-tools')
  await expect(
    page.getByRole('region', { name: 'Pack dashboard' }),
  ).toBeVisible()
  await expect(page.locator('.home-week i')).toHaveCount(7)
  await expect(drawer.getByRole('button', { name: 'Pause Pack' })).toHaveCount(
    0,
  )
  await drawer.getByRole('button', { name: 'Network', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Local peers' })).toBeVisible()
  await expect(page.getByText('No matching deliveries.')).toBeVisible()
  await drawer
    .getByRole('button', { name: 'Pack builder', exact: true })
    .click()
  await button('Design one agent').click()
  let form = page.getByRole('form', { name: 'Add agent' })
  await expect(form).toBeVisible()
  await expect(form.getByRole('heading', { name: 'Design your agent' })).toBeVisible()
  await expect(form.getByLabel('Name', { exact: true })).toBeHidden()
  await button('Browse profiles').click()
  const shop = page.getByRole('dialog', { name: 'Agent catalog' })
  await shop.getByRole('button', { name: 'Use profile Atlas' }).click()
  await expect(form.getByRole('heading', { name: 'Atlas' })).toBeVisible()
  await button('Customize tools').click()
  const issueTool = shop.getByLabel('Search tools')
  await issueTool.fill('github.issues')
  await shop.getByRole('button', { name: 'Remove Read GitHub issues', exact: true }).click()
  await shop.getByRole('button', { name: 'Add Read GitHub issues', exact: true }).click()
  await shop.getByRole('button', { name: 'Remove Read GitHub issues', exact: true }).click()
  await issueTool.fill('memory.write')
  await expect(shop.getByRole('button', { name: 'Save a memory unavailable in this Pack' })).toBeDisabled()
  await shop.getByRole('button', { name: 'Done', exact: true }).click()
  await form.getByRole('button', { name: 'Add agent', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Chat with Atlas' })).toBeVisible()
  const access = async (name: string) => page.evaluate(async ({ id, name }) => {
    const data = await window.wolfpack.command('snapshot', {pack: id})
    const member = data.agents.find((a: {name: string}) => a.name === name).id
    const kit = await window.wolfpack.command('toolkitState', {pack: id, member})
    return kit.tools.find((t: {id: string}) => t.id === 'github.issues').allowed
  }, {id, name})
  expect(await access('Atlas')).toBe(false)
  expect(await access('Scout')).toBe(true)
  await button('Agent details for Atlas').click()
  await button('Customize tools').click()
  await issueTool.fill('github.issues')
  await shop.getByRole('button', { name: 'Add Read GitHub issues', exact: true }).click()
  await expect(shop.getByRole('button', {name: 'Remove Read GitHub issues'})).toBeEnabled()
  expect(await access('Atlas')).toBe(true)
  await shop.getByRole('button', { name: 'Done', exact: true }).click()
  await button('Close agent details').click()
  await button('Create').click()
  await button('Add agent').click()
  form = page.getByRole('form', { name: 'Add agent' })
  await button('Customize tools').click()
  await issueTool.fill('github.issues')
  await shop.getByRole('button', { name: 'Remove Read GitHub issues', exact: true }).click()
  await shop.getByRole('button', { name: 'Done', exact: true }).click()
  await form.getByRole('button', { name: 'Settings' }).click()
  await expect(form.getByText('gpt-6.2-sol')).toBeVisible()
  await form.getByRole('button', { name: 'Settings' }).click()
  await page
    .getByLabel('Message the agent builder')
    .fill(
      'Design a release notes editor named Piper who turns merged changes into concise contributor updates.',
    )
  await button('Send to builder').click()
  const status = form.getByRole('status')
  await expect(status).toContainText('Drafting profile')
  const portrait = form.locator('.intro-face')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(() => portrait.evaluate(el => getComputedStyle(el, '::after').animationName)).toBe('builder-orbit')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(() => portrait.evaluate(el => getComputedStyle(el, '::after').animationName)).toBe('none')
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue(/Piper/i, {
    timeout: 140000,
  })
  await page
    .getByLabel('Message the agent builder')
    .fill('Keep the name. Add a responsibility to check accessibility wording.')
  await button('Send to builder').click()
  await expect(status).toContainText('Revising profile')
  await expect(page.locator('[role=log] p')).toHaveCount(4, { timeout: 140000 })
  await expect
    .poll(() =>
      form
        .locator('textarea')
        .evaluateAll((fields) =>
          fields.map((f) => (f as HTMLTextAreaElement).value).join(' '),
        ),
    )
    .toMatch(/accessib/i)
  await expect(status).toHaveText('Ready to add')
  const preview = form.locator('.agent-preview')
  await expect(preview.getByRole('heading', { name: 'Responsibilities' })).toBeVisible()
  await expect(preview.getByRole('heading', { name: 'Day to day' })).toBeVisible()
  await form.getByRole('button', { name: 'Edit profile' }).click()
  await form.getByLabel('Description', { exact: true }).fill('I turn merged changes into release notes.')
  await form.getByRole('button', { name: 'Done editing' }).click()
  const savedPreview = await preview.locator(':scope > p, .profile-sections').allTextContents()
  await form.getByRole('button', { name: 'Add agent', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Chat with Piper' })).toBeVisible()
  expect(await page.locator('.transcript .agent-preview').locator(':scope > p, .profile-sections').allTextContents()).toEqual(savedPreview)
  expect(await access('Piper')).toBe(false)
  expect(await access('Scout')).toBe(true)
  await expect(button('Chat with Piper')).toBeVisible()
  await button('Create').click()
  await button('Create group').click()
  const group = page.getByRole('dialog', { name: 'Create group' })
  await group.locator('label').filter({ hasText: 'Piper' }).click()
  await group.locator('label').filter({ hasText: 'Scout' }).click()
  await group.getByRole('button', { name: /^Create group/ }).click()
  await expect(button('Open group')).toBeVisible()
  await button('Pack menu').click()
  await drawer
    .getByRole('button', { name: 'Pack builder', exact: true })
    .click()
  await button('Start over').click()
  await button('Restart builder').click()
  await expect(page.getByText('Restart the Pack builder?')).toHaveCount(0)
  await expect(button('Chat with Piper')).toBeVisible()
  console.log(
    'PASS desktop dashboard, network page, Escape return, live GitHub badge, conversational agent design and revision, model inheritance, tool selection for new and reused agents, Pack restrictions, saved-agent tool changes, group creation, builder reset.',
  )
} finally {
  await app.close()
  rmSync(base, { recursive: true, force: true })
  rmSync(profile + '.codex-work', { recursive: true, force: true })
}
