import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Pack } from '../runtime/store.ts'
import { catalog } from '../runtime/toolkit/contracts.ts'

function questionFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-question-'))
  const pack = new Pack(dir, crypto.randomUUID(), 'Question test')
  t.after(() => {
    pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = pack.agent('Agent', 'Test', 'A', { provider: 'ollama', model: 'test' })
  const id = pack.message(thread, 'Continue my assignment')
  pack.run("update tasks set state='waiting_for_input' where id=?", id)
  return { pack, task: pack.one('select * from tasks where id=?', id) }
}

test('short choice labels preserve the original answer and exact decision context', (t) => {
  const { pack, task } = questionFixture(t)
  const input = catalog['team.ask_owner'].input.parse({
    question: 'Queue two PRs for merge into staging when ready?',
    context: 'Targets: example/repo#12 and example/repo#18 → staging.',
    answers: ['Queue example/repo#12 and #18 for merge into staging when ready', 'Do not queue either PR'],
    answerLabels: ['Queue both', 'Don’t queue'],
  })
  const id = pack.askOwner(task, input.question, input.answers, input.nextStep, input.context, input.answerLabels)
  const card = pack.one('select * from cards where id=?', id)
  const scope = JSON.parse(card.scope)
  assert.deepEqual(scope.answers, input.answers)
  assert.deepEqual(scope.answerLabels, input.answerLabels)
  assert.equal(scope.context, input.context)
  pack.answerAssignmentQuestion({ ...card, thread: task.thread }, scope.answers[0])
  assert.equal(JSON.parse(pack.one('select answer from cards where id=?', id).answer).answer, input.answers?.[0])
  assert.equal(pack.rows('select * from operations where task=?', task.id).length, 0)
})

for (const answer of ['Yes', 'No', 'Use build 12']) {
  test(`assignment reply ${answer} resumes the conversation without creating a grant`, (t) => {
    const { pack, task } = questionFixture(t)
    const binary = answer === 'Yes' || answer === 'No'
    const id = pack.askOwner(task, binary ? 'Can you reapprove the workspace in Toolkit → Sources?' : 'Which build?', binary ? ['Yes', 'No'] : undefined)
    const card = pack.one('select * from cards where id=?', id)
    assert.deepEqual(JSON.parse(card.scope).answers, binary ? ['Yes', 'No'] : undefined)
    const grants = pack.rows('select * from grants')
    pack.answerAssignmentQuestion({ ...card, thread: task.thread }, answer)
    assert.deepEqual(pack.rows('select * from grants'), grants)
    assert.equal(pack.one('select state from tasks where id=?', task.id).state, 'queued')
    assert.equal(JSON.parse(pack.one('select answer from cards where id=?', id).answer).answer, answer)
  })
}

test('an owner question posts the agent’s current answer before the question card', async (t) => {
  const { randomUUID } = await import('node:crypto')
  const { agentPrincipal, invoke } = await import('../runtime/toolkit/host.ts')
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-question-'))
  const pack = new Pack(dir, randomUUID(), 'Question test')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = pack.agent('Agent', 'Test', 'A', { provider: 'ollama', model: 'test' })
  pack.message(thread, 'How long do admin sessions last in production?')
  const task = pack.claim()!
  const run = randomUUID()
  pack.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, task.thread, task.id, '{}')
  const answer = 'The production config sets 5 minutes; the docs say 30. I could not check the running service.'
  const asked = await invoke(pack, agentPrincipal(pack, task, run), 'team.ask_owner', { answer, question: 'Can you share a read-only production endpoint to confirm it?' })
  assert.equal(asked.outcome, 'ok', asked.summary)
  const replies = pack.rows("select body from events where task=? and kind='text' and author<>'owner' order by rowid", task.id)
  assert.deepEqual(replies.map(r => JSON.parse(r.body).text), [answer])
  assert.equal(pack.rows("select id from cards where task=? and kind='input' and state='pending'", task.id).length, 1)
  assert.equal(pack.one('select state from tasks where id=?', task.id).state, 'running')
  pack.finish(task, 'completed')
  assert.equal(pack.one('select state from tasks where id=?', task.id).state, 'waiting_for_input')
  const without = catalog['team.ask_owner'].input.parse({ question: 'Which build?' })
  assert.equal(without.answer, undefined)
})

