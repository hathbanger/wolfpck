import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { DependencyWatches, aegisThread } from '../runtime/workshop/dependency-watches.ts'

test('partial registry and advisory outages retain last-good fields without hiding healthy changes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aegis-dependency-freshness-'))
  let workshop = createWorkshop(dir, new Set(), developmentCheckout)
  installReviews(workshop)
  const id = workshop.id
  const thread = aegisThread(workshop)!
  t.after(() => { workshop.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const stale = { id: 'TEST-STALE', source: 'https://example.test/first/advisory' }
  const healthy = { id: 'TEST-HEALTHY', source: 'https://example.test/second/advisory' }
  let first = { latest: '2.0.0', advisories: [stale] as typeof stale[] | null }
  let fullTimeout = false
  let issue = ''
  let second: typeof healthy[] = []
  const make = () => new DependencyWatches(async (_packs, checked) => ({
    checked, coverage: [], items: [
      { key: 'first', title: 'first', packs: ['Workshop'], state: fullTimeout ? null : first,
        evidence: 'https://example.test/first', ...(issue && { issue }) },
      { key: 'second', title: 'second', packs: ['Workshop'], state: { latest: '1.0.0', advisories: second },
        evidence: 'https://example.test/second' },
    ],
  }))
  let watch = make()
  const scan = (now: number) => watch.scan(workshop, new Set([workshop]), true, now)
  const item = () => watch.items(workshop, 'first').items[0]
  const tasks = () => workshop.rows('select input from tasks where thread=? order by rowid', thread)

  await scan(100)
  assert.equal(watch.state(workshop).counts.advisories, 1)
  assert.equal(tasks().length, 0)

  first = { latest: '2.0.0', advisories: null }
  issue = 'Advisory lookup: timeout'
  await scan(200)
  assert.equal(watch.state(workshop).counts.advisories, 1)
  assert.deepEqual(item().state, { latest: '2.0.0', advisories: [stale] })
  assert.deepEqual(item().freshness, {
    latest: { checked: 200, stale: false }, advisories: { checked: 100, stale: true },
  })
  assert.match(item().issue!, /timeout/)
  assert.equal(tasks().length, 0)

  workshop.db.close()
  workshop = new Pack(dir, id)
  watch = make()
  fullTimeout = true
  issue = 'Registry lookup: timeout'
  second = [healthy]
  await scan(300)
  assert.equal(watch.state(workshop).counts.advisories, 2)
  assert.deepEqual(item().state, { latest: '2.0.0', advisories: [stale] })
  assert.deepEqual(item().freshness, {
    latest: { checked: 200, stale: true }, advisories: { checked: 100, stale: true },
  })
  assert.equal(tasks().length, 1)
  assert.match(tasks()[0].input, /TEST-HEALTHY/)
  assert.doesNotMatch(tasks()[0].input, /TEST-STALE/)

  fullTimeout = false
  first = { latest: '2.0.0', advisories: [stale] }
  issue = ''
  await scan(400)
  assert.deepEqual(item().freshness, {
    latest: { checked: 400, stale: false }, advisories: { checked: 400, stale: false },
  })
  assert.equal(watch.state(workshop).counts.unknown, 0)
  assert.equal(tasks().length, 1)

  first = { latest: '2.0.0', advisories: [] }
  await scan(500)
  assert.equal(watch.state(workshop).counts.advisories, 1)
  assert.deepEqual(item().state, { latest: '2.0.0', advisories: [] })
  assert.equal(tasks().length, 2)
  await scan(600)
  assert.equal(tasks().length, 2)
})

for (const legacy of [false, true]) test(`Cargo without stable releases retains persisted advisories (legacy: ${legacy})`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aegis-cargo-freshness-'))
  let workshop = createWorkshop(dir, new Set(), developmentCheckout)
  installReviews(workshop)
  const id = workshop.id
  const thread = aegisThread(workshop)!
  t.after(() => { workshop.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const advisory = { id: 'TEST-CARGO', source: 'https://example.test/cargo/advisory' }
  let state: { latest?: string | null; advisories: typeof advisory[] | null } | null = { latest: null, advisories: [advisory] }
  let issue = ''
  const make = () => new DependencyWatches(async (_packs, checked) => ({
    checked, coverage: [], items: [{ key: 'cargo', title: 'prerelease-only crate', packs: ['Workshop'],
      state, evidence: 'https://example.test/cargo', ...(issue && { issue }) }],
  }))
  let watch = make()
  const scan = (now: number) => watch.scan(workshop, new Set([workshop]), true, now)
  const item = () => watch.items(workshop, 'prerelease-only').items[0]
  const wakes = () => workshop.one('select count(*) n from tasks where thread=?', thread).n

  await scan(100)
  if (legacy) workshop.run(`update workshop_dependency_watch set inventory=json_remove(inventory,'$[0].state.latest','$[0].freshness') where id=1`)
  workshop.db.close()
  workshop = new Pack(dir, id)
  watch = make()
  state = null
  issue = 'Registry and advisory lookup: timeout'
  await scan(200)
  assert.equal(watch.state(workshop).counts.advisories, 1)
  assert.deepEqual(item().state, legacy ? { advisories: [advisory] } : { latest: null, advisories: [advisory] })
  assert.deepEqual(item().freshness, {
    latest: { checked: legacy ? null : 100, stale: true }, advisories: { checked: 100, stale: true },
  })
  assert.equal(wakes(), 0)

  state = { latest: undefined, advisories: [advisory] }
  issue = 'Registry lookup: timeout'
  await scan(300)
  assert.deepEqual(item().freshness, {
    latest: { checked: legacy ? null : 100, stale: true }, advisories: { checked: 300, stale: false },
  })
  assert.equal(wakes(), 0)

  state = { latest: null, advisories: [advisory] }
  issue = ''
  await scan(400)
  assert.deepEqual(item().freshness, {
    latest: { checked: 400, stale: false }, advisories: { checked: 400, stale: false },
  })
  assert.equal(wakes(), 0)
  state = { latest: null, advisories: [] }
  await scan(500)
  assert.equal(watch.state(workshop).counts.advisories, 0)
  await scan(600)
  assert.equal(wakes(), 1)
})
