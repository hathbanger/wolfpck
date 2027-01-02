import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { defaultBilling } from '../runtime/model-prices.ts'
import { Pack } from '../runtime/store.ts'
import { runRate } from '../runtime/workshop/run-rate.ts'

const day = 86_400_000
const now = Date.now()
const pricing = {
  prices: [{ provider: 'anthropic', model: 'priced', input: 1, cached: 0, output: 0 }],
  billing: defaultBilling,
}
function packs(t: TestContext, ...names: string[]) {
  const base = mkdtempSync(join(tmpdir(), 'run-rate-'))
  const all = names.map((name) => new Pack(base, randomUUID(), name))
  t.after(() => {
    for (const p of all) p.db.close()
    rmSync(base, { recursive: true, force: true })
  })
  return all
}
function use(p: Pack, ago: number, total: number, more: Record<string, string | number | null> = {}) {
  const row = {
    id: randomUUID(),
    at: now - ago * day,
    surface: 'task',
    provider: 'codex-account',
    model: 'm',
    outcome: 'ok',
    input: total,
    total,
    ...more,
  }
  p.run(
    `insert into model_usage(${Object.keys(row)}) values(${Object.keys(row).map(() => '?')})`,
    ...Object.values(row),
  )
}

test('the run rate averages a week across Packs, and leaves older use out', (t) => {
  const [a, b, quiet] = packs(t, 'Storefront', 'Mobile app', 'Quiet')
  use(a, 20, 9_000_000)
  use(a, 6.5, 600, { cached: 500 })
  use(a, 0.5, 200)
  use(b, 3, 600, { cached: 200 })
  const rate = runRate([a, b, quiet, a], new Map(), pricing, now)
  assert.equal(rate.days, 7)
  assert.equal(rate.perDay, 200)
  assert.equal(rate.today, 200)
  assert.equal(rate.cached, 0.5)
  assert.deepEqual(
    rate.packs.map((p) => [p.name, Math.round(p.perDay * 7)]),
    [
      ['Storefront', 800],
      ['Mobile app', 600],
    ],
  )
  assert.equal(rate.money, undefined, 'a subscription has no cost per use')
})

test('with less than a week of use, the average covers only the time since the first use', (t) => {
  const [a] = packs(t, 'New')
  const { graph, ...empty } = runRate([a], new Map(), pricing, now)
  assert.deepEqual(empty, { days: 1, perDay: 0, cached: 0, care: 0, today: 0, packs: [] })
  assert.equal(graph.days.length, 1, 'the graph starts at the first use')
  use(a, 2, 300)
  use(a, 0.1, 100)
  const rate = runRate([a], new Map(), pricing, now)
  assert.ok(Math.abs(rate.days - 2) < 0.001)
  assert.equal(Math.round(rate.perDay), 200)
  const [fresh] = packs(t, 'Fresh')
  use(fresh, 0.01, 50)
  assert.equal(runRate([fresh], new Map(), pricing, now).perDay, 50, 'an hour of use is not stretched to a day')
})

test('pull request care, an Oracle and pay-per-use models each count where they belong', (t) => {
  const [a, oracle] = packs(t, 'Storefront', 'Oracle of Storefront')
  const thread = a.agent('Rivet', 'Builder', 'R', { provider: 'ollama', model: 'fixture' })
  const task = a.message(thread, 'Repair the pull request.')
  a.db.exec('pragma foreign_keys=off')
  a.run("insert into watch_care_jobs(task,watch,feedback) values(?,'fixture','')", task)
  use(a, 6.9, 300, { task })
  use(a, 6, 7_000_000, { provider: 'anthropic', model: 'priced' })
  use(oracle, 1, 700)
  const rate = runRate([a], new Map([[a, oracle]]), pricing, now)
  assert.equal(rate.packs.length, 1)
  assert.ok(Math.abs(rate.packs[0].perDay * rate.days - 7_001_000) < 1)
  assert.ok(Math.abs(rate.care - 300 / 7_001_000) < 1e-9)
  assert.ok(Math.abs(rate.money!.perDay * rate.days - 7) < 1e-6)
  assert.equal(rate.money!.estimated, true)
  use(a, 2, 0, { provider: 'openrouter', cost: 7 })
  assert.ok(Math.abs(runRate([a], new Map(), pricing, now).money!.perDay * rate.days - 14) < 1e-6)
})

