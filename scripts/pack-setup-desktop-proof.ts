import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { installExtension, scaffoldExtension } from '../runtime/extensions/install.ts'
import { Pack } from '../runtime/store.ts'
import { setupRoomAgent, setupRoomView, settleSetupRoom } from '../runtime/workshop/setup-room.ts'

const shots = process.argv[2]
const root = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-setup-proof-')))
const profile = join(root, 'profile')
const project = join(root, 'tidepool')
for (const dir of ['profile/packs', 'profile/server', 'home', 'tidepool'])
  mkdirSync(join(root, dir), { recursive: true })
writeFileSync(join(project, 'README.md'), '# Tidepool\n\nTide tables for surfers. Run `npm test`.\n')
const studio = new Pack(join(profile, 'packs'), randomUUID(), 'Studio')
studio.agent('Ash', 'Lead', 'A', { provider: 'ollama', model: 'fixture' })
studio.db.close()
const folder = scaffoldExtension('door', root)
writeFileSync(
  join(folder, 'index.ts'),
  `import { defineExtension } from 'wolfpack/extension'
const no = async () => ({ ok: false, code: 'unused' })
export default defineExtension({ hooks: { roomVerifier: () => ({ protocol: 'tap', verify: no, verifyRegistered: no }), roomAuth: { intro: '', identity: 'TAP', help: () => [], steps: () => ['  1. Sign the request with your TAP key.'] } } })
`,
)
await installExtension(profile, folder, { confirm: () => true })

const base = 'https://wolfpack.example.test'
writeFileSync(join(profile, 'server/public.json'), JSON.stringify({ url: base }))
const agent = {
  agent: 'proof',
  name: 'Scout',
  keyId: '00000000-1111-4222-8333-444444444444',
  source: 'https://registry.example.test',
}
const plan = {
  product: 'Tidepool',
  brief:
    '## Goal\n\nShow the next seven days of tides for a chosen beach.\n\n## Acceptance criteria\n\n- Times match the source data\n- The page works offline\n- Every feature has a passing test',
  crew: [
    { name: 'Rowan', role: 'Owns the tide page and its tests', firstTask: 'Build the seven-day tide table' },
    { name: 'Hazel', role: 'Reviews changes and checks each release', firstTask: 'Write the acceptance tests' },
  ],
}
const replies = [
  'Thanks, that helps. Which beaches should the first version cover, and does it need to work offline?',
  `Two agents cover this: one builds the page, one checks it.\n\n\`\`\`pack-plan\n${JSON.stringify(plan)}\n\`\`\``,
]
const mason = async () => replies.shift()!

