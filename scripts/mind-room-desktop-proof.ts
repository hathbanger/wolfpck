import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, type Page } from '@playwright/test'
import { oracleId } from '../runtime/oracle/store.ts'
import { Pack } from '../runtime/store.ts'
import { launchDesktop, tempRoot } from './proof/desktop.ts'

// Opens a Pack's Mind Room, builds a map in it and uses every control. A local stand-in answers for the model.
// Pass a folder to keep the screenshots.
const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })
let failing = false
let slow = 0
const asked: string[] = []
const model = createServer(async (req, res) => {
  if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fixture' }] }))
  if (req.url === '/api/show')
    return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } }))
  let raw = ''
  for await (const part of req) raw += part
  asked.push(raw)
  if (failing) return res.writeHead(400).end(JSON.stringify({ error: { message: 'The model stopped.' } }))
  await new Promise((done) => setTimeout(done, slow))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (delta: object, reason: string | null) =>
    'data: ' + JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n'
  const answer =
    'I’d fight this one. **Public and forever** is the opposite of trusting us with where people walk.\n\nThe part worth keeping is “my hikes last”. A private copy they can download does that, and they can still delete it.'
  res.end(chunk({ role: 'assistant', content: answer }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n')
})
await new Promise<void>((done) => model.listen(0, '127.0.0.1', done))
const profile = tempRoot('wolfpack-mind-room-')
let app: Awaited<ReturnType<typeof launchDesktop>> | undefined
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Trailhead')
try {
  p.agent('Bolt', 'Engineer', 'B', { provider: 'ollama', model: 'fixture' })
  p.run(
    "insert into mcp_connections(id,url,name,namespace,state,created) values(?,'https://mcp.tracker.example/mcp','Tracker','tracker-1','connected',?)",
    randomUUID(),
    Date.now(),
  )
  app = await launchDesktop(profile, {
    WOLFPACK_OLLAMA_URL: 'http://127.0.0.1:' + (model.address() as AddressInfo).port,
  })
  const page: Page = await app.firstWindow()
  // Keeps the link the app would hand to the browser. Nothing opens.
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    Object.assign(globalThis, { opened })
    shell.openExternal = async (url: string) => void opened.push(url)
  })
  const opened = () => app!.evaluate(() => (globalThis as typeof globalThis & { opened: string[] }).opened)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1360, height: 860 })
  const shot = async (name: string) => {
    if (!shots) return
    await page.waitForTimeout(800)
    await page.screenshot({ path: join(shots, name + '.png') })
  }
  const command = (action: string, args: object = {}): Promise<any> =>
    page.evaluate(([name, input]) => (window as any).wolfpack.command(name, input), [
      action,
      { pack: p.id, ...args },
    ] as const)
  const change = (input: object) => command('oracleChange', { change: input })

  await page
    .getByRole('region', { name: 'Packs' })
    .getByRole('button', { name: 'Trailhead' })
    .click({ timeout: 60_000 })
  const link = page.getByRole('button', { name: 'Mind Room', exact: true })
  if (!(await link.isVisible())) await page.locator('#workspace-toggle').click()
  await link.click()

  // The door says what it is and who can open it before anything is switched on.
  await expect(page.getByRole('heading', { name: 'The Mind Room' })).toBeVisible()
  await expect(page.getByText(/terminal could open its file/)).toBeVisible()
  await shot('1-door')
  await page.getByLabel('What’s it called?').fill('Sage')
  await page.getByRole('button', { name: 'Open the room' }).click()
  await expect(page.getByRole('button', { name: 'Draft a first map' })).toBeVisible()
  assert.equal(asked.length, 0, 'opening the room asks no model')
  await shot('2-empty')

  const goal = async (name: string, meaning: string, doneWhen: string) =>
    (await change({ do: 'add_goal', name, meaning, doneWhen })).id as string
  const safe = await goal(
    'Nobody loses what they wrote',
    'Notes survive bad signal and two devices.',
    'No lost-note complaints for a month.',
  )
  const trust = await goal(
    'People trust us with where they’ve been',
    'A walk is private until they say otherwise.',
    'Every shared link can be taken back.',
  )
  const idea = async (name: string, summary: string, needs: [string, string, string][] = []) => {
    const made = await change({ do: 'add', name, summary })
    if (needs.length)
      await change({
        do: 'edit',
        id: made.id,
        revision: made.revision,
        needs: needs.map(([to, level, why]) => ({ goal: to, level, why })),
        addFacts: [{ kind: 'pitfall', text: 'More to build than it looks.' }],
      })
    return made.id as string
  }
  const both = await idea('Keep both versions of a note', 'When two devices disagree, keep both.', [
    [safe, 'essential', 'Sync throws one away today.'],
  ])
  const back = await idea('Links you can take back', 'Switch a shared link off again.', [
    [trust, 'essential', 'Nobody can take one back today.'],
  ])
  const ends = await idea('Hide where walks start and end', 'Trim the route near home.', [
    [trust, 'helps', 'A route can point at a front door.'],
  ])
  const copy = await idea('Your own copy of every hike', 'A download that outlives the app.', [
    [safe, 'nice', 'Only after a note was saved.'],
    [trust, 'helps', 'It shows we don’t hold hikes hostage.'],
  ])
  const chain = await idea('Blockchain for walks', 'Every hike on a public ledger, forever.', [
    [trust, 'none', 'It works against this.'],
  ])
  await change({ do: 'link', id: chain, other: back, kind: 'clashes', why: 'Forever can’t be taken back.' })
  await change({ do: 'link', id: back, other: ends, kind: 'unlocks', why: 'Links get settings.' })
  await change({ do: 'link', id: copy, other: both, kind: 'needs', why: 'A copy is only as good as what was saved.' })
  await change({ do: 'link', id: copy, other: chain, kind: 'together', why: 'Both are about hikes that last.' })

  const bubble = (id: string) => page.locator(`[data-idea="${id}"]`)
  await expect(bubble(chain)).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.mind-idea')).toHaveCount(5)
  await expect(bubble(both)).toHaveAccessibleName(/A goal fails without it/)
  // Ideas are placed by their ID, so check all of them: none may start under a control.
  const box = async (at: ReturnType<typeof page.locator>) => (await at.boundingBox())!
  const controls = await Promise.all(
    ['.mind-name', '.mind-find', '.mind-key', '.mind-zoom'].map((at) => box(page.locator(at))),
  )
  for (const idea of await page.locator('.mind-idea .body, .band-name').all()) {
    const a = await box(idea)
    for (const b of controls)
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y)
  }
  await shot('3-map')

  // A fact from an app the Pack has connected names the site, and opens the item it came from.
  const store = new DatabaseSync(join(profile, 'oracles', oracleId(p), 'state.sqlite'), { timeout: 5000 })
  const source = 'https://tracker.example/trailhead/issue/TRL-15'
  store
    .prepare("insert into oracle_facts(id,idea,kind,text,source,at) values(?,?,'today',?,?,?)")
    .run(randomUUID(), back, 'Two days of work, says the tracker.', source, Date.now())
  store.close()
  await bubble(back).click()
  const linked = page.getByRole('complementary', { name: 'Links you can take back' })
  await linked.getByRole('tab', { name: 'The case' }).click()
  const item = linked.getByRole('link', { name: 'tracker.example' })
  await item.click()
  await expect.poll(opened).toEqual([source])
  await item.scrollIntoViewIfNeeded()
  await shot('source-link')
  await page.keyboard.press('Escape')

  // An idea opens beside the map with its own talk.
  await bubble(chain).click()
  const panel = page.getByRole('complementary', { name: 'Blockchain for walks' })
  await expect(panel).toBeVisible()
  slow = 1500
  await panel.getByRole('button', { name: 'What could kill this?' }).click()
  await expect(panel.getByRole('status')).toHaveText(/Thinking/)
  await expect(bubble(chain)).toHaveAttribute('data-working', 'true', { timeout: 10_000 })
  await shot('4-thinking')
  await expect(panel.getByText('Public and forever')).toBeVisible({ timeout: 30_000 })
  await expect(bubble(chain)).not.toHaveAttribute('data-working', 'true', { timeout: 15_000 })
  slow = 0
  await shot('5-talk')
  assert.equal(p.rows('select 1 from tasks').length, 0, 'the Pack’s own work stays as it was')

  // A failed answer says so and can be asked again.
  failing = true
  await panel.getByRole('textbox', { name: /^Message/ }).fill('And who would pay for it?')
  await page.keyboard.press('Enter')
  const again = panel.getByRole('button', { name: 'Ask again' })
  await expect(again).toBeVisible({ timeout: 60_000 })
  await shot('6-failed')
  failing = false
  await again.click()
  await expect(panel.getByText('Public and forever')).toHaveCount(2, { timeout: 30_000 })

  // The case: weigh it, reword it, kill it with a reason, and take that back in one click.
  await panel.getByRole('tab', { name: 'The case' }).click()
  await expect(panel.getByText('It works against this.')).toBeVisible()
  await shot('7-case')
  await panel.getByLabel('Nobody loses what they wrote').selectOption('nice')
  await expect(bubble(chain)).toHaveAccessibleName(/Nice to have/, { timeout: 15_000 })
  await panel.getByRole('button', { name: 'Reword it' }).click()
  await panel.getByLabel('Name').fill('A public ledger of walks')
  await panel.getByRole('button', { name: 'Save' }).click()
  await expect(bubble(chain)).toHaveAccessibleName(/A public ledger of walks/, { timeout: 15_000 })
  const renamed = page.getByRole('complementary', { name: 'A public ledger of walks' })
  await renamed.getByRole('button', { name: 'Kill it…' }).click()
  await renamed.getByLabel('Why does it die?').fill('Nobody can take a hike back')
  await renamed.getByRole('button', { name: 'Kill it', exact: true }).click()
  await expect(bubble(chain)).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByText('1 killed')).toBeVisible()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(bubble(chain)).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Escape')
  await expect(renamed).toHaveCount(0)

  // Dragging an idea to the goals makes a goal need it, and Undo puts it back.
  await page.waitForTimeout(900)
  const from = (await bubble(copy).locator('.body').boundingBox())!
  const goals = (await page.locator('.mind-goal').first().boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(goals.x + goals.width / 2, goals.y + goals.height + 30, { steps: 12 })
  await page.mouse.up()
  await expect(bubble(copy)).toHaveAccessibleName(/A goal fails without it/, { timeout: 15_000 })
  await shot('8-moved')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(bubble(copy)).toHaveAccessibleName(/Helps a lot/, { timeout: 15_000 })
  const why = (await command('oracleIdea', { id: copy })).needs.find((need: any) => need.goal === trust).why
  assert.equal(why, 'It shows we don’t hold hikes hostage.', 'Undo brings the reason back too')

  // Goals wait for the owner.
  await page.getByRole('button', { name: /^Goal: Nobody loses/ }).click()
  await page.getByRole('button', { name: 'Yes, that’s my goal' }).click()
  await expect(page.getByRole('button', { name: /^Goal: Nobody loses.*Confirmed by you/ })).toBeVisible({
    timeout: 15_000,
  })
  await shot('9-goal')
  await page.keyboard.press('Escape')

  // The keyboard reaches everything the mouse does.
  await bubble(both).focus()
  await page.keyboard.press('ArrowRight')
  await expect(bubble(both)).not.toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('.mind-panel')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('/')
  await page.keyboard.type('take back')
  await expect(page.locator('.mind-idea[data-dim]')).toHaveCount(4)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: 'Links you can take back' })).toBeVisible()
  await page.keyboard.press('Escape')

  // A thought goes to the strategist.
  await page.getByLabel('What if we').fill('let people hike together?')
  await page.getByRole('button', { name: 'Think about it' }).click()
  const talk = page.getByRole('complementary', { name: 'Sage' })
  await expect(talk.getByText('What if we let people hike together?')).toBeVisible()
  await expect(talk.getByText('Public and forever')).toBeVisible({ timeout: 30_000 })
  await shot('10-strategist')

  // A dark palette, a narrow window, and an idea and a goal in view.
  await page.keyboard.press('Escape')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('dark-map')
  await bubble(back).click()
  await shot('dark-idea')
  const name = bubble(back).locator('text').first()
  assert.ok((await name.boundingBox())!.height >= 11, 'names stay readable beside a panel')
  await page.setViewportSize({ width: 900, height: 700 })
  await expect(page.getByRole('complementary', { name: 'Links you can take back' })).toBeVisible()
  await shot('dark-narrow')
  const bottom = async (at: string) => page.locator(at).evaluate((el) => el.getBoundingClientRect().bottom)
  assert.equal(await bottom('.mind-panel'), await bottom('.mind-floor'), 'a panel fills a narrow window')
  // The Workspace menu lies over every page in a window this narrow, so look without it as well.
  await page.getByRole('button', { name: 'Close workspace drawer' }).click()
  await expect(page.getByRole('complementary', { name: 'Links you can take back' })).toBeVisible()
  await shot('dark-narrow-no-menu')
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.emulateMedia({ colorScheme: 'light' })

  // Every background shows at once, the map works on it, and only the moving ones move.
  await page.keyboard.press('Escape')
  const looks = page.getByRole('group', { name: 'Backgrounds' })
  const still = (kind: string) =>
    page.evaluate(async (on) => {
      const canvas = document.querySelector<HTMLCanvasElement>(`.mind-map .mind-backdrop[data-kind='${on}'] canvas`)!
      const before = canvas.toDataURL()
      await new Promise((done) => setTimeout(done, 1500))
      return canvas.toDataURL() === before
    }, kind)
  for (const [label, kind] of [
    ['Paper', 'paper'],
    ['Chalkboard', 'chalkboard'],
    ['Drafting table', 'drafting'],
    ['Night sky', 'night'],
    ['Mind sphere', 'sphere'],
    ['Ink in water', 'ink'],
  ] as const) {
    if (!(await looks.isVisible())) await page.getByRole('button', { name: 'Background', exact: true }).click()
    await looks.getByRole('button', { name: label }).click()
    await expect(looks.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator(`.mind-map .mind-backdrop[data-kind='${kind}']`)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(looks).toBeHidden()
    await shot('look-' + kind)
    if (['chalkboard', 'night', 'sphere'].includes(kind))
      assert.equal(
        await page
          .locator(".mind-link[data-kind='clashes'] .line")
          .first()
          .evaluate((line) => getComputedStyle(line).stroke),
        'rgb(240, 168, 120)',
        'a clash stands out on the dark ' + kind,
      )
    if (kind === 'chalkboard') assert.ok(await still(kind), 'the board stands still')
    if (!['night', 'sphere', 'ink'].includes(kind)) continue
    assert.equal(await still(kind), false, kind + ' moves')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(300)
    assert.ok(await still(kind), kind + ' stands still for someone who asked for less motion')
    await page.emulateMedia({ reducedMotion: null })
    const hide = (hidden: boolean) =>
      page.evaluate((value) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => value })
        document.dispatchEvent(new Event('visibilitychange'))
      }, hidden)
    await hide(true)
    assert.ok(await still(kind), kind + ' stops while the window is hidden')
    await hide(false)
  }
  assert.equal((await command('oracleSetting')).backdrop, 'ink')
  await page.getByRole('button', { name: 'Background', exact: true }).click()
  await looks.getByRole('button', { name: 'Plain' }).click()
  await expect(page.locator('.mind-map .mind-backdrop')).toHaveCount(0)
  await page.keyboard.press('Escape')

  // 300 ideas still fit.
  for (let at = 0; at < 295; at++) await change({ do: 'add', name: 'Idea number ' + at, summary: 'One of many' })
  await page.keyboard.press('Escape')
  await expect(page.locator('.mind-idea')).toHaveCount(300, { timeout: 30_000 })
  await shot('11-three-hundred')

  await page.locator('.mind-name').click()
  await page.getByRole('button', { name: 'Switch it off' }).click()
  await expect(page.getByRole('button', { name: 'Switch it back on' })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Switch it back on' }).click()
  await expect(page.locator('.mind-idea')).toHaveCount(300, { timeout: 30_000 })
  assert.deepEqual(errors, [])
  console.log('The Mind Room opens, talks, moves, undoes and closes')
} finally {
  await app?.close().catch(() => {})
  p.db.close()
  model.close()
  rmSync(profile, { recursive: true, force: true })
}
