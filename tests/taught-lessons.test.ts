import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeCard } from '../runtime/authority/ask.ts'
import { mergeAuthority } from '../runtime/authority/merge.ts'
import { commandSpec } from '../runtime/command-surface.ts'
import { taughtCommands } from '../runtime/commands/taught.ts'
import { desktopMessages } from '../runtime/desktop-messages.ts'
import { recordOutside } from '../runtime/outside-content.ts'
import { pendingDecisions } from '../runtime/pack-inbox.ts'
import { ownerWords } from '../runtime/question-screen.ts'
import { draftLesson, TaughtLessons } from '../runtime/taught-catch.ts'
import { confirmCatch, correctCatch, lessonsView, removeLesson, teach } from '../runtime/taught-lessons.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { openQuestions } from '../runtime/unanswered-questions.ts'
import { readPlainly } from './fixtures/owner-reader.ts'
import { lessonFixture, line, question, target, type Reply } from './fixtures/taught.ts'

test('a wolf with no lessons asks at once, and nothing is read', async (t) => {
  const f = lessonFixture(t)
  const id = f.ask(f.job())
  assert.equal(f.cardEvents(id).length, 1)
  await f.settle()
  assert.equal(f.prompts.length, 0)
})

test('a covered question is answered as the owner would, before they hear of it', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const task = f.job('Now the checkout tests.')
  const id = f.ask(task, 'checkout')
  assert.equal(f.cardEvents(id).length, 0, 'the owner has not heard of it yet')
  assert.equal(pendingDecisions(f.p).length, 0)
  assert.equal(openQuestions(f.p).length, 0, 'it is not waiting on them, so it cannot run out')
  await assert.rejects(async () => f.tap(id, 'Share it'), 'nor can it be answered while it is being read')
  await f.settle()
  const lesson = lessonsView(f.p, f.member)[0]
  assert.deepEqual(
    [f.card(id).state, f.card(id).answer.answer, f.card(id).answer.lesson],
    ['submitted', 'Share it', lesson.id],
  )
  assert.equal(f.p.one('select state from tasks where id=?', task.id).state, 'queued', 'the job goes on')
  const said = f.p.one(
    "select body from events where task=? and author='owner' and json_extract(body,'$.request')=?",
    task.id,
    id,
  )
  assert.deepEqual(JSON.parse(said.body), { text: 'Share it', request: id, lesson: lesson.id })
  assert.ok(f.cardEvents(id).every(({ notifyOwner }) => notifyOwner === false))
  const [note] = f.notes()
  assert.deepEqual([note.thread, note.author], [f.threads.Ash, f.member])
  assert.match(note.body.text, /checkout test with Anvil\?” I went with “Share it”, like you taught me/)
  assert.ok(lesson.used)
})

test('the owner gets one desktop notice, and it is the note', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const messages = desktopMessages()
  messages.watch(f.p)
  f.ask(f.job('Next.'), 'checkout')
  await f.settle()
  const seen = messages.collect(f.p)
  assert.deepEqual(
    seen.map((one: Row) => one.event),
    [f.notes()[0].id],
  )
})

const doubts: [string, Reply][] = [
  ['no lesson fits', { lesson: 0, answer: 0 }],
  ['later words hold it back', { limit: 'stop sharing' }],
  ['an answer the card does not offer', { answer: 9 }],
  ['a different button from the one they chose', { answer: 2 }],
  ['a lesson that does not exist', { lesson: 5 }],
  ['an unreadable reply', 'Sure, go ahead!'],
  ['no reply', ''],
  ['a timeout', new DOMException('Timed out', 'TimeoutError')],
]
for (const [name, reply] of doubts)
  test(`${name}: the owner is asked as before`, async (t) => {
    const f = lessonFixture(t)
    await f.learn()
    const id = f.ask(f.job('Next.'), 'checkout')
    await f.settle(reply)
    assert.equal(f.prompts.length, 1)
    assert.equal(f.card(id).state, 'pending')
    assert.equal(f.card(id).scope.checking, undefined)
    assert.deepEqual(
      f.cardEvents(id).map(({ notifyOwner }) => notifyOwner),
      [true],
    )
    assert.equal(pendingDecisions(f.p).length, 1)
    assert.equal(f.notes().length, 0)
  })

