import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { workshopFloor } from '../runtime/workshop/floor.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { roleFor } from '../server/roles.ts'
import { floorHeadline, floorSummary, sinceLabel } from '../ui/workshop-tools.ts'

test('viewers may read the Workshop floor', () => {
  assert.ok(runtimeCommands.has('workshopFloor'))
  assert.equal(roleFor('workshopFloor'), 'viewer')
})

test('the floor shows who is working, where each job came from and what needs the owner first', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'workshop-floor-'))
  const p = new Pack(dir, randomUUID(), 'Storefront'),
    packs = new Set([p])
  const w = createWorkshop(dir, packs, developmentCheckout)
  t.after(() => {
    for (const pack of new Set([...packs, w])) pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  installSkillTables(w)
  installReviews(w)
  const rivet = p.one(
    'select owner from threads where id=?',
    p.agent('Rivet', 'Builder', 'R', { provider: 'ollama', model: 'fixture' }),
  ).owner
  const helperThread = w.agent('Quill', 'Drafts reports', 'Q', { provider: 'ollama', model: 'fixture' })
  const { dexter, thread } = workshopIdentity(w)!
  const empty = workshopFloor(w, [p])
  assert.deepEqual(empty.jobs, [])
  assert.equal(empty.crew.find((member) => member.id === dexter)?.station, 'reviews')
  assert.equal(empty.crew.find((member) => member.name === 'Quill')?.station, null)

  const review = w.message(thread, 'Internal review prompt that should not be the title.')
  w.run("update tasks set state='running',started=? where id=?", Date.now(), review)
  w.run(
    'insert into improvement_reviews(id,pack,source,member,digest,snapshot,task,status,created) values(?,?,?,?,?,?,?,?,?)',
    randomUUID(),
    p.id,
    randomUUID(),
    rivet,
    'digest',
    '{}',
    review,
    'submitted',
    Date.now(),
  )
  const question = w.message(helperThread, '## Draft the weekly report\nMore detail.')
  w.run("update tasks set state='waiting_for_input' where id=?", question)
  const floor = workshopFloor(w, [p])
  assert.deepEqual(
    floor.jobs.map((job) => [job.state, job.title, job.kind]),
    [
      ['needs you', 'Draft the weekly report', 'task'],
      ['working', 'Review what Rivet just finished', 'review'],
    ],
  )
  assert.deepEqual(floor.jobs[1].from, { pack: 'Storefront', agent: 'Rivet' })
  assert.deepEqual(floor.counts, { working: 1, waiting: 0, needsYou: 1 })
  assert.deepEqual(
    floor.crew.filter((member) => member.working).map((member) => member.id),
    [dexter],
  )

  w.run("update tasks set state='completed' where id in (?,?)", review, question)
  assert.deepEqual(workshopFloor(w, [p]).jobs, [])
})

test('the board reads in plain words', () => {
  const crew = (...working: string[]) =>
    ['Dexter', 'Latch', 'Meter', 'Sage'].map((name) => ({ name, working: working.includes(name) }))
  const counts = { working: 0, waiting: 0, needsYou: 0 }
  assert.equal(floorHeadline(crew(), false), 'All tools on the wall')
  assert.equal(floorHeadline(crew('Dexter'), false), '1 tool out')
  assert.equal(floorHeadline(crew('Dexter', 'Latch'), false), '2 tools out')
  assert.equal(floorHeadline(crew('Dexter'), true), 'Shop closed')
  assert.equal(floorSummary(crew(), counts, false), 'Nobody is working right now.')
  assert.equal(
    floorSummary(crew('Dexter', 'Latch'), { working: 2, waiting: 3, needsYou: 1 }, false),
    'Dexter and Latch are working now. 1 job needs you. 3 jobs are waiting.',
  )
  assert.equal(
    floorSummary(crew('Dexter', 'Latch', 'Meter', 'Sage'), counts, false),
    'Dexter, Latch and 2 others are working now.',
  )
  const now = Date.now()
  assert.deepEqual(
    [0, 5, 130, 1500, 3000].map((minutes) => sinceLabel(now - minutes * 60_000, now)),
    ['just now', '5 min', '2 hr', '1 day', '2 days'],
  )
})
