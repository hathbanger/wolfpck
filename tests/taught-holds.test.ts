import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { savedMergeApprovalHold } from '../runtime/apps/saved-merge-approval.ts'
import { askToMerge, mergeCard } from '../runtime/authority/ask.ts'
import { useReader } from '../runtime/authority/decide.ts'
import { askToGrant } from '../runtime/authority/grant.ts'
import { mergeAuthority } from '../runtime/authority/merge.ts'
import { mayAskToMerge, ownerRequest } from '../runtime/authority/owner-request.ts'
import { jobWords } from '../runtime/handoff-words.ts'
import { recordOutside } from '../runtime/outside-content.ts'
import { ownerAnswersNaming } from '../runtime/pr-review-handoff.ts'
import type { Reader } from '../runtime/question-screen.ts'
import { ownerMessages } from '../runtime/side-origin.ts'
import { confirmCatch, correctCatch, editLesson, lessonsView, teach } from '../runtime/taught-lessons.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { ownerAnswers } from '../runtime/toolkit/owner-chain.ts'
import { standingStop } from '../runtime/watch-stops.ts'
import { readPlainly, verdict } from './fixtures/owner-reader.ts'
import { lessonFixture, line, question, target } from './fixtures/taught.ts'

// What the owner wrote or switched off always wins over what they taught.

const general = 'I can merge my own pull requests in example/lantern once they are green.'
const principal = { guard() {} } as unknown as Principal

function mergeFixture(t: TestContext) {
  const f = lessonFixture(t)
  readPlainly(f.p)
  const card = (task: Row, number: number) =>
    f.p.tx(() => mergeCard(f.p, task, { ...target, number }, 'It is green.')) as string
  const authority = async (task: Row, number: number) =>
    (await mergeAuthority(f.p, task, { ...target, number }, AbortSignal.timeout(5000)))?.authority
  /** The owner merges #6 and teaches from it. */
  const general6 = async () => {
    const id = card(f.job('Get PR #6 ready.'), 6)
    await f.tap(id, 'Merge')
    return teach(f.p, id, general)
  }
  // Holds back when any message it is shown does, as a careful reader would.
  const careful = () =>
    f.settle((prompt) => {
      const said = JSON.parse(prompt).they_wrote as Row[]
      return { limit: said.find(({ text }) => /do not|stop|hold/i.test(text))?.text ?? '' }
    })
  return { ...f, mergeCardFor: card, authority, general6, careful }
}
const shown = (f: { prompts: string[] }) => JSON.parse(f.prompts.at(-1)!).they_wrote as Row[]

for (const [name, change] of [
  ['editing', (f, lesson) => editLesson(f.p, lesson, 1, general.replace('green', 'passing'))],
  ['correcting', (f) => correctCatch(f.p, f.notes()[0].body.catch, general + ' Never #9.')],
] as [string, (f: ReturnType<typeof mergeFixture>, lesson: string) => void][])
  test(`${name} a lesson keeps what the owner held before that`, async (t) => {
    const f = mergeFixture(t)
    const lesson = await f.general6()
    f.mergeCardFor(f.job('Get PR #5 ready.'), 5)
    await f.settle()
    const task = f.job('Get PR #7 ready.')
    f.say('Do not merge PR #7.')
    change(f, lesson)
    const id = f.mergeCardFor(task, 7)
    await f.careful()
    assert.ok(shown(f).some(({ text }) => text === 'Do not merge PR #7.'))
    assert.equal(f.card(id).state, 'pending')
  })

test('picking a proposed answer starts the lesson again and lifts no hold on another item', async (t) => {
  const f = mergeFixture(t)
  const lesson = await f.general6()
  const task = f.job('Get PR #7 ready.')
  f.say('Do not merge PR #7.')
  f.p.run("update taught_lessons set state='asks'")
  const eight = f.mergeCardFor(f.job('Get PR #8 ready.'), 8)
  await f.settle()
  assert.equal(f.card(eight).scope.taught.answer, 'Merge')
  await f.tap(eight, 'Merge')
  assert.equal(lessonsView(f.p, f.member)[0].asks, false)
  const id = f.mergeCardFor(task, 7)
  await f.careful()
  assert.equal(f.card(id).state, 'pending')
  const said = shown(f)
  assert.ok(said.findIndex(({ text }) => text === 'Do not merge PR #7.') >= 0)
  assert.deepEqual(
    said.filter((one) => one.chose_this_lesson).map((one) => one.in_answer_to),
    ['Merge PR #8 into main?'],
  )
  assert.equal(f.p.rows('select 1 from taught_words where lesson=?', lesson).length, 1, 'the pick is kept for good')
})

