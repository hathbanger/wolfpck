import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { clearDeckItem, deckState, restoreDeckItem, resumeDeckItem, sweepDeck } from '../runtime/deck.ts'
import { Pack } from '../runtime/store.ts'

const pr = (n: number) => `https://github.com/acme/app/pull/${n}`
const states: Record<string, string> = { [pr(1)]: 'Merged', [pr(2)]: 'Open', [pr(3)]: 'Closed' }
const links = async (_p: Pack, urls: string[]) => Object.fromEntries(urls.map((u) => [u, { state: states[u] ?? 'Unavailable' }]))

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'wp-deck-'))
  const p = new Pack(root, randomUUID(), 'Deck Pack')
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  p.db.exec('pragma foreign_keys=off')
  const agent = randomUUID()
  p.run("insert into agents(id,name,role,avatar) values(?,'Bolt','Builds.','B')", agent)
  const thread = randomUUID()
  p.run('insert into threads(id,owner,peer) values(?,?,null)', thread, agent)
  let at = 1
  const work = (input: string, state: string, events: [string, string, Record<string, unknown>][] = [], extra: string[] = []) => {
    const r = randomUUID(), task = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', r, input)
    p.run('insert into tasks(id,root,owner,thread,depth,state,input) values(?,?,?,?,0,?,?)', task, r, agent, thread, state, input)
    for (const s of extra) p.run('insert into tasks(id,root,owner,thread,depth,state,input) values(?,?,?,?,1,?,?)', randomUUID(), r, agent, thread, s, 'child')
    for (const [author, kind, body] of events)
      p.run('insert into events(id,thread,task,author,kind,body,at) values(?,?,?,?,?,?,?)', randomUUID(), thread, task, author === 'agent' ? agent : author, kind, JSON.stringify(body), at++)
    return { root: r, task }
  }
  return { p, agent, thread, work }
}

test('the deck sorts stuck work into finished, retry, decide and question', async (t) => {
  const { p, work } = fixture(t)
  const merged = work(`Babysit ${pr(1)} until it merges.`, 'blocked', [['agent', 'error', { text: 'This task reached its budget.' }]])
  const mixed = work(`Review ${pr(1)} and ${pr(2)}.`, 'interrupted')
  const closed = work(`Fix ${pr(3)}.`, 'blocked')
  const flaky = work('Implement the importer.', 'blocked', [['agent', 'error', { text: 'Codex is finishing a previous turn. Try again when it stops.' }]])
  const ask = work('can we add 3 more wolf animations?', 'interrupted', [['owner', 'text', { text: 'can we add 3 more wolf animations?' }], ['agent', 'text', { text: 'Starting on the SVGs.' }]])
  const question = work('Get notifications working.', 'waiting_for_input')
  p.run("insert into cards(id,task,kind,scope,state) values('card-1',?,'input',?,'pending')", question.task, JSON.stringify({ question: 'What does Settings show?' }))
  work('Still going.', 'blocked', [], ['running'])
  p.run('update roots set cancelled=1 where id=(select root from tasks where input=?)', 'Still going.')
  work('Waiting on a teammate.', 'blocked', [], ['waiting_for_teammate'])

  const { items } = await deckState(p, links)
  const kind = (r: string) => items.find((i) => i.root === r)?.kind
  assert.equal(items.length, 6, 'cancelled roots and roots with live work stay off the deck')
  assert.equal(kind(merged.root), 'finished')
  assert.equal(kind(closed.root), 'finished')
  assert.equal(kind(mixed.root), 'decide', 'one open PR keeps it on the deck')
  assert.equal(kind(flaky.root), 'retry')
  assert.equal(kind(ask.root), 'decide')
  assert.equal(kind(question.root), 'question')
  const a = items.find((i) => i.root === ask.root)!
  assert.equal(a.fromOwner, true)
  assert.equal(a.said, 'Starting on the SVGs.')
  assert.deepEqual(items.find((i) => i.root === question.root)!.question, { card: 'card-1', version: 1, text: 'What does Settings show?' })
  assert.deepEqual(items.find((i) => i.root === merged.root)!.refs, [{ url: pr(1), label: 'PR #1', state: 'Merged' }])
  assert.deepEqual(items.map((i) => i.kind).slice(0, 2), ['decide', 'decide'], 'your decisions come first')
})

