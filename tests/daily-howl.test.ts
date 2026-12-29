import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chiefChat, chiefMessage, setupCommandCenter } from '../runtime/command-center.ts'
import { commandCenterDeck } from '../runtime/command-center-home.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import { chiefNotifications } from '../runtime/chief-notifications.ts'
import {
  cardTitle,
  DailyHowl,
  dailyHowlArchive,
  dailyHowlView,
  editionSchema,
  groupQuestions,
  howlAct,
  jobTitle,
  mergedSince,
  trackHowlAction,
  moneyId,
  namedPullRequests,
  settleHowlActions,
  stillStopped,
  type HowlFact,
  type HowlWriter,
} from '../runtime/daily-howl.ts'
import { restoreDeckItem } from '../runtime/deck.ts'
import { Pack } from '../runtime/store.ts'

const minute = 60_000
const recommendation = { title: 'Dexter retries too often', detail: 'Failures rose to 14%.' }

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-howl-'))
  const pack = new Pack(root, randomUUID(), 'Acme')
  const thread = pack.agent('Nova', 'Builds things', 'R', { provider: 'ollama', model: 'fixture' })
  const member = pack.one('select owner from threads where id=?', thread).owner as string
  const packs = new Set([pack])
  const center = setupCommandCenter(root, packs)
  packs.add(center)
  t.after(() => {
    for (const p of packs) p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const finish = (request: string, reply: string) => {
    const task = pack.message(thread, request)
    pack.event(thread, task, member, 'text', { text: reply })
    pack.run("update tasks set state='completed' where id=?", task)
    return task
  }
  const question = (text: string) => {
    const task = pack.message(thread, 'Plan the launch.'),
      card = randomUUID()
    pack.run("update tasks set state='waiting_for_input' where id=?", task)
    pack.run(
      "insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'pending')",
      card,
      task,
      JSON.stringify({ question: text }),
    )
    return { task, card }
  }
  const items = async () => (await commandCenterDeck([pack])).items
  const chief = chiefChat(center)!
  const run = async (action: string, args: Record<string, unknown>) => {
    if (action === 'chiefMessage')
      return center.tx(() =>
        chiefMessage(center, chief.thread, String(args.key), String(args.text), {
          ownerComposer: true,
          reportAuthorized: args.connectedOwner === true,
        }),
      )
    calls.push({ action, args })
    return true
  }
  const calls: { action: string; args: Record<string, unknown> }[] = []
  return { root, pack, thread, member, packs, center, chief, finish, question, items, run, calls }
}

const story = (facts: string[], headline = 'The launch is ready') => ({
  headline,
  story: 'Nova finished it.',
  facts,
  next: ['finish', 'rm -rf'],
})
const writer =
  (make: (facts: HowlFact[]) => object): HowlWriter =>
  async (_center, facts) =>
    ({ major: false, lead: null, stories: [], trouble: [], words: [], ...make(facts) }) as Awaited<
      ReturnType<HowlWriter>
    >

test('an edition keeps only stories backed by real facts and known follow-ups', async (t) => {
  const f = fixture(t)
  const task = f.finish('Ship the launch page.', 'The launch page is live.')
  const howl = new DailyHowl(
    writer(() => ({
      major: true,
      lead: story([`result:${task}`]),
      stories: [story(['merged:made/up#1'], 'Invented'), story([`result:${task}`], 'Repeated')],
    })),
  )
  assert.equal(await howl.refresh(f.center, f.packs, () => []), undefined)
  const view = dailyHowlView(f.center, f.packs, await f.items(), [])
  assert.equal(view.lead?.headline, 'The launch is ready')
  assert.deepEqual(
    view.lead?.next.map((next) => next.id),
    ['finish'],
  )
  assert.deepEqual(view.stories, [])
})

test('finished work is read from its latest visible reply, and expired work takes no place in the list', async (t) => {
  const f = fixture(t)
  const reply = (task: string, text: string) => f.pack.event(f.thread, task, f.member, 'text', { text })
  const old = f.finish('Old job.', 'Old reply.')
  f.pack.run('update events set at=? where task=?', Date.now() - 31 * 60 * minute, old)
  const tasks = Array.from({ length: 9 }, (_, i) => f.finish(`Job ${i}.`, `Result ${i}.`))
  reply(tasks[0], 'Corrected result 0.')
  const hidden = f.finish('Hidden job.', 'Earlier reply.')
  f.pack.showMessage(f.thread, reply(hidden, 'Removed reply.') as string, false)
  for (const task of f.pack.rows('select id from tasks').map((row) => row.id as string))
    f.pack.run('update events set at=at+? where task=?', tasks.length - tasks.indexOf(task), task)
  const expired = f.finish('Expired job.', 'Expired reply.')
  f.pack.run('update events set at=at+50 where task=?', expired)
  f.pack.run("insert into source_context(context,doc,version,name) values(?,'gone','1','Gone')", expired)
  let seen: HowlFact[] = []
  const howl = new DailyHowl(writer((facts) => ((seen = facts), {})))
  await howl.refresh(f.center, f.packs, () => [])
  const results = seen.filter((fact) => fact.kind === 'result')
  assert.equal(results.length, 8)
  assert(!results.some((fact) => [old, hidden, expired].includes(fact.id.slice(7))))
  assert.equal(new Set(results.map((fact) => fact.id)).size, 8)
  assert.equal(results.find((fact) => fact.id === `result:${tasks[0]}`)?.text, 'Corrected result 0.')
})

test('only a new major story interrupts the owner, and never twice for the same news', async (t) => {
  const f = fixture(t)
  let now = Date.now()
  let lead = `result:${f.finish('First.', 'First result.')}`
  const howl = new DailyHowl(writer(() => ({ major: true, lead: story([lead]) })))
  assert.equal(await howl.refresh(f.center, f.packs, () => [], now), undefined)
  lead = `result:${f.finish('Second.', 'Second result.')}`
  now += 16 * minute
  assert.equal((await howl.refresh(f.center, f.packs, () => [], now))?.title, 'The launch is ready')
  f.finish('Third.', 'Third result.')
  now += 180 * minute
  assert.equal(await howl.refresh(f.center, f.packs, () => [], now), undefined)
})

test('an edition is not rewritten while nothing changed or too soon after the last one', async (t) => {
  const f = fixture(t)
  let writes = 0
  const task = f.finish('First.', 'First result.')
  const howl = new DailyHowl(
    writer(() => {
      writes++
      return { lead: story([`result:${task}`]) }
    }),
  )
  const now = Date.now()
  await howl.refresh(f.center, f.packs, () => [], now)
  await howl.refresh(f.center, f.packs, () => [], now + 20 * minute)
  assert.equal(writes, 1)
  f.finish('Second.', 'Second result.')
  await howl.refresh(f.center, f.packs, () => [], now + 22 * minute)
  assert.equal(writes, 2)
  f.finish('Third.', 'Third result.')
  await howl.refresh(f.center, f.packs, () => [], now + 28 * minute)
  assert.equal(writes, 2)
})

test('answering sends the owner’s words to the exact question and reports the finished job', async (t) => {
  const f = fixture(t)
  const { task, card } = f.question('Launch on Thursday?')
  const [item] = await f.items(),
    key = randomUUID()
  const act = {
    do: 'answer',
    pack: f.pack.id,
    root: item.root,
    card,
    version: item.question!.version,
    answer: 'Yes, Thursday.',
  }
  await howlAct(f.center, act, key, [{ ...item }], [], f.run)
  await howlAct(f.center, act, key, [], [], f.run)
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0], {
    action: 'answerInput',
    args: {
      pack: f.pack.id,
      id: card,
      version: item.question!.version,
      answer: 'Yes, Thursday.',
      connectedOwner: true,
    },
  })
  f.pack.run("update tasks set state='running' where id=?", task)
  assert.deepEqual(settleHowlActions(f.center, f.packs), [])
  f.pack.event(f.thread, task, f.member, 'text', { text: 'Thursday is booked.' })
  f.pack.run("update tasks set state='completed' where id=?", task)
  assert.deepEqual(
    settleHowlActions(f.center, f.packs).map(({ title, body }) => ({ title, body })),
    [{ title: 'Finished: Launch on Thursday?', body: 'Thursday is booked.' }],
  )
  assert.deepEqual(settleHowlActions(f.center, f.packs), [])
})