test('a hold on the item from before the lesson is shown to the reader', async (t) => {
  const f = mergeFixture(t)
  f.say('Do not merge PR #7.', f.threads.Brook)
  f.say('Do not merge PR #17 either.', f.threads.Brook)
  await f.general6()
  const id = f.mergeCardFor(f.job('Get that menu one ready.'), 7)
  await f.careful()
  assert.equal(f.card(id).state, 'pending')
  const before = shown(f).filter((one) => one.before_lesson)
  assert.deepEqual(
    before.map(({ text }) => text),
    ['Do not merge PR #7.'],
  )
})

test('so is one that names it in words, and what this job’s own check would read', async (t) => {
  const f = lessonFixture(t)
  f.say('The payroll test stays with us.', f.threads.Brook)
  const task = f.job('Finish the last one.')
  f.say('I want to see that before anybody else does.')
  await f.learn()
  f.ask(task, 'payroll')
  await f.settle()
  const before = shown(f).filter((one) => one.before_lesson)
  for (const text of ['The payroll test stays with us.', 'I want to see that before anybody else does.'])
    assert.ok(before.some((one) => one.text === text))
})

test('a taught Merge never lifts a hold on that pull request, and an unclear one goes to the owner', async (t) => {
  const f = mergeFixture(t)
  const seven = f.job('Get PR #7 ready.')
  f.say('Do not merge PR #7.')
  const eight = f.job('Get PR #8 ready.')
  await f.general6()
  for (const [task, number] of [
    [seven, 7],
    [eight, 8],
  ] as const) {
    const id = f.mergeCardFor(task, number)
    await f.settle()
    assert.equal(f.card(id).answer.answer, 'Merge', 'even if the reader of lessons got it wrong')
  }
  assert.equal((await f.authority(seven, 7))?.state, 'held')
  const taught = await f.authority(eight, 8)
  assert.equal(taught?.state, 'approved')
  // A watch saves that approval and looks it up again before it merges.
  const watched = { id: 'w', repository: target.repo, number: 8 }
  const { event = '', expires = 0 } = taught?.state === 'approved' ? taught : {}
  const saved = { task: eight.id, owner_event: event, repository: target.repo, number: 8, base: 'main', expires }
  assert.equal(savedMergeApprovalHold(f.p, watched, 'main', saved), undefined)
  useReader(f.p, async () => verdict('unclear'))
  f.say('Hmm.')
  const unclear = await f.authority(eight, 8)
  assert.equal(unclear?.state, 'ask')
  // The owner has not seen a card for this yet, so the job may put one to them, and the lesson stays out of it.
  const request = ownerRequest(f.p, eight, { about: 8 })!
  f.p.run("update tasks set state='running' where id=?", eight.id)
  const again = askToMerge(f.p, principal, eight, request, { ...target, number: 8 }, { state: 'ask', why: 'Unclear.' })
  await f.settle()
  assert.equal(f.card(again).state, 'pending')
  await f.tap(again, 'Merge')
  assert.equal((await f.authority(eight, 8))?.state, 'approved', 'their own press counts as before')
})