test('PR care includes metered work delegated on the same job, once, and excludes other jobs', (t) => {
  const [p] = packs(t, 'Storefront')
  const thread = p.agent('Rivet', 'Builder', 'R', { provider: 'ollama', model: 'fixture' })
  const task = p.message(thread, 'Repair the pull request.')
  const { root } = p.one('select root from tasks where id=?', task)
  const review = p.agent('Quinn', 'Reviewer', 'Q', { provider: 'ollama', model: 'fixture' })
  const { owner } = p.one('select owner from threads where id=?', review)
  const child = p.task(root, owner, review, 'Check the repair.', 'queued', task)
  const other = p.message(thread, 'Summarize the roadmap.', true)
  p.db.exec('pragma foreign_keys=off')
  p.run("insert into watch_care_jobs(task,watch,feedback) values(?,'fixture','')", task)
  p.db.exec('pragma foreign_keys=on')
  use(p, 0.1, 100, { task })
  use(p, 0.1, 200, { task: child, root, provider: 'anthropic', model: 'priced' })
  use(p, 0.1, 300, { task: other })
  const rate = runRate([p], new Map(), pricing, now)
  assert.equal(rate.today, 600)
  assert.equal(rate.care, 0.5)
})

test('the graph adds up each Pack by calendar day and rolling hour, and leaves days before the first use out', (t) => {
  const [a, b, oracle] = packs(t, 'Storefront', 'Mobile app', 'Oracle of Storefront')
  const noon = new Date(2026, 5, 20, 12, 30).getTime()
  const at = (back: number, clock: number) => new Date(2026, 5, 20 - back, clock, 10).getTime()
  use(a, 0, 500, { at: at(3, 0) })
  use(a, 0, 40, { at: at(3, 23) })
  use(oracle, 0, 7, { at: at(3, 12) })
  use(b, 0, 90, { at: at(1, 9) })
  use(a, 0, 11, { at: at(0, 12) })
  use(a, 0, 999, { at: at(-1, 12) })
  const { graph, packs: rows } = runRate([a, b], new Map([[a, oracle]]), pricing, noon)
  assert.deepEqual(graph.days, ['2026-06-17', '2026-06-18', '2026-06-19', '2026-06-20'])
  const row = (name: string) => rows.find((r) => r.name === name)!
  assert.deepEqual(row('Storefront').days, [547, 0, 0, 11])
  assert.deepEqual(row('Mobile app').days, [0, 0, 90, 0])
  assert.equal(graph.hours.length, 24)
  assert.equal(graph.hours.at(-1), noon - 3_600_000)
  assert.equal(row('Storefront').hours.at(-1), 11)
  assert.equal(
    row('Mobile app').hours.reduce((x, y) => x + y),
    0,
    'yesterday at nine is more than 24 hours ago',
  )
})

test('a Pack keeps its colour when another overtakes it, and a quiet week keeps it in the graph', (t) => {
  const all = packs(t, 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven')
  all.forEach((p, i) => use(p, 25 - i, 1000 - i * 100))
  const colours = () => Object.fromEntries(runRate(all, new Map(), pricing, now).packs.map((p) => [p.name, p.colour]))
  const before = colours()
  assert.deepEqual(before, { One: 0, Two: 1, Three: 2, Four: 3, Five: 4, Six: 5, Seven: null })
  use(all[4], 1, 50_000)
  assert.deepEqual(colours(), before)
})

test('the 24 hourly bars cover exactly the rolling day, including use in the oldest partial clock hour', (t) => {
  const [p] = packs(t, 'Storefront')
  const end = Date.UTC(2026, 5, 20, 12, 30)
  use(p, 0, 900, { at: end - day })
  use(p, 0, 100, { at: end - day + 1 })
  use(p, 0, 5, { at: end })
  use(p, 0, 500, { at: end + 1 })
  const rate = runRate([p], new Map(), pricing, end)
  assert.equal(rate.today, 105)
  assert.equal(
    rate.packs[0].hours.reduce((a, b) => a + b, 0),
    rate.today,
  )
  assert.equal(rate.packs[0].hours[0], 100)
  assert.equal(rate.packs[0].hours.at(-1), 5)
})
