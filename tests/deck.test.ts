import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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

test('the deck sorts stuck work into finished, decide and question', async (t) => {
  const { p, work } = fixture(t)
  const merged = work(`Babysit ${pr(1)} until it merges.`, 'blocked', [['agent', 'error', { text: 'This task reached its budget.' }]])
  const mixed = work(`Review ${pr(1)} and ${pr(2)}.`, 'interrupted', [['system', 'error', { text: 'The task stopped.' }]])
  const closed = work(`Fix ${pr(3)}.`, 'blocked', [['system', 'error', { text: 'The task stopped.' }]])
  const flaky = work('Implement the importer.', 'blocked', [['system', 'error', { text: 'Codex is finishing a previous turn. Try again when it stops.' }]])
  const ask = work('can we add 3 more wolf animations?', 'interrupted', [['owner', 'text', { text: 'can we add 3 more wolf animations?' }], ['agent', 'text', { text: 'Starting on the SVGs.' }]])
  const question = work('Get notifications working.', 'waiting_for_input')
  p.run("insert into cards(id,task,kind,scope,state) values('card-1',?,'input',?,'pending')", question.task, JSON.stringify({ question: 'What does Settings show?' }))
  work('Still going.', 'blocked', [], ['running'])
  p.run('update roots set cancelled=1 where id=(select root from tasks where input=?)', 'Still going.')
  work('Waiting on a teammate.', 'blocked', [], ['waiting_for_teammate'])

  const { items } = await deckState(p, links)
  const kind = (r: string) => items.find((i) => i.root === r)?.kind
  assert.equal(items.length, 6, 'cancelled roots and roots with live work stay off the deck')
  assert.equal(kind(merged.root), 'decide', 'a merged link is not a receipt for the task')
  assert.equal(kind(closed.root), 'decide', 'closing a linked PR does not complete the task')
  assert.equal(kind(mixed.root), 'decide', 'one open PR keeps it on the deck')
  assert.equal(kind(flaky.root), 'decide')
  assert.equal(kind(ask.root), 'decide')
  assert.equal(kind(question.root), 'question')
  const a = items.find((i) => i.root === ask.root)!
  assert.equal(a.fromOwner, true)
  assert.equal(a.said, 'Starting on the SVGs.')
  assert.deepEqual(items.find((i) => i.root === question.root)!.question, { card: 'card-1', version: 1, text: 'What does Settings show?' })
  assert.deepEqual(items.find((i) => i.root === merged.root)!.refs, [{ url: pr(1), label: 'PR #1', state: 'Merged' }])
  assert.deepEqual(items.map((i) => i.kind).slice(0, 2), ['decide', 'decide'], 'your decisions come first')
})