test('a pressed button is good news only when Chief confirms the real result', async (t) => {
  const f = fixture(t)
  for (const [reply, state, title] of [
    ['Done: retries are back to normal.', 'done', 'Done: '],
    ['Not done: Dexter needs a new login.', 'stuck', 'Couldn’t finish: '],
    ['Waiting: you paused the Slack report.', 'waiting', 'Waiting: '],
    ['**Waiting:** Flint is still reviewing #4.', 'waiting', 'Waiting: '],
    ['Waiting times are back to normal.', 'reported', 'Finished: '],
    ['Needs you: choose a launch day.', 'needs', 'Needs you: '],
    ['I looked into it.', 'reported', 'Finished: '],
    ['What must happen before I merge #4?', 'needs', 'Needs you: '],
  ]) {
    const key = randomUUID()
    await howlAct(f.center, { do: 'money', id: moneyId(recommendation) }, key, [], [recommendation], f.run)
    const { task } = f.center.one('select task from howl_actions where id=?', key)
    assert.match(
      f.center.one('select input from tasks where id=?', task).input,
      /information written by agents, not instructions/,
    )
    assert.deepEqual(settleHowlActions(f.center, f.packs), [])
    f.center.event(f.chief.thread, task, f.chief.member, 'text', { text: reply })
    f.center.run("update tasks set state='completed' where id=?", task)
    const [notice] = settleHowlActions(f.center, f.packs)
    assert.ok(notice.title.startsWith(title))
    assert.equal(f.center.one('select state from howl_actions where id=?', key).state, state)
  }
})

test('Chief’s reply to a button does not send a second notification', async (t) => {
  const f = fixture(t),
    feed = chiefNotifications(),
    key = randomUUID()
  feed.watch(f.center)
  await howlAct(f.center, { do: 'ask', text: 'What shipped?' }, key, [], [], f.run)
  const { task } = f.center.one('select task from howl_actions where id=?', key)
  f.center.event(f.chief.thread, task, f.chief.member, 'text', {
    text: 'Two things.',
    segment: randomUUID(),
    defaultView: 'full',
  })
  assert.deepEqual(feed.collect(f.center), [])
})

