import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { operatorRoom } from '../runtime/page-interactions.ts'
import { Pack } from '../runtime/store.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'

const shots = process.argv[2]
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-watering-proof-'))
const binding = { provider: 'ollama', model: 'fixture' } as const
const studio = new Pack(join(profile, 'packs'), randomUUID(), 'Studio')
const thread = studio.agent('Ash', 'Lead', 'A', binding)
studio.agent('Birch', 'Release engineer', 'B', binding)
const member = studio.one('select owner from threads where id=?', thread).owner
studio.run('insert into pack_alpha(member,singleton) values(?,1)', member)
studio.run('update pack set paused=1')
const device = randomUUID()
const { page: room } = wateringHoleCommand(studio, { action: 'open', topic: { name: 'Spring release' } }, device) as {
  page: string
}
const say = (text: string, reply: string) =>
  operatorRoom(
    studio,
    room,
    member,
    device,
    { action: 'say', as: 'Pack owner', key: randomUUID(), text },
    async () => reply,
  )
await say(
  'What is left before we can ship?',
  'Two things:\n\n- The **billing test** still fails\n- Release notes need an owner',
)
await say('Should Birch take the release notes?', 'Yes. Birch wrote the last two and has room this week.')
studio.db.close()
const other = new Pack(join(profile, 'packs'), randomUUID(), 'Design')
other.agent('Cedar', 'Design lead', 'C', binding)
other.run('update pack set paused=1')
other.db.close()

let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: homedir(),
      PATH: process.env.PATH!,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
    },
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 940 })
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + '.png') })
  }
  const enter = async (pack: string) => {
    await page.getByRole('button', { name: pack, exact: true }).first().click()
    await page.getByRole('button', { name: 'Watering Hole', exact: true }).first().click()
  }
  await enter('Studio')
  await expect(page.getByRole('heading', { name: 'Spring release' })).toBeVisible()
  await expect(page.locator('.hole-exchange')).toHaveCount(2)
  await shot('room')

  const last = page.locator('.hole-exchange').last()
  await last.hover()
  await last.getByRole('button', { name: 'Start work from this' }).click()
  await last.getByLabel('What should they do?').fill('Draft the release notes')
  await last.getByLabel('Who does it?').selectOption({ label: 'Birch' })
  await shot('start-work')
  await last.getByRole('button', { name: 'Start work', exact: true }).click()
  await expect(last.locator('.hole-work')).toContainText('Birch')

  await page.getByLabel('Invite someone').fill('ada@example.com')
  await page.getByRole('button', { name: 'Invite', exact: true }).click()
  await expect(page.locator('.hole-people')).toContainText('ada@example.com')
  await page.getByRole('button', { name: 'Copy their invitation' }).click()
  await expect(
    page.getByRole('button', { name: 'Copied. Send it to them' }).or(page.getByLabel('Invitation to copy')),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Edit name and purpose' }).click()
  await page.locator('.hole-edit input').fill('Launch week')
  await page.locator('.hole-edit textarea').fill('Agree what ships and who does it')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Launch week' })).toBeVisible()
  await expect(page.locator('.hole-exchange')).toHaveCount(2)

  await page.getByLabel('Message the room').fill('Anything else blocking us?')
  await page.getByLabel('Message the room').press('Enter')
  await expect(page.locator('.hole-exchange')).toHaveCount(3)
  await expect(page.getByLabel('Message the room')).toHaveValue('')
  await shot('managed')
  await page.setViewportSize({ width: 760, height: 900 })
  await shot('narrow')
  await page.setViewportSize({ width: 1440, height: 940 })

  const posted = page.locator('.hole-exchange').last()
  await expect(posted.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 90_000 })
  await shot('no-reply')
  await posted.hover()
  await posted.getByRole('button', { name: 'Remove', exact: true }).click()
  await posted.getByRole('button', { name: 'Yes, remove' }).click()
  await expect(page.locator('.hole-exchange')).toHaveCount(2)
  await page.getByRole('button', { name: 'Remove ada@example.com' }).click()
  await expect(page.locator('.hole-people')).not.toContainText('ada@example.com')

  await page.getByRole('button', { name: 'Close room' }).click()
  await page.getByRole('button', { name: 'Yes, close room' }).click()
  await expect(page.getByRole('heading', { name: 'Open a Watering Hole' })).toBeVisible()

  await enter('Design')
  await expect(page.getByRole('heading', { name: 'Open a Watering Hole' })).toBeVisible()
  await shot('setup')
  await page.locator('.hole-setup input').first().fill('Icon review')
  await page.getByRole('button', { name: 'Open Watering Hole' }).click()
  await expect(page.getByRole('heading', { name: 'Icon review' })).toBeVisible()
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.waitForTimeout(600)
  await shot('empty-dark')
  console.log('PASS the desktop opens, names, runs, shares, cleans up and closes a Watering Hole')
} finally {
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
}