test('exact observation duplicates group without hiding permission, uncertain, exhausted or different-head work', async (t) => {
  const { p, agent, thread, work } = fixture(t)
  const head = 'a'.repeat(40), watch = randomUUID()
  p.run("insert into github_watches(id,member,thread,repository,number,url,status,generation,snapshot,resources,checked,next_at) values(?,?,?,?,?,?,'watching',2,?,'[]',1,1)",
    watch, agent, thread, 'acme/app', 2, pr(2), JSON.stringify({ head }))
  const add = (sha = head, generation = 2, state = 'blocked') => {
    const job = work('Check GitHub #2', state, [['system', 'error', { text: 'GitHub read timed out.' }]])
    const run = randomUUID()
    p.run('insert into github_watch_checks values(?,?,?)', job.task, watch, generation)
    p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}',?)", run, thread, job.task,
      JSON.stringify({ githubWatch: watch, deckObservation: { head: sha, generation } }))
    return { ...job, run }
  }
  const original = add(), duplicate = add(), representative = add(), changed = add('b'.repeat(40)), otherGeneration = add(head, 1)
  const approval = add(), uncertain = add(), exhausted = add(), denied = add(), cancelled = add()
  p.run("insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'pending')", randomUUID(), approval.task, '{}')
  p.run("insert into operations(id,task,kind,args,state) values(?,?,'send','{}','unknown')", randomUUID(), uncertain.task)
  p.run('update roots set request_limit=1,requests=1 where id=?', exhausted.root)
  const activity = (job: ReturnType<typeof add>, outcome: string, receipt = randomUUID()) =>
    p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
      values(?,'agent',?,'p',?,?,?,'github.issues','codex',1,1,?)`, receipt, agent, thread, job.run, job.root, outcome)
  activity(denied, 'denied')
  p.run('update roots set cancelled=1 where id=?', cancelled.root)
  const before = await deckState(p, links)
  assert.deepEqual(before.superseded.map(row => row.root).sort(), [original.root, duplicate.root].sort())
  assert.ok(before.superseded.every(row => row.replacementTask === representative.task && !row.receipt))
  assert.deepEqual(new Set(before.items.map(item => item.root)), new Set([representative, changed, otherGeneration, approval, uncertain, exhausted, denied].map(job => job.root)))
  const accepted = add(head, 2, 'completed'), receipt = randomUUID()
  activity(accepted, 'ok', receipt)
  p.run("update segments set manifest=json_set(manifest,'$.deckObservation.receipt',?) where id=?", receipt, accepted.run)
  const after = await deckState(p, links)
  assert.deepEqual(after.superseded.map(row => row.root).sort(), [original.root, duplicate.root, representative.root].sort())
  assert.ok(after.superseded.every(row => row.replacementTask === accepted.task && row.receipt === receipt))
  assert.deepEqual(await sweepDeck(p, () => assert.fail('observation replayed'), links), { cleared: 0, rechecked: 0 })
  assert.equal(p.one('select cancelled from roots where id=?', original.root).cancelled, 0)
  assert.equal(p.one('select state from tasks where id=?', original.task).state, 'blocked')
})

test('the deck rechecks cancellation after an asynchronous provider result', async (t) => {
  const { p, work } = fixture(t)
  const item = work(`Check ${pr(2)}.`, 'blocked', [['system', 'error', { text: 'initialize timed out' }]])
  let received = 0
  const deck = await deckState(p, async (_p, urls) => {
    assert.deepEqual(urls, [pr(2)])
    p.cancel(item.root)
    received++
    return { [pr(2)]: { state: 'Open' } }
  })
  assert.equal(received, 1)
  assert.equal(deck.items.some(row => row.root === item.root), false)
  assert.throws(() => resumeDeckItem(p, item.root, () => assert.fail('cancelled work retried')), /no longer waiting/)
  assert.deepEqual(await sweepDeck(p, () => assert.fail('cancelled work retried'), links), { cleared: 0, rechecked: 0 })
})

test('manual deck resume refuses missing prerequisites or depleted budgets without effects', async (t) => {
  const { p, agent, work } = fixture(t)
  const needed = work('Record the push receipt.', 'blocked', [['system', 'error', { text: '409: missing accepted-push evidence' }]])
  const denied = work('Read the source.', 'blocked', [['system', 'error', { text: 'The task stopped.' }]])
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    values(?,'agent',?,'p','s','r',?,'github.issues','codex',1,1,'denied')`, randomUUID(), agent, denied.root)
  const exhausted = work('Recheck the outcome.', 'blocked', [['system', 'error', { text: 'The task stopped.' }]])
  p.run('update roots set request_limit=1,requests=1 where id=?', exhausted.root)
  const ready = work('Continue the review.', 'blocked', [['system', 'error', { text: 'The task stopped.' }]])
  const originalGrants = p.rows('select * from grants')
  const { items } = await deckState(p, links)
  for (const [job, reason] of [[needed, /accepted-push/], [denied, /access or setup prerequisite/], [exhausted, /job budget is exhausted/]] as const) {
    assert.equal(items.find(item => item.root === job.root)?.canResume, false)
    assert.throws(() => resumeDeckItem(p, job.root), reason)
    assert.equal(p.one('select state from tasks where id=?', job.task).state, 'blocked')
    assert.equal(p.one('select budget_windows from roots where id=?', job.root).budget_windows, 1)
  }
  assert.deepEqual(p.rows('select * from grants'), originalGrants)
  assert.equal(p.rows('select 1 from outbox union all select 1 from operations').length, 0)
  assert.equal(items.find(item => item.root === ready.root)?.canResume, true)
  assert.equal(resumeDeckItem(p, ready.root), true)
  assert.equal(p.one('select state from tasks where id=?', ready.task).state, 'queued')
})

