import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installOwnerHandoffs } from '../runtime/workshop/owner-handoffs.ts'
import { WorkshopWords } from '../runtime/workshop/home.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('workshop-home-proof-'),
  base = join(profile, 'packs')
const binding = { provider: 'ollama' as const, model: 'fixture' }
const shop = new Pack(base, randomUUID(), 'Storefront'),
  app2 = new Pack(base, randomUUID(), 'Mobile app')
const member = (p: Pack, name: string) =>
  p.one('select owner from threads where id=?', p.agent(name, 'Builder', name[0], binding)).owner as string
const rivet = member(shop, 'Rivet'),
  juno = member(app2, 'Juno')
const w = createWorkshop(base, new Set([shop, app2]), developmentCheckout)
installSkillTables(w)
installReviews(w)
const helper = w.agent('Quill', 'Draft reports', 'Q', binding)
w.agent('Scout', 'Finds plugins', 'S', binding)
const { dexter, thread } = workshopIdentity(w)!
const now = Date.now(),
  at = (hours: number) => now - hours * 3_600_000
const review = (p: Pack, owner: string, status: string, title: string, created: number) => {
  const id = randomUUID(),
    task = w.tx(() => w.message(thread, title))
  w.run(
    'insert into improvement_reviews(id,pack,source,member,digest,snapshot,task,status,created) values(?,?,?,?,?,?,?,?,?)',
    id,
    p.id,
    randomUUID(),
    owner,
    'digest',
    '{}',
    task,
    status,
    created,
  )
  return { id, task }
}
const old = review(shop, rivet, 'published', 'Earlier review', at(30))
w.run("update tasks set state='completed' where id=?", old.task)
const lesson = (name: string, scope: string, owner: string, benefit: string, created: number) => {
  w.run(
    `insert into improvement_proposals(id,review,task,problem,evidence,package,scope,owner,name,base,benefit,verification,status,created)
    values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    randomUUID(),
    old.id,
    randomUUID(),
    'The release went out before the last check finished.',
    '[]',
    JSON.stringify({
      markdown: `---\nname: ${name}\ndescription: Fixture\n---\n1. Wait for every check.\n2. Then release.\n`,
    }),
    scope,
    owner,
    name,
    0,
    benefit,
    'Count releases that start before their checks pass.',
    'published',
    created,
  )
  w.run("insert or ignore into skill_content(ref,body) values('fixture','fixture')")
  w.run("insert into skill_versions values(?,?,?,1,'Fixture','fixture','Dexter',?)", scope, owner, name, created)
  w.run("insert into skill_heads(scope,owner,name,version,status) values(?,?,?,1,'active')", scope, owner, name)
}
const used = (name: string, scope: string, owner: string, outcomes: string[]) =>
  outcomes.forEach((outcome, n) =>
    w.run(
      'insert into skill_uses(id,scope,owner,name,version,run,at,outcome) values(?,?,?,?,1,?,?,?)',
      randomUUID(),
      scope,
      owner,
      name,
      String(n),
      at(1),
      outcome,
    ),
  )
used('wait-for-checks-before-release', 'agent', `${shop.id}/${rivet}`, [
  'applied',
  'applied',
  'applied',
  'applied',
  'failed',
])
used('show-the-failing-screen-first', 'agent', `${app2.id}/${juno}`, ['applied', 'failed', 'failed'])
lesson(
  'wait-for-checks-before-release',
  'agent',
  `${shop.id}/${rivet}`,
  'Releases only go out once every check has passed.',
  at(0.4),
)
lesson(
  'show-the-failing-screen-first',
  'agent',
  `${app2.id}/${juno}`,
  'Bug reports open with the screen that broke.',
  at(1.2),
)
lesson(
  'ask-one-complete-question',
  'pack',
  shop.id,
  'You get one full question instead of a chain of small ones.',
  at(3),
)
lesson('name-the-pr-in-every-update', 'pack', app2.id, 'Updates say which PR they are about.', at(26))
lesson(
  'check-the-live-page-after-deploy',
  'agent',
  `${shop.id}/${rivet}`,
  'Each deploy ends with a look at the real page.',
  at(28),
)
const question = w.tx(() => w.message(helper, 'Which week should the crew report cover?'))
w.card(w.one('select * from tasks where id=?', question), 'input', {
  question: 'Which week should the crew report cover?',
  assignmentQuestion: true,
  askedBy: 'Quill',
  answers: ['This week', 'Last week'],
  context: 'Two reports are ready to write.',
  nextStep: 'I’ll draft the report for the week you pick.',
})
const stuck = shop.tx(() =>
  shop.message(shop.one('select id from threads where owner=?', rivet).id, 'Publish the release notes'),
)
shop.run("update tasks set state='blocked' where id=?", stuck)
installOwnerHandoffs(w)
const answered = w.tx(() => w.message(thread, 'Hand-off'))
w.run("update tasks set state='completed' where id=?", answered)
w.run(
  'insert into workshop_owner_handoffs(id,source_pack,source_task,source_thread,source_member,task,returned,created,resumed) values(?,?,?,?,?,?,?,?,0)',
  'handoff',
  shop.id,
  stuck,
  shop.one('select id from threads where owner=?', rivet).id,
  rivet,
  answered,
  at(1),
  at(2),
)
const sentences: Record<string, [string, string, string, string]> = {
  'Wait for checks before release': ['Rivet releases', 'right away', 'once every check passes', '.'],
}
await new WorkshopWords(async (_, wanted) => ({
  lessons: wanted.lessons.flatMap(({ id, name }) => {
    const words = sentences[name]
    return words
      ? [
          {
            id,
            before: words[0],
            was: words[1],
            now: words[2],
            after: words[3],
            why: 'A release once went out broken.',
          },
        ]
      : []
  }),
  slips: wanted.slips.map(({ id }) => ({ id, headline: 'Bug reports bury the broken screen' })),
})).refresh(w, [shop, app2])
for (const p of [w, shop, app2]) p.run('update pack set paused=1')
const wId = w.id,
  dbPath = w.db.location()!
for (const p of [w, shop, app2]) p.db.close()

const app = await launchDesktop(profile)
let db: DatabaseSync | undefined
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.setViewportSize({ width: 1360, height: 980 })
  await page.getByRole('button', { name: 'Workshop', exact: true }).click({ timeout: 45_000 })
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', wId)
  const home = page.getByRole('region', { name: 'Workshop', exact: true })
  await expect(home.getByRole('heading', { level: 1 })).toContainText(
    'Rivet releases right away once every check passes.',
  )
  await expect(home.getByText('Agents say this worked 4 of 5 times.')).toBeVisible()
  await page.evaluate(() => window.wolfpack.command('workshopAlpha', {}))
  await expect(home.getByRole('button', { name: 'Set up a Pack' })).toBeVisible()
  db = new DatabaseSync(dbPath, { timeout: 5000 })
  db.prepare("update tasks set state='waiting_for_input' where id=?").run(question)
  const call = home.getByRole('region', { name: 'Needs you' })
  await expect(call.getByRole('heading', { name: 'Which week should the crew report cover?' })).toBeVisible({
    timeout: 15_000,
  })
  const shot = process.env.WOLFPACK_HOME_CAPTURE
  await page.waitForTimeout(1600)
  for (const [name, colorScheme, width] of [
    ['light', 'light', 1360],
    ['dark', 'dark', 1360],
    ['narrow', 'dark', 640],
  ] as const) {
    await page.emulateMedia({ colorScheme })
    await page.setViewportSize({ width, height: 980 })
    await page.waitForTimeout(400)
    if (shot) await page.screenshot({ path: `${shot}-${name}.png` })
    assert.ok(
      await home.evaluate((el) => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth),
      name + ' has no sideways scroll',
    )
  }
  await page.setViewportSize({ width: 1360, height: 980 })
  await call.getByRole('button', { name: 'Last week' }).click()
  await expect.poll(() => db!.prepare('select state from cards where task=?').get(question)?.state).toBe('submitted')
  await expect(call.getByRole('heading', { name: 'Nothing needs you' })).toBeVisible({ timeout: 8000 })
  await home.getByRole('textbox', { name: 'What are your agents getting wrong?' }).fill('They say done too early')
  await home.getByRole('button', { name: 'Fix it', exact: true }).click()
  await expect(home.getByRole('list', { name: 'Your fixes' })).toContainText('On it: They say done too early')
  const wrong = home.getByRole('region', { name: 'Still going wrong' })
  await wrong.getByRole('button', { name: 'Start it' }).click()
  await expect(wrong.getByText('never started again')).toHaveCount(0, { timeout: 8000 })
  await wrong.getByRole('button', { name: 'Fix it: Bug reports bury the broken screen' }).click()
  await expect(wrong.getByText('On it')).toBeVisible()
  if (shot) await page.screenshot({ path: `${shot}-pressed.png` })
  await home.getByRole('button', { name: 'See everything they’ve learned' }).click()
  await home.getByRole('searchbox').fill('screen')
  await home.getByText('Show the failing screen first').click()
  await expect(home.getByText('Bug reports open with the screen that broke.')).toBeVisible()
  if (shot) await page.screenshot({ path: `${shot}-all.png` })
  await home.getByRole('button', { name: /^Improvements/ }).click()
  await expect(page.getByRole('complementary', { name: 'Improvements' })).toBeVisible()
  await page.getByRole('button', { name: 'Storefront', exact: true }).click()
  await page.getByRole('button', { name: 'Workspace tools', exact: true }).click()
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Pack dashboard', exact: true })).toContainText('Team workload')
  await expect(home).toHaveCount(0)
  console.log(
    'PASS the Workshop shows a corrected lesson, answers a question, starts fixes, restarts a stalled agent, searches every lesson, and other Packs keep their dashboard',
  )
} finally {
  db?.close()
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