test('dropping and restoring a question brings back the same pending input', async (t) => {
  const { p, work } = fixture(t)
  const { root, task } = work('Get notifications working.', 'waiting_for_input')
  p.run("insert into cards(id,task,kind,scope,state) values('question-1',?,'input',?,'pending')", task, JSON.stringify({
    question: 'What does Settings show?', context: 'The current device has no access to Settings.',
    answers: ['Continue using the test account.', 'Stop until Settings can be checked.'],
    answerLabels: ['Use test account', 'Stop'],
  }))
  const question = async () => (await deckState(p, links)).items.find((item) => item.root === root)
  const original = await question()
  assert.equal(original?.kind, 'question')
  assert.deepEqual(original?.question, {
    card: 'question-1', version: 1, text: 'What does Settings show?',
    context: 'The current device has no access to Settings.',
    choices: [
      {label: 'Use test account', answer: 'Continue using the test account.'},
      {label: 'Stop', answer: 'Stop until Settings can be checked.'},
    ],
  })
  assert.throws(() => resumeDeckItem(p, root), /Answer the question/)

  assert.equal(clearDeckItem(p, root, 'Dropped from Clear the deck.'), true)
  assert.equal(await question(), undefined)
  assert.equal(restoreDeckItem(p, root), true)
  const restored = await question()
  assert.equal(restored?.kind, 'question')
  assert.deepEqual(restored?.question, original?.question)
  assert.equal(p.one("select state from cards where id='question-1'").state, 'pending')
})

test('a later verified watch check clears old failures without discarding unresolved decisions or actions', async (t) => {
  const { p, thread, agent, work } = fixture(t)
  const original = work('Check the recovery proof.', 'completed')
  const old = work('Previous failed check.', 'blocked')
  const question = work('Confirm the deployment.', 'waiting_for_input')
  const unknown = work('Check the outstanding send.', 'interrupted')
  const verified = work('Verify the replacement evidence.', 'completed')
  const routine = randomUUID()
  p.run('insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at) values(?,?,?,?,?,5,1)',
    routine, agent, thread, original.task, 'Check the recovery proof.')
  for (const [slot, tick] of [old, question, unknown, verified].entries())
    p.run('insert into chat_routine_ticks values(?,?,?)', tick.task, routine, slot)
  p.run("insert into cards(id,task,kind,scope,state) values('approval-question',?,'input',?,'pending')",
    question.task, JSON.stringify({ question: 'Approve deployment?' }))
  const receipt = randomUUID()
  const run = randomUUID()
  p.run("insert into work_watches(routine,title,condition,status,evidence,checked) values(?,?,?,'done',?,5)",
    routine, 'Recovery proof', 'Verify the replacement evidence.', JSON.stringify([{id:receipt,tool:'source.read'}]))
  const addReceipt = (id: string, segment: string, root: string, tool: string, outcome: string) => p.run(
    "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'p',?,?,?,?, 'codex',1,5,?)",
    id, agent, thread, segment, root, tool, outcome,
  )
  addReceipt(randomUUID(), 'unknown-run', unknown.root, 'connections.send', 'unknown')
  assert.equal((await deckState(p, links)).items.find(item => item.root === old.root)?.kind, 'decide')

  p.run("insert into segments(id,thread,task,binding) values(?,?,?,'{}')", run, thread, verified.task)
  addReceipt(receipt, run, verified.root, 'source.read', 'ok')
  assert.equal((await deckState(p, links)).items.find(item => item.root === old.root)?.kind, 'finished')
  assert.deepEqual(await sweepDeck(p, () => {}, links), { cleared: 1, retried: 0 })
  const deck = await deckState(p, links)
  assert.equal(deck.items.find(item => item.root === question.root)?.kind, 'question')
  assert.equal(deck.items.find(item => item.root === unknown.root)?.kind, 'decide')
  assert.match(deck.cleared.find(item => item.root === old.root)?.note ?? '', /later check.*Recovery proof.*verified completion/)
  assert.equal(restoreDeckItem(p, old.root), true)
  assert.deepEqual(await sweepDeck(p, () => {}, links), { cleared: 0, retried: 0 })
})

test('a repeating watch keeps its latest matching blocker and retains a different blocker', async (t) => {
  const { p, thread, agent, work } = fixture(t)
  const routine = randomUUID()
  const original = work('Check the recovery proof.', 'completed')
  const error = { text: 'The model checkpoint is too large.' }
  const first = work('First blocked check.', 'blocked', [['system', 'error', error]])
  const different = work('Another blocked check.', 'blocked', [['system', 'error', { text: 'The repository is missing.' }]])
  const latest = work('Latest blocked check.', 'blocked', [['system', 'error', error]])
  p.run('insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at) values(?,?,?,?,?,5,1)',
    routine, agent, thread, original.task, 'Check the recovery proof.')
  p.run("insert into work_watches(routine,title,condition,status) values(?,?,?,'blocked')",
    routine, 'Recovery proof', 'Verify the replacement evidence.')
  for (const [slot, tick] of [first, different, latest].entries())
    p.run('insert into chat_routine_ticks values(?,?,?)', tick.task, routine, slot)

  const before = await deckState(p, links)
  assert.equal(before.items.find(item => item.root === first.root)?.kind, 'finished')
  assert.equal(before.items.find(item => item.root === latest.root)?.kind, 'decide')
  assert.equal(before.items.find(item => item.root === different.root)?.kind, 'decide')
  assert.deepEqual(await sweepDeck(p, () => {}, links), { cleared: 1, retried: 0 })
  const after = await deckState(p, links)
  assert.deepEqual(after.items.map(item => item.root).sort(), [different.root, latest.root].sort())
  assert.match(after.cleared.find(item => item.root === first.root)?.note ?? '', /newer check.*same reason/)
})

