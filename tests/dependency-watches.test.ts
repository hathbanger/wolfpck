import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { DependencyWatches, aegisThread, type DependencyScan } from '../runtime/workshop/dependency-watches.ts'

test('Aegis samples an initial baseline quietly, wakes once for an exact new advisory, and resumes across restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aegis-dependency-watch-'))
  let workshop = createWorkshop(dir, new Set(), developmentCheckout)
  installReviews(workshop)
  const thread = aegisThread(workshop)!
  let scanned = 0
  let advisories: { id: string; source: string }[] = []
  const probe = async (_packs: Set<Pack>, now: number): Promise<DependencyScan> => ({
    checked: now, coverage: [{ pack: workshop.id, name: 'Workshop', home: developmentCheckout, locks: 0, dependencies: 0 }],
    items: [{ key: 'demo@1.0.0', title: 'demo 1.0.0', packs: ['Other Pack'], state: { latest: '1.0.0', advisories }, evidence: 'https://example.test/registry' }],
  })
  const make = () => new DependencyWatches(async (packs, now) => { scanned++; return probe(packs, now) })
  let watch = make()
  const tasks = () => workshop.rows('select id,input from tasks where thread=?', thread)
  t.after(() => { workshop.db.close(); rmSync(dir, { recursive: true, force: true }) })
  await watch.scan(workshop, new Set([workshop]), true, 100)
  assert.equal(watch.state(workshop).counts.dependencies, 1)
  assert.equal(tasks().length, 0)
  await watch.scan(workshop, new Set([workshop]), false, 200)
  assert.equal(scanned, 1)
  advisories = [{ id: 'TEST-NEW', source: 'https://example.test/advisory' }]
  await watch.scan(workshop, new Set([workshop]), true, 300)
  assert.equal(tasks().length, 1)
  assert.match(tasks()[0].input, /TEST-NEW/)
  assert.equal(watch.state(workshop).counts.advisories, 1)
  assert.equal(watch.state(workshop).task, tasks()[0].id)
  const id = workshop.id
  workshop.db.close()
  workshop = new Pack(dir, id)
  watch = make()
  await watch.scan(workshop, new Set([workshop]), true, 400)
  assert.equal(tasks().length, 1)
  assert.equal(watch.state(workshop).changes, 0)
  assert.equal(watch.items(workshop, 'other').total, 1)
})

test('failed scan preserves the last verified observation and does not fabricate a new wake', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aegis-dependency-error-'))
  const workshop = createWorkshop(dir, new Set(), developmentCheckout)
  installReviews(workshop)
  t.after(() => { workshop.db.close(); rmSync(dir, { recursive: true, force: true }) })
  let failing = false
  const watch = new DependencyWatches(async (_packs, now) => {
    if (failing) throw Error('provider offline')
    return { checked: now, coverage: [], items: [{ key: 'model', title: 'Model', packs: ['Wolfpack'], state: { revision: 'abc' }, evidence: 'https://example.test/model' }] }
  })
  await watch.scan(workshop, new Set([workshop]), true, 100)
  failing = true
  await watch.scan(workshop, new Set([workshop]), true, 200)
  assert.equal(watch.state(workshop).checked, 100)
  assert.equal(watch.state(workshop).error, 'provider offline')
  assert.equal(watch.items(workshop).total, 1)
  assert.equal(workshop.rows('select id from tasks where thread=?', aegisThread(workshop)!).length, 0)
})

test('owner-declared domain sources are durable, scoped and reject local or credential-bearing URLs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aegis-domain-watch-'))
  let workshop = createWorkshop(dir, new Set(), developmentCheckout)
  installReviews(workshop)
  const watch = new DependencyWatches(async (_packs, now, subjects) => ({
    checked: now, coverage: [], items: (subjects ?? []).map(subject => ({
      key: subject.id, title: subject.label, packs: [subject.pack], state: { revision: 'r1' }, evidence: subject.url,
    })),
  }))
  t.after(() => { workshop.db.close(); rmSync(dir, { recursive: true, force: true }) })
  assert.throws(() => watch.saveSubject(workshop, new Set([workshop]), workshop.id, 'private', 'https://127.0.0.1/admin'), /public HTTPS/)
  assert.throws(() => watch.saveSubject(workshop, new Set([workshop]), workshop.id, 'private', 'https://user:secret@example.com'), /public HTTPS/)
  watch.saveSubject(workshop, new Set([workshop]), workshop.id, 'Research developments', 'https://example.com/research')
  const id = workshop.id
  workshop.db.close()
  workshop = new Pack(dir, id)
  const source = watch.state(workshop).subjects[0]
  assert.equal(source.label, 'Research developments')
  await watch.scan(workshop, new Set([workshop]), true, 100)
  assert.equal(watch.items(workshop).total, 1)
  watch.removeSubject(workshop, source.id)
  assert.equal(watch.state(workshop).subjects.length, 0)
})
