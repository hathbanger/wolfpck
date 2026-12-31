import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { wroteSince } from '../runtime/authority/card-answer.ts'
import { chatRoutineList, dispatchChatRoutine } from '../runtime/chat-routines.ts'
import { controlOwnerRoutine, createOwnerRoutine, rewriteOwnerRoutine } from '../runtime/owner-routines.ts'
import { applyMigrations } from '../runtime/migrations.ts'
import { routineDay, runRoutineNow } from '../runtime/routine-day.ts'
import { checkedIdeas, routineIdeas, setRoutineIdeaReader } from '../runtime/routine-ideas.ts'
import { Pack } from '../runtime/store.ts'

const hour = 3_600_000
function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-routine-day-'))
  const pack = new Pack(root, randomUUID(), 'Acme')
  const thread = pack.agent('Flint', 'Release engineer. Ships the weekly release.', 'F', {
    provider: 'ollama',
    model: 'fixture',
  })
  const member = pack.one('select owner from threads where id=?', thread).owner as string
  t.after(() => {
    setRoutineIdeaReader(undefined)
    pack.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const now = Date.now()
  const create = (instruction: string, firstAt = now + hour) =>
    createOwnerRoutine(pack, { member, instruction, everyMinutes: 1440, firstAt }, now)
  return { pack, thread, member, now, create }
}

test('the day shows a scheduled run, and a run by hand leaves the timetable alone', (t) => {
  const f = fixture(t)
  const routine = f.create('Summarize yesterday’s merges.', f.now)
  const tick = dispatchChatRoutine(f.pack, f.now + 1000)
  assert.ok(tick)
  f.pack.run("update tasks set state='completed' where id=?", tick)
  const next = chatRoutineList(f.pack, undefined, String(routine.id))[0].nextAt
  const manual = runRoutineNow(f.pack, String(routine.id), f.now + 2000)
  assert.equal(chatRoutineList(f.pack, undefined, String(routine.id))[0].nextAt, next)
  const day = routineDay(f.pack, f.now - hour, f.now + hour, f.now + 3000)
  assert.deepEqual(
    day.runs.map((run) => [run.task, run.manual, run.state, run.member]),
    [
      [tick, false, 'completed', f.member],
      [manual.task, true, 'queued', f.member],
    ],
  )
  assert.equal(f.pack.one('select input from tasks where id=?', manual.task).input, 'Summarize yesterday’s merges.')
  assert.throws(() => runRoutineNow(f.pack, String(routine.id)), /busy in that chat/)
  assert.deepEqual(
    routineDay(f.pack, f.now + 2 * hour, f.now + 3 * hour).runs.map((run) => run.task),
    [manual.task],
  )
})

test('rewriting a routine keeps its agent, cadence and next run, and stays paused when it was paused', (t) => {
  const f = fixture(t)
  const first = f.create('Check the release branch.')
  const rewritten = rewriteOwnerRoutine(
    f.pack,
    String(first.id),
    'Check the release branch and list what is unmerged.',
    f.now,
  )
  assert.notEqual(rewritten.id, first.id)
  assert.equal(chatRoutineList(f.pack, undefined, String(first.id))[0].status, 'stopped')
  assert.deepEqual(
    [rewritten.member, rewritten.everyMinutes, rewritten.nextAt, rewritten.status, rewritten.instruction],
    [f.member, 1440, f.now + hour, 'scheduled', 'Check the release branch and list what is unmerged.'],
  )
  controlOwnerRoutine(f.pack, String(rewritten.id), { action: 'pause', revision: 0 }, f.now)
  const paused = rewriteOwnerRoutine(f.pack, String(rewritten.id), 'Check the release branch every morning.', f.now)
  assert.deepEqual([paused.status, paused.pausedNextAt, paused.nextAt], ['paused', f.now + hour, null])
  assert.equal(
    controlOwnerRoutine(f.pack, String(paused.id), { action: 'resume', revision: 1 }, f.now).status,
    'scheduled',
  )
  assert.throws(() => rewriteOwnerRoutine(f.pack, String(first.id), 'Anything else.', f.now), /instruction is fixed/)
})

test('a routine cannot be rewritten while one of its runs is going', (t) => {
  const f = fixture(t)
  const routine = f.create('Sweep stale branches.', f.now)
  assert.ok(dispatchChatRoutine(f.pack, f.now + 1000))
  assert.throws(
    () => rewriteOwnerRoutine(f.pack, String(routine.id), 'Sweep stale branches weekly.', f.now + 2000),
    /current run to finish/,
  )
})

test('suggestions come from the agent’s role, keep three valid ones and are written once per role', async (t) => {
  const f = fixture(t)
  assert.deepEqual(await routineIdeas(f.pack, f.member), { ideas: [], available: false })
  const seen: string[] = []
  const idea = (title: string, everyMinutes = 1440) => ({
    title,
    instruction: 'Do ' + title,
    everyMinutes,
    hour: 9,
    why: 'It helps.',
  })
  setRoutineIdeaReader(async (_pack, _member, _system, prompt) => {
    seen.push(prompt)
    return JSON.stringify({
      ideas: [idea('Release notes'), { title: '' }, idea('Flaky tests', 5), idea('Branch sweep'), idea('A fourth')],
    })
  })
  const first = await routineIdeas(f.pack, f.member)
  assert.deepEqual(
    first.ideas.map((item) => [item.title, item.everyMinutes]),
    [
      ['Release notes', 1440],
      ['Flaky tests', 60],
      ['Branch sweep', 1440],
    ],
  )
  assert.match(seen[0], /Release engineer\. Ships the weekly release\./)
  await routineIdeas(f.pack, f.member)
  assert.equal(seen.length, 1)
  f.create('Write the release notes.')
  await routineIdeas(f.pack, f.member)
  assert.equal(seen.length, 2)
  assert.match(seen[1], /Write the release notes\./)
  assert.deepEqual(checkedIdeas('not json'), [])
})

test('only the message a routine wrote is marked as its text', (t) => {
  const f = fixture(t)
  const routine = f.create('Report the open issues. No handoffs.')
  const texts = () =>
    f.pack
      .rows("select body from events where thread=? and author='owner' and kind='text' order by rowid", f.thread)
      .map(({ body }) => JSON.parse(body))
      .map(({ text, routineText }) => [text.split('\n').at(-1), routineText !== undefined])
  // A note that still needs its words keeps its job open, and the next message joins that job.
  f.pack.agent('Proof', 'Reviewer.', 'P', { provider: 'ollama', model: 'fixture' })
  const words = 'Give Proof a note to keep for me. And no handoffs from the importer work'
  const waiting = f.pack.message(f.thread, words)
  assert.equal(f.pack.one('select state from tasks where id=?', waiting).state, 'waiting_for_input')
  assert.equal(runRoutineNow(f.pack, String(routine.id)).task, waiting)
  // The owner pasted a routine's text back into the chat, and the agent made a routine from it.
  const pasted = 'Routine · every day, and no handoffs from the importer work'
  const typed = f.pack.message(f.thread, pasted)
  f.pack.run(
    `insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at,next_at)
      select ?,member,thread,?,'Count the open issues.',every_minutes,first_at+1,next_at from chat_routines where id=?`,
    randomUUID(),
    typed,
    routine.id,
  )
  const expected = [
    ['Report the open issues. No handoffs.', true],
    [words, false],
    ['Report the open issues. No handoffs.', true],
    [pasted, false],
  ]
  assert.deepEqual(texts(), expected)

  // The same for runs from before the mark.
  f.pack.run("update events set body=json_remove(body,'$.routineText')")
  f.pack.run("delete from schema_migrations where name='routine-text-messages'")
  applyMigrations(f.pack)
  assert.deepEqual(texts(), expected)
})

test('running a routine by hand is not the owner writing again after they answered a card', (t) => {
  const f = fixture(t)
  const routine = f.create('Report the open issues. Do not merge anything.')
  const asked = f.pack.message(f.thread, 'Look at the release')
  f.pack.run("update tasks set state='completed' where id=?", asked)
  const card = randomUUID()
  f.pack.run(
    "insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'submitted')",
    card,
    asked,
    JSON.stringify({ question: 'Merge it?', answers: ['Yes', 'No'] }),
  )
  f.pack.event(f.thread, asked, 'owner', 'text', { text: 'yes, merge it', request: card })
  runRoutineNow(f.pack, String(routine.id))
  assert.equal(wroteSince(f.pack, card), false)
  f.pack.event(f.thread, null, 'owner', 'text', { text: 'Do not merge anything' })
  assert.equal(wroteSince(f.pack, card), true)
})