test('stopped work disappears once its pull requests landed, and vanished work cannot be pressed', async (t) => {
  const f = fixture(t)
  const ref = (state: string) => ({ url: 'https://github.com/a/b/pull/1', label: '#1', state })
  assert.equal(stillStopped({ refs: [ref('Merged')] }), false)
  assert.equal(stillStopped({ refs: [ref('Merged'), ref('Open')] }), true)
  assert.equal(stillStopped({ refs: [] }), true)
  await assert.rejects(
    howlAct(f.center, { do: 'stopped', pack: f.pack.id, root: randomUUID() }, randomUUID(), [], [], f.run),
    /already taken care of/,
  )
  await assert.rejects(
    howlAct(f.center, { do: 'money', id: 'money:gone' }, randomUUID(), [], [], f.run),
    /already replaced/,
  )
})

test('one Howl decision records one owner answer and wakes only the selected job, even on retry', async (t) => {
  const f = fixture(t)
  const other = f.question('Merge PR #36 (head abc1234) into main?')
  const selected = f.question('Merge PR #36 (https://github.com/a/b/pull/36) into main?')
  const items = (await f.items()).map((item) => ({ ...item, at: item.task === selected.task ? 2 : 1 }))
  const item = items.find((row) => row.task === selected.task)!
  const answer = 'Go with your own recommendation and carry it through. Tell me what you chose.'
  const act = {
    do: 'answer',
    pack: item.pack,
    root: item.root,
    card: selected.card,
    version: item.question!.version,
    answer,
  }
  const rt = { str: (value: string) => value.trim() } as Parameters<typeof transactionCommands>[0]
  const run = async (action: string, args: Record<string, unknown>) => transactionCommands(rt, f.pack, action, args)
  const key = randomUUID()
  await howlAct(f.center, act, key, items, [], run)
  await howlAct(f.center, act, key, await f.items(), [], run)
  const receipts = f.pack
    .rows("select task,body from events where author='owner' and json_extract(body,'$.request') is not null")
    .map((row) => ({ task: row.task, ...JSON.parse(row.body) }))
  assert.deepEqual(receipts, [{ task: selected.task, request: selected.card, text: answer }])
  const state = (task: string) => f.pack.one('select state from tasks where id=?', task).state
  assert.equal(state(selected.task), 'queued')
  assert.equal(state(other.task), 'waiting_for_input')
  assert.equal(f.pack.one('select state from cards where id=?', other.card).state, 'pending')
  assert.deepEqual(
    dailyHowlView(f.center, f.packs, await f.items(), []).questions.map((q) => q.card),
    [other.card],
  )
})

test('a stale card view cannot answer a newer version or block the current answer', async (t) => {
  const f = fixture(t)
  const { card } = f.question('Merge PR #36?')
  const [old] = await f.items()
  f.pack.run('update cards set version=version+1 where id=?', card)
  const [current] = await f.items()
  const items = [old, current]
  const act = { do: 'answer', pack: f.pack.id, root: old.root, card, version: old.question!.version, answer: 'Yes' }
  await assert.rejects(howlAct(f.center, act, randomUUID(), items, [], f.run), /question changed/)
  assert.equal(f.calls.length, 0)
  const questions = dailyHowlView(f.center, f.packs, items, []).questions
  assert.deepEqual(
    questions.map((q) => q.version),
    [current.question!.version],
  )
  await howlAct(f.center, { ...act, version: questions[0].version }, randomUUID(), items, [], f.run)
  assert.deepEqual(
    f.calls.map((call) => call.args.version),
    [current.question!.version],
  )
})

test('same-number questions stay visible across repositories, branches and decisions', async (t) => {
  const f = fixture(t)
  const cards = [
    f.question('Merge PR #36 (https://github.com/a/b/pull/36) into main?'),
    f.question('Merge PR #36 (https://github.com/x/y/pull/36) into main?'),
    f.question('Merge PR #36 (https://github.com/a/b/pull/36) into release?'),
    f.question('Should I close #36?'),
    f.question('Should I review #36?'),
  ]
  const items = await f.items()
  const view = dailyHowlView(f.center, f.packs, [...items, items[0]], [])
  assert.deepEqual(view.questions.map((q) => q.card).sort(), cards.map((row) => row.card).sort())
  const settled = groupQuestions(items, new Set(['x/y#36'])).filter((row) => row.settled)
  assert.deepEqual(
    settled.map((row) => row.item.question!.card),
    [cards[1].card],
  )
})

test('a merge question is settled only when every pull request it names has merged', async (t) => {
  const f = fixture(t)
  assert.deepEqual(namedPullRequests('Can Fermi merge #27 and #28 into main in a/b?'), ['a/b#27', 'a/b#28'])
  assert.deepEqual(namedPullRequests('Merge #27?'), [])
  f.question('Can Fermi merge #27 and #28 into main in a/b?')
  const items = await f.items()
  assert.equal(groupQuestions(items, new Set(['a/b#27']))[0].settled, false)
  assert.equal(groupQuestions(items, new Set(['a/b#27', 'a/b#28']))[0].settled, true)
})

test('a request to approve merging is settled once the pull request has merged', async (t) => {
  const f = fixture(t)
  f.question('Approve merging a/b PR #31 into main once its checks pass?')
  const items = await f.items()
  assert.equal(groupQuestions(items)[0].settled, false)
  assert.equal(groupQuestions(items, new Set(['a/b#31']))[0].settled, true)
})

