// Drives the Pull requests view in the built desktop with 160 seeded pull requests, in a disposable Pack.
// Nothing here reaches GitHub: the repositories do not exist and a trigger holds every poll.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { finishBehaviorDecision, setCare } from '../runtime/apps/watch-care.ts'
import { Pack } from '../runtime/store.ts'

const seedOnly = process.argv.includes('--shots')
// A model that never answers keeps the seeded repairs running for as long as the proof looks at them.
const model = createServer((request, response) => {
  if (request.url === '/api/tags')
    return void response.end(JSON.stringify({ models: [{ name: 'fixture', model: 'fixture', details: {} }] }))
  if (request.url === '/api/show')
    return void response.end(JSON.stringify({ capabilities: ['completion', 'tools'], model_info: {}, details: {} }))
})
await new Promise<void>((done) => model.listen(0, '127.0.0.1', done))
const address = model.address() as { port: number }

const profile = mkdtempSync(join(tmpdir(), 'pull-requests-'))
const packId = randomUUID()
const pack = new Pack(join(profile, 'packs'), packId, 'Pull request desk')
const provider = { provider: 'ollama' as const, model: 'fixture' }
const threads = ['Rowan', 'Tally', 'Scout'].map((name) =>
  pack.agent(name, 'Looks after pull requests', name[0], provider),
)
const owner = (thread: string): string => pack.one('select owner from threads where id=?', thread).owner
pack.run("update kit_preferences set search_mode='manual'")
const refused = threads[1]
const later = Date.now() + 6 * 3600_000
const head = 'a10dc31'.padEnd(40, '0')
const policy = (checks: object[], extra = {}) => ({
  base: 'main',
  head,
  complete: true,
  checkedAt: Date.now(),
  checks,
  workflows: [],
  ...extra,
})
const passed = {
  ci: 'SUCCESS',
  checks: [
    { name: 'test', state: 'SUCCESS' },
    { name: 'lint', state: 'SUCCESS' },
  ],
  requiredChecks: policy([{ name: 'test', state: 'SUCCESS' }]),
}
const broken = {
  ci: 'FAILURE',
  failed: ['test'],
  checks: [
    { name: 'lint', state: 'SUCCESS' },
    { name: 'build', state: 'IN_PROGRESS' },
    { name: 'test', state: 'FAILURE' },
  ],
  requiredChecks: policy([
    {
      name: 'test',
      state: 'FAILURE',
      failedSteps: ['Run unit tests'],
      url: 'https://github.com/example/storefront/actions/runs/9001/job/77',
    },
  ]),
}
let count = 0
const subjects = [
  'Retry interrupted uploads',
  'Show the refund reason on receipts',
  'Keep the cart when a session expires',
  'Speed up the order search',
  'Move invoices to the new template',
  'Stop double emails after a refund',
  'Explain a declined card in plain words',
  'Add keyboard shortcuts to the inbox',
  'Cache the exchange rates for an hour',
  'Read the address book in batches',
]
const add = (
  snapshot: object,
  options: { title?: string; care?: boolean; status?: string; by?: number; repository?: string } = {},
) => {
  const id = randomUUID(),
    number = 1201 + count,
    thread = threads[options.by ?? count % 3],
    repository = options.repository ?? (count % 8 > 4 ? 'example/console' : 'example/storefront')
  const state = {
    kind: 'pull_request',
    state: 'OPEN',
    title: options.title ?? subjects[count % subjects.length],
    head,
    baseBranch: 'main',
    labels: [],
    assignees: [],
    linked: [],
    failed: [],
    comments: 2,
    reviews: 1,
    threads: 0,
    review: 'APPROVED',
    mergeable: 'MERGEABLE',
    draft: false,
    ...snapshot,
  }
  count++
  pack.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at) values(?,?,?,?,?,?,'[]',?,?,?,?)`,
    id,
    owner(thread),
    thread,
    repository,
    number,
    `https://github.com/${repository}/pull/${number}`,
    JSON.stringify(state),
    options.status ?? 'watching',
    Date.now() - count * 60_000,
    later,
  )
  if (options.care)
    pack.run(
      "insert into watch_care(watch,disposition,note,next_work,signature) values(?,'waiting','The last run failed the same way.',?,'seen')",
      id,
      'mergeable' in snapshot ? 0 : later + count * 60_000,
    )
  return {
    id,
    number,
    state,
    row: () =>
      pack.one('select w.*,m.consent from github_watches w left join watch_merge m on m.watch=w.id where w.id=?', id),
  }
}
const job = (watch: ReturnType<typeof add>) => {
  pack.tx(() => setCare(pack, watch.row(), watch.state, true))
  return pack.one('select t.* from watch_care c join tasks t on t.id=c.task where c.watch=?', watch.id)
}