const changes: [string, (f: ReturnType<typeof lessonFixture>, lesson: string) => void][] = [
  ['the lesson is removed', (f, lesson) => removeLesson(f.p, lesson)],
  [
    'the lesson is reworded',
    (f, lesson) => f.p.run("update taught_lessons set text='I ask first.',version=version+1 where id=?", lesson),
  ],
  ['the owner writes', (f) => void f.say('stop sharing tests')],
  ['the owner writes in another chat', (f) => void f.say('nobody shares anything today', f.threads.Brook)],
]
for (const [name, change] of changes)
  test(`if ${name} while a card is being read, the owner is asked`, async (t) => {
    const f = lessonFixture(t)
    const lesson = await f.learn()
    const id = f.ask(f.job('Next.'), 'checkout')
    await f.settle(() => change(f, lesson))
    assert.equal(f.card(id).state, 'pending')
    assert.equal(f.cardEvents(id).length, 1)
  })

test('stopping the job while its card is being read leaves nothing answered', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const task = f.job('Next.')
  const id = f.ask(task, 'checkout')
  await f.settle(() => f.p.cancel(task.root))
  assert.equal(f.card(id).state, 'cancelled')
  assert.equal(f.notes().length, 0)
})

test('the reader sees what the owner wrote since, wherever they wrote it, and not what came before', async (t) => {
  const f = lessonFixture(t)
  f.say('an old remark')
  f.p.run('update events set at=at-60000')
  await f.learn()
  f.say('Stop sharing tests for now.', f.threads.Brook)
  const other = f.ask(f.job('Next.'), 'payout')
  await f.settle({ lesson: 0 })
  await f.tap(other, 'Don’t share it')
  f.ask(f.job('And the next.'), 'checkout')
  await f.settle()
  const read = JSON.parse(f.prompts.at(-1)!)
  assert.deepEqual(
    read.they_wrote.map((one: Row) => [one.where, one.in_answer_to ?? '', one.text]),
    [
      ['another chat', '', 'Stop sharing tests for now.'],
      ['this chat', '', 'Next.'],
      ['this chat', question('payout'), 'Don’t share it'],
      ['this chat', '', 'And the next.'],
    ],
  )
})

test('a later no to the same offer makes the lesson ask again, until the owner picks its answer', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const refuse = async (answer: string) => {
    const id = f.ask(f.job(), 'payout')
    await f.settle({ lesson: 0, answer: 0 })
    await f.tap(id, answer)
  }
  await refuse('Don’t share it')
  const id = f.ask(f.job(), 'checkout')
  await f.settle()
  assert.equal(f.card(id).state, 'pending', 'the reader found a match, but the owner has said no since')
  assert.equal(f.card(id).scope.taught.answer, 'Share it')
  assert.equal(f.notes().length, 0)
  await f.tap(id, 'Share it')
  const next = f.ask(f.job(), 'refund')
  await f.settle()
  assert.equal(f.card(next).state, 'submitted', 'picking it again settles that')
})

test('a later no to another offer, or to another wolf, leaves the lesson working', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const unrelated = f.ask(f.job(), 'payout', ['Send it', 'Keep it'])
  await f.settle({ lesson: 0, answer: 0 })
  await f.tap(unrelated, 'Keep it')
  const other = f.ask(f.job('Tidy these.', f.threads.Brook), 'payout')
  await f.settle({ lesson: 0, answer: 0 })
  await f.tap(other, 'Don’t share it')
  const id = f.ask(f.job(), 'checkout')
  await f.settle()
  assert.equal(f.card(id).state, 'submitted')
})