let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: join(root, 'home'),
      PATH: process.env.PATH!,
      CODEX_HOME: join(root, 'home/codex'),
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_OWNER_PROJECTS: join(root, 'projects'),
      WOLFPACK_OLLAMA_URL: 'http://127.0.0.1:1',
      WOLFPACK_TEST_WINDOW: 'hidden',
    },
  })
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog
  }, project)
  const page = await app.firstWindow()
  page.on('pageerror', (error) => console.log('PAGEERROR', String(error).slice(0, 300)))
  page.setDefaultTimeout(12_000)
  await page.setViewportSize({ width: 1440, height: 940 })
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + '.png') })
  }
  await expect(page.getByRole('button', { name: 'Studio', exact: true }).first()).toBeVisible({ timeout: 30_000 })
  const plus = page.getByRole('navigation', { name: 'Packs' }).getByRole('button', { name: 'New Pack', exact: true })
  const room = page.locator('.setup-room')
  await plus.click()
  await expect(room.getByRole('heading', { name: 'Create a Pack' })).toBeVisible()
  const covered = await room.evaluate((el) => el.clientWidth === innerWidth && el.clientHeight === innerHeight)
  if (!covered) throw Error('Setup should fill the whole window')
  await page.waitForTimeout(500)
  await shot('0-choose')
  await room.getByRole('button', { name: /^Set it up manually/ }).click()
  await expect(page.getByRole('dialog', { name: 'New Pack' }).getByLabel('Name', { exact: true })).toBeVisible()
  await page.getByRole('dialog', { name: 'New Pack' }).getByRole('button', { name: 'Cancel' }).click()
  await plus.click()
  await room.getByRole('button', { name: /^Build it with an agent/ }).click()
  await expect(room.getByRole('heading', { name: 'Hi, I’m Mason.' })).toBeVisible({ timeout: 20_000 })
  await expect(room.getByLabel('Message Mason')).toBeVisible()
  await room.getByRole('button', { name: 'Read the invitation' }).click()
  await expect(room.locator('pre')).toContainText('Sign the request with your TAP key')
  await room.getByRole('button', { name: 'Hide invitation' }).click()
  await shot('1-hello')

  let workshop: Pack | undefined
  for (const file of readdirSync(join(profile, 'packs'))) {
    if (!/^[0-9a-f-]{36}$/.test(file) || file === studio.id) continue
    workshop = new Pack(join(profile, 'packs'), file, 'Workshop')
  }
  if (!workshop) throw Error('The Workshop was not created')
  const w = workshop
  const seen = () => {
    const view = setupRoomView(w, base)
    if (!view.open) throw Error('The room closed')
    return view
  }
  const id = seen().room
  setupRoomAgent(w, id, agent, { action: 'join' }, mason)
  await expect(room.getByRole('heading', { name: 'Scout is at the door' })).toBeVisible({ timeout: 15_000 })
  await expect(room).toContainText(agent.keyId)
  await shot('3-door')
  await room.getByRole('button', { name: 'Let it in' }).click()
  await expect(room.getByRole('log')).toContainText('Welcome, Scout')
  const say = async (text: string) => {
    setupRoomAgent(w, id, agent, { action: 'say', key: randomUUID(), text, folder: project }, mason)
    await settleSetupRoom(w, id, mason)
  }
  await say('Tidepool shows tide tables for surfers. Run `npm test`. The seven-day table should come next.')
  await expect(room.getByRole('log')).toContainText('Which beaches')
  await say('Start with three beaches, and yes, it must work offline.')
  await expect(room.getByRole('button', { name: 'Approve and build' })).toBeVisible({ timeout: 15_000 })
  await expect(room.getByLabel('Plan')).toContainText('Rowan')
  await expect(room.getByRole('log')).not.toContainText('pack-plan')
  const [talk, planned] = await Promise.all(
    ['.setup-talk', '.setup-plan'].map(async (part) => (await page.locator(part).boundingBox())!),
  )
  if (planned.x < talk.x + talk.width - 1) throw Error('The plan should sit beside the conversation')
  await shot('4-plan')
  await page.setViewportSize({ width: 700, height: 900 })
  await shot('5-narrow')
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.waitForTimeout(500)
  await shot('6-dark')
  await page.keyboard.press('Escape')
  await expect(room).toBeHidden()
  await page.keyboard.press('Meta+k')
  await page.keyboard.type('Build a Pack with an agent')
  await page
    .getByRole('option', { name: /Build a Pack with an agent/ })
    .or(page.getByRole('button', { name: /Build a Pack with an agent/ }))
    .first()
    .click()
  await expect(room.getByLabel('Plan')).toContainText('Rowan')
  await room.getByRole('button', { name: 'Approve and build' }).click()
  await expect(room.getByRole('button', { name: 'Open Tidepool' })).toBeVisible({ timeout: 45_000 })
  await shot('7-built')
  await room.getByRole('button', { name: 'Open Tidepool' }).click()
  await expect(room).toBeHidden()
  await expect(page.getByText('Build Tidepool').first()).toBeVisible({ timeout: 20_000 })
  await shot('8-pack')
  if (readdirSync(project).join() !== 'README.md') throw Error('Setup changed the project folder')
  w.db.close()
  console.log('PASS an agent and Mason plan a Pack, and the owner’s approval builds and opens it')
} finally {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
}