test('the deck binds a genuine question to its own waiting task, not a stale sibling card', async (t) => {
  const { p, thread, work } = fixture(t)
  const { root, task } = work('Original objective', 'waiting_for_input', [], ['waiting_for_input', 'completed'])
  const [waiting, completed] = p.rows('select * from tasks where root=? and depth=1 order by rowid', root)
  const card = p.askOwner(waiting, 'Which release window should we use?', ['Today', 'Tomorrow'])
  const question = p.one("select id from events where task=? and kind='card'", waiting.id).id
  const stale = p.card(completed, 'input', { question: 'Stale verification question?' })

  const item = (await deckState(p, links)).items.find(item => item.root === root)
  assert.equal(item?.kind, 'question')
  assert.equal(item.task, waiting.id)
  assert.equal(item.thread, thread)
  assert.equal(item.event, question)
  assert.equal(item.question?.card, card)
  assert.equal(item.question?.version, 1)
  assert.equal(item.canResume, false)
  assert.deepEqual(await sweepDeck(p, () => assert.fail('must not retry'), links), { cleared: 0, rechecked: 0 })
  assert.equal(p.one('select state from cards where id=?', stale).state, 'pending')
  assert.equal(p.one('select state from tasks where id=?', completed.id).state, 'completed')
  assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
})

test('a leftover card on finished work is not offered as a question or retried', async (t) => {
  const { p, work } = fixture(t)
  const { root, task } = work('Original objective', 'blocked', [], ['completed'])
  const completed = p.one("select * from tasks where root=? and state='completed'", root)
  const stale = p.card(completed, 'input', { question: 'Stale verification question?' })

  const item = (await deckState(p, links)).items.find((item) => item.root === root)
  assert.equal(item?.task, task)
  assert.equal(item.kind, 'decide')
  assert.equal(item.question, undefined)
  assert.equal(item.canResume, false)
  await sweepDeck(p, () => assert.fail('must not retry'), links)
  assert.equal(p.one('select state from cards where id=?', stale).state, 'pending')
  clearDeckItem(p, root, 'No longer needed.')
  assert.equal((await deckState(p, links)).items.some((item) => item.root === root), false)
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
  const old = work('Previous failed check.', 'blocked', [['system', 'error', { text: 'The check stopped.' }]])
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
  assert.deepEqual(await sweepDeck(p, () => {}, links), { cleared: 1, rechecked: 0 })
  const deck = await deckState(p, links)
  assert.equal(deck.items.find(item => item.root === question.root)?.kind, 'question')
  assert.equal(deck.items.find(item => item.root === unknown.root)?.kind, 'decide')
  assert.match(deck.cleared.find(item => item.root === old.root)?.note ?? '', /later check.*Recovery proof.*verified completion/)
  assert.equal(restoreDeckItem(p, old.root), true)
  assert.deepEqual(await sweepDeck(p, () => {}, links), { cleared: 0, rechecked: 0 })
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
  assert.deepEqual(await sweepDeck(p, () => {}, links), { cleared: 1, rechecked: 0 })
  const after = await deckState(p, links)
  assert.deepEqual(after.items.map(item => item.root).sort(), [different.root, latest.root].sort())
  assert.match(after.cleared.find(item => item.root === first.root)?.note ?? '', /newer check.*same reason/)
})

test('sweeping does not cancel a parent objective merely because its linked PR merged', async (t) => {
  const { p, work } = fixture(t)
  const merged = work(`Verify live delivery after ${pr(1)}.`, 'blocked', [], ['interrupted'])
  const retried: string[] = []
  assert.deepEqual(await sweepDeck(p, (task) => retried.push(task), links), { cleared: 0, rechecked: 1 })
  assert.deepEqual(retried, [merged.task], 'the merged job is handed back to its agent, not closed')
  assert.deepEqual(await sweepDeck(p, () => assert.fail('replayed'), links), { cleared: 0, rechecked: 0 })
  assert.deepEqual(p.rows('select state from tasks where root=? order by depth', merged.root).map((r) => r.state), ['blocked', 'interrupted'])
  assert.equal(p.one('select cancelled from roots where id=?', merged.root).cancelled, 0)
  assert.equal(clearDeckItem(p, merged.root, 'Dropped.'), true)
  assert.equal(restoreDeckItem(p, merged.root), true)
})