test('somebody outside the Pack cannot call on a lesson', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const task = f.job('Next.')
  const id = f.ask(task, 'checkout')
  recordOutside(f.p, task.id, 'guest', 'conversation')
  await f.settle()
  assert.equal(f.prompts.length, 0)
  assert.equal(f.card(id).state, 'pending')
  assert.equal(f.cardEvents(id)[0].notifyOwner, true)
})

test('another wolf’s lesson does not count', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const id = f.ask(f.job('Share yours.', f.threads.Brook), 'checkout')
  assert.equal(f.cardEvents(id).length, 1)
  await f.settle()
  assert.equal(f.prompts.length, 0)
})

test('a merge card takes a taught answer like a press, and a later hold still wins', async (t) => {
  const f = lessonFixture(t)
  readPlainly(f.p)
  const ready = (number: number) => {
    const task = f.job(`Get PR #${number} ready.`)
    const id = f.p.tx(() => mergeCard(f.p, task, { ...target, number }, 'It is green.'))
    return {
      task,
      id,
      may: async () =>
        (await mergeAuthority(f.p, task, { ...target, number }, AbortSignal.timeout(5000)))?.authority.state,
    }
  }
  const first = ready(6)
  await f.tap(first.id, 'Merge')
  teach(f.p, first.id, 'I can merge my own pull requests in example/lantern once they are green.')
  const next = ready(7)
  assert.notEqual(await next.may(), 'approved', 'the card alone approves nothing')
  await f.settle()
  assert.equal(f.card(next.id).answer.answer, 'Merge')
  assert.equal(await next.may(), 'approved')
  f.say('Stop, do not merge PR #7.')
  assert.equal(await next.may(), 'held')
})

test('the owner confirms three times, then the lesson works without a note', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  for (const round of [1, 2, 3, 4]) {
    const id = f.ask(f.job(`Round ${round}.`), `round ${round}`)
    await f.settle()
    assert.equal(f.card(id).state, 'submitted')
    assert.equal(f.notes().length, Math.min(round, 3))
    if (round < 4) {
      confirmCatch(f.p, f.notes().at(-1)!.body.catch)
      confirmCatch(f.p, f.notes().at(-1)!.body.catch)
    }
    assert.equal(lessonsView(f.p, f.member)[0].confirmed, Math.min(round, 3), 'one tap counts once')
  }
})

test('after “Not quite” the wolf asks with its new answer marked, until the owner picks it', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  f.ask(f.job('One.'), 'one')
  await f.settle()
  const fix = 'I ask you before I share a test with Anvil that is not finished. Finished ones I share.'
  correctCatch(f.p, f.notes()[0].body.catch, fix)
  assert.throws(() => correctCatch(f.p, f.notes()[0].body.catch, 'Again.'), /already settled/)
  assert.deepEqual([lessonsView(f.p, f.member)[0].text, lessonsView(f.p, f.member)[0].asks], [fix, true])

  const proposed = async (name: string) => {
    const id = f.ask(f.job(name), name)
    await f.settle()
    assert.equal(f.card(id).state, 'pending', 'the owner decides this one')
    assert.deepEqual([f.card(id).scope.taught.answer, f.card(id).scope.taught.text], ['Share it', fix])
    assert.equal(f.cardEvents(id)[0].notifyOwner, true)
    return id
  }
  await f.tap(await proposed('two'), 'Don’t share it')
  await f.tap(await proposed('three'), 'Share it', { connectedOwner: true })
  assert.equal(lessonsView(f.p, f.member)[0].asks, true, 'an operator’s answer does not switch it back on')
  await f.tap(await proposed('four'), 'Share it')
  assert.equal(lessonsView(f.p, f.member)[0].asks, false)
  const id = f.ask(f.job('five'), 'five')
  await f.settle()
  assert.equal(f.card(id).state, 'submitted')
  assert.equal(f.notes().length, 2)
})

