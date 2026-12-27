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
import { launchDesktop, tempRoot } from './proof/desktop.ts'

const profile = tempRoot('workshop-floor-proof-'),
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
const live = review(shop, rivet, 'submitted', 'Review prompt', at(0.1))
const question = w.tx(() => w.message(helper, 'Which week should the crew report cover?'))
w.card(w.one('select * from tasks where id=?', question), 'input', {
  question: 'Which week should the crew report cover?',
  assignmentQuestion: true,
  askedBy: 'Quill',
  answers: ['This week', 'Last week'],
  context: 'Two reports are ready to write.',
  nextStep: 'I’ll draft the report for the week you pick.',
})
const watch = w.tx(() => w.message(thread, 'Check GitHub #12'))
w.run("update roots set objective='Check GitHub #12' where id=(select root from tasks where id=?)", watch)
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
  const floor = page.getByRole('region', { name: 'Workshop', exact: true })
  await page.evaluate(() => window.wolfpack.command('workshopAlpha', {}))
  await expect(floor.getByRole('button', { name: 'Bring in a job' })).toBeVisible()
  await expect(floor.getByRole('heading', { name: 'Shop closed' })).toBeVisible()
  await expect(floor.getByText('Wait for checks before release')).toBeVisible()
  db = new DatabaseSync(dbPath, { timeout: 5000 })
  db.prepare("update tasks set state='waiting_for_input' where id=?").run(question)
  db.prepare("update tasks set state='running',started=? where id=?").run(Date.now(), live.task)
  db.prepare('update pack set paused=0').run()
  await expect(floor.getByRole('heading', { name: '1 tool out' })).toBeVisible({ timeout: 15_000 })
  const peg = floor.getByRole('listitem').filter({ has: page.getByRole('button', { name: /^Chat with Dexter\./ }) })
  await expect(peg).toHaveAttribute('data-out', 'true')
  const jobs = floor.getByRole('region', { name: 'On the bench' }).getByRole('listitem')
  await expect(jobs.first()).toContainText('Answer')
  await expect(jobs.filter({ hasText: 'Review what Rivet just finished' })).toContainText('Rivet in Storefront')
  await expect(jobs.filter({ hasText: 'Check GitHub' })).toHaveCount(0)
  const stalled = jobs.filter({ hasText: 'Publish the release notes' })
  await expect(stalled).toContainText('Dexter answered, but Rivet hasn’t started again')
  await jobs
    .first()
    .getByRole('button', { name: /Which week should the crew report cover/ })
    .click()
  await expect(jobs.first().getByRole('button', { name: 'Last week' })).toBeVisible()
  const shot = process.env.WOLFPACK_FLOOR_CAPTURE
  await page.waitForTimeout(700)
  if (shot)
    for (const [name, colorScheme, width] of [
      ['light', 'light', 1360],
      ['dark', 'dark', 1360],
      ['narrow', 'dark', 640],
    ] as const) {
      await page.emulateMedia({ colorScheme })
      await page.setViewportSize({ width, height: 980 })
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${shot}-${name}.png` })
      assert.ok(
        await floor.evaluate((el) => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth),
        name + ' has no sideways scroll',
      )
    }
  await page.setViewportSize({ width: 1360, height: 980 })
  await jobs.first().getByRole('button', { name: 'Last week' }).click()
  await expect.poll(() => db!.prepare('select state from cards where task=?').get(question)?.state).toBe('submitted')
  await expect(jobs.filter({ hasText: 'Which week should the crew report cover' })).toHaveCount(0, { timeout: 8000 })
  await stalled.getByRole('button', { name: 'Start it again' }).click()
  await expect(stalled).toHaveCount(0, { timeout: 8000 })
  await expect(floor.getByText('Working: worked 4 of 5 times')).toBeVisible()
  if (shot) {
    await floor.getByText('Working: worked 4 of 5 times').scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${shot}-habits.png` })
  }
  await floor.getByRole('button', { name: /^Mobile app/ }).click()
  await expect(floor.getByRole('heading', { name: 'Sent to Mobile app' })).toBeVisible()
  await expect(floor.getByText('Wait for checks before release')).toHaveCount(0)
  await expect(floor.getByText('Not helping: worked 1 of 3 times')).toBeVisible()
  await floor.getByText('Show the failing screen first').click()
  await expect(floor.getByText('Bug reports open with the screen that broke.')).toBeVisible()
  if (shot) await page.screenshot({ path: `${shot}-filtered.png` })
  await floor.getByRole('button', { name: /^Chat with Dexter\./ }).click()
  await expect(page.getByRole('complementary', { name: 'Improvements' })).toBeVisible()
  await page.getByRole('button', { name: 'Storefront', exact: true }).click()
  await page.getByRole('button', { name: 'Workspace tools', exact: true }).click()
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Pack dashboard', exact: true })).toContainText('Team workload')
  await expect(floor).toHaveCount(0)
  if (shot) await page.screenshot({ path: `${shot}-pack.png` })
  console.log(
    'PASS the Workshop opens on its own floor, updates live, answers a question, restarts a stalled handoff, filters by Pack, and other Packs keep their dashboard',
  )
} finally {
  db?.close()
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