const landed = Array.from({ length: 12 }, () => add({ ...passed, state: 'MERGED' }, { status: 'finished' }))
const waiting = Array.from({ length: 128 }, (_, i) =>
  add(
    i % 4 === 0
      ? broken
      : i % 4 === 1
        ? { ...passed, mergeable: 'CONFLICTING' }
        : i % 4 === 2
          ? { ...passed, threads: 2, review: 'CHANGES_REQUESTED' }
          : { ...passed, ci: 'PENDING', requiredChecks: policy([{ name: 'test', state: 'IN_PROGRESS' }]) },
    { care: true },
  ),
)
const ready = [add(passed, { care: true }), add(passed, { care: true }), add(passed)]
const merging = add(passed, { care: true })
pack.run(
  "insert into watch_merge(watch,consent,base,detail) values(?,'seeded','main','Checking merge conditions')",
  merging.id,
)
const fixing = Array.from({ length: 8 }, () => add(broken))
for (const watch of fixing) job(watch)
const orphan = add(broken, { title: 'Round totals the same way on every page' })
const outside = add(
  {
    ...passed,
    threads: 1,
    openThreads: [
      {
        id: 'T1',
        path: '.github/workflows/release.yml',
        url: 'https://github.com/example/storefront/pull/1#discussion_r1',
        activity: 'x',
        reviewer: false,
        disposition: 'access',
      },
    ],
  },
  {
    care: true,
    title: 'Publish release notes with each deploy and keep the older ones linked',
    repository: 'example/storefront',
  },
)
const paused = add(broken, { title: 'Drop the old export format', status: 'paused' })
const held = add(
  {
    ...passed,
    reviewers: { Sentinel: { open: null, links: [] } },
    requiredChecks: policy([{ name: 'test', state: 'SUCCESS' }], {
      workflowApprovals: {
        complete: true,
        runs: [
          {
            name: 'Review: Sentinel',
            url: 'https://github.com/example/storefront/actions/runs/103',
            approval: true,
            sentinelReview: true,
          },
        ],
      },
    }),
  },
  { care: true, title: 'Let support refund a partial order' },
)
const asked = add(broken, { title: 'Charge tax by delivery address' })
const task = job(asked)
const question =
  'Orders already paid keep their old tax. Should a changed address after payment refund the difference, or leave the order as it is?'
pack.run("update watch_care set disposition='needs_decision',note=? where task=?", question, task.id)
pack.tx(() => finishBehaviorDecision(pack, pack.one('select * from tasks where id=?', task.id)))
const onHold = Array.from({ length: 3 }, () => add({ ...passed, mergeable: 'CONFLICTING' }))
for (const watch of onHold) {
  const { id } = job(watch)
  pack.run("update watch_care set disposition='waiting',note='Not merged.' where task=?", id)
  pack.run("update watch_repair_rounds set missing='person',dependency='Design review by Sam' where task=?", id)
  pack.run("update tasks set state='completed' where id=?", id)
}
pack.run(
  'insert into watch_subscribers values(?,?)',
  orphan.id,
  threads.find((thread) => thread !== orphan.row().thread)!,
)
pack.run(
  `create trigger hold_checks after update of next_at on github_watches when new.next_at<${later} begin update github_watches set next_at=${later} where id=new.id; end`,
)
pack.run(`update github_watches set next_at=${later}`)
pack.db.close()

const output = resolve('.proof/pull-requests')
mkdirSync(output, { recursive: true })
const electron = await _electron.launch({
  args: [resolve('.')],
  env: {
    HOME: process.env.HOME!,
    PATH: process.env.PATH!,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_TEST_WINDOW: 'hidden',
    WOLFPACK_NODE: process.execPath,
    WOLFPACK_OLLAMA_URL: 'http://127.0.0.1:' + address.port,
  },
})
const db = new DatabaseSync(join(profile, 'packs', packId, 'state.sqlite'))
db.exec('pragma busy_timeout=5000')
const read = (sql: string, ...args: string[]) => db.prepare(sql).get(...args) as Record<string, any> | undefined
const eventually = (value: () => unknown, expected: unknown) =>
  expect.poll(value, { timeout: 20_000 }).toEqual(expected)