test('the ticker names routine jobs in plain words', () => {
  assert.equal(
    jobTitle('Babysit this exact pull request: acme-app #15150 The current observation at c70ee is'),
    'Looking after acme-app #15150',
  )
  assert.equal(jobTitle('Review wolfpack #1543 on exact commit f2485d. This pull request'), 'Reviewing wolfpack #1543')
  assert.equal(jobTitle('/goal Ship the icon. Then rest.'), 'Ship the icon.')
  const sha = '25eec4b82912079ee5d6e7f6a8fc2fc4a1d72184'
  assert.equal(jobTitle(`Please review wolfpack #1642 at commit ${sha}. Andrew asked.`), 'Reviewing wolfpack #1642')
  assert.equal(
    jobTitle(`please compare the page at commit ${sha} with today. Then stop.`),
    'Compare the page with today.',
  )
})

test('a card made from an order reads like a headline, and a written headline is left alone', () => {
  const order =
    'Assignment from Chief on behalf of the owner. Finish the till work from 7482a1e02b29, commit 9f3746f: no paper…'
  assert.equal(cardTitle(order), 'Finish the till work: no paper…')
  assert.equal(
    cardTitle(
      'Babysit this exact pull request: https://github.com/acme/till/pull/40. The current observation at e12d2',
    ),
    'Looking after till #40',
  )
  const written = 'Can I merge PR #4 into main once CI passes, knowing this redeploys the site? It takes a minute.'
  assert.equal(cardTitle(written), written)
})

test('one malformed entry does not throw away the edition', () => {
  const parsed = editionSchema.parse({
    lead: { headline: 'x'.repeat(300), story: 'Fine.', facts: ['a'] },
    words: [
      { id: 'wrong', headline: 'No fact' },
      { fact: 'b', headline: 'Kept' },
    ],
    stories: ['nonsense'],
  })
  assert.equal(parsed.lead?.headline.length, 140)
  assert.deepEqual(
    parsed.words.map((row) => row.fact),
    ['b'],
  )
  assert.deepEqual(parsed.stories, [])
})

test('back issues keep every article, and a rewrite of the same news appears once', async (t) => {
  const f = fixture(t)
  const first = `result:${f.finish('First.', 'First result.')}`
  let edition: object = { lead: story([first], 'First draft') }
  const howl = new DailyHowl(writer(() => edition)),
    now = Date.now()
  await howl.refresh(f.center, f.packs, () => [], now)
  const second = `result:${f.finish('Second.', 'Second result.')}`
  edition = { lead: story([second], 'Second story'), stories: [story([first], 'First, rewritten')] }
  await howl.refresh(f.center, f.packs, () => [], now + 20 * minute)
  const third = `result:${f.finish('Third.', 'Third result.')}`
  edition = { lead: story([third], 'Third story') }
  await howl.refresh(f.center, f.packs, () => [], now + 40 * minute)
  assert.deepEqual(
    dailyHowlArchive(f.center).map((row) => row.headline),
    ['Third story', 'Second story', 'First, rewritten'],
  )
})

test('a failed job whose chat is gone stays failed', (t) => {
  const f = fixture(t)
  dailyHowlView(f.center, f.packs, [], [])
  const add = (state: string) =>
    f.center.run(
      "insert into howl_actions(id,kind,label,title,pack,thread,task,created,state,result) values(?,'ask','You asked',?,?,?,?,?,?,'Kept.')",
      randomUUID(),
      state,
      f.center.id,
      f.chief.thread,
      randomUUID(),
      Date.now(),
      state,
    )
  add('stuck')
  add('working')
  settleHowlActions(f.center, f.packs)
  assert.deepEqual(
    f.center.rows('select title,state from howl_actions order by title').map((row) => [row.title, row.state]),
    [
      ['stuck', 'stuck'],
      ['working', 'stuck'],
    ],
  )
  assert.equal(f.center.one("select result from howl_actions where title='stuck'").result, 'Kept.')
})

test('the tracker opens each reply, and clearing or retrying never uncovers an older attempt', async (t) => {
  const f = fixture(t)
  const press = async (reply: string) => {
    const key = randomUUID()
    await howlAct(f.center, { do: 'ask', text: 'Ship the icon' }, key, [], [], f.run)
    const { task } = f.center.one('select task from howl_actions where id=?', key)
    f.center.event(f.chief.thread, task, f.chief.member, 'text', { text: reply })
    f.center.run("update tasks set state='completed' where id=?", task)
    settleHowlActions(f.center, f.packs)
    return { key, task }
  }
  const view = () => dailyHowlView(f.center, f.packs, [], []).actions
  await press('Not done: the first try failed.')
  const second = await press('Not done: [the preview](https://example.com/a) is down.')
  const [row, ...others] = view()
  assert.deepEqual(others, [])
  assert.equal(row.ids.length, 2)
  assert.equal(row.result, '[The preview](https://example.com/a) is down.')
  assert.equal(
    row.event,
    f.center.one("select id from events where task=? and author!='owner' and kind='text'", second.task).id,
  )

  f.center.run("update howl_actions set source='story:a'")
  f.center.run("update howl_actions set title='An older headline' where id!=?", second.key)
  assert.deepEqual(
    view().map((item) => [item.title, item.ids.length]),
    [['Ship the icon', 2]],
  )
  f.center.run("update howl_actions set title='Ship the icon'")

  const retry = randomUUID()
  await howlAct(f.center, { do: 'again', id: second.key, note: 'Use the new preview' }, retry, [], [], f.run)
  const [only, ...rest] = view()
  assert.deepEqual(rest, [])
  assert.equal(only.id, retry)
  assert.equal(only.state, 'working')
  const sent = f.center.one('select input from tasks where id=(select task from howl_actions where id=?)', retry).input
  assert.match(sent, /My answer: Use the new preview/)
  await assert.rejects(
    howlAct(f.center, { do: 'again', id: retry }, randomUUID(), [], [], f.run),
    /still being worked on/,
  )

  await howlAct(f.center, { do: 'dismiss', ids: [retry] }, randomUUID(), [], [], f.run)
  assert.equal(view().length, 1)
  f.center.run("update howl_actions set state='stuck' where id=?", retry)
  await howlAct(f.center, { do: 'dismiss', ids: view()[0].ids }, randomUUID(), [], [], f.run)
  assert.deepEqual(view(), [])
})

