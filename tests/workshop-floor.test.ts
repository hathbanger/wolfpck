import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { createWorkshop, developmentCheckout, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { habitResult, workshopFloor } from '../runtime/workshop/floor.ts'
import { escalateRepeatBlocks } from '../runtime/workshop/repeat-blocks.ts'
import { installPermissionCases } from '../runtime/workshop/permissions-cases.ts'
import { installOwnerHandoffs } from '../runtime/workshop/owner-handoffs.ts'
import { runtimeCommands } from '../runtime/command-surface.ts'
import { roleFor } from '../server/roles.ts'
import { floorHeadline, floorSummary, habitLabel, habitSummary, sinceLabel } from '../ui/workshop-tools.ts'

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
  assert.deepEqual(floor.jobs[1].from, { pack: 'Storefront', packId: p.id, agent: 'Rivet' })
  assert.deepEqual(floor.counts, { working: 1, waiting: 0, needsYou: 1, notPickedUp: 0 })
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
  const counts = { working: 0, waiting: 0, needsYou: 0, notPickedUp: 0 }
  assert.equal(floorHeadline(crew(), false), 'All tools on the wall')
  assert.equal(floorHeadline(crew('Dexter'), false), '1 tool out')
  assert.equal(floorHeadline(crew('Dexter', 'Latch'), false), '2 tools out')
  assert.equal(floorHeadline(crew('Dexter'), true), 'Shop closed')
  assert.equal(floorSummary(crew(), counts, false), 'Nobody is working right now.')
  assert.equal(
    floorSummary(crew('Dexter', 'Latch'), { working: 2, waiting: 3, needsYou: 1, notPickedUp: 0 }, false),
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

const binding = { provider: 'ollama', model: 'fixture' } as const
function shop(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'workshop-floor-'))
  const p = new Pack(dir, randomUUID(), 'Storefront')
  const packs = new Set([p])
  const w = createWorkshop(dir, packs, developmentCheckout)
  t.after(() => {
    for (const pack of new Set([...packs, w])) pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  installSkillTables(w)
  installReviews(w)
  const rivetThread = p.agent('Rivet', 'Builder', 'R', binding)
  return { p, w, rivetThread, rivet: p.one('select owner from threads where id=?', rivetThread).owner as string }
}

test('a habit is judged by what agents reported, and a new one gets time', () => {
  const now = Date.now()
  const base = { status: 'active', created: now - 5 * 86_400_000, used: 0, worked: 0, failed: 0, rewritten: 0 }
  const state = (row: Partial<typeof base>) => habitResult({ ...base, ...row }, now).state
  assert.equal(state({}), 'unused')
  assert.equal(state({ created: now - 3600_000 }), 'early')
  assert.equal(state({ used: 4, worked: 2 }), 'early')
  assert.equal(state({ used: 9, worked: 8, failed: 1 }), 'working')
  assert.equal(state({ used: 5, worked: 3, failed: 2 }), 'struggling')
  assert.equal(state({ status: 'disabled', used: 9, worked: 9 }), 'removed')
  assert.equal(
    habitLabel(habitResult({ ...base, used: 9, worked: 8, failed: 1, rewritten: 1 }, now)),
    'Working: worked 8 of 9 times, rewritten once',
  )
  assert.equal(habitLabel(habitResult({ ...base, used: 1 }, now)), 'Too early to tell: used 1 time, no result yet')
  assert.equal(habitLabel(habitResult(base, now)), 'Never used')
  assert.equal(
    habitSummary({ active: 5, working: 2, struggling: 1, unused: 1, early: 1 }),
    '5 habits switched on across your Packs: 2 working, 1 not helping, 1 never used, 1 too early to tell.',
  )
})

test('routine GitHub checks stay off the bench', (t) => {
  const { w } = shop(t)
  const { thread } = workshopIdentity(w)!
  const task = w.message(thread, 'Check GitHub #12')
  w.run("update tasks set state='running' where id=?", task)
  w.run("update roots set objective='Check GitHub #12 · routine' where id=(select root from tasks where id=?)", task)
  assert.deepEqual(workshopFloor(w, []).jobs, [])
  w.run("update tasks set state='waiting_for_input' where id=?", task)
  w.card(w.one('select * from tasks where id=?', task), 'input', { question: 'Should this wait for the release?' })
  assert.equal(workshopFloor(w, []).jobs[0].title, 'Should this wait for the release?')
})

test('an answer nobody picked up stays on the bench until the agent starts again', (t) => {
  const { p, w, rivet, rivetThread } = shop(t)
  installOwnerHandoffs(w)
  const { thread } = workshopIdentity(w)!
  const source = p.message(rivetThread, 'Publish the release notes')
  p.run("update tasks set state='blocked' where id=?", source)
  const work = w.message(thread, 'Hand-off')
  w.run("update tasks set state='completed' where id=?", work)
  w.run(
    'insert into workshop_owner_handoffs(id,source_pack,source_task,source_thread,source_member,task,returned,created,resumed) values(?,?,?,?,?,?,?,?,0)',
    'handoff',
    p.id,
    source,
    rivetThread,
    rivet,
    work,
    Date.now(),
    Date.now(),
  )
  const [job] = workshopFloor(w, [p]).jobs
  assert.equal(job.state, 'not picked up')
  assert.equal(job.answered, true)
  assert.equal(job.title, 'Publish the release notes')
  assert.deepEqual(job.from, { pack: 'Storefront', packId: p.id, agent: 'Rivet' })
  assert.deepEqual(job.retry, { pack: p.id, task: source })
  p.run("update tasks set state='queued' where id=?", source)
  assert.deepEqual(workshopFloor(w, [p]).jobs, [])
})

test('the third block on one tool becomes a single engineering job for the cause', (t) => {
  const { p, w, rivet, rivetThread } = shop(t)
  installPermissionCases(w)
  const { thread } = workshopIdentity(w)!
  const now = Date.now()
  let n = 0
  const block = (resource: string, created: number, mode = 'repair') => {
    const task = w.message(thread, 'Permission case')
    w.run("update tasks set state='completed' where id=?", task)
    w.run(
      `insert into workshop_permission_cases(id,source_pack,source_task,source_thread,source_member,source_root,authority,mode,original,request,task,created,target_resource)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(),
      p.id,
      'source-' + n++,
      rivetThread,
      rivet,
      'root',
      'requester',
      mode,
      'x',
      'Rivet was refused.',
      task,
      created,
      resource,
    )
  }
  const jobs = () => w.rows('select resource,cases from workshop_repeat_blocks order by opened')
  block('team.consult', now - 3000)
  block('team.consult', now - 2000)
  block('team.consult', now - 2000, 'inspect')
  block('team.consult', now - 20 * 86_400_000)
  escalateRepeatBlocks(w, now)
  assert.deepEqual(jobs(), [], 'two repairs, an inspection and an old case are not a pattern')
  block('team.consult', now - 1000)
  w.run('update pack set paused=1')
  escalateRepeatBlocks(w, now)
  w.run('update pack set paused=0')
  assert.deepEqual(jobs(), [], 'a paused Workshop starts nothing')
  escalateRepeatBlocks(w, now)
  assert.deepEqual(
    jobs().map((row) => ({ ...row })),
    [{ resource: 'team.consult', cases: 3 }],
  )
  const job = workshopFloor(w, [p]).jobs.find((row) => row.kind === 'cause')
  assert.equal(job?.title, 'Find out why agents keep getting blocked on team.consult (3 times)')
  for (let i = 0; i < 4; i++) block('computer.run', now + 1000)
  escalateRepeatBlocks(w, now + 2000)
  assert.equal(jobs().length, 1, 'one of these jobs at a time')
  w.run("update tasks set state='completed' where id=(select task from workshop_repeat_blocks)")
  escalateRepeatBlocks(w, now + 3000)
  assert.deepEqual(
    jobs().map((row) => row.resource),
    ['team.consult', 'computer.run'],
  )
  w.run("update tasks set state='completed' where id in (select task from workshop_repeat_blocks)")
  escalateRepeatBlocks(w, now + 4000)
  assert.equal(jobs().length, 2, 'cases already covered by a job do not reopen it')
})
