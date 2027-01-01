import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chiefNotifications } from '../runtime/chief-notifications.ts'
import { chiefChat, chiefMessage, setupCommandCenter } from '../runtime/command-center.ts'
import { commandCenterDeck } from '../runtime/command-center-home.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import {
  cardTitle,
  groupQuestions,
  jobTitle,
  mergedSince,
  ownerAct,
  packActions,
  savedQuestionWords,
  settleOwnerActions,
  trackOwnerAction,
} from '../runtime/owner-actions.ts'
import { namedPullRequests } from '../runtime/pull-request-mentions.ts'
import { Pack } from '../runtime/store.ts'

const minute = 60_000

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-owner-actions-'))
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
  const press = (title: string, task = pack.message(thread, title), at = Date.now(), source = '') => {
    const key = randomUUID()
    trackOwnerAction(center, { key, kind: 'fix', label: 'Fix it', title, pack: pack.id, thread, task, source }, at)
    return { key, task }
  }
  const end = (task: string, text: string, state = 'completed') => {
    pack.event(thread, task, member, 'text', { text })
    pack.run('update tasks set state=? where id=?', state, task)
  }
  const saved = (key: string) => ({ ...center.one('select state,result from howl_actions where id=?', key) })
  const items = async () => (await commandCenterDeck([pack])).items
  const calls: { action: string; args: Record<string, unknown> }[] = []
  const run = async (action: string, args: Record<string, unknown>) => {
    calls.push({ action, args })
    return true
  }
  const settle = () => settleOwnerActions(center, packs)
  return { pack, thread, member, packs, center, question, press, end, saved, items, run, calls, settle }
}

test('answering sends the owner’s words to the exact question and reports the finished job', async (t) => {
  const f = fixture(t)
  const { task, card } = f.question('Launch on Thursday?')
  const [item] = await f.items(),
    key = randomUUID()
  const version = item.question!.version
  const act = { do: 'answer', pack: f.pack.id, root: item.root, card, version, answer: 'Yes, Thursday.' }
  await ownerAct(f.center, act, key, [item], f.run)
  await ownerAct(f.center, act, key, [], f.run)
  assert.deepEqual(f.calls, [
    {
      action: 'answerInput',
      args: { pack: f.pack.id, id: card, version, answer: 'Yes, Thursday.', connectedOwner: true },
    },
  ])
  f.pack.run("update tasks set state='running' where id=?", task)
  assert.deepEqual(f.settle(), [])
  f.end(task, 'Thursday is booked.')
  assert.deepEqual(
    f.settle().map(({ title, body }) => ({ title, body })),
    [{ title: 'Finished: Launch on Thursday?', body: 'Thursday is booked.' }],
  )
  assert.deepEqual(f.settle(), [])
})

test('a pressed button is good news only when the agent confirms the real result', (t) => {
  const f = fixture(t)
  for (const [reply, state, title, ended] of [
    ['Done: retries are back to normal.', 'done', 'Done: '],
    ['Not done: Dexter needs a new login.', 'stuck', 'Couldn’t finish: '],
    ['Waiting: you paused the Slack report.', 'waiting', 'Waiting: '],
    ['**Waiting:** Flint is still reviewing #4.', 'waiting', 'Waiting: '],
    ['Waiting times are back to normal.', 'reported', 'Finished: '],
    ['Needs you: choose a launch day.', 'needs', 'Needs you: '],
    ['I looked into it.', 'reported', 'Finished: '],
    ['What must happen before I merge #4?', 'needs', 'Needs you: '],
    ['Done: the till prints again.', 'stuck', 'Couldn’t finish: ', 'blocked'],
    ['Needs you: choose a till.', 'needs', 'Needs you: ', 'blocked'],
  ]) {
    const { key, task } = f.press('Fix the till')
    assert.deepEqual(f.settle(), [])
    f.end(task, reply, ended)
    const notices = f.settle()
    assert.deepEqual(
      notices.map((notice) => notice.title),
      [title + 'Fix the till'],
      reply,
    )
    assert.equal(f.saved(key).state, state, reply)
  }
})

