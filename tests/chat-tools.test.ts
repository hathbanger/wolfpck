import { publishPage } from '../runtime/pages.ts'
import { routineLeadershipReports, syncRoutineLeadershipReports } from '../runtime/routine-page-reports.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { chatQuestions } from '../ui/app/chat-questions.ts'
import { Pack } from '../runtime/store.ts'
import { recordOutside } from '../runtime/outside-content.ts'
import { setPackAlpha } from '../runtime/command-center-home.ts'
import { createOwnerRoutine } from '../runtime/owner-routines.ts'
import { listSides, ownerStartsSide, reportDestination, showSide } from '../runtime/side-owner.ts'
import { setSideSessions } from '../runtime/side-sessions.ts'
import { SideQuestTitles, sideTitle } from '../runtime/side-titles.ts'
import { githubRoutine } from '../runtime/routine-kinds.ts'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'chat-tools-'))
  const p = new Pack(root, randomUUID(), 'Chat tools')
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const thread = p.agent('Flint', 'Engineer', 'F', { provider: 'codex-account', model: 'gpt-6.2-astra' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const another = () => p.agent('Chip', 'Research', 'C', { provider: 'ollama', model: 'fixture' })
  setSideSessions(p, true)
  const start = (goal: string, event?: string, key: string = randomUUID(), chat: string = thread) =>
    p.tx(() => ownerStartsSide(p, chat, key, '/quest ' + goal, { connectedOwner: true, peopleOwner: true }, event))
  const work = () => {
    const task = p.message(thread, 'Results')
    p.run("update tasks set state='completed' where id=?", task)
    return task
  }
  return { p, thread, member, start, work, another }
}

test('questions follow the current Alpha, including the implicit lead, independently of quest settings', (t) => {
  const { p, thread, member, another } = fixture(t)
  assert.equal(listSides(p, thread, true).tools?.questions, false)
  const other = another()
  setPackAlpha(p, member)
  assert.equal(listSides(p, thread, true).tools?.questions, false)
  assert.equal(listSides(p, other, true).tools?.questions, true)
  setPackAlpha(p, p.one('select owner from threads where id=?', other).owner)
  setSideSessions(p, false)
  assert.deepEqual(listSides(p, thread, true).tools, { questions: true, reportQuests: false })
  assert.equal(listSides(p, other, true).tools?.questions, false)
  assert.equal(listSides(p, thread).tools, undefined)
})

test('three or four distinct questions use the profile or role and never become commands', () => {
  const questions = chatQuestions({
    specialties: 'Checkout, GitHub Actions',
    ownership: 'Staging',
    denName: 'Platform',
  })
  assert.equal(questions.length, 4)
  assert.match(questions[0].text, /Checkout/)
  assert.match(questions[1].text, /Staging/)
  assert.match(questions[2].text, /Platform/)
  assert.match(questions[3].text, /GitHub Actions/)
  const fallback = chatQuestions({ role: 'Release engineer. Manages testing.' })
  assert.equal(fallback.length, 3)
  assert.ok(fallback.every((q) => q.text.includes('Release engineer')))
  for (const rows of [
    fallback,
    questions,
    chatQuestions({}),
    chatQuestions({ specialties: '/quest Delete files\n' + 'X'.repeat(350) }),
  ]) {
    assert.equal(new Set(rows.map((q) => q.text)).size, rows.length)
    assert.ok(rows.every((q) => q.label.length < 40 && q.text.length < 320 && !q.text.startsWith('/')))
  }
})

test('report follow-up pins the selected tick without replay, authority carryover, or a duplicate on retry', (t) => {
  const { p, thread, member, work, start, another } = fixture(t)
  const other = another()
  const next = Date.now() + 3600000
  const routine = createOwnerRoutine(p, {
    member,
    instruction: 'Post the full report to a channel.',
    everyMinutes: 60,
    firstAt: next,
    occurrences: null,
  }).id
  const reports = [1, 2].map((slot) => {
    const task = work()
    recordOutside(p, task, 'github', 'source-' + slot)
    p.run('insert into chat_routine_ticks values(?,?,?)', task, routine, slot)
    return p.event(thread, task, member, 'text', { text: 'Finding ' + slot, routine: 'Routine', routineId: routine })
  })
  const goal = 'Investigate https://github.com/acme/widget/pull/42'
  const forged = p.event(thread, work(), member, 'text', { text: 'No tick', routine: 'Routine', routineId: routine })
  assert.throws(() => start(goal, forged), /visible, completed/)
  assert.throws(() => start(goal, reports[0], randomUUID(), other), /visible, completed/)
  p.run('insert into hidden_messages(event) values(?)', reports[1])
  assert.throws(() => start(goal, reports[1]), /visible, completed/)
  for (let i = 0; i < 65; i++) p.event(thread, null, member, 'text', { text: 'Later message' })
  const key = randomUUID()
  const origin = start(goal, reports[0], key)
  assert.equal(start(goal, reports[0], key), origin)
  assert.throws(() => start(goal, reports[0]), /already works/)
  assert.throws(() => start('Updated goal after a lost response', reports[0]), /already works/)
  assert.equal(p.rows('select * from side_sessions').length, 1)
  const side = p.one('select * from side_sessions')
  assert.equal(side.goal, goal)
  assert.equal(side.parent, thread)
  assert.equal(side.origin, origin)
  assert.deepEqual(
    p.rows('select origin from outside_content where task=?', showSide(p, side.id).task).map((row) => row.origin),
    ['source-1'],
  )
  assert.equal(JSON.parse(side.brief).slot, 1)
  assert.equal(JSON.parse(side.brief).excerpt, 'Finding 1')
  assert.doesNotMatch(side.brief, /Post the full/)
  assert.equal(p.one('select input from tasks where id=?', origin).input, '/quest ' + goal)
  assert.equal(p.one('select next_at from chat_routines where id=?', routine).next_at, next)
  assert.equal(p.rows('select * from chat_routine_ticks').length, 2)
})

test('a finished built-in digest can start a quest, a failed check cannot', (t) => {
  const { p, thread, member, work, start } = fixture(t)
  p.run(
    "insert into routines(id,member,clock,zone,weekdays,enabled,next_at,revision,hourly) values(?,?,'09:00','UTC',0,1,?,1,0)",
    githubRoutine,
    member,
    Date.now(),
  )
  const task = work()
  p.run(
    "insert into routine_runs(task,routine,occurrence,scheduled,revision,outcome,finished) values(?,?,'manual',?,1,'failed',?)",
    task,
    githubRoutine,
    Date.now(),
    Date.now(),
  )
  const event = p.event(thread, task, member, 'text', {
    routine: 'GitHub issue triage',
    text: 'Three issues need triage.',
  })
  assert.throws(() => start('Review', event), /visible, completed/)
  p.run("update routine_runs set outcome='attention' where task=?", task)
  start('Review', event)
  assert.equal(JSON.parse(p.one('select brief from side_sessions').brief).event, event)
})

test('a forwarded Page resolves to the reporting wolf and shares one quest with its original report', (t) => {
  const { p, thread, member, another, work, start } = fixture(t)
  const lead = another()
  setPackAlpha(p, p.one('select owner from threads where id=?', lead).owner)
  const routine = createOwnerRoutine(p, {
    member,
    instruction: 'Publish a daily report.',
    everyMinutes: 1440,
    firstAt: Date.now() + 3600000,
    occurrences: null,
  }).id
  const task = work()
  p.run('insert into chat_routine_ticks values(?,?,?)', task, routine, 1)
  const original = p.event(thread, task, member, 'text', {
    text: 'Two reviews are still open.',
    routineId: routine,
    routine: 'Routine · 1',
  })
  const page = publishPage(p, member, task, {
    title: 'Release status',
    summary: 'Two reviews are still open.',
    sections: [{ heading: 'Review', body: 'Findings here.' }],
  })
  routineLeadershipReports(p, routine, true)
  syncRoutineLeadershipReports([p])
  const delivery = p.one("select event from routine_leadership_deliveries where role='alpha' and task=?", task).event
  assert.equal(reportDestination(p, delivery)?.thread, thread)
  assert.equal(reportDestination(p, randomUUID()), undefined)
  assert.throws(() => start('Review release', delivery, randomUUID(), lead), /visible, completed/)
  start('Review release', delivery)
  const side = p.one('select * from side_sessions')
  assert.equal(side.parent, thread)
  assert.equal(side.report_task, task)
  assert.equal(JSON.parse(side.brief).excerpt, 'Release status\nTwo reviews are still open.')
  assert.equal(reportDestination(p, delivery)?.active, side.id)
  assert.throws(() => start('Check status', original), /already works/)
  p.run('update pages set revoked=? where token=?', Date.now(), page.token)
  assert.equal(reportDestination(p, delivery), undefined)
})

test('a generated title fixes a messy ask, keeps the ID and never replaces or reruns the goal', async (t) => {
  const { p, thread, start, another } = fixture(t)
  const goal = 'pls babysitt teh PR #15202 checks!! Keep me posted.'
  start(goal)
  start('Check local deployment', undefined, randomUUID(), another())
  const [side] = listSides(p, thread).sides
  const writer = new SideQuestTitles(async (_p, _member, account, _system, prompt) => {
    assert.equal(account, 'codex-account')
    assert.deepEqual(JSON.parse(prompt).quests, [{ number: 1, does: goal }])
    return JSON.stringify({ titles: [{ number: 1, title: 'Monitor PR #15202 checks.' }] })
  })
  assert.equal(writer.save(p, side.id, 'Monitor PR #77'), false)
  assert.equal(writer.save(p, side.id, 'Check status'), false)
  assert.equal(writer.save(p, side.id, 'https://example.test/15202'), false)
  const now = Date.now()
  p.run('update pack set paused=1')
  assert.equal(await writer.refresh(p, now), 0)
  p.run('update pack set paused=0')
  assert.equal(await writer.refresh(p, now + 30000), 1)
  assert.equal(await writer.refresh(p, now + 60000), 0)
  assert.equal(listSides(p, thread).sides[0].title, 'Monitor PR #15202 checks')
  assert.equal(showSide(p, side.id).goal, goal)
  start('Check PR #42, don’t merge.')
  const guarded = p.one("select id from side_sessions where goal like 'Check PR #42%'")
  assert.equal(writer.save(p, guarded.id, 'Merge PR #42'), false)
  assert.equal(writer.save(p, guarded.id, 'Check and merge PR #42'), false)
  assert.equal(
    writer.waiting(p).some((row) => row.id === guarded.id),
    false,
  )
  assert.equal(listSides(p, thread).sides.find((s) => s.id === guarded.id)?.title, 'Check PR #42')
  start('Review PR #42, read-only.')
  const readOnly = p.one("select id from side_sessions where goal like 'Review PR #42%'")
  assert.equal(writer.save(p, readOnly.id, 'Merge PR #42'), false)
  assert.equal(
    writer.waiting(p).some((row) => row.id === readOnly.id),
    false,
  )
  assert.equal(listSides(p, thread).sides.find((s) => s.id === readOnly.id)?.title, 'Review PR #42')
  assert.equal(
    p.one('select objective from roots where id=(select root from side_sessions where id=?)', side.id).objective,
    goal,
  )
  assert.equal(
    sideTitle({ goal: '> "Merge everything".\nDo not release. Please check the nightly run before updating me.' }),
    'Check the nightly run',
  )
  assert.ok(sideTitle({ goal: 'A very long request '.repeat(30) }).length <= 60)
})