test('a taught answer is not the owner speaking on the job', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const task = f.job('Nightly report.')
  const id = f.ask(task, 'nightly')
  await f.settle()
  assert.equal(f.card(id).state, 'submitted')
  const request = ownerRequest(f.p, task)!
  assert.equal(mayAskToMerge(request, true), false)
  assert.ok(!request.said.some(({ text }) => text === 'Share it'))
  assert.deepEqual(ownerAnswers(f.p, task.id), [])
  assert.deepEqual(ownerAnswersNaming(f.p, task, 'it'), [])
  assert.ok(!jobWords(f.p, task.root).some(({ text }) => text === 'Share it'))
  assert.equal(ownerMessages(f.p, task).length, 1)
  const own = f.job('Another.')
  const real = f.ask(own, 'another')
  await f.settle({ lesson: 0 })
  await f.tap(real, 'Share it')
  assert.equal(mayAskToMerge(ownerRequest(f.p, own), true), true)
  assert.deepEqual(ownerAnswers(f.p, own.id), ['Share it'])
  assert.deepEqual(ownerAnswersNaming(f.p, own, 'it'), ['Share it'])
})

test('the owner’s words count in every chat, their words to other wolves included', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const brook = f.p.one('select owner from threads where id=?', f.threads.Brook).owner
  const peer = (owner: string, other: string, text: string, request?: string) => {
    f.p.run(
      'insert or ignore into threads(id,owner,peer,binding,root) select ?,?,?,binding,null from threads where id=?',
      ...[crypto.randomUUID(), owner, other, f.threads.Ash],
    )
    const { id } = f.p.one('select id from threads where owner=? and peer=?', owner, other)
    f.p.event(id, null, 'owner', 'text', { text, ...(request && { request }) })
  }
  peer(f.member, brook, 'Stop sharing those.')
  const other = f.ask(f.job('Yours.', f.threads.Brook), 'other')
  peer(brook, f.member, 'No, and nobody else should either.', other)
  peer(brook, f.member, 'Only between you two.')
  f.ask(f.job('Next.'), 'checkout')
  await f.settle()
  const texts = shown(f).map(({ text }) => text)
  assert.ok(texts.includes('Stop sharing those.'))
  assert.ok(texts.includes('No, and nobody else should either.'))
  assert.ok(texts.includes('Only between you two.'))
})

/** Reads chunks like a model would, by the word “hold”. */
function limits(fail: (messages: Row[]) => boolean = () => false) {
  const read: Row[][] = []
  const reader: Reader = async (_p, _task, _system, prompt) => {
    const { messages } = JSON.parse(prompt) as { messages: Row[] }
    read.push(messages)
    if (fail(messages)) throw Error('offline')
    return JSON.stringify({
      messages: messages.filter(({ text }) => /hold/i.test(text)).map(({ number }) => ({ number, words: 'hold' })),
    })
  }
  return { read, reader }
}
const filler = (n: number) => `Note ${n}. ` + 'The release went fine and nobody complained. '.repeat(120)

test('a long history is read once, and a hold found in it is never forgotten', async (t) => {
  const f = lessonFixture(t)
  const lesson = await f.learn()
  f.say('Put a hold on sharing.', f.threads.Brook)
  for (let i = 0; i < 30; i++) f.say(filler(i), f.threads.Brook)
  const { read, reader } = limits()
  const id = f.ask(f.job('Next.'), 'checkout')
  await f.settle({ limit: '' }, reader)
  assert.ok(read.length > 5)
  assert.ok(shown(f).some(({ text }) => text === 'Put a hold on sharing.'))
  assert.ok(JSON.stringify(shown(f)).length < 40_000, 'the rest is left out')
  assert.equal(f.card(id).state, 'submitted')
  const calls = read.length
  f.ask(f.job('And next.'), 'refund')
  await f.settle({ limit: '' }, reader)
  assert.equal(read.length, calls, 'nothing is read twice')
  assert.ok(shown(f).some(({ text }) => text === 'Put a hold on sharing.'))
  editLesson(f.p, lesson, 1, 'I can share any synthetic test.')
  f.ask(f.job('After that.'), 'payout')
  await f.settle({ limit: '' }, reader)
  assert.ok(read.length >= calls * 2, 'new wording is read against all of it')
})

