import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { operatorRoom } from '../runtime/page-interactions.ts'
import { claimConversationWork } from '../runtime/conversation-work.ts'
import { Pack } from '../runtime/store.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { wateringHoleView } from '../runtime/watering-manage.ts'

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
await say(
  'Ash, should Birch take the release notes? The last two went out late.',
  'Yes. Birch wrote the last two and has room this week.\n\nSee https://github.com/hathbanger/wolfpck/pull/12 for the format.',
)
const seeded = wateringHoleView(studio)
if (!seeded.open) throw Error('The seeded room did not open')
const first = seeded.messages[0] as unknown as { request: string }
wateringHoleCommand(
  studio,
  { action: 'start', key: randomUUID(), post: first.request, as: 'Pack owner', text: 'Fix the billing test' },
  device,
)
studio.run('update pack set paused=0')
const claimed = studio.claim()!
claimConversationWork(studio, claimed)
studio.askOwner(claimed, 'Can I update the billing fixture?', ['Yes', 'No'])
studio.finish(claimed, 'waiting_for_input')
studio.run('update pack set paused=1')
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
  const topics = page.locator('.hole-topics button')
  await expect(topics).toHaveCount(2)
  const width = await page.locator('.hole').evaluate((el) => el.clientWidth / el.parentElement!.clientWidth)
  if (width < 0.99) throw Error(`The room uses only ${Math.round(width * 100)}% of its pane`)
  await expect(page.getByRole('button', { name: 'All topics' })).toBeHidden()
  const [reading, working] = await Promise.all(
    ['.hole-topic', '.hole-work'].map(async (part) => (await page.locator(part).boundingBox())!),
  )
  if (reading.width <= working.width || working.x < reading.x + reading.width - 1)
    throw Error('The topic being read should be the widest column, with its work beside it')
  await expect(page.locator('.hole-topics section').first()).toContainText('Needs you')
  await expect(page.locator('.hole-topics')).toContainText('Should Birch take the release notes?')
  await expect(page.getByRole('button', { name: 'wolfpck #12' })).toBeVisible()
  await shot('room')
  await topics.first().click()
  await expect(page.locator('.hole-work')).toContainText('Can I update the billing fixture?')
  await expect(page.getByRole('button', { name: 'Answer in chat' })).toBeVisible()
  await shot('needs-you')
  await topics.last().click()

  const last = page.locator('.hole-work')
  await last.getByRole('button', { name: 'Start work', exact: true }).click()
  await last.getByLabel('What should they do?').fill('Draft the release notes')
  await last.getByLabel('Who does it?').selectOption({ label: 'Birch' })
  await shot('start-work')
  await last.getByRole('button', { name: 'Start work', exact: true }).click()
  await expect(last).toContainText('Birch')

  await page.getByRole('button', { name: 'Invite people' }).click()
  await page.getByLabel('Invite someone').fill('ada@example.com')
  await page.getByRole('button', { name: 'Invite', exact: true }).click()
  await expect(page.locator('.hole-people')).toContainText('ada@example.com')
  await page.getByRole('button', { name: 'Copy their invitation' }).click()
  await expect(
    page.getByRole('button', { name: 'Copied. Send it to them' }).or(page.getByLabel('Invitation to copy')),
  ).toBeVisible()

  await shot('people')
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Room settings' }).click()
  await page.locator('.hole-edit input').fill('Launch week')
  await page.locator('.hole-edit textarea').fill('Agree what ships and who does it')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Launch week' })).toBeVisible()
  await expect(topics).toHaveCount(2)

  await page.getByLabel('Message the room').fill('Anything else blocking us?')
  await page.getByLabel('Message the room').press('Enter')
  await expect(topics).toHaveCount(3)
  await expect(page.locator('.hole-asked')).toContainText('Anything else blocking us?')
  await expect(page.getByLabel('Message the room')).toHaveValue('')
  await shot('managed')
  await page.setViewportSize({ width: 760, height: 900 })
  await shot('narrow')
  await page.setViewportSize({ width: 620, height: 900 })
  await page.getByRole('button', { name: 'All topics' }).click()
  await expect(topics.first()).toBeVisible()
  await expect(page.locator('.hole-reader')).toBeHidden()
  await shot('phone-width')
  await topics.filter({ hasText: 'Anything else blocking us?' }).click()
  await page.setViewportSize({ width: 1440, height: 940 })

  const posted = page.locator('.hole-topic')
  await expect(posted.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 90_000 })
  await shot('no-reply')
  await posted.getByRole('button', { name: 'Remove', exact: true }).click()
  await posted.getByRole('button', { name: 'Yes, remove' }).click()
  await expect(topics).toHaveCount(2)
  await page.getByRole('button', { name: 'People (2)' }).click()
  await page.getByRole('button', { name: 'Remove ada@example.com' }).click()
  await expect(page.locator('.hole-people')).not.toContainText('ada@example.com')

  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Room settings' }).click()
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
