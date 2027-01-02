import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect } from '@playwright/test'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { setReplyFeedback } from '../runtime/reply-feedback.ts'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { installModelEvaluations } from '../runtime/workshop/model-evaluations.ts'
import { installMemoryReviews } from '../runtime/workshop/memory-reviews.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installOwnerHandoffs } from '../runtime/workshop/owner-handoffs.ts'
import { recoverWorkshop, WorkshopWords } from '../runtime/workshop/home.ts'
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
// A real read can document an unconfirmed outcome. The reviewer can still flag a miss.
const chat = shop.one('select id from threads where owner=?', rivet).id
// Only a personal DM belongs in the tuner's reply review.
const job = shop.message(
  chat,
  'Check if the release is available.',
  true,
  undefined,
  false,
  undefined,
  undefined,
  undefined,
  { peopleOwner: true },
)
const claimed = shop.claim()!
assert.equal(claimed.id, job)
const run = randomUUID()
shop.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')", run, chat, job)
const principal = agentPrincipal(shop, claimed, run)
const read = () => invoke(shop, principal, 'pack.query', { sql: 'select 0 as releases' })
const receipt = await invoke(shop, principal, 'work.proof', {
  target: 'Release',
  status: 'unconfirmed',
  attempt: (await read()).id,
  evidence: [(await read()).id],
  observation: 'No release yet.',
})
assert.equal(receipt.outcome, 'ok', receipt.summary)
const reply = shop.event(chat, job, rivet, 'text', { text: 'I could not confirm the release.', segment: run })
shop.run("update tasks set state='completed' where id=?", job)
setReplyFeedback(shop, undefined, {
  thread: chat,
  event: reply,
  expected: null,
  verdict: 'missed',
  focus: 'verification',
})
const storeDb = shop.db.location()!
const w = createWorkshop(base, new Set([shop, app2]), developmentCheckout)
installSkillTables(w)
installReviews(w)
installMemoryReviews(w)
installModelEvaluations(w)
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
// A full prior period, outcomes from both Packs, and unscored reads.
w.run('update skill_versions set author=?,created=?', dexter, at(24 * 20))
w.run('update skill_uses set pack=?,agent=? where owner=?', shop.id, rivet, shop.id + '/' + rivet)
w.run('update skill_uses set pack=?,agent=? where owner=?', app2.id, juno, app2.id + '/' + juno)
const seedUsage = w.db.prepare(`insert into skill_uses(id,scope,owner,name,version,pack,agent,run,at,outcome)
 values(?,'pack',?,?,1,?,?,?,?,?)`)
