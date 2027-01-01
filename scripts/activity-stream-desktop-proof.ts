// Runs the Command Center in a throwaway profile while made-up wolves keep working, and checks that the feed shows it.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { setupCommandCenter } from '../runtime/command-center.ts'

const shots = resolve('.build/activity-stream-proof')
mkdirSync(shots, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-activity-stream-'))
const model = { provider: 'ollama', model: 'fixture' } as const

function seed(name: string, icon: string, wolves: string[]) {
  const pack = new Pack(join(profile, 'packs'), randomUUID(), name)
  pack.run('update pack set paused=1,icon=?', icon)
  return {
    pack,
    wolves: wolves.map((wolf) => {
      const thread = pack.agent(wolf, 'Keeps things moving', 'R', model)
      const member = pack.one('select owner from threads where id=?', thread).owner as string
      const task = pack.message(thread, `Look after ${name} today.`)
      const root = pack.one('select root from tasks where id=?', task).root as string
      pack.run("update tasks set state='completed' where id=?", task)
      return { thread, member, task, root }
    }),
  }
}
const cli = seed('Acme CLI', 'GiRocket', ['Porter', 'Nova', 'Flint'])
const shop = seed('Widgets', 'GiCircleForest', ['Sage', 'Bolt'])
const packs = new Set([cli.pack, shop.pack])
const command = setupCommandCenter(join(profile, 'packs'), packs)

type Wolf = (typeof cli)['wolves'][number]
function call(pack: Pack, wolf: Wolf, tool: string, at = Date.now(), outcome = 'ok') {
  const id = randomUUID()
  const finished = outcome === 'running' ? null : at + 400
  pack.run(
    "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome) values(?,'agent',?,'fixture','fixture','fixture',?,?,'Fixture',1,?,?,?)",
    id,
    wolf.member,
    wolf.root,
    tool,
    at,
    finished,
    outcome,
  )
  return () => pack.run("update kit_activity set outcome='ok',finished=? where id=?", Date.now(), id)
}
const tools = [
  'github.issues',
  'github.pull_request',
  'computer.run',
  'github.issue_update',
  'linear-7f.list',
  'slack.post',
  'pages.publish',
  'skills.read',
  'team.consult',
  'sentry.issues',
  'pack.query',
  'github.repository',
  'memory.write',
  'flycode.run',
]
const everyone = [
  ...cli.wolves.map((wolf) => [cli.pack, wolf] as const),
  ...shop.wolves.map((wolf) => [shop.pack, wolf] as const),
]
const start = Date.now() - 30 * 60_000
for (let i = 0; i < 420; i++) {
  const [pack, wolf] = everyone[(i * 7) % everyone.length]
  const at = start + i * 4_200 + Math.sin(i / 14) * 60_000
  if (at < Date.now() - 5_000)
    call(pack, wolf, tools[(i * i + 3 * i) % tools.length], at, i % 37 === 0 ? 'failed' : 'ok')
}

const app = await _electron.launch({
  args: [resolve('.')],
  env: {
    HOME: process.env.HOME!,
    PATH: process.env.PATH!,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_NODE: process.execPath,
    WOLFPACK_TEST_WINDOW: 'hidden',
    CODEX_HOME: join(profile, 'no-account'),
    WOLFPACK_OLLAMA_URL: 'http://127.0.0.1:1',
  },
})
try {
  const page = await app.firstWindow()
  const size = (width: number, height: number) =>
    app.evaluate(({ BrowserWindow }, box) => BrowserWindow.getAllWindows()[0].setContentSize(box.width, box.height), {
      width,
      height,
    })
  // The app's own capture follows its zoom. Playwright's crops the page.
  const shoot = async (name: string) =>
    writeFileSync(
      join(shots, name + '.png'),
      Buffer.from(
        await app.evaluate(async ({ BrowserWindow }) =>
          (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true }))
            .toPNG()
            .toString('base64'),
        ),
        'base64',
      ),
    )
  await size(1500, 940)
  const center = page.getByRole('region', { name: 'Command Center', exact: true })
  const feed = center.getByRole('list', { name: 'What the Packs are doing' })
  const composer = page.locator('main textarea').first()
  await expect(feed.getByRole('listitem').first()).toBeVisible({ timeout: 40_000 })
  await expect(composer).toBeVisible({ timeout: 20_000 })
  console.log('The Command Center opens with the live feed beside Chief’s chat')

  const [porter, nova, flint] = cli.wolves
  const [sage, bolt] = shop.wolves
  const settle = call(cli.pack, porter, 'computer.run', Date.now(), 'running')
  const going = feed.getByRole('listitem').filter({ hasText: 'Porter is running a command' })
  await expect(going).toBeVisible({ timeout: 4_000 })
  settle()
  await expect(feed.getByRole('listitem').filter({ hasText: 'Porter ran a command' }).first()).toBeVisible({
    timeout: 4_000,
  })
  await expect(going).toHaveCount(0)
  console.log('A running tool call appears within seconds and settles in place when it finishes')

  for (let i = 0; i < 5; i++) call(cli.pack, nova, 'github.issues')
  await expect(feed.getByRole('listitem').filter({ hasText: /Nova read GitHub\s*×5/ })).toBeVisible({ timeout: 6_000 })
  console.log('A burst from one wolf counts up in one row')

  cli.pack.event(flint.thread, flint.task, flint.member, 'text', {
    text: 'The release is out and all 214 checks passed.',
  })
  shop.pack.event(sage.thread, sage.task, 'system', 'error', { text: 'The preview server stopped answering.' })
  shop.pack.event(sage.thread, sage.task, 'system', 'outcome', {
    text: 'This job stopped, so Wolfpack started it again.',
    deckResumed: sage.root,
    resumedItself: true,
  })
  call(shop.pack, bolt, 'pages.publish')
  call(cli.pack, porter, 'github.issue_update', Date.now(), 'running')
  call(shop.pack, sage, 'linear-7f.list', Date.now(), 'running')
  cli.pack.event(nova.thread, nova.task, nova.member, 'card', {
    id: randomUUID(),
    text: 'Should the rollout start on Thursday?',
  })
  await expect(feed.getByText('Should the rollout start on Thursday?')).toBeVisible({ timeout: 6_000 })
  await page.waitForTimeout(900)
  await shoot('light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(400)
  await shoot('dark')
  await page.emulateMedia({ colorScheme: 'light' })

  const release = feed.getByRole('listitem').filter({ hasText: 'The release is out' })
  await release.getByRole('button').first().click()
  call(shop.pack, bolt, 'sentry.issues')
  await expect(center.getByRole('button', { name: /^\d+ new$/ })).toBeVisible({ timeout: 5_000 })
  await shoot('open')
  await release.getByRole('button', { name: /^Ask / }).click()
  await expect(composer).toHaveValue(/From the feed: Flint The release is out/)
  console.log('Opening a row holds the feed still, and asking Chief puts that row in the chat')

  await center.getByRole('button', { name: 'Big moments', exact: true }).click()
  await expect(feed.getByText('read GitHub')).toHaveCount(0)
  await center.getByRole('button', { name: 'Everything', exact: true }).click()
  await center.getByRole('button', { name: /Clear the deck/ }).click()
  await expect(page.getByRole('dialog', { name: 'Clear the deck' })).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
  await center.getByRole('button', { name: 'Costs', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Costs' })).toBeVisible()
  await shoot('costs')
  await page.keyboard.press('Escape')

  await size(900, 800)
  await expect(composer).toBeVisible()
  await page.getByRole('button', { name: 'Live', exact: true }).click()
  await expect(feed).toBeVisible()
  await expect(composer).toBeHidden()
  await page.waitForTimeout(700)
  await shoot('narrow')
  console.log('A narrow window switches between the feed and the chat')
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  assert.equal(wide, 0)
} catch (error) {
  await (await app.firstWindow()).screenshot({ path: join(shots, 'failed.png') }).catch(() => {})
  throw error
} finally {
  await app.close()
  for (const pack of packs) pack.db.close()
  if (command.db.isOpen) command.db.close()
  rmSync(profile, { recursive: true, force: true })
}
