import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'

const shots = process.argv[2]
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-runbooks-proof-'))
const home = mkdtempSync(join(tmpdir(), 'wolfpack-runbooks-home-'))
const files: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'harbor', scripts: { build: 'vite build', test: 'node --test' } }),
  'runbooks/release.md': '---\nrunbook: true\ntitle: Cut a release\nsummary: Tag and publish a desktop build for the chosen channel.\ninputs:\n  - name: version\n    type: version\n    description: Version to publish.\n  - name: channel\n    type: choice\n    options: [stable, beta]\n    default: stable\n---\n\n# Cut a release\n\n1. Check the branch is clean.\n2. Run `npm run build`.\n3. Tag the release with `git tag v<version>`.\n',
  'runbooks/rotate-tokens.md': '---\nrunbook: true\ntitle: Rotate service tokens\nsummary: Replace expiring tokens without downtime.\n---\n\n# Rotate service tokens\n\n1. List the tokens that expire this week.\n2. Create replacements in the vault.\n3. Verify every service reads the new token.\n',
  'runbooks/old-deploy.md': '---\nrunbook: true\ntitle: Deploy by hand\nstatus: retired\n---\n\n# Deploy by hand\n\n1. Run `npm run deploy`.\n',
  'docs/onboarding-runbook.md': '# Onboarding runbook\n\nGet a new teammate productive on day one.\n\n1. Read `docs/missing-guide.md`.\n2. Set `$REGION` for their laptop.\n3. Open the team chat.\n',
  'docs/backup-runbook.md': '# Backup runbook\n\nSnapshot the database before a migration.\n\n1. Run `pg_dump > <bucket>/snapshot.sql`.\n2. Verify the snapshot opens.\n',
  'docs/PRD_Auth.md': '# Auth PRD\n\n1. Create the login page.\n',
  'README.md': '# Harbor\n\n1. Install it.\n',
}
for (const [path, body] of Object.entries(files)) {
  mkdirSync(dirname(join(home, path)), { recursive: true })
  writeFileSync(join(home, path), body)
}
execFileSync('git', ['init', '-q'], { cwd: home })
execFileSync('git', ['-c', 'user.name=Proof', '-c', 'user.email=proof@example.com', 'add', '.'], { cwd: home })
execFileSync('git', ['-c', 'user.name=Proof', '-c', 'user.email=proof@example.com', 'commit', '-qm', 'Shelve the runbooks'], { cwd: home })
const pack = new Pack(join(profile, 'packs'), randomUUID(), 'Runbooks proof')
pack.run('update pack_workspace set homebase=?', home)
pack.agent('Dibs', 'Release engineer', 'D', { provider: 'ollama', model: 'fixture' })
pack.run('update pack set paused=1')
const database = join(pack.dir, 'state.sqlite')
pack.db.close()
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  app = await _electron.launch({ args: [resolve('.')], env: {
    HOME: homedir(), PATH: process.env.PATH!, WOLFPACK_NODE: process.execPath,
    WOLFPACK_PROFILE: profile, WOLFPACK_TEST_WINDOW: 'hidden',
  } })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('button', { name: 'Runbooks', exact: true }).first().click()
  await expect(page.locator('.runbooks h1')).toHaveText('Runbooks')
  await expect(page.locator('.runbook-tile')).toHaveCount(2)
  await page.locator('.runbook-tile', { hasText: 'Cut a release' }).click()
  const panel = page.locator('.runbook-panel')
  await expect(panel.getByText('Check the branch is clean.')).toBeVisible()
  const agent = panel.locator('label', { hasText: 'Agent' }).locator('select')
  await agent.selectOption((await agent.locator('option', { hasText: 'Dibs' }).getAttribute('value'))!)
  const run = panel.getByRole('button', { name: /Run with Dibs/ })
  await expect(run).toBeDisabled()
  await panel.getByRole('textbox').first().fill('1.4.0')
  await panel.getByRole('combobox').first().selectOption('beta')
  if (shots) await page.screenshot({ path: join(shots, 'runbooks-run.png') })
  await run.click()
  await expect(panel.getByText(/Started/)).toBeVisible()
  const tile = page.locator('.runbook-tile', { hasText: 'Cut a release' })
  const runLink = (state: string) => panel.getByRole('button', { name: 'Dibs · ' + state })
  async function expectRun(state: string) {
    await expect(tile).toContainText('Last run ' + state)
    await expect(runLink(state)).toBeVisible()
    await expect(panel.locator('.runbook-path')).toHaveText('runbooks/release.md')
  }
  // The runner stays paused; advance only this disposable task to hold each state for the UI.
  const db = new DatabaseSync(database)
  try {
    const task = db.prepare('select task from library_runs where path=?').get('runbooks/release.md')?.task
    if (typeof task !== 'string') throw Error('Missing fixture run task.')
    const transition = db.prepare('update tasks set state=? where id=?')
    await expectRun('queued')
    transition.run('running', task)
    await expectRun('running')
    await expect(panel.getByRole('textbox').first()).toHaveValue('1.4.0')
    transition.run('completed', task)
    await expectRun('completed')
    const counts = db.prepare('select count(*) as n from library_runs where path=?').get('runbooks/release.md')
    if (counts?.n !== 1) throw Error('A status refresh started another run.')
  } finally {
    db.close()
  }
  await page.getByRole('tab', { name: /Candidates/ }).click()
  await page.locator('.runbook-tile', { hasText: 'Backup runbook' }).click()
  const candidate = page.locator('.runbook-panel')
  await candidate.getByRole('button', { name: /Review and save schema/ }).click()
  await candidate.getByRole('textbox', { name: 'Input description' }).fill('Bucket that keeps the snapshots.')
  await expect(candidate.getByLabel('Front matter preview')).toContainText('name: bucket')
  if (shots) await page.screenshot({ path: join(shots, 'runbooks-schema.png') })
  await candidate.getByRole('button', { name: 'Save schema to the file' }).click()
  await expect(candidate.getByText(/Schema saved/)).toBeVisible()
  if (!readFileSync(join(home, 'docs/backup-runbook.md'), 'utf8').startsWith('---\nrunbook: true\n')) throw Error('The schema was not written to the runbook.')
  await expect(page.getByRole('tab', { name: /Runbooks/ })).toContainText('3')
  await page.getByRole('tab', { name: /Retired and broken/ }).click()
  await expect(page.getByRole('tab', { name: /Retired and broken/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.runbook-tile')).toHaveCount(2)
  await page.locator('.runbook-tile', { hasText: 'Onboarding runbook' }).click()
  await expect(page.locator('.runbook-proofs')).toContainText('docs/missing-guide.md')
  if (shots) await page.screenshot({ path: join(shots, 'runbooks-attention.png') })
  await page.getByRole('button', { name: /Clean up the shelf/ }).click()
  await expect(page.getByText(/Runbook cleanup/).first()).toBeAttached({ timeout: 15000 })
  await expect(page.locator('.garden-finding')).toHaveCount(2)
  console.log('PASS the Runbooks page runs a runbook with checked inputs, saves an inferred schema to the file, and sends retired and broken runbooks to the garden')
} finally {
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
}
