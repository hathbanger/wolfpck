import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { conversationTasks, steerConversationWork, trackConversationWork } from '../runtime/conversation-work.ts'
import { acceptConversationMessage, FastConversation } from '../runtime/fast-conversation.ts'
import { ownerToSide } from '../runtime/side-work.ts'
import { until } from './fixtures/fast-conversation.ts'
import { tempPack } from './fixtures/pack.ts'
import { sideFixture } from './fixtures/side-session.ts'

function pausedJob(t: TestContext) {
  const { p, threads } = tempPack(t, { agents: ['Bolt'] })
  const thread = threads.Bolt
  const { id: task } = p.tx(() => acceptConversationMessage(p, thread, uuid(), '/goal Move the importer', {}))
  trackConversationWork(p, thread, task, 'Move the importer')
  p.tx(() => p.setTaskPaused(task, true))
  return {
    p,
    thread,
    task,
    job: () => conversationTasks(p, thread)[0],
    given: () =>
      p.rows('select text from conversation_instructions where task=? order by revision', task).map((r) => r.text),
    replies: (event: string) =>
      p
        .rows(
          `select json_extract(body,'$.text') text from events where thread=? and author!='owner' and kind='text'
            and json_extract(body,'$.conversationTurn')=?`,
          thread,
          event,
        )
        .map((row) => String(row.text)),
    async say(text: string, decision: Record<string, unknown>) {
      const chat = new FastConversation(
        new Set([p]),
        async () => assert.fail('No tool is needed'),
        () => assert.fail('Nothing is cancelled'),
        async () => ({ text: JSON.stringify({ ...decision, task }) }),
      )
      const { id } = p.tx(() => acceptConversationMessage(p, thread, uuid(), text, {}))
      chat.tick()
      await until(async () => p.one('select state from conversation_turns where id=?', id).state === 'completed')
      return this.replies(id)
    },
  }
}

test('an update to a paused job says that it is still paused', async (t) => {
  const f = pausedJob(t)
  const replies = await f.say('The importer now lives in tools/', { action: 'steer', continue: false })
  assert.equal(replies.length, 1)
  assert.match(replies[0], /still paused.*resume/)
  assert.ok(f.job().paused)
  assert.deepEqual(f.given(), ['The importer now lives in tools/'])
  assert.equal(f.p.claim(), undefined)
})

for (const decision of [
  { action: 'resume', update: true },
  { action: 'steer', continue: true },
])
  test(`continuing a paused job with a new limit starts it with that limit (${decision.action})`, async (t) => {
    const f = pausedJob(t)
    const text = 'Carry on, but keep it in this repo'
    const replies = await f.say(text, decision)
    assert.equal(replies.length, 1)
    assert.match(replies[0], /Released the pause/)
    assert.ok(!f.job().paused)
    assert.deepEqual(f.given(), [text])
    assert.equal(f.p.claim()!.id, f.task)
  })

test('a limit is kept when the decision does not say whether there was one', async (t) => {
  const f = pausedJob(t)
  await f.say('Go on, no pushes', { action: 'resume' })
  assert.deepEqual(f.given(), ['Go on, no pushes'])
})

test('only continuing leaves an open question open', async (t) => {
  const f = pausedJob(t)
  f.p.run("update tasks set state='waiting_for_input' where id=?", f.task)
  assert.equal((await f.say('Carry on', { action: 'resume', update: false })).length, 1)
  assert.ok(!f.job().paused)
  assert.deepEqual(f.given(), [])
  assert.equal(f.job().state, 'waiting_for_user')
})

const goesOn = [{ action: 'resume', update: true }, { action: 'resume' }, { action: 'steer', continue: true }]

for (const decision of goesOn)
  test(`continuing a paused message batch releases it and says that nothing was changed ${JSON.stringify(decision)}`, async (t) => {
    const f = pausedJob(t)
    f.p.run("update tasks set state='waiting_for_teammate' where id=?", f.task)
    f.p.run(
      "insert into team_message_batches(task,origin,message,interval,recipients) values(?,(select id from events limit 1),'Lunch at noon',5000,'[]')",
      f.task,
    )
    const replies = await f.say('Carry on, but say one o’clock', decision)
    assert.equal(replies.length, 1)
    assert.match(replies[0], /Released the pause.*not applied.*stop this batch/)
    assert.ok(!f.job().paused)
    assert.deepEqual(f.given(), [])
    assert.equal(f.p.one('select state from tasks where id=?', f.task).state, 'waiting_for_teammate')
  })

