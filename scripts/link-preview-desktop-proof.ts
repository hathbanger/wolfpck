import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect, type ElectronApplication } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { createCouncil } from '../runtime/council.ts'

const proof = resolve('.build/link-preview-proof')
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-link-preview-'))
const pack = randomUUID()
let app: ElectronApplication | undefined
mkdirSync(proof, { recursive: true })
try {
  const homepage = 'https://wolfpck.app/#features'
  const repository = 'https://github.com/nodejs/node'
  // Use the documentation page itself. The example domains can reject preview requests.
  const example = 'https://www.iana.org/help/example-domains?source=chat#more'
  const p = new Pack(join(profile, 'packs'), pack, 'Link fixture')
  p.run('update pack set paused=1')
  const thread = p.agent('Ada', 'Desktop fixture', 'A', { provider: 'codex-account', model: 'gpt-6.1-sol' })
  const member = p.one('select owner from threads where id=?', thread).owner
  p.event(thread, null, 'owner', 'text', { text: `What do you think of [the new homepage](${homepage})?` })
  p.event(thread, null, member, 'text', {
    text: `I’ll compare it with [the Node.js project](${repository}) and ${example}.`,
  })
  const reviewer = p.agent('Quinn', 'Review', 'Q', { provider: 'ollama', model: 'fixture' })
  createCouncil(p, {
    name: 'Link review',
    chair: member,
    members: [
      { agent: member, lens: 'Chair' },
      { agent: p.one('select owner from threads where id=?', reviewer).owner, lens: 'Review' },
    ],
  })
  p.db.close()
  app = await _electron.launch({
    args: ['.'],
    env: {
      HOME: profile,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      WOLFPACK_NODE: process.execPath,
    },
    timeout: 60000,
  })
  // Capture the last hop after Electron has validated the URL. No external browser opens in this proof.
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    Object.assign(globalThis, { opened })
    shell.openExternal = async (url: string) => {
      opened.push(url)
    }
  })
  const opened = () => app!.evaluate(() => (globalThis as typeof globalThis & { opened: string[] }).opened)
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.locator('[data-pack-choice][aria-label="Link fixture"]').click()
  await page.getByRole('button', { name: 'Chat with Ada', exact: true }).first().click()
  // Capture Electron's actual zoom and window bounds, including the bottom of the composer.
  const window = await app.browserWindow(page)
  const capture = async (name: string) => {
    const png = await window.evaluate(async (win) =>
      (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG().toString('base64'),
    )
    writeFileSync(join(proof, name), Buffer.from(png, 'base64'))
  }
  const cards = page.locator('.link-preview')
  const transcript = page.locator('.transcript').last()
  const atBottom = async () => {
    await expect
      .poll(() => transcript.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThan(2)
  }
  const imageLoaded = async (selector: string) => {
    const image = page.locator(selector)
    await expect(image).toBeVisible({ timeout: 30000 })
    await expect(image).toHaveAttribute('src', /^data:image\//)
    await image.evaluate((img: HTMLImageElement) => img.decode())
  }
  const owner = page.locator('.mine .link-preview')
  const reply = page.locator('.entry:not(.mine) .link-preview')
  await imageLoaded('.mine .link-preview img')
  await imageLoaded('.entry:not(.mine) .link-preview img')
  await expect(cards).toHaveCount(3, { timeout: 30000 })
  await expect(owner).toContainText('wolfpck.app')
  await expect(owner.locator('.link-description')).toBeVisible()
  await expect(reply.first()).toHaveAttribute('href', repository)
  await expect(reply.last()).toHaveAttribute('href', example)
  await expect(reply.last()).toHaveCSS('flex-direction', 'row')
  await expect(page.getByRole('button', { name: /^Preview / })).toHaveCount(0)
  await atBottom()
  expect(await opened()).toEqual([])
  const expected: string[] = []
  const click = async (link: ReturnType<typeof page.locator>, href: string) => {
    await link.click()
    expected.push(href)
    await expect.poll(opened).toEqual(expected)
  }
  await click(page.getByRole('link', { name: 'the new homepage', exact: true }), homepage)
  await click(owner.locator('img'), homepage)
  await capture('sent.png')
  await click(page.getByRole('link', { name: 'the Node.js project', exact: true }), repository)
  await click(reply.first().locator('strong'), repository)
  await click(page.getByRole('link', { name: example, exact: true }), example)
  await click(reply.last(), example)
  await capture('reply.png')

  const draft = page.locator('.composer textarea').last()
  const compact = page.locator('.composer .link-preview')
  // A reader who scrolled up must stay there when the composer gains a card.
  await transcript.evaluate((el) => {
    el.scrollTop = 0
  })
  const latest = page.getByRole('button', { name: 'Jump to latest' })
  await expect(latest).toBeVisible()
  await draft.fill(`Read ${example} first.`)
  await expect(compact).toContainText('Example Domains', { timeout: 30000 })
  await expect(compact.locator('img')).toHaveCount(0)
  expect(await transcript.evaluate((el) => el.scrollTop)).toBe(0)
  await latest.click()
  await atBottom()
  await draft.fill('Try https://github.com/nodejs/node today')
  await expect(page.locator('.composer a.link-preview')).toContainText('nodejs/node', { timeout: 30000 })
  await imageLoaded('.composer .link-preview img')
  await click(compact, repository)
  const typed = await draft.boundingBox()
  const card = await compact.boundingBox()
  expect(typed!.y).toBeGreaterThanOrEqual(card!.y + card!.height)
  expect(typed!.width).toBeGreaterThan(card!.width / 2)
  expect(card!.height).toBeLessThan(95)
  await atBottom()
  await capture('composer.png')
  await draft.fill('')
  await expect(compact).toHaveCount(0)
  await expect(cards).toHaveCount(3)
  await atBottom()
  await window.evaluate((win) => win.setContentSize(840, 700))
  await draft.fill('https://wolfpck.app/')
  await imageLoaded('.composer .link-preview img')
  await atBottom()
  for (const card of await cards.all()) {
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  }
  await capture('narrow.png')
  const remove = page.getByRole('button', { name: 'Remove link preview' })
  const undo = page.locator('.link-only').getByRole('button', { name: 'Undo' })
  await remove.click()
  await expect(compact).toHaveCount(0)
  await expect(draft).toHaveValue('https://wolfpck.app/')
  await undo.click()
  await imageLoaded('.composer .link-preview img')
  await remove.click()
  await draft.fill(example)
  await expect(compact).toContainText('Example Domains', { timeout: 30000 })
  await remove.click()
  const text = `Share ${example} as a plain link.`
  await draft.fill(text)
  await expect(undo).toBeVisible()
  await page.reload()
  await expect(draft).toHaveValue(text, { timeout: 20000 })
  await expect(undo).toBeVisible()
  await expect(compact).toHaveCount(0)
  await capture('link-only.png')
  await draft.press('Enter')
  await expect(draft).toHaveValue('')
  const plain = page.locator('.mine').filter({ hasText: text })
  await expect(plain).toHaveCount(1)
  await expect(plain.locator('.link-previews')).toHaveCount(0)
  await page.reload()
  await expect(plain).toBeVisible({ timeout: 20000 })
  await expect(plain.locator('.link-previews')).toHaveCount(0)
  await expect(cards).toHaveCount(3, { timeout: 30000 })
  await atBottom()
  await click(plain.getByRole('link', { name: example }), example)
  await draft.fill(text)
  await expect(compact).toContainText('Example Domains', { timeout: 30000 })
  await atBottom()
  await capture('plain-sent.png')
  await draft.fill('')
  await page.getByRole('button', { name: 'Council: Link review', exact: true }).click()
  const objective = `Assess ${example} for us.`
  await draft.fill(objective)
  await remove.click()
  await page.getByRole('button', { name: 'Assess proposal', exact: true }).click()
  await expect(draft).toHaveValue('')
  const proposal = page.locator('.mine').filter({ hasText: objective })
  await expect(proposal).toBeVisible()
  await expect(proposal.locator('.link-previews')).toHaveCount(0)
  await atBottom()
  await proposal.scrollIntoViewIfNeeded()
  await expect(proposal).toBeInViewport()
  await capture('council.png')
  expect(await opened()).toEqual(expected)
  console.log(
    'Automatic previews, outbound card and text clicks, draft changes, remove, undo, send, reload and Council assessment passed.',
  )
} catch (error) {
  await app
    ?.windows()[0]
    ?.screenshot({ path: join(proof, 'failed.png') })
    .catch(() => {})
  throw error
} finally {
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