test('build session questions reach the visible builder chat and retain the original card and task', async t => {
  const { pendingDecisions } = await import('../runtime/pack-inbox.ts')
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-build-question-'))
  const packId = crypto.randomUUID()
  let pack = new Pack(dir, packId, 'Build questions')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const binding = { provider: 'ollama' as const, model: 'test' }
  const builderThread = pack.agent('Bolt', 'Builder', 'B', binding)
  const sessionThread = pack.agent('Bolt · build session 2', 'Worker', 'B', binding)
  const builder = pack.one('select owner from threads where id=?', builderThread).owner
  const session = pack.one('select owner from threads where id=?', sessionThread).owner
  pack.run('insert into issue_build_members(builder,slot,member) values(?,?,?)', builder, 2, session)
  const createTask = () => {
    const root = crypto.randomUUID()
    pack.run('insert into roots(id,objective) values(?,?)', root, 'Check rollout')
    const id = pack.task(root, session, sessionThread, 'Check rollout', 'waiting_for_input')
    return pack.one('select * from tasks where id=?', id)
  }
  const original = createTask()
  const card = pack.askOwner(original, 'Which rollout?', ['Use canary', 'Wait'], undefined, 'Repository A', ['Canary', 'Wait'])
  const scope = JSON.parse(pack.one('select scope from cards where id=?', card).scope)
  assert.equal(scope.originThread, builderThread)
  assert.equal(scope.askedBy, 'Bolt')
  const event = pack.one("select id,author,task,body from events where task=? and thread=? and kind='card'", original.id, builderThread)
  assert.equal(event.author, builder)
  assert.equal(JSON.parse(event.body).id, card)
  assert.deepEqual(pendingDecisions(pack), [{ id: event.id, thread: builderThread, kind: 'card' }])
  const { deckItems } = await import('../runtime/deck.ts')
  const deck = (await deckItems(pack, async () => ({}))).find(item => item.task === original.id)!
  assert.equal(deck.thread, builderThread)
  assert.equal(deck.event, event.id)
  assert.deepEqual(deck.agent, { id: builder, name: 'Bolt' })

  const legacy = createTask()
  const legacyCard = pack.card(legacy, 'input', { question: 'Legacy question?', answers: ['Yes', 'No'], assignmentQuestion: true, askedBy: 'Bolt · build session 2', originThread: sessionThread })
  const oldEvent = pack.one("select id from events where task=? and kind='card'", legacy.id).id
  pack.db.close()
  pack = new Pack(dir, packId)
  const migrated = pack.one('select * from cards where id=?', legacyCard)
  assert.equal(JSON.parse(migrated.scope).originThread, builderThread)
  assert.equal(migrated.task, legacy.id)
  assert.equal(migrated.version, 1)
  const newEvent = pack.one("select id from events where task=? and thread=? and kind='card'", legacy.id, builderThread).id
  assert.notEqual(newEvent, oldEvent)
  assert.deepEqual(pendingDecisions(pack).map(item => item.thread), [builderThread, builderThread])
  pack.db.close()
  pack = new Pack(dir, packId)
  assert.equal(pack.one("select count(*) n from events where task=? and thread=? and kind='card'", legacy.id, builderThread).n, 1)
  pack.answerAssignmentQuestion({ ...migrated, thread: sessionThread }, 'Yes')
  assert.equal(pack.one('select state from tasks where id=?', legacy.id).state, 'queued')
  assert.deepEqual(pendingDecisions(pack), [{ id: event.id, thread: builderThread, kind: 'card' }])
  assert.equal(JSON.parse(pack.one('select answer from cards where id=?', legacyCard).answer).answer, 'Yes')
})