try {
  const page = await electron.firstWindow()
  await page
    .getByRole('button', { name: /Pull request desk/ })
    .first()
    .click()
  await page.getByRole('button', { name: 'Workspace tools', exact: true }).click()
  await page.getByRole('button', { name: 'Pull requests', exact: true }).click()
  const screen = page.getByRole('region', { name: 'Pull requests', exact: true })
  const group = (name: string) => screen.getByRole('region', { name, exact: true })
  const row = (watch: { id: string }) => screen.locator('#pull-' + watch.id)
  const shoot = async (name: string) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(output, `${name}-${colorScheme}.png`) })
    }
  }
  const button = (name: string, watch: { number: number }) =>
    screen.getByRole('button', { name: `${name} #${watch.number}`, exact: true })

  await expect(group('Needs you').getByRole('listitem')).toHaveCount(8)
  await expect(page.locator('.page-title')).toHaveText('Pull requests')
  await expect(page.locator('.workspace-link[aria-current=page]')).toHaveText('Pull requests')
  await expect(row(outside).getByRole('link', { name: 'Open comment' })).toBeVisible()
  await expect(screen.getByRole('navigation', { name: 'Summary' })).toHaveText(
    '8 need you8 being fixed4 ready to merge',
  )
  for (const name of [
    'Being fixed',
    'Not fixed yet',
    'Waiting on checks or reviewers',
    'Ready to merge',
    'Recently landed',
  ])
    await expect(group(name)).toBeVisible()
  await expect(row(onHold[0])).toContainText('Conflicts with main. On hold: Design review by Sam')
  await expect(group('Needs you').getByRole('button', { name: /^Fix all/ })).toHaveCount(0)
  await shoot('overview')
  await group('Ready to merge').scrollIntoViewIfNeeded()
  await shoot('ready')
  await expect(
    group('Not fixed yet').getByRole('button', { name: 'Fix all 32: The test check failed', exact: true }),
  ).toBeVisible()
  await group('Not fixed yet').scrollIntoViewIfNeeded()
  await shoot('waiting')
  await screen.getByRole('button', { name: `#${orphan.number} ${orphan.state.title}`, exact: true }).click()
  await expect(row(orphan)).toContainText('Run unit tests')
  await row(orphan).scrollIntoViewIfNeeded()
  await shoot('details')
  if (seedOnly) throw Error('Screenshots only')

  await row(orphan).getByRole('button', { name: 'Stop following', exact: true }).click()
  await expect(row(orphan)).toContainText('no longer follows this pull request')
  assert.equal(read('select 1 from watch_subscribers where watch=?', orphan.id), undefined)
  await button('Fix it', orphan).click()
  await expect(row(orphan)).toContainText('Fix started')
  await eventually(() => !!read('select 1 from watch_care where watch=?', orphan.id), true)

  await button('Answer', asked).click()
  await screen.getByLabel(question).fill('Leave the order as it is.')
  await shoot('answer')
  await screen.getByRole('button', { name: 'Send answer', exact: true }).click()
  await expect(row(asked)).toContainText('Answer sent')
  await eventually(() => read('select c.state from cards c where c.task=?', task.id)?.state, 'submitted')

  await button('Approve run', held).click()
  await expect(row(held)).toHaveAttribute('data-press', 'failed', { timeout: 60_000 })
  await expect(row(held)).toContainText('This Pack has no project folder yet')
  await button('Choose project folder', held).click()
  await expect(page.getByLabel('Choose homebase folder')).toBeVisible()
  await page.getByRole('button', { name: 'Pull requests', exact: true }).click()
  await button('Approve run', held).click()
  await expect(button('Choose project folder', held)).toBeVisible()
  assert.equal(read("select 1 from watch_events where stamp like 'sentinel-approval:%'"), undefined)
  await button('Resume', paused).click()
  await eventually(() => read('select status from github_watches where id=?', paused.id)!.status, 'watching')
  await shoot('failed')

  await button('Merge', ready[2]).click()
  await expect(row(ready[2])).toContainText('Merge requested')
  assert.equal(read('select base from watch_merge where watch=?', ready[2].id)!.base, 'main')
  db.prepare(
    "update github_watches set status='finished',snapshot=json_set(snapshot,'$.state','MERGED') where id=?",
  ).run(ready[2].id)
  await expect(group('Ready to merge').locator('#pull-' + ready[2].id)).toContainText('· Merged', { timeout: 20_000 })
  await row(ready[2]).scrollIntoViewIfNeeded()
  await shoot('merged')

  const search = screen.getByLabel('Find a pull request')
  const typed = Date.now()
  await search.fill('exchange rates')
  await expect(screen.getByRole('listitem').first()).toContainText('Cache the exchange rates')
  const took = Date.now() - typed
  assert.ok(took < 1500, 'search took ' + took + 'ms')
  await search.fill('')
  await screen.getByLabel('Repository').selectOption('example/console')
  await expect(screen.locator('.pr-list')).not.toContainText(['storefront'])
  await screen.getByLabel('Repository').selectOption('')

  const conflicts = waiting.filter((_, i) => i % 4 === 1)
  const inRepo = 'example/storefront'
  const wanted = conflicts.filter(
    (watch) => read('select repository from github_watches where id=?', watch.id)!.repository === inRepo,
  )
  const denied = wanted.filter(
    (watch) => read('select thread from github_watches where id=?', watch.id)!.thread === refused,
  )
  db.prepare("insert into kit_denials values(?,'github.watch')").run(
    read('select owner from threads where id=?', refused)!.owner,
  )
  await screen.getByLabel('Repository').selectOption(inRepo)
  const again = group('Not fixed yet')
  await again.getByRole('button', { name: `Fix all ${wanted.length}: Conflicts with main`, exact: true }).click()
  const progress = again.getByRole('status')
  await expect(progress).toContainText(`${denied.length} could not start`, { timeout: 30_000 })
  await expect(progress).toContainText('waiting their turn')
  await progress.scrollIntoViewIfNeeded()
  await shoot('together')
  const started = (watch: { id: string }) => !!read('select task from watch_care where watch=?', watch.id)!.task
  assert.equal(wanted.filter(started).length, wanted.length - denied.length)
  assert.equal(conflicts.filter(started).length, wanted.length - denied.length)
  const running = read(
    "select max(n) n from (select count(*) n from watch_care c join tasks t on t.id=c.task where t.state='running' group by t.owner)",
  )!.n
  assert.equal(running, 1, 'each agent works on one repair at a time')
  const blocked = again.getByRole('alert')
  await expect(blocked).toHaveCount(1)
  await expect(blocked).toContainText(
    `Tally isn’t allowed to follow pull requests yet · ${denied.length} pull requests`,
  )
  await blocked.getByRole('button', { name: 'Allow and try again', exact: true }).click()
  await expect(blocked).toHaveCount(0)
  await expect(progress).toContainText(`${wanted.length} waiting their turn`)
  assert.equal(read("select 1 from kit_denials where resource='github.watch'"), undefined)
  assert.equal(wanted.filter(started).length, wanted.length)
  await screen.getByLabel('Repository').selectOption('')

  const first = read('select task from watch_care where watch=?', onHold[0].id)!.task
  await button('Fix anyway', onHold[0]).click()
  await expect(row(onHold[0])).toContainText('Fix started')
  assert.notEqual(read('select task from watch_care where watch=?', onHold[0].id)!.task, first)
  await expect(row(onHold[1])).toContainText('On hold: Design review by Sam')

  const stuck = waiting.findLast((watch, i) => i % 4 === 0)!
  await search.fill('#' + stuck.number)
  await button('Fix now', stuck).click()
  await expect(row(stuck)).toContainText('Fix started')
  await eventually(() => !!read('select task from watch_care where watch=?', stuck.id)!.task, true)
  await search.fill('#' + ready[0].number)
  await screen.getByRole('button', { name: `#${ready[0].number} ${ready[0].state.title}`, exact: true }).click()
  const keep = screen.getByRole('switch', { name: 'Keep fixing problems on PR #' + ready[0].number })
  await expect(keep).toBeChecked()
  await keep.click()
  await expect(row(ready[0])).toContainText('now only reports changes')
  assert.equal(read('select 1 from watch_care where watch=?', ready[0].id), undefined)
  await expect(keep).toBeEnabled()
  await keep.click()
  await expect(row(ready[0])).toContainText('now keeps this pull request healthy')
  await shoot('switches')
  await row(ready[0]).getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(row(ready[0])).toContainText('Watch paused.')
  await row(ready[0]).getByRole('button', { name: 'Stop watching', exact: true }).click()
  await eventually(() => read('select status from github_watches where id=?', ready[0].id)!.status, 'stopped')
  await search.fill('')
  await screen.getByLabel('Check pull requests agents look after').selectOption('5')
  await eventually(() => read('select minutes from babysitting_polling')!.minutes, 5)
  await page.setViewportSize({ width: 420, height: 820 })
  await page.keyboard.press('Escape')
  await expect(page.locator('#workspace-tools')).toHaveCount(0)
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
    'the narrow page scrolls sideways',
  )
  const [left, right] = await screen.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect()
    return [left, innerWidth - right]
  })
  assert.ok(right <= left + 8, `the narrow page leaves ${right}px empty on the right`)
  await shoot('narrow')
  console.log(
    `PASS · ${count} pull requests: fix, answer, refused approval, resume, merge to landed, unfollow, try again, go past one hold, search in ${took}ms, filter, fix many together, allow a switched-off agent once, switch fixing off and on, pause, stop, interval.\nScreenshots in ${output}`,
  )
} finally {
  db.close()
  await electron.close()
  model.closeAllConnections()
  model.close()
  rmSync(profile, { recursive: true, force: true })
}