test('a transient error does not replay a task while an earlier send is unconfirmed', async (t) => {
  const { p, agent, work } = fixture(t)
  const send = work('Notify the team.', 'blocked', [['system', 'error', { text: 'initialize timed out' }]])
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    values(?,'agent',?,'p','s','r',?,'connections.send','codex',1,1,'unknown')`, randomUUID(), agent, send.root)
  assert.deepEqual(await sweepDeck(p, () => assert.fail('Unexpected retry'), links), { cleared: 0, rechecked: 0 })
  assert.equal(p.rows('select 1 from deck_actions where root=?', send.root).length, 0)
  assert.deepEqual((await deckState(p, links)).items.find(item => item.root === send.root)?.unconfirmed,
    [{ tool: 'connections.send', count: 1 }])
})

test('clearing refuses work that is running again', (t) => {
  const { p, work } = fixture(t)
  const live = work('Running.', 'blocked', [], ['running'])
  assert.throws(() => clearDeckItem(p, live.root, 'x'), /running again/)
})

test('resuming from the deck preserves interrupted call evidence and requires reconciliation', async (t) => {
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

  assert.equal(item.canResume, false)
  assert.throws(() => resumeDeckItem(p, stuck.root, () => assert.fail('Unexpected retry')), /original receiving side/)
  assert.equal(p.one('select state from tasks where id=?', stuck.task).state, 'interrupted')
  assert.equal(p.one("select count(*) n from kit_activity where root=? and outcome='interrupted'", stuck.root).n, 2)
})

test('a missing accepted-push receipt and a pending scoped sharing approval stay stopped', async (t) => {
  const { p, agent, work } = fixture(t)
  const required = work(`Publish a receipt for ${pr(1)}.`, 'blocked', [['system', 'error', { text: '409: missing accepted-push evidence; submit timed out' }]])
  const share = work('Ask for a review of the private memo.', 'waiting_for_input')
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    values(?,'agent',?,'p','s','r',?,'team.consult','codex',1,1,'denied')`, randomUUID(), agent, share.root)
  const question = 'May Iris receive only the release summary from memo M-4?'
  const card = p.askOwner(p.one('select * from tasks where id=?', share.task), question, ['Approve this scope', 'Do not share'])
  const grants = p.rows('select * from grants')
  const { items } = await deckState(p, links)
  const prerequisite = items.find(item => item.root === required.root)!
  assert.equal(prerequisite.kind, 'decide')
  assert.match(prerequisite.reason, /Missing prerequisite: accepted-push evidence/)
  const approval = items.find(item => item.root === share.root)!
  assert.equal(approval.kind, 'question')
  assert.equal(approval.canResume, false)
  assert.equal(approval.question?.card, card)
  assert.equal(approval.question?.text, question)
  assert.equal(approval.question?.choices?.[1].answer, 'Do not share')
  assert.match(approval.reason, /exact recipients.*exact material/)
  assert.deepEqual(await sweepDeck(p, () => assert.fail('Unexpected retry'), links), { cleared: 0, rechecked: 0 })
  assert.deepEqual(p.rows('select * from grants'), grants)
  assert.equal(p.rows('select 1 from tasks where root=? and depth>0', share.root).length, 0)
  assert.equal(p.rows("select 1 from outbox where json_extract(body,'$.root')=?", share.root).length, 0)
  p.answerAssignmentQuestion(p.one('select c.*,t.thread from cards c join tasks t on t.id=c.task where c.id=?', card), 'Do not share')
  assert.deepEqual(p.rows('select * from grants'), grants)
  assert.equal(p.rows('select 1 from tasks where root=? and depth>0', share.root).length, 0)
  assert.equal(p.rows("select 1 from outbox where json_extract(body,'$.root')=?", share.root).length, 0)
})

test('an unverified delivery or prior native session fences off automatic replay', async (t) => {
  const { p, thread, work } = fixture(t)
  const error: [string, string, Record<string, unknown>] = ['system', 'error', { text: 'initialize timed out' }]
  const delivery = work('Deliver the update.', 'blocked', [error])
  const native = work('Do the native work.', 'blocked', [error])
  p.run("insert into conversation_deliveries(task,operation,state,detail,updated) values(?,'send','unverified','Missing acknowledgement',1)", delivery.task)
  p.run("insert into segments(id,thread,task,native,manifest) values(?,?,?,?, '{}')", randomUUID(), thread, native.task, 'existing-native-session')
  assert.deepEqual(await sweepDeck(p, () => assert.fail('Unexpected retry'), links), { cleared: 0, rechecked: 0 })
  const { items } = await deckState(p, links)
  assert.match(items.find(item => item.root === delivery.root)!.reason, /original receiving side/)
  assert.throws(() => resumeDeckItem(p, delivery.root, () => assert.fail('Unexpected manual retry')), /original receiving side/)
  p.run("update conversation_deliveries set state='verified' where task=?", delivery.task)
  assert.deepEqual(await sweepDeck(p, () => assert.fail('Unexpected replay after delivery was verified'), links), { cleared: 0, rechecked: 0 })
  assert.equal(p.one('select state from conversation_deliveries where task=?', delivery.task).state, 'verified')
})