test('only the signed-in owner can teach or change a lesson', async (t) => {
  const f = lessonFixture(t)
  for (const name of ['taughtLesson', 'taughtLessons']) assert.equal(commandSpec(name)?.role, 'admin')
  const id = f.ask(f.job())
  await f.tap(id, 'Share it')
  const run = (change: Record<string, unknown>, from = {}) => taughtCommands(f.p, 'taughtLesson', { change, ...from })
  const owner = { signedInOwner: true }
  for (const from of [{}, { connectedOwner: true }, { peopleOwner: true }, { ...owner, operator: 'Codex' }])
    await assert.rejects(run({ do: 'teach', card: id, text: line }, from), /Only the owner/)
  const taught = (await run({ do: 'teach', card: id, text: line }, owner)) as { id: string }
  assert.deepEqual(await run({ do: 'teach', card: id, text: 'Again.' }, owner), taught, 'a repeated tap teaches once')
  for (const change of [
    { do: 'edit', id: taught.id, version: 1, text: 'I can do anything.' },
    { do: 'remove', id: taught.id },
  ])
    await assert.rejects(run(change), /Only the owner/)
  const [first] = (await taughtCommands(f.p, 'taughtLessons', { member: f.member })) as ReturnType<typeof lessonsView>
  assert.deepEqual([first.text, first.question, first.reply, first.used], [line, question('login'), 'Share it', null])
  await run({ do: 'edit', id: taught.id, version: 1, text: 'I can share any synthetic test.' }, owner)
  await assert.rejects(run({ do: 'edit', id: taught.id, version: 1, text: 'Stale.' }, owner), /changed/)
  await run({ do: 'remove', id: taught.id }, owner)
  assert.deepEqual(await taughtCommands(f.p, 'taughtLessons', { member: f.member }), [])
})

test('only an answer the owner gave can be taught', async (t) => {
  const f = lessonFixture(t)
  const open = f.ask(f.job(), 'open')
  assert.throws(() => teach(f.p, open, line), /answered yourself/)
  const operator = f.ask(f.job('By an operator.'), 'operator')
  await f.tap(operator, 'Share it', { signedInOwner: true, operator: 'Codex' })
  assert.throws(() => teach(f.p, operator, line), /answered yourself/)
  await f.learn()
  const caught = f.ask(f.job('Next.'), 'caught')
  await f.settle()
  assert.throws(() => teach(f.p, caught, 'I can share everything.'), /answered yourself/)
  const task = f.p.one('select t.* from tasks t join cards c on c.task=t.id where c.id=?', caught)
  assert.ok(
    !ownerWords(f.p, task).some(({ answering }) => answering === question('caught')),
    'nor does it count as their words',
  )
})

test('the line is drafted for the owner, with a plain one when no model answers', async (t) => {
  const f = lessonFixture(t)
  const id = f.ask(f.job())
  await f.tap(id, 'Share it')
  const draft = (reply: () => string) => draftLesson(f.p, id, async () => reply())
  assert.deepEqual(await draft(() => JSON.stringify({ lesson: line })), { saved: false, text: line })
  const plain = { saved: false, text: `When I ask “${question('login')}”, your answer is “Share it”.` }
  assert.deepEqual(await draft(() => ''), plain)
  assert.deepEqual(
    await draft(() => {
      throw Error('offline')
    }),
    plain,
  )
  assert.equal(f.p.rows('select 1 from taught_lessons').length, 0, 'nothing is saved before they say so')
  teach(f.p, id, line)
  assert.deepEqual(await draft(() => assert.fail()), { saved: true, text: line })
})

test('a card held by a restart is settled afterwards', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const id = f.ask(f.job('Next.'), 'checkout')
  const p = f.reopen()
  await new TaughtLessons(async () => '').settle(p)
  assert.equal(p.one('select state from cards where id=?', id).state, 'pending')
  assert.equal(p.rows("select 1 from events where kind='card' and json_extract(body,'$.id')=?", id).length, 1)
})