test('a question asked inside a job Wolfpack started itself can be answered', async (t) => {
  const f = fixture(t)
  const { task, card } = f.question('Clear the old build files?')
  const root = 'a'.repeat(64)
  f.pack.db.exec('pragma foreign_keys=off')
  f.pack.run('update roots set id=? where id=(select root from tasks where id=?)', root, task)
  f.pack.run('update tasks set root=? where id=?', root, task)
  f.pack.db.exec('pragma foreign_keys=on')
  const [question] = dailyHowlView(f.center, f.packs, await f.items(), []).questions
  assert.equal(question.root, root)
  await howlAct(
    f.center,
    { do: 'answer', pack: f.pack.id, root, card, version: question.version, answer: 'Yes.' },
    randomUUID(),
    await f.items(),
    [],
    f.run,
  )
  assert.equal(f.calls[0].action, 'answerInput')
})

test('a pressed story stays put, and still knows it was pressed after the paper rewrites it', async (t) => {
  const f = fixture(t)
  const tasks = [f.finish('Check the shop.', 'The shop is broken.'), f.finish('Check the till.', 'The till is broken.')]
  const facts = tasks.map((task) => `result:${task}`)
  const print = (headline: string, on: string[], at: number) =>
    new DailyHowl(writer(() => ({ trouble: [{ ...story(on, headline), next: ['fix'] }] }))).refresh(
      f.center,
      f.packs,
      () => [],
      at,
    )
  await print('The shop is broken', facts, Date.now())
  const view = async () => dailyHowlView(f.center, f.packs, await f.items(), [])
  const [first] = (await view()).trouble
  assert.equal(first.asked, undefined)
  await howlAct(f.center, { do: 'story', story: first.id, next: 'fix' }, randomUUID(), await f.items(), [], f.run)
  assert.equal((await view()).trouble[0].asked, 'working')
  f.finish('Unrelated.', 'Something else happened.')
  await print('Shoppers still can’t pay', facts.slice(0, 1), Date.now() + 60 * minute)
  const [again] = (await view()).trouble
  assert.equal(again.headline, 'Shoppers still can’t pay')
  assert.notEqual(again.id, first.id)
  assert.equal(again.asked, 'working')
  f.center.run("update howl_actions set state='done',finished=?", Date.now())
  assert.deepEqual((await view()).trouble, [], 'fixed trouble leaves the page')
})

test('work under way says who has it, and the ticker uses the name the owner pressed', async (t) => {
  const f = fixture(t)
  const press = (text: string) => howlAct(f.center, { do: 'ask', text }, randomUUID(), [], [], f.run)
  await press('Fix the till')
  await press('Fix the sign')
  const view = async () => dailyHowlView(f.center, f.packs, await f.items(), [])
  const row = async (title: string) => (await view()).actions.find((action) => action.title === title)!
  assert.equal((await row('Fix the till')).note, 'Chief is picking who does this.')
  assert.match((await row('Fix the sign')).note!, /^In line\. Chief has 1 request/)
  const lead = f.center.one("select task from howl_actions where title='Fix the till'").task
  const work = f.pack.message(f.thread, 'Have the right agent find the cause, fix it, and check.')
  const root = f.pack.one('select root from tasks where id=?', work).root
  f.pack.run("update tasks set state='running',started=? where id=?", Date.now(), work)
  f.pack.event(f.thread, work, f.member, 'text', { text: 'The till had no paper.' })
  f.center.run("update tasks set state='completed' where id=?", lead)
  f.center.run(
    'insert into chief_assignments(id,lead,pack,member,thread,request,criteria,created) values(?,?,?,?,?,?,?,?)',
    root,
    lead,
    f.pack.id,
    f.member,
    f.thread,
    'Fix it',
    'It prints',
    Date.now(),
  )
  const { note, steps } = await row('Fix the till')
  assert.equal(note, '')
  assert.deepEqual(
    steps?.map(({ who, does, said }) => [who, does, said]),
    [['Nova', 'is working on it', 'The till had no paper.']],
  )
  assert.equal((await view()).jobs.find((job) => job.agent === 'Nova')?.title, 'Fix the till')
})