test('the deck distinguishes a Codex connection failure from an ambiguous dispatch', async (t) => {
  const { p, work } = fixture(t)
  const open = work('Review the attached design.', 'blocked', [['system', 'error', { text: 'thread/start timed out' }]])
  const reopen = work('Continue the review.', 'blocked', [['system', 'error', { text: 'thread/resume timed out', codexRpcTimeout: 'thread/resume' }]])
  const dispatch = work('Send a message.', 'blocked', [['system', 'error', { text: 'turn/start timed out', codexRpcTimeout: 'turn/start' }]])
  const lookup = async (id: string) => (await deckState(p, links)).items.find(item => item.root === id)!
  assert.match((await lookup(open.root)).reason, /confirm it opened a chat/)
  assert.match((await lookup(reopen.root)).reason, /confirm it reopened the chat/)
  assert.equal((await lookup(open.root)).technicalReason, 'thread/start timed out')
  assert.equal((await lookup(dispatch.root)).kind, 'decide')
  assert.equal((await lookup(dispatch.root)).canResume, false)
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
  assert.deepEqual(await sweepDeck(p, () => assert.fail('Unexpected retry'), links), { cleared: 1, rechecked: 0 })
  const { items, cleared } = await deckState(p, links)
  assert.equal(items.find(item => item.root === distinct.root)?.kind, 'decide')
  assert.match(cleared.find(item => item.root === missed.root)?.note ?? '', /recorded current evidence/)
  assert.equal(p.one('select status from work_watches where routine=?', routine).status, 'blocked')
  assert.equal(p.one('select next_at from chat_routines where id=?', routine).next_at, 7)
})

test('a stopped repair leaves the deck once its watch has moved on, and stays while something is open', async (t) => {
  const { p, agent, thread, work } = fixture(t)
  const stop: [string, string, Record<string, unknown>][] = [['system', 'error', { text: 'The repair stopped.' }]]
  const watched = (number: number, status = 'watching') => {
    const id = randomUUID()
    p.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
        values(?,?,?,'acme/app',?,?,'[]','{}',?,0,0)`, id, agent, thread, number, pr(number), status)
    return id
  }
  const repair = (watch: string, state: string, events = stop) => {
    const job = work('Babysit this exact pull request', state, events)
    p.run("insert into watch_care_jobs(task,watch,feedback) values(?,?,'')", job.task, watch)
    return job.root
  }
  const shown = async () => new Set((await deckState(p, links)).items.map((item) => item.root))

  const retried = repair(watched(10), 'blocked')
  const other = repair(watched(11), 'blocked')
  const paused = repair(watched(12, 'paused'), 'blocked')
  const ended = repair(watched(13, 'finished'), 'blocked')
  let deck = await shown()
  assert.ok(deck.has(retried) && deck.has(other) && deck.has(paused), 'nothing has taken these over yet')
  assert.ok(!deck.has(ended), 'the watch has ended')

  const watchOf = (root: string) => p.one('select watch from watch_care_jobs j join tasks t on t.id=j.task where t.root=?', root).watch
  repair(watchOf(retried), 'completed')
  assert.ok(!(await shown()).has(retried), 'the next repair of the same pull request took over')
  assert.ok((await shown()).has(other), 'a repair of another pull request did not')

  const open = [
    repair(watchOf(other), 'blocked', [['owner', 'text', { text: 'Keep the old layout' }], ...stop]),
    repair(watchOf(other), 'blocked'),
    repair(watchOf(other), 'blocked'),
  ]
  const task = (root: string) => p.one('select id from tasks where root=?', root).id
  p.run("insert into cards(id,task,kind,scope,state) values('ask',?,'input','{}','pending')", task(open[1]))
  p.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome)
    values(?,'agent',?,'','','',?,'github.pr','','',0,'unknown')`, randomUUID(), agent, open[2])
  repair(watchOf(other), 'completed')
  deck = await shown()
  assert.ok(!deck.has(other))
  for (const root of open) assert.ok(deck.has(root), 'an owner message, a question or an unconfirmed action stays')
  assert.equal(p.one('select count(*) n from roots where cancelled=1').n, 0, 'nothing is cancelled')
})

test('work Wolfpack opened for itself that never began does not ask for the owner', async (t) => {
  const { p, work } = fixture(t)
  const silent = work('Review recent conversations for Bolt.', 'blocked')
  const asked = work('Review the release', 'blocked', [['owner', 'text', { text: 'Review the release' }]])
  const failed = work('Review the notes', 'blocked', [['system', 'error', { text: 'No model was free.' }]])
  const roots = (await deckState(p, links)).items.map((item) => item.root)
  assert.ok(!roots.includes(silent.root))
  assert.ok(roots.includes(asked.root) && roots.includes(failed.root))
})