test('sweeping clears finished work with a note, retries a flaky failure once, and restore brings work back', async (t) => {
  const { p, work, thread } = fixture(t)
  const merged = work(`Babysit ${pr(1)}.`, 'blocked', [], ['interrupted'])
  const flaky = work('Implement it.', 'blocked', [['agent', 'error', { text: 'initialize timed out' }]])
  const retried: string[] = []
  assert.deepEqual(await sweepDeck(p, (task) => retried.push(task), links), { cleared: 1, retried: 1 })
  assert.deepEqual([...retried], [String(flaky.task)])
  assert.deepEqual(p.rows('select state from tasks where root=? order by depth', merged.root).map((r) => r.state), ['cancelled', 'cancelled'])
  const note = p.rows("select body from events where thread=? and author='system' and kind='outcome'", thread).map((e) => JSON.parse(e.body).text)
  assert.deepEqual(note, ['Cleared automatically: PR #1 merged. Restore it from Clear the deck if it still matters.'])
  assert.deepEqual(await sweepDeck(p, (task) => retried.push(task), links), { cleared: 0, retried: 0 }, 'a flaky failure is retried only once')

  const { cleared } = await deckState(p, links)
  assert.equal(cleared.length, 1)
  assert.equal(cleared[0].automatic, true)
  assert.equal(restoreDeckItem(p, merged.root), true)
  assert.deepEqual(p.rows('select state from tasks where root=? order by depth', merged.root).map((r) => r.state), ['blocked', 'interrupted'])
  assert.equal(p.one('select cancelled from roots where id=?', merged.root).cancelled, 0)
  assert.deepEqual(await sweepDeck(p, () => {}, links), { cleared: 0, retried: 0 }, 'restored work is not cleared again automatically')
  assert.equal(clearDeckItem(p, merged.root, 'Dropped.'), true, 'you can still clear it yourself')
  assert.equal(clearDeckItem(p, merged.root, 'Dropped.'), false, 'clearing twice is a no-op')
})