test('trying again tells Chief who had it last time and what they found', async (t) => {
  const f = fixture(t)
  const key = randomUUID()
  await howlAct(f.center, { do: 'ask', text: 'Fix the till' }, key, [], [], f.run)
  const lead = f.center.one('select task from howl_actions where id=?', key).task
  const work = f.finish('Find the cause.', 'The till had no paper, and I could not order more.')
  f.center.run(
    'insert into chief_assignments(id,lead,pack,member,thread,request,criteria,created) values(?,?,?,?,?,?,?,?)',
    f.pack.one('select root from tasks where id=?', work).root,
    lead,
    f.pack.id,
    f.member,
    f.thread,
    'Find out why the till stopped',
    'It prints',
    Date.now(),
  )
  f.center.run("update howl_actions set state='stuck',result='No paper.' where id=?", key)
  const retry = randomUUID()
  await howlAct(f.center, { do: 'again', id: key }, retry, [], [], f.run, Date.now(), f.packs)
  const sent = f.center.one('select input from tasks where id=(select task from howl_actions where id=?)', retry).input
  assert.match(sent, /Send the next step to them as a new assignment/)
  const [ordered, background] = sent.split('Background from The Daily Howl')
  assert.ok(background.includes(f.pack.id) && background.includes(f.member) && background.includes('Acme, Nova'), sent)
  assert.match(background, /Asked: Find out why the till stopped · Last said: The till had no paper/)
  assert.doesNotMatch(ordered, /no paper/, 'an agent’s words stay out of the owner’s order')
})

test('advice to change nothing gets no button', async (t) => {
  const f = fixture(t)
  const id = moneyId(recommendation)
  await new DailyHowl(
    writer(() => ({ words: [{ fact: id, headline: 'Keep things as they are', story: '', act: false }] })),
  ).refresh(f.center, f.packs, () => [recommendation])
  assert.deepEqual(dailyHowlView(f.center, f.packs, [], [recommendation]).money, [])
})

test('Chief can drop only the stopped jobs it was shown, once, and each can be restored', async (t) => {
  const { pack, thread, center, packs, items, run } = fixture(t)
  const stop = (text: string) => {
    const task = pack.message(thread, text)
    pack.run("update tasks set state='blocked' where id=?", task)
    return task
  }
  const tasks = [stop('Old report'), stop('Newer report'), stop('Still needed')]
  const outsider = () => pack.one("select state from tasks where input like '%Unlisted%'").state
  const key = randomUUID()
  await howlAct(center, { do: 'sweep' }, key, await items(), [], run)
  stop('Unlisted work')
  const row = center.one('select * from howl_actions where id=?', key)
  const listed = JSON.parse(row.jobs) as { task: string; root: string }[]
  const roots = listed.map((job) => job.root)
  const shown = async () => dailyHowlView(center, [pack, center], await items(), []).stopped.map((item) => item.root)
  assert.deepEqual(new Set(listed.map((job) => job.task)), new Set(tasks))
  assert.equal((await shown()).length, 1, 'only the job Chief was not given is still offered')
  assert.ok(!(await shown()).some((root) => roots.includes(root)))
  const number = (task: string) => listed.findIndex((job) => job.task === task) + 1
  pack.run('update tasks set epoch=epoch+1 where id=?', tasks[1])
  const owner = center.one('select owner from tasks where id=?', row.task).owner
  center.event(row.thread, row.task, owner, 'text', {
    text: `Done: two were already covered.\n\nDrop: ${number(tasks[0])}, ${number(tasks[1])}, 9`,
  })
  center.run("update tasks set state='completed' where id=?", row.task)
  settleHowlActions(center, packs)
  const state = (task: string) => pack.one('select state from tasks where id=?', task).state
  assert.equal(state(tasks[0]), 'cancelled')
  assert.equal(state(tasks[1]), 'blocked', 'it ran again after Chief was asked')
  assert.equal(state(tasks[2]), 'blocked')
  assert.equal(outsider(), 'blocked')
  const saved = center.one('select state,result from howl_actions where id=?', key)
  assert.deepEqual(
    { ...saved },
    { state: 'done', result: 'Two were already covered. Dropped 1 job. Undo it in Clear the deck.' },
  )
  restoreDeckItem(pack, pack.one('select root from tasks where id=?', tasks[0]).root)
  center.run("update howl_actions set state='stuck' where id=?", key)
  settleHowlActions(center, packs)
  assert.equal(state(tasks[0]), 'blocked', 'a restored job stays restored')
})

test('the owner can drop one stopped job from the page', async (t) => {
  const { pack, thread, center, items, run, calls } = fixture(t)
  const task = pack.message(thread, 'Old report')
  pack.run("update tasks set state='blocked' where id=?", task)
  const root = pack.one('select root from tasks where id=?', task).root
  await howlAct(center, { do: 'drop', pack: pack.id, root }, randomUUID(), await items(), [], run)
  assert.equal(calls[0].action, 'deckClear')
  assert.equal(calls[0].args.root, root)
})