test('one answer is recorded once and wakes only the selected job, even on retry', async (t) => {
  const f = fixture(t)
  const other = f.question('Merge PR #36 (head abc1234) into main?')
  const selected = f.question('Merge PR #36 (https://github.com/a/b/pull/36) into main?')
  const items = await f.items()
  const item = items.find((row) => row.task === selected.task)!
  const answer = 'Go with your own recommendation and carry it through. Tell me what you chose.'
  const version = item.question!.version
  const act = { do: 'answer', pack: item.pack, root: item.root, card: selected.card, version, answer }
  const rt = { str: (value: string) => value.trim() } as Parameters<typeof transactionCommands>[0]
  const run = async (action: string, args: Record<string, unknown>) => transactionCommands(rt, f.pack, action, args)
  const key = randomUUID()
  await ownerAct(f.center, act, key, items, run)
  await ownerAct(f.center, act, key, await f.items(), run)
  const receipts = f.pack
    .rows("select task,body from events where author='owner' and json_extract(body,'$.request') is not null")
    .map((row) => ({ task: row.task, ...JSON.parse(row.body) }))
  assert.deepEqual(receipts, [{ task: selected.task, request: selected.card, text: answer }])
  const state = (task: string) => f.pack.one('select state from tasks where id=?', task).state
  assert.equal(state(selected.task), 'queued')
  assert.equal(state(other.task), 'waiting_for_input')
  assert.deepEqual(
    groupQuestions(await f.items()).map(({ item }) => item.question!.card),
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
  await assert.rejects(ownerAct(f.center, act, randomUUID(), items, f.run), /question changed/)
  assert.equal(f.calls.length, 0)
  const version = current.question!.version
  assert.deepEqual(
    groupQuestions(items).map(({ item }) => item.question!.version),
    [version],
  )
  await ownerAct(f.center, { ...act, version }, randomUUID(), items, f.run)
  assert.deepEqual(
    f.calls.map((call) => call.args.version),
    [version],
  )
})

test('a question asked inside a job Wolfpack started itself can be answered', async (t) => {
  const f = fixture(t)
  const { task, card } = f.question('Clear the old build files?')
  const root = 'a'.repeat(64)
  f.pack.db.exec('pragma foreign_keys=off')
  f.pack.run('update roots set id=? where id=(select root from tasks where id=?)', root, task)
  f.pack.run('update tasks set root=? where id=?', root, task)
  f.pack.db.exec('pragma foreign_keys=on')
  const items = await f.items()
  const version = items[0].question!.version
  const act = { do: 'answer', pack: f.pack.id, root, card, version, answer: 'Yes.' }
  await ownerAct(f.center, act, randomUUID(), items, f.run)
  assert.equal(f.calls[0].action, 'answerInput')
})

test('same-number questions stay visible across repositories, branches and decisions', async (t) => {
  const f = fixture(t)
  const cards = [
    f.question('Merge PR #36 (https://github.com/a/b/pull/36) into main?'),
    f.question('Merge PR #36 (https://github.com/x/y/pull/36) into main?'),
    f.question('Merge PR #36 (https://github.com/a/b/pull/36) into release?'),
    f.question('Should I close #36?'),
    f.question('Should I review #36?'),
  ].map((row) => row.card)
  const items = await f.items()
  const shown = groupQuestions([...items, items[0]], new Set(['x/y#36']))
  assert.deepEqual(shown.map(({ item }) => item.question!.card).sort(), [...cards].sort())
  assert.deepEqual(
    shown.filter((row) => row.settled).map(({ item }) => item.question!.card),
    [cards[1]],
  )
})

test('a question leaves the list once every pull request its job links has landed', async (t) => {
  const f = fixture(t)
  f.question('Which colour?')
  const [item] = await f.items()
  const ref = (state: string) => ({ url: 'https://github.com/a/b/pull/1', label: '#1', state })
  const open = (...refs: ReturnType<typeof ref>[]) => groupQuestions([{ ...item, refs }]).length
  assert.deepEqual([open(), open(ref('Merged')), open(ref('Merged'), ref('Open'))], [1, 0, 1])
})

test('a merge question is settled only when every pull request it names has merged', async (t) => {
  const f = fixture(t)
  assert.deepEqual(namedPullRequests('Can Fermi merge #27 and #28 into main in a/b?'), ['a/b#27', 'a/b#28'])
  assert.deepEqual(namedPullRequests('Merge #27?'), [])
  const both = f.question('Can Fermi merge #27 and #28 into main in a/b?').card
  const approve = f.question('Approve merging a/b PR #31 into main once its checks pass?').card
  const items = await f.items()
  const settled = (...merged: string[]) =>
    groupQuestions(items, new Set(merged))
      .filter((row) => row.settled)
      .map(({ item }) => item.question!.card)
  assert.deepEqual(settled('a/b#27'), [])
  assert.deepEqual(settled('a/b#27', 'a/b#28'), [both])
  assert.deepEqual(settled('a/b#31'), [approve])
})

test('routine jobs are named in plain words', () => {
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

test('a job whose chat is gone is never reported as finished', (t) => {
  const f = fixture(t)
  const { key } = f.press('Fix the sign', randomUUID())
  f.settle()
  assert.deepEqual(f.saved(key), { state: 'stuck', result: 'This job is no longer available.' })
})

test('the page opens each reply, and clearing never uncovers an older attempt', async (t) => {
  const f = fixture(t)
  const view = () => packActions(f.center, f.pack, 'fix')
  const first = f.press('Ship the icon')
  f.end(first.task, 'Not done: the first try failed.')
  const second = f.press('Ship the icon')
  f.end(second.task, 'Not done: [the preview](https://example.com/a) is down.')
  f.settle()
  const [row, ...others] = view()
  assert.deepEqual(others, [])
  assert.deepEqual([...row.ids].sort(), [first.key, second.key].sort())
  assert.equal(row.result, '[The preview](https://example.com/a) is down.')
  const reply = "select id from events where task=? and author!='owner' and kind='text'"
  assert.equal(row.event, f.pack.one(reply, second.task).id)

  f.center.run("update howl_actions set source='slip:a'")
  f.center.run("update howl_actions set title='An older headline' where id=?", first.key)
  assert.deepEqual(
    view().map((item) => [item.title, item.ids.length]),
    [['Ship the icon', 2]],
  )

  const working = f.press('Paint the sign')
  await ownerAct(f.center, { do: 'dismiss', ids: [...row.ids, working.key] }, randomUUID(), [], f.run)
  assert.deepEqual(
    view().map((item) => [item.title, item.state]),
    [['Paint the sign', 'working']],
    'work under way cannot be cleared',
  )
})

test('two buttons on the same job leave one row', (t) => {
  const f = fixture(t)
  const first = f.press('Book Thursday?', undefined, Date.now() - 1000)
  const second = f.press('Book the large room?', first.task)
  f.end(first.task, 'Needs you: pick a time.')
  f.settle()
  assert.deepEqual(
    packActions(f.center, f.pack, 'fix').map(({ title, ids }) => [title, [...ids].sort()]),
    [['Book the large room?', [first.key, second.key].sort()]],
  )
})

test('work under way says what the agent is doing and last said', (t) => {
  const f = fixture(t)
  const { task } = f.press('Fix the till')
  const progress = () => packActions(f.center, f.pack, 'fix')[0].progress!
  assert.deepEqual([progress().does, progress().said], ['will start soon', ''])
  f.pack.run("update tasks set state='running',started=? where id=?", Date.now(), task)
  const event = f.pack.event(f.thread, task, f.member, 'text', { text: 'The till had no paper.' })
  f.pack.run('update events set at=? where id=?', Date.now() + minute, event)
  assert.deepEqual([progress().does, progress().said], ['is working on it', 'The till had no paper.'])
  assert.equal(progress().at, f.pack.one('select at from events where id=?', event).at)
})

test('an answer that only needed a merge finishes once that pull request has merged', () => {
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
  const refused = { state: 'stuck' as const, result: `Wolfpack refused to merge. ${link(16)} passed CI.` }
  assert.equal(mergedSince(refused, merged).state, 'stuck', 'a merge alone does not finish stopped work')
})

test('a permission notice under the agent’s name is not taken for their answer', (t) => {
  const f = fixture(t)
  const { key, task } = f.press('Check the docs')
  f.end(task, 'Waiting: Nova is checking the docs.')
  f.pack.event(f.thread, task, f.member, 'text', {
    text: 'Latch · Nova already has access, so this isn’t a permissions problem.',
    permissionCase: randomUUID(),
  })
  f.settle()
  assert.deepEqual(f.saved(key), { state: 'waiting', result: 'Nova is checking the docs.' })
})

test('a job that stopped on a pull request says when it has merged since', (t) => {
  const f = fixture(t)
  const { key, task } = f.press('Land it', undefined, Date.now() - minute)
  f.end(task, 'Not done: https://github.com/a/b/pull/7 still needs a review.')
  const result = () => {
    f.settle()
    return f.saved(key)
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

test('an old request to Chief is left as it was, and its reply arrives as a normal Chief notification', (t) => {
  const f = fixture(t)
  const chief = chiefChat(f.center)!,
    feed = chiefNotifications(),
    key = randomUUID()
  const task = f.center.tx(() => chiefMessage(f.center, chief.thread, key, 'What shipped?', { ownerComposer: true }))
  const row = { key, kind: 'ask', label: 'You asked', title: 'What shipped?', pack: f.center.id, source: '' }
  trackOwnerAction(f.center, { ...row, thread: chief.thread, task: String(task) })
  feed.watch(f.center)
  const reply = f.center.event(chief.thread, String(task), chief.member, 'text', {
    text: 'Done: two things.',
    segment: randomUUID(),
    defaultView: 'full',
  })
  f.center.run("update tasks set state='completed' where id=?", task)
  assert.deepEqual(f.settle(), [])
  assert.deepEqual(f.saved(key), { state: 'working', result: '' })
  assert.deepEqual(
    feed.collect(f.center).map((notice) => notice.event),
    [reply],
  )
})

test('wording an earlier version saved for a question is still used', (t) => {
  const { center } = fixture(t)
  const card = randomUUID()
  assert.equal(savedQuestionWords(center, card, 1), undefined)
  center.db.exec('create table howl_editions(id text primary key, at integer not null, body text not null)')
  const words = { [`question:${card}:1`]: { headline: 'Launch on Thursday?', story: 'Shoppers are waiting.' } }
  center.run('insert into howl_editions values(?,?,?)', randomUUID(), 1, JSON.stringify({ words }))
  assert.equal(savedQuestionWords(center, card, 1)?.headline, 'Launch on Thursday?')
  assert.equal(savedQuestionWords(center, card, 2), undefined)
})