for (const decision of goesOn)
  test(`continuing a paused issue backlog releases it and starts the rest as separate work ${JSON.stringify(decision)}`, async (t) => {
    const f = pausedJob(t)
    f.p.run("update tasks set state='waiting_for_teammate' where id=?", f.task)
    f.p.run(
      "insert into issue_batches(task,homebase,repository,finish,next_check) values(?,'/fixture','org/project','merge',0)",
      f.task,
    )
    const text = 'Carry on, and check the nightly run too'
    const replies = await f.say(text, decision)
    assert.equal(replies.length, 1)
    assert.match(replies[0], /Released the pause/)
    assert.deepEqual(f.given(), [])
    assert.equal(f.p.one('select state from tasks where id=?', f.task).state, 'waiting_for_teammate')
    assert.equal(conversationTasks(f.p, f.thread).find((job) => job.id === f.task)!.paused, 0)
    assert.equal(f.p.one('select state from tasks where thread=? and input=?', f.thread, text).state, 'queued')
  })

test('only continuing a paused batch adds nothing', async (t) => {
  const f = pausedJob(t)
  f.p.run("update tasks set state='waiting_for_teammate' where id=?", f.task)
  f.p.run(
    "insert into issue_batches(task,homebase,repository,finish,next_check) values(?,'/fixture','org/project','merge',0)",
    f.task,
  )
  assert.equal((await f.say('Carry on', { action: 'resume', update: false })).length, 1)
  assert.ok(!f.job().paused)
  assert.equal(f.p.one('select count(*) n from tasks').n, 1)
})

test('an instruction added from the job itself is answered once while it is paused', (t) => {
  const f = pausedJob(t)
  const event = f.p.event(f.thread, f.task, 'owner', 'text', { text: 'Use the new API' })
  f.p.tx(() => steerConversationWork(f.p, f.thread, f.task, 'Use the new API', event))
  f.p.tx(() => steerConversationWork(f.p, f.thread, f.task, 'Use the new API', event))
  assert.equal(f.replies(event).length, 1)
  f.p.tx(() => f.p.setTaskPaused(f.task, false))
  const later = f.p.event(f.thread, f.task, 'owner', 'text', { text: 'And test it' })
  f.p.tx(() => steerConversationWork(f.p, f.thread, f.task, 'And test it', later))
  assert.equal(f.replies(later).length, 0, 'a job that runs answers for itself')
})

test('a side session on hold says so to the owner and to the main session', async (t) => {
  const f = sideFixture(t)
  const id = await f.start('Watch the build')
  await f.sleep()
  const { origin, thread } = f.side(id)
  const notes = () =>
    f.p.rows("select 1 from events where thread=? and author='system' and kind='outcome'", thread).length
  const before = notes()
  f.p.tx(() => ownerToSide(f.p, f.side(id), uuid(), 'Look at the nightly run', { peopleOwner: true }))
  assert.equal(notes(), before, 'one that can run answers for itself')
  f.p.run("update tasks set state='waiting_for_input' where id=?", origin)
  f.p.tx(() => f.p.setTaskPaused(origin, true))
  const key = uuid()
  for (const _ of [1, 2]) f.p.tx(() => ownerToSide(f.p, f.side(id), key, 'Carry on here', { peopleOwner: true }))
  assert.equal(notes(), before + 1)
  f.ask('Tell it to go on')
  await f.run(async (call) => {
    const steer = () => call('work.side', { action: 'message', id, text: 'Go on' })
    assert.match((await steer()).summary, /Carry on here/, 'it reads what the owner wrote there first')
    const steered = await steer()
    assert.equal(steered.outcome, 'ok', steered.summary)
    assert.equal(steered.data.pausedBy.id, origin)
    return 'It is on hold.'
  })
  assert.equal(f.p.claim(), undefined)
})
