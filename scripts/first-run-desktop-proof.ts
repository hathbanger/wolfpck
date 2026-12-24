import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'

const signedIn = process.argv.includes('--signed-in')
const account = process.env.WOLFPACK_CODEX_ACCOUNT_HOME
if (signedIn && !account) throw Error('Set WOLFPACK_CODEX_ACCOUNT_HOME to a signed-in Codex home for --signed-in.')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-first-run-')))
const profile = join(root, 'profile')
const home = join(root, 'home')
mkdirSync(profile)
mkdirSync(home)
let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  desktop = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_OWNER_PROJECTS: join(home, 'Wolfpack'),
      WOLFPACK_PROFILE: profile, CODEX_HOME: signedIn ? account! : join(profile, 'server/codex-account'),
      WOLFPACK_NODE: process.execPath, WOLFPACK_TEST_WINDOW: process.env.WOLFPACK_TEST_WINDOW ?? 'hidden',
      WOLFPACK_OLLAMA_URL: 'http://127.0.0.1:1',
    },
  })
  const page = await desktop.firstWindow()
  const answerUntil = async (done: () => Promise<boolean>) => {
    const deadline = Date.now() + 15 * 60_000
    while (!(await done()) && Date.now() < deadline) {
      const choice = page.locator('main .owner-handoff .handoff-choices button:enabled').first()
      if (await choice.count()) {
        const label = await choice.innerText()
        await choice.click().then(() => console.log('Answered: ' + label), () => {})
      }
      await page.waitForTimeout(5000)
    }
  }
  page.on('pageerror', e => console.log('PAGEERROR', String(e).slice(0, 300)))
  page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)) })
  if (!signedIn) {
    await expect(page.getByRole('heading', { name: 'Wolfpack', exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('button', { name: 'Sign in to Codex' })).toBeEnabled({ timeout: 15_000 })
    await expect(page.getByText('Not signed in', { exact: true })).toBeVisible()
    await expect(page.locator('.pack-shell')).toHaveAttribute('inert', '')
    await page.screenshot({ path: join(process.env.PROOF_OUT ?? root, 'first-run-connect.png') })
    console.log('Verified: a fresh signed-out Desktop shows only the Wolfpack connect screen, with no Pack menus.')
  } else {
    await expect(page.getByText(/Hi, I’m Mason/)).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('navigation', { name: 'Packs' })).toBeHidden()
    await page.screenshot({ path: join(process.env.PROOF_OUT ?? root, 'first-run-mason.png') })
    console.log('Verified: a signed-in fresh Desktop opens straight into Mason’s chat with the Pack menus hidden.')
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    if (process.argv.includes('--folder')) {
      const project = join(home, 'code', 'ledger')
      mkdirSync(project, { recursive: true })
      await desktop.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
      await composer.fill('add CSV export')
      await page.getByRole('button', { name: 'Attach' }).click()
      await page.getByRole('button', { name: 'Project folder…' }).click()
      await expect(composer).toHaveValue('Existing project at ' + project + '. add CSV export ')
      await page.screenshot({ path: join(process.env.PROOF_OUT ?? root, 'first-run-project-folder.png') })
      console.log('Verified: Project folder in Mason’s chat puts the chosen folder into the message.')
      throw Object.assign(Error('done'), { proofDone: true })
    }
    await composer.fill('new product. a simple todo app for the web')
    await composer.press('Enter')
    await expect(page.getByText('new product. a simple todo app for the web', { exact: true })).toBeVisible({ timeout: 30_000 })
    const sent = (await page.locator('main').innerText()).length
    await expect.poll(async () => {
      const text = await page.locator('main').innerText()
      return /\bQueued\b|\bWorking\b|\bThinking\b/.test(text) ? 0 : text.length
    }, { timeout: 300_000 }).toBeGreaterThan(sent + 120)
    await expect(page.getByRole('region', { name: 'First-run checklist' })).toHaveCount(0)
    await page.screenshot({ path: join(process.env.PROOF_OUT ?? root, 'first-run-mason-reply.png') })
    console.log('Verified: Mason answered the owner’s first message.')
    if (process.argv.includes('--build')) {
      const focus = page.locator('.pack-shell.onboarding-focus')
      await answerUntil(async () => !(await focus.count()))
      await expect(focus).toHaveCount(0)
      await expect(page.getByRole('navigation', { name: 'Packs' })).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('.pack-title')).not.toHaveText(/Workshop/, { timeout: 30_000 })
      await expect(page.locator('main h1')).toHaveText(/^Build /, { timeout: 30_000 })
      await expect(page.getByRole('region', { name: 'First-run checklist' })).toHaveCount(0)
      await page.screenshot({ path: join(process.env.PROOF_OUT ?? root, 'first-run-pack.png') })
      const first = await page.locator('.pack-title').innerText()
      console.log('Verified: after Mason built the first Pack, Desktop restored the menus and opened ' + (await page.locator('main h1').innerText()) + ' in ' + first + '.')
      if (process.argv.includes('--new-pack')) {
        await page.getByRole('navigation', { name: 'Packs' }).getByRole('button', { name: 'New Pack', exact: true }).click()
        const room = page.locator('.setup-room')
        await room.getByRole('button', { name: /^Build it with an agent/ }).click()
        await expect(room.getByRole('heading', { name: 'Hi, I’m Mason.' })).toBeVisible({ timeout: 30_000 })
        await page.screenshot({ path: join(process.env.PROOF_OUT ?? root, 'new-pack-mason.png') })
        console.log('Verified: New Pack opens a setup room with Mason.')
        await room.getByLabel('Message Mason').fill('new product. a tiny notes app for the web. pick sensible defaults and propose the plan now')
        await room.getByLabel('Message Mason').press('Enter')
        await room.getByRole('button', { name: 'Approve and build' }).click({ timeout: 180_000 })
        await room.getByRole('button', { name: /^Open / }).click({ timeout: 60_000 })
        await expect(page.locator('main h1')).toHaveText(/^Build /, { timeout: 30_000 })
        await expect(page.locator('.pack-title')).not.toHaveText(first)
        await page.screenshot({ path: join(process.env.PROOF_OUT ?? root, 'new-pack-build.png') })
        console.log('Verified: Mason built a second Pack and Desktop opened ' + (await page.locator('main h1').innerText()) + ' in ' + (await page.locator('.pack-title').innerText()) + '.')
      }
    }
  }
} catch (e) {
  if (!(e as { proofDone?: boolean }).proofDone) throw e
} finally {
  await desktop?.close()
  rmSync(root, { recursive: true, force: true })
}