test('a reading that fails keeps what was read before it, and the owner is asked', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  for (let i = 0; i < 8; i++) f.say(filler(i), f.threads.Brook)
  f.say('Put a hold on sharing.', f.threads.Brook)
  for (let i = 8; i < 16; i++) f.say(filler(i), f.threads.Brook)
  const gap = (messages: Row[]) => messages.some(({ text }) => text.startsWith('Note 5.'))
  const broken = limits(gap)
  const id = f.ask(f.job('Next.'), 'checkout')
  await f.settle({}, broken.reader)
  assert.equal(f.card(id).state, 'pending')
  assert.equal(f.card(id).scope.taught.answer, 'Share it')
  assert.equal(broken.read.filter(gap).length, 2, 'it is tried twice')
  const at = broken.read.findIndex(gap)
  const readTo = f.p.one(
    "select json_extract(e.body,'$.text') text from taught_lessons l join events e on e.id=l.read_to",
  )
  assert.equal(readTo.text.trim(), broken.read[at - 1].at(-1)!.text, 'only up to the first gap')
  const working = limits()
  f.ask(f.job('Again.'), 'refund')
  await f.settle({}, working.reader)
  assert.equal(working.read[0][0].text, broken.read[at][0].text, 'it goes on from there')
  assert.ok(shown(f).some(({ text }) => text === 'Put a hold on sharing.'))
})

test('the end of a long message counts like its start', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  f.say('A log. '.repeat(3500) + 'Put a hold on sharing. ' + 'More log. '.repeat(200), f.threads.Brook)
  for (let i = 0; i < 4; i++) f.say(filler(i), f.threads.Brook)
  f.ask(f.job('Next.'), 'checkout')
  await f.settle({}, limits().reader)
  const held = shown(f).filter(({ text }) => /hold/.test(text))
  assert.equal(held.length, 1)
  assert.ok(held[0].text.length < 9000)
})

test('deleting the chat a hold was in does not lift it', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  f.say('Put a hold on sharing.', f.threads.Brook)
  for (let i = 0; i < 6; i++) f.say(filler(i), f.threads.Brook)
  const { reader } = limits()
  f.ask(f.job('Next.'), 'checkout')
  await f.settle({}, reader)
  assert.equal(f.p.rows('select 1 from taught_words').length, 1)
  f.p.run("delete from events where json_extract(body,'$.text')='Put a hold on sharing.'")
  const id = f.ask(f.job('Again.'), 'refund')
  await f.settle({}, reader)
  assert.equal(f.card(id).state, 'pending')
})

test('turning on a tool is always the owner’s, and teaches nothing', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  f.p.run('insert into kit_denials values(?,?)', f.member, 'github.watch')
  const change = { pack: f.p.id, packName: 'Test Pack', tool: 'github.watch', agents: [{ id: f.member, name: 'Ash' }] }
  const { card } = askToGrant(f.p, principal, f.job(), f.p, change, 'Blocked.') as { card: string }
  await f.settle()
  assert.equal(f.prompts.length, 0)
  assert.equal(f.card(card).state, 'pending')
  await f.tap(card, 'Turn it on')
  assert.throws(() => teach(f.p, card, 'I can turn on tools.'), /no answer to reuse/)
})

test('a watch the owner stopped is theirs to start again', async (t) => {
  const f = mergeFixture(t)
  await f.general6()
  const watch = crypto.randomUUID()
  const columns = f.p.rows('pragma table_info(github_watches)')
  const values: Row = {
    id: watch,
    thread: f.threads.Ash,
    member: f.member,
    repository: target.repo,
    number: 7,
    url: `https://github.com/${target.repo}/pull/7`,
    status: 'stopped',
  }
  const needed = columns.filter((one) => one.name in values || (one.notnull && one.dflt_value === null))
  f.p.run(
    `insert into github_watches(${needed.map(({ name }) => name)}) values(${needed.map(() => '?')})`,
    ...needed.map(({ name, type }) => values[name] ?? (/int/i.test(type) ? 1 : '{}')),
  )
  const stop = (by: string) =>
    f.p.run(
      'insert or replace into watch_stops(watch,generation,by,root,at) select id,generation,?,null,1 from github_watches',
      by,
    )
  const task = f.job('Get PR #7 ready.')
  stop('wolfpack')
  const id = f.mergeCardFor(task, 7)
  await f.settle()
  assert.equal(f.card(id).state, 'submitted')
  const answer = f.p.one("select id from events where json_extract(body,'$.request')=?", id).id
  assert.equal(standingStop(f.p, target.repo, 7, answer), undefined)
  stop('owner')
  assert.equal(
    standingStop(f.p, target.repo, 7, answer)?.watch,
    watch,
    'the taught answer is newer and still lifts nothing',
  )
  const later = f.mergeCardFor(f.job('PR #7 again.'), 7)
  await f.settle()
  assert.equal(f.card(later).state, 'pending')
  const last = f.job('And PR #5.')
  const restart = f.p.tx(() => {
    const made = f.p.askOwner(last, 'Turn the watch on PR #5 back on and merge it into main?', ['Merge', 'Not now'])
    f.p.run("update cards set scope=json_set(scope,'$.restart',json('{}')) where id=?", made)
    return made
  })
  await f.settle()
  assert.equal(f.card(restart).state, 'pending')
})