for (let d = 0; d < 15; d++) {
  const total = [22, 17, 28, 12, 16, 19, 10, 12, 19, 12, 18, 8, 7, 10, 5][d]
  for (let i = 0; i < total; i++) {
    const mobile = i % 3 === 0
    const p = mobile ? app2 : shop
    seedUsage.run(
      randomUUID(),
      p.id,
      mobile ? 'name-the-pr-in-every-update' : 'ask-one-complete-question',
      p.id,
      mobile ? juno : rivet,
      randomUUID(),
      at(24 * d + 3),
      i === 0 ? null : i === 1 && d >= 7 ? 'failed' : 'applied',
    )
  }
}
const names = ['Quill', 'Dexter', 'Sage', 'Gauge', 'Sweep', 'Scout']
const crew = names.map((name) => {
  const match = w.rows('select a.id,h.id thread from agents a join threads h on a.id=h.owner where a.name=?', name)[0]
  if (match) return match
  const thread = w.agent(name, 'Crew', 'W', binding)
  return { thread, id: w.one('select owner from threads where id=?', thread).owner }
})
for (const [i, agent] of crew.entries()) {
  for (let d = 0; d < 7; d++)
    for (let n = 0; n < (i * 3 + d * 7 + 4) % 5; n++) {
      const job = w.tx(() => w.message(agent.thread, 'Review this change'))
      const result = w.event(agent.thread, job, agent.id, 'text', { text: 'Finished the review.' })
      w.run('update events set at=? where id=?', at(d * 24 + n + 1), result)
      w.run("update tasks set state='completed' where id=?", job)
    }
}
for (const [i, title] of [
  'Storefront preferences saved',
  'Release checks are green again',
  'Mobile app report updated',
].entries()) {
  const a = crew[[2, 1, 0][i]]
  const event = w.event(a.thread, null, a.id, 'text', {
    text: title,
    skillRelease: title,
    releaseDetail: 'Read the original update for details.',
  })
  w.run('insert into dexter_watch_recoveries values(?)', event)
}
for (const [i, agent] of [crew[2], crew[3]].entries()) {
  const job = w.one("select id from tasks where owner=? and state='completed' limit 1", agent.id).id
  if (i === 0) {
    const event = w.one(
      "select id from events where author=? and json_extract(body,'$.skillRelease') is not null",
      agent.id,
    ).id
    w.run('delete from dexter_watch_recoveries where event=?', event)
    w.run('insert into workshop_memory_jobs values(?,?,?,1,?,0,0)', job, shop.id, rivet, '[]')
    w.run('insert into workshop_memory_news values(?,?)', job, event)
    for (let j = 0; j < 12; j++)
      w.run(
        'insert into workshop_memory_versions values(?,?,?,?,?,?,?,0)',
        randomUUID(),
        job,
        shop.id,
        rivet,
        'Topic ' + j,
        'fixture',
        'Remember the release checklist.',
      )
  } else {
    for (let j = 0; j < 27; j++)
      w.run(
        "insert into model_evaluation_records values(?,?,?,null,'demo',null,'gauge_recorded','{}',?)",
        job,
        'Test ' + j,
        agent.id,
        at(7),
      )
  }
}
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
// A week of model use, two thirds of it on a subscription and the last day busier than the rest.
for (const [p, millions] of [
  [shop, 41],
  [app2, 12],
  [w, 6],
] as const) {
  const care = p.rows('select id from tasks limit 1')[0]?.id ?? null
  if (p === shop) {
    p.db.exec('pragma foreign_keys=off')
    p.run("insert into watch_care_jobs(task,watch,feedback) values(?,'fixture','')", care)
    p.db.exec('pragma foreign_keys=on')
  }
  // Before the averaged week, use rises and falls so the graph has a shape.
  for (let d = 0; d < 26; d++)
    for (const part of [0, 1, 2]) {
      const busy = d === 0 ? 1.5 : d < 9 ? 1 : 0.3 + Math.abs(Math.sin(d * millions))
      const total = Math.round((millions * 1e6 * busy) / 3)
      p.run(
        `insert into model_usage(id,at,task,surface,provider,model,input,cached,output,total,outcome)
        values(?,?,?,'task',?,?,?,?,?,?,'ok')`,
        randomUUID(),
        at(d * 24 + 5 + part),
        part === 0 ? care : null,
        part === 2 && p === w ? 'anthropic' : 'codex-account',
        part === 2 && p === w ? 'claude-opus-5-5' : 'fixture',
        total * 0.99,
        total * 0.88,
        total * 0.01,
        total,
      )
    }
}
// Run a real recovery pass before freezing the fixture so no provider can pick up the jobs.
const retried: unknown[] = []
await recoverWorkshop(w, [shop, app2], w, async (action, args) => {
  retried.push([action, args])
  if (action === 'retry' && args.pack === shop.id && args.id === stuck) return shop.retry(stuck, true)
})
assert.deepEqual(retried, [['retry', { pack: shop.id, id: stuck }]])
assert.equal(shop.one('select state from tasks where id=?', stuck).state, 'queued')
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
  await expect(home.getByRole('heading', { level: 1 })).toHaveText('Workshop', { timeout: 30_000 })
  await expect(home.getByText('Rivet releases', { exact: false })).toBeVisible()
  const impact = home.getByRole('region', { name: 'Lesson impact' })
  await expect(impact.getByRole('button', { name: /Helpful uses 122/ })).toBeVisible()
  await expect(home.getByRole('button', { name: /Sage.*12 preferences saved/ })).toBeVisible()
  await expect(home.getByRole('button', { name: /Gauge.*27 model comparisons/ })).toBeVisible()
  const rate = home.getByRole('region', { name: 'Run rate' })
  await expect(rate).toContainText('63.2M tokens a day')
  await expect(rate).toContainText('40% above average')
  await expect(rate).toContainText('estimated')
  await expect(rate.getByRole('listitem').first()).toContainText('Storefront')
  const burn = rate.getByRole('slider')
  await expect(burn).toHaveAccessibleName('Tokens used by every Pack')
  const captureRate = async (label: string) => {
    if (!process.env.WOLFPACK_HOME_CAPTURE) return
    await rate.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.screenshot({ path: `${process.env.WOLFPACK_HOME_CAPTURE}-rate-${label}.png`, animations: 'disabled' })
  }
  await captureRate('light')
  await burn.focus()
  await burn.press('ArrowLeft')
  await expect(rate.getByRole('tooltip')).toContainText('Storefront')
  await captureRate('tip')
  await rate.getByRole('button', { name: /^Mobile app/ }).click()
  await expect(burn).toHaveAccessibleName('Tokens used by Mobile app')
  await rate.getByRole('button', { name: 'Day', exact: true }).click()
  await expect(rate).toContainText('Last 24 hours, by the hour')
  await captureRate('one-pack')
  await rate.getByRole('button', { name: /^Mobile app/ }).click()
  await rate.getByRole('button', { name: 'Week', exact: true }).click()
  await rate.getByText('Show the numbers').click()
  await expect(rate.getByRole('row')).toHaveCount(8)
  await rate.getByText('Show the numbers').click()
  await rate.getByRole('button', { name: 'Month', exact: true }).click()
  await page.emulateMedia({ colorScheme: 'dark' })
  await captureRate('dark')
  await page.setViewportSize({ width: 540, height: 980 })
  await expect.poll(() => rate.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await captureRate('narrow')
  await page.setViewportSize({ width: 1360, height: 980 })
  await page.emulateMedia({ colorScheme: 'light' })
  const chart = impact.getByRole('slider')
  await chart.focus()
  await chart.press('ArrowLeft')
  await expect(impact.getByRole('tooltip')).toContainText('helpful')
  await impact.getByRole('button', { name: /Success rate/ }).click()
  await expect(impact.getByText('Daily success rate')).toBeVisible()
  await home.getByRole('button', { name: '14 days' }).click()
  await expect(
    home.getByRole('region', { name: 'Workshop agents and Packs' }).getByText('14 days', { exact: true }),
  ).toBeVisible()
  await impact.getByRole('button', { name: /Wolves helped/ }).click()
  await home.getByRole('button', { name: '7 days' }).click()
  await impact.getByRole('button', { name: /Helpful uses/ }).click()
  const table = home.getByRole('region', { name: 'Workshop agents and Packs' })
  const shot = process.env.WOLFPACK_HOME_CAPTURE
  const evidence = home.getByRole('region', { name: 'Evidence XP' })
  await evidence.getByLabel('Evidence by wolf').selectOption({ label: 'Storefront · Rivet' })
  await expect(evidence.locator('dd')).toHaveText(['3', '3', '1'])
  await expect(evidence.getByRole('listitem')).toContainText('A+Missed it · Checking the result · Unconfirmed')
  await evidence.getByRole('button', { name: 'Refresh evidence' }).click()
  await expect(evidence.locator('dd')).toHaveText(['3', '3', '1'])
  const captureEvidence = async (label: string) => {
    if (!shot) return
    await evidence.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.screenshot({ path: shot + label + '.png', animations: 'disabled' })
  }
  await captureEvidence('-xp')
  await evidence.getByRole('button', { name: 'How grades and XP work' }).click()
  await expect(evidence.getByText('Grades measure evidence.')).toBeVisible()
  await page.setViewportSize({ width: 540, height: 980 })
  await page.emulateMedia({ colorScheme: 'dark' })
  assert.ok(await evidence.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await captureEvidence('-xp-narrow')
  await evidence.getByRole('button', { name: 'How grades and XP work' }).click()
  await page.setViewportSize({ width: 1360, height: 980 })
  await page.emulateMedia({ colorScheme: 'light' })
  const captureDetails = async (label: string) => {
    if (!shot) return
    await table.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.screenshot({ path: `${shot}-${label}.png`, animations: 'disabled' })
  }
  const verifyDetails = async (label: string, name: string) => {
    const row = table.locator('details').filter({ has: page.locator('summary').filter({ hasText: name }) })
    await row.locator('summary').click()
    const lines = row.locator('div > p, div > button')
    await expect(lines.first()).toBeVisible()
    await expect(lines.locator('svg[aria-hidden="true"]')).toHaveCount(await lines.count())
    assert.ok(
      await lines.evaluateAll((items) =>
        items.every((item) => {
          const icons = item.querySelectorAll('svg')
          return icons.length === 1 && icons[0].getBoundingClientRect().width > 0
        }),
      ),
    )
    await captureDetails(label)
  }
  await table.getByRole('button', { name: /Packs 2/ }).click()
  await expect(table.getByText('Storefront', { exact: true })).toBeVisible()
  await verifyDetails('packs', 'Storefront')
  await expect(table.getByText(/83 helpful uses/)).toBeVisible()
  await table.getByRole('button', { name: /Crew / }).click()
  await verifyDetails('crew', 'Dexter')
  await expect(table.getByText('3 reported misses')).toBeVisible()
  await expect(table.getByRole('button', { name: 'Open Dexter’s chat' })).toBeVisible()
  await verifyDetails('agents', 'Sage')
  await page.setViewportSize({ width: 540, height: 980 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await captureDetails('crew-narrow')
  await table.locator('details[open] summary').first().click()
  await table.locator('details[open] summary').first().click()
  await page.setViewportSize({ width: 1360, height: 980 })
  await page.emulateMedia({ colorScheme: 'light' })
  await home.getByRole('button', { name: 'Latest', exact: true }).click()
  await expect(home.getByText('Release checks are green again')).toBeVisible()
  await home.getByRole('button', { name: 'Highlights', exact: true }).click()
  await expect(home.getByText('Agents say this worked 4 of 5 times.')).toBeVisible()
  await page.evaluate(() => window.wolfpack.command('workshopAlpha', {}))
  await expect(home.getByRole('button', { name: 'Set up a Pack' })).toBeVisible()
  db = new DatabaseSync(dbPath, { timeout: 5000 })
  db.prepare("update tasks set state='waiting_for_input' where id=?").run(question)
  const call = home.getByRole('region', { name: 'Needs you' })
  await expect(call.getByText('Which week should the crew report cover?')).toBeVisible({
    timeout: 15_000,
  })
  await home.evaluate((el) => (el.parentElement!.scrollTop = 0))
  await page.waitForTimeout(1600)
  for (const [name, colorScheme, width] of [
    ['light', 'light', 1360],
    ['dark', 'dark', 1360],
    ['medium', 'light', 1160],
    ['narrow', 'dark', 640],
  ] as const) {
    await page.emulateMedia({ colorScheme })
    await page.setViewportSize({ width, height: 980 })
    await page.waitForTimeout(400)
    if (shot) await page.screenshot({ path: `${shot}-${name}.png` })
    if (shot) {
      await rate.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await page.screenshot({ path: `${shot}-rate-${name}.png` })
      await home.evaluate((el) => (el.parentElement!.scrollTop = 0))
    }
    assert.ok(
      await home.evaluate((el) => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth),
      name + ' has no sideways scroll',
    )
  }
  await page.setViewportSize({ width: 1360, height: 980 })
  await home.getByRole('button', { name: 'Mark all 3 read' }).click()
  await expect.poll(() => db!.prepare('select count(*) n from inbox_reviewed').get()?.n).toBe(3)
  await call.getByRole('button', { name: 'Last week' }).click()
  await expect.poll(() => db!.prepare('select state from cards where task=?').get(question)?.state).toBe('submitted')
  await expect(call.getByRole('heading', { name: 'Nothing needs you' })).toBeVisible({ timeout: 8000 })
  await home.getByRole('textbox', { name: 'What are your agents getting wrong?' }).fill('They say done too early')
  await home.getByRole('button', { name: 'Fix it', exact: true }).click()
  await expect(home.getByRole('list', { name: 'Your fixes' })).toContainText('On it: They say done too early')
  const wrong = home.getByRole('region', { name: 'Still going wrong' })
  await expect(wrong.getByText(/never started again/)).toHaveCount(0)
  const automatic = wrong.getByRole('listitem').filter({ hasText: 'Bug reports bury the broken screen' })
  await expect(automatic.getByText('The Workshop is on it')).toBeVisible()
  await expect(automatic.getByRole('button', { name: 'Watch' })).toBeVisible()
  if (shot) await page.screenshot({ path: `${shot}-pressed.png` })
  await evidence.getByRole('button', { name: 'Rate recent replies from Rivet' }).click()
  const inspector = page.getByRole('region', { name: 'Agent blueprints' })
  const reviews = inspector.getByRole('region', { name: 'Rate recent replies' })
  await expect(reviews).toContainText('I could not confirm the release.')
  const reason = reviews.getByRole('combobox', { name: /What mattered most/ })
  await expect(reason).toHaveValue('verification')
  await reason.selectOption('clarity')
  await expect(reason).toHaveValue('clarity')
  if (shot) await page.screenshot({ path: shot + '-tuner-reason.png' })
  await reason.selectOption('verification')
  await expect(reason).toHaveValue('verification')
  await inspector.getByRole('button', { name: 'Workshop', exact: true }).click()
  await expect(evidence.locator('dd')).toHaveText(['3', '3', '1'])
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
  await page
    .getByRole('complementary', { name: 'Pack sidebar' })
    .getByRole('button', { name: 'Chat with Rivet', exact: true })
    .click()
  const entry = page.locator('.transcript .entry').filter({ hasText: 'I could not confirm the release.' })
  await entry.hover()
  const saved = new DatabaseSync(storeDb, { readOnly: true })
  try {
    const focus = () =>
      saved
        .prepare("select json_extract(evidence,'$.feedbackFocus') reason from reply_feedback where event=?")
        .get(reply)?.reason
    await entry.getByRole('button', { name: 'Change reason · Checking the result' }).click()
    await page.getByRole('menuitem', { name: 'Remove reason' }).click()
    await expect.poll(focus).toBeNull()
    await entry.getByRole('button', { name: 'Change feedback · Missed it' }).click()
    await page.getByRole('menuitem', { name: 'Remove feedback' }).click()
    await expect.poll(focus).toBeUndefined()
    await entry.getByRole('button', { name: 'Give feedback on this reply' }).click()
    await page.getByRole('menuitemradio', { name: 'Nailed it' }).click()
    await entry.getByRole('button', { name: 'Add a feedback reason' }).click()
    if (shot) await page.screenshot({ path: shot + '-reason.png' })
    await page.getByRole('menuitemradio', { name: 'Answer accuracy' }).click()
    await expect.poll(focus).toBe('accuracy')
    await expect(entry.getByRole('button', { name: 'Change reason · Answer accuracy' })).toBeVisible()
  } finally {
    saved.close()
  }
  console.log(
    'PASS the Workshop shows a corrected lesson, answers a question, starts fixes, automatically retries stalled work, searches every lesson, and other Packs keep their dashboard',
  )
} finally {
  db?.close()
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