test('a transient error does not replay a task while an earlier send is unconfirmed', async (t) => {
  const { p, agent, work } = fixture(t)
  const send = work('Notify the team.', 'blocked', [['system', 'error', { text: 'initialize timed out' }]])
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    values(?,'agent',?,'p','s','r',?,'connections.send','codex',1,1,'unknown')`, randomUUID(), agent, send.root)
  assert.deepEqual(await sweepDeck(p, () => assert.fail('Unexpected retry'), links), { cleared: 0, retried: 0 })
  assert.equal(p.rows('select 1 from deck_actions where root=?', send.root).length, 0)
  assert.deepEqual((await deckState(p, links)).items.find(item => item.root === send.root)?.unconfirmed,
    [{ tool: 'connections.send', count: 1 }])
})

test('clearing refuses work that is running again', (t) => {
  const { p, work } = fixture(t)
  const live = work('Running.', 'blocked', [], ['running'])
  assert.throws(() => clearDeckItem(p, live.root, 'x'), /running again/)
})

test('resuming from the deck acknowledges interrupted tool calls and tells the agent to check them', async (t) => {
  const { p, agent, work } = fixture(t)
  const kit = (root: string, tool: string, outcome: string) =>
    p.run(
      "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'p','s','r',?,?,'codex',1,1,?)",
      randomUUID(), agent, root, tool, outcome,
    )
  const stuck = work('add three wolf animations', 'interrupted', [['owner', 'text', { text: 'add three wolf animations' }]])
  kit(stuck.root, 'github.issues', 'interrupted')
  kit(stuck.root, 'github.issues', 'interrupted')
  kit(stuck.root, 'computer.run', 'ok')
  const item = (await deckState(p, links)).items.find((i) => i.root === stuck.root)!
  assert.deepEqual(item.unconfirmed, [{ tool: 'github.issues', count: 2 }])

  assert.throws(() => resumeDeckItem(p, stuck.root, () => { throw Error('nope') }), /nope/)
  assert.equal(p.one("select count(*) n from kit_activity where root=? and outcome='interrupted'", stuck.root).n, 2, 'a failed resume leaves the flags')

  assert.equal(resumeDeckItem(p, stuck.root), true)
  assert.equal(p.one('select state from tasks where id=?', stuck.task).state, 'queued')
  assert.equal(p.one("select count(*) n from kit_activity where root=? and outcome='stale'", stuck.root).n, 2)
  const note = JSON.parse(p.one("select body from events where task=? and kind='outcome' order by rowid desc limit 1", stuck.task).body)
  assert.match(note.text, /2 github\.issues calls stopped before their result was confirmed\. Check whether they took effect/)
  assert.throws(() => resumeDeckItem(p, stuck.root), /no longer waiting on you/)
})

test('the deck distinguishes Codex setup, ambiguous dispatch, and exhausted retry', async (t) => {
  const { p, work } = fixture(t)
  const account = work('Check the branch.', 'blocked', [['system', 'error', { text: 'initialize timed out' }]])
  const open = work('Review the attached design.', 'blocked', [['system', 'error', { text: 'thread/start timed out' }]])
  const reopen = work('Continue the review.', 'blocked', [['system', 'error', { text: 'thread/resume timed out', codexRpcTimeout: 'thread/resume' }]])
  const dispatch = work('Send a message.', 'blocked', [['system', 'error', { text: 'turn/start timed out', codexRpcTimeout: 'turn/start' }]])
  const lookup = async (id: string) => (await deckState(p, links)).items.find(item => item.root === id)!
  assert.match((await lookup(open.root)).reason, /confirm it opened a chat/)
  assert.match((await lookup(reopen.root)).reason, /confirm it reopened the chat/)
  assert.equal((await lookup(open.root)).technicalReason, 'thread/start timed out')
  assert.equal((await lookup(dispatch.root)).kind, 'decide')
  const attempted: string[] = []
  const collide = () => sweepDeck(p, task => { attempted.push(task); throw Error('Could not enqueue') }, links)
  assert.deepEqual(await Promise.all([collide(), collide()]), [{ cleared: 0, retried: 0 }, { cleared: 0, retried: 0 }])
  assert.deepEqual(attempted, [account.task], 'Only the failed connection was eligible for automatic recovery')
  assert.equal((await lookup(account.root)).kind, 'decide', 'A failed recovery remains visible to the owner')
  assert.equal(JSON.parse(p.one("select detail from deck_actions where root=? and action='auto_retried'", account.root).detail).status, 'failed')
})

test('a later evidenced watch check replaces a missed Codex startup but preserves a distinct failure', async (t) => {
  const { p, thread, agent, work } = fixture(t)
  const original = work('Check the deployment.', 'completed')
  const missed = work('Missed scheduled check.', 'blocked', [['system', 'error', { text: 'thread/resume timed out' }]])
  const distinct = work('Check release evidence.', 'blocked', [['system', 'error', { text: 'The exact revision is unavailable.' }]])
  const later = work('Read the live revision.', 'completed')
  const routine = randomUUID(), run = randomUUID(), receipt = randomUUID()
  p.run('insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,first_at,next_at) values(?,?,?,?,?,5,1,7)',
    routine, agent, thread, original.task, 'Check the deployment.')
  for (const [slot, tick] of [missed, distinct, later].entries())
    p.run('insert into chat_routine_ticks values(?,?,?)', tick.task, routine, slot)
  p.run("insert into work_watches(routine,title,condition,status,evidence,checked) values(?,?,?,'blocked',?,5)",
    routine, 'Verify release', 'Read the live revision.', JSON.stringify([{id:receipt,tool:'source.read'}]))
  p.run("insert into segments(id,thread,task,binding) values(?,?,?,'{}')", run, thread, later.task)
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    values(?,'agent',?,'p',?,?,?,'source.read','codex',1,5,'ok')`, receipt, agent, thread, run, later.root)
  assert.deepEqual(await sweepDeck(p, () => assert.fail('Unexpected retry'), links), { cleared: 1, retried: 0 })
  const { items, cleared } = await deckState(p, links)
  assert.equal(items.find(item => item.root === distinct.root)?.kind, 'decide')
  assert.match(cleared.find(item => item.root === missed.root)?.note ?? '', /recorded current evidence/)
  assert.equal(p.one('select status from work_watches where routine=?', routine).status, 'blocked')
  assert.equal(p.one('select next_at from chat_routines where id=?', routine).next_at, 7)
})