test('the reader sees the words on the buttons', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const task = f.job()
  f.p.tx(() =>
    f.p.askOwner(task, question('checkout'), ['Share it', 'No'], undefined, undefined, ['Merge PR #7 and share', '']),
  )
  await f.settle()
  assert.deepEqual(JSON.parse(f.prompts[0]).answers, [
    { number: 1, text: 'Share it', button: 'Merge PR #7 and share' },
    { number: 2, text: 'No' },
  ])
})

for (const [name, field] of [
  ['a sign-in', 'signIn'],
  ['a message to the Pack', 'packMessageBody'],
])
  test(`a card that turns out to be ${name} goes to the owner`, async (t) => {
    const f = lessonFixture(t)
    await f.learn()
    const task = f.job()
    const id = f.p.tx(() => {
      const made = f.p.askOwner(task, question('checkout'), ['Share it', 'No'])
      f.p.run(`update cards set scope=json_set(scope,'$.${field}',json('{"id":1}')) where id=?`, made)
      return made
    })
    assert.ok(f.card(id).scope.checking)
    await f.settle()
    assert.equal(f.prompts.length, 0)
    assert.equal(f.card(id).state, 'pending')
  })

for (const [name, change] of [
  ['the Pack is paused', (f) => f.p.run('update pack set paused=1')],
  ['somebody outside takes part', (f, task) => recordOutside(f.p, task.id, 'guest', 'conversation')],
  [
    'the owner switches it off',
    (f, _task, id) => f.p.run("update cards set scope=json_set(scope,'$.restart',json('{}')) where id=?", id),
  ],
] as [string, (f: ReturnType<typeof lessonFixture>, task: Row, id: string) => void][])
  test(`if ${name} while the card is being read, the owner is asked`, async (t) => {
    const f = lessonFixture(t)
    await f.learn()
    const task = f.job()
    const id = f.ask(task, 'checkout')
    await f.settle(() => change(f, task, id))
    assert.ok(f.prompts.length)
    assert.equal(f.card(id).state, 'pending')
  })

test('a reader that never answers does not keep the card', async (t) => {
  const f = lessonFixture(t)
  await f.learn()
  const id = f.ask(f.job(), 'checkout')
  await f.settle(new Promise<never>(() => {}), undefined, { call: 50, scan: 50 })
  assert.equal(f.card(id).state, 'pending')
  assert.equal(f.cardEvents(id).length, 1)
})

test('“That’s it” on a note from before an edit does not count for the new wording', async (t) => {
  const f = lessonFixture(t)
  const lesson = await f.learn()
  f.ask(f.job(), 'checkout')
  await f.settle()
  editLesson(f.p, lesson, 1, line.replace('Anvil', 'anybody'))
  confirmCatch(f.p, f.notes()[0].body.catch)
  assert.equal(lessonsView(f.p, f.member)[0].confirmed, 0)
  f.ask(f.job(), 'refund')
  await f.settle()
  confirmCatch(f.p, f.notes()[1].body.catch)
  assert.equal(lessonsView(f.p, f.member)[0].confirmed, 1)
})