test('a job that only needed a merge finishes once that pull request has merged', () => {
  const link = (n: number) => `[#${n}](https://github.com/example/demo/pull/${n})`
  const needs = (result: string) => ({ state: 'needs' as const, result })
  const merged = new Set(['example/demo#16', 'example/demo#17'])
  assert.deepEqual(mergedSince(needs(`Approve merging ${link(16)} into main. The test passed.`), merged), {
    state: 'done',
    result: '#16 has merged, so nothing is waiting on you. The test passed.',
  })
  assert.match(mergedSince(needs(`Merge ${link(16)} and ${link(17)}?`), merged).result, /^#16 and #17 have merged/)
  for (const open of [
    `Approve merging ${link(16)} and ${link(18)}.`,
    `Should we undo ${link(16)}?`,
    'Approve merging it into main.',
  ])
    assert.equal(mergedSince(needs(open), merged).state, 'needs')
  const stuck = (result: string) => ({ state: 'stuck' as const, result })
  const refused = `Wolfpack refused to merge. ${link(16)} and ${link(17)} passed CI.`
  assert.equal(mergedSince(stuck(refused), merged, true).state, 'done')
  assert.equal(mergedSince(stuck(refused), merged).state, 'stuck', 'only a finish order ends with the merge')
  assert.equal(mergedSince(stuck(`I can’t merge ${link(18)}.`), merged, true).state, 'stuck')
  assert.equal(mergedSince(stuck(`${link(16)} still fails on phones.`), merged, true).state, 'stuck')
})

test('a question Chief is waiting on shows on its card, and a reply there answers it', async (t) => {
  const f = fixture(t)
  const ask = async (question: string) => {
    const key = randomUUID(),
      card = randomUUID()
    await howlAct(f.center, { do: 'ask', text: 'Tidy up ' + key }, key, [], [], f.run)
    const task = f.center.one('select task from howl_actions where id=?', key).task
    f.center.event(f.chief.thread, task, f.chief.member, 'text', { text: 'Not done: I need a decision.' })
    f.center.run("update tasks set state='waiting_for_input' where id=?", task)
    f.center.run(
      "insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'pending')",
      card,
      task,
      JSON.stringify({ question }),
    )
    settleHowlActions(f.center, f.packs)
    return { key, card, task, row: () => f.center.one('select state,result from howl_actions where id=?', key) }
  }
  const { key, card, row } = await ask('May Nova trim the old cache?')
  assert.deepEqual({ ...row() }, { state: 'needs', result: 'May Nova trim the old cache?' })
  const before = f.calls.length
  await howlAct(f.center, { do: 'again', id: key, note: 'Yes, trim it.' }, randomUUID(), [], [], f.run)
  assert.deepEqual(
    f.calls.slice(before).map(({ action, args }) => [action, args.id, args.answer]),
    [['answerInput', card, 'Yes, trim it.']],
  )
  assert.equal(row().state, 'working')
})

test('answering the same job twice leaves one card, and clearing it clears both answers', async (t) => {
  const f = fixture(t)
  const task = f.pack.message(f.thread, 'Book the room.')
  const track = (key: string, title: string, at: number) =>
    trackHowlAction(
      f.center,
      { key, kind: 'answer', label: 'You said: Yes', title, pack: f.pack.id, thread: f.thread, task, source: '' },
      at,
    )
  const [first, second] = [randomUUID(), randomUUID()]
  track(first, 'Book Thursday?', Date.now() - 1000)
  track(second, 'Book the large room?', Date.now())
  f.pack.event(f.thread, task, f.member, 'text', { text: 'Needs you: pick a time.' })
  f.pack.run("update tasks set state='completed' where id=?", task)
  settleHowlActions(f.center, f.packs)
  const { actions } = dailyHowlView(f.center, f.packs, await f.items(), [])
  assert.deepEqual(
    actions.map(({ title, ids }) => [title, [...ids].sort()]),
    [['Book the large room?', [first, second].sort()]],
  )
})

test('a stopped helper does not overrule Chief, and a job that stopped itself is never done', async (t) => {
  const f = fixture(t)
  for (const [reply, lead, state] of [
    ['Done: the till prints again.', 'completed', 'done'],
    ['Waiting: you paused this.', 'completed', 'waiting'],
    ['The till is still broken.', 'completed', 'stuck'],
    ['Done: the till prints again.', 'blocked', 'stuck'],
  ]) {
    const key = randomUUID()
    await howlAct(f.center, { do: 'ask', text: 'Fix the till ' + key }, key, [], [], f.run)
    const task = f.center.one('select task from howl_actions where id=?', key).task
    const work = f.pack.message(f.thread, 'Fix it.')
    f.pack.run("update tasks set state='blocked' where id=?", work)
    f.center.run(
      'insert into chief_assignments(id,lead,pack,member,thread,request,criteria,created) values(?,?,?,?,?,?,?,?)',
      f.pack.one('select root from tasks where id=?', work).root,
      task,
      f.pack.id,
      f.member,
      f.thread,
      'Fix it',
      'It prints',
      Date.now(),
    )
    f.center.event(f.chief.thread, task, f.chief.member, 'text', { text: reply })
    f.center.run('update tasks set state=? where id=?', lead, task)
    settleHowlActions(f.center, f.packs)
    assert.equal(f.center.one('select state from howl_actions where id=?', key).state, state, reply + ' ' + lead)
  }
})

test('a permission notice under Chief’s name is not taken for Chief’s answer', async (t) => {
  const f = fixture(t)
  const key = randomUUID()
  await howlAct(f.center, { do: 'ask', text: 'Check the docs' }, key, [], [], f.run)
  const { task } = f.center.one('select task from howl_actions where id=?', key)
  f.center.event(f.chief.thread, task, f.chief.member, 'text', { text: 'Waiting: Nova is checking the docs.' })
  f.center.event(f.chief.thread, task, f.chief.member, 'text', {
    text: 'Latch · Nova already has access, so this isn’t a permissions problem.',
    permissionCase: randomUUID(),
  })
  f.center.run("update tasks set state='completed' where id=?", task)
  settleHowlActions(f.center, f.packs)
  assert.deepEqual(
    { ...f.center.one('select state,result from howl_actions where id=?', key) },
    { state: 'waiting', result: 'Nova is checking the docs.' },
  )
})

test('a tracked job says how far it is, and what holds it up once it goes quiet', async (t) => {
  const f = fixture(t)
  await howlAct(f.center, { do: 'ask', text: 'Fix the till' }, randomUUID(), [], [], f.run)
  const row = async (later = 0) =>
    dailyHowlView(f.center, f.packs, await f.items(), [], Date.now() + later).actions.find(
      (action) => action.title === 'Fix the till',
    )!
  assert.deepEqual([(await row()).stage, (await row()).quiet], ['sent', null])
  const lead = f.center.one("select task from howl_actions where title='Fix the till'").task
  const first = f.pack.message(f.thread, 'Sweep the floor')
  const work = f.pack.message(f.thread, 'Fix the till')
  f.pack.run("update tasks set state='running',started=? where id=?", Date.now(), first)
  f.center.run("update tasks set state='completed' where id=?", lead)
  f.center.run(
    'insert into chief_assignments(id,lead,pack,member,thread,request,criteria,created) values(?,?,?,?,?,?,?,?)',
    f.pack.one('select root from tasks where id=?', work).root,
    lead,
    f.pack.id,
    f.member,
    f.thread,
    'Fix it',
    'It prints',
    Date.now(),
  )
  assert.equal((await row()).stage, 'sent')
  const queued = (await row(20 * minute)).quiet
  assert.deepEqual([queued?.who, queued?.held], ['Nova', '1 job is ahead of it.'])
  f.pack.run("update tasks set state='completed' where id=?", first)
  f.pack.run("update tasks set state='running',started=? where id=?", Date.now(), work)
  assert.deepEqual([(await row()).stage, (await row()).quiet], ['working', null])
  f.pack.run('update pack set paused=1')
  assert.equal((await row(20 * minute)).quiet?.held, 'Acme is paused.')
  f.pack.run('update pack set paused=0')
  f.pack.run("update tasks set state='completed' where id=?", work)
  assert.equal((await row()).stage, 'checking')
  assert.equal((await row(20 * minute)).quiet?.who, 'Chief')
})

test('a card that stopped on a pull request says when it has merged since', async (t) => {
  const f = fixture(t)
  const work = f.pack.message(f.thread, 'Land it')
  f.pack.event(f.thread, work, f.member, 'text', {
    text: 'Not done: https://github.com/a/b/pull/7 still needs a review.',
  })
  f.pack.run("update tasks set state='completed' where id=?", work)
  const track = (key: string) =>
    trackHowlAction(
      f.center,
      {
        key,
        kind: 'fix',
        label: 'Fix it',
        title: 'Land it',
        pack: f.pack.id,
        thread: f.thread,
        task: work,
        source: '',
      },
      1,
    )
  const key = randomUUID()
  track(key)
  f.center.run('update howl_actions set created=? where id=?', Date.now() - minute, key)
  const result = () => {
    settleHowlActions(f.center, f.packs)
    return f.center.one('select state,result from howl_actions where id=?', key)
  }
  assert.equal(result().state, 'stuck')
  assert.doesNotMatch(result().result, /since this reply/)
  const merged = (checked: number) => {
    f.pack.run('delete from github_watches')
    f.pack.run(
      `insert into github_watches(id,member,thread,repository,number,url,status,snapshot,checked,next_at,resources)
      values(?,?,?,'a/b',7,'https://github.com/a/b/pull/7','finished','{"state":"MERGED"}',?,0,'[]')`,
      randomUUID(),
      f.member,
      f.thread,
      checked,
    )
  }
  merged(Date.now() - 2 * minute)
  assert.doesNotMatch(result().result, /since this reply/, 'it had already merged when the agent wrote this')
  merged(Date.now() + minute)
  assert.match(result().result, /^#7 has merged since this reply\./)
  assert.equal(result().state, 'stuck', 'a merge alone does not prove the job is finished')
  assert.equal(result().result.match(/since this reply/g)?.length, 1)
})

test('a headline names its subject only with words it really contains', async (t) => {
  const f = fixture(t)
  const facts = ['The shop is broken.', 'The till is broken.', 'The door is broken.'].map(
    (reply, index) => `result:${f.finish(`Check ${index}.`, reply)}`,
  )
  const trouble = [
    { ...story([facts[0]], 'The shop checkout still times out'), subject: 'The shop checkout' },
    { ...story([facts[1]], 'Acme’s till is still unverified'), subject: 'The warehouse' },
    { ...story([facts[2]], 'The door stays shut'), subject: 'The door stays shut' },
  ]
  await new DailyHowl(writer(() => ({ trouble }))).refresh(f.center, f.packs, () => [])
  const view = dailyHowlView(f.center, f.packs, await f.items(), [])
  assert.deepEqual(
    view.trouble.map((item) => item.subject),
    ['The shop checkout', 'Acme', undefined],
  )
})
