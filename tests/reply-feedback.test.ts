import { DatabaseSync } from 'node:sqlite'
import { evaluate } from '../scripts/rsi/evaluate.ts'
import { render } from '../scripts/rsi/render.ts'
import { record } from '../scripts/rsi/ledger.ts'
import {
  therapyCommand,
  openSession,
  closeSession,
  setTherapySettings,
  therapyTurn,
  submitProposal,
  applyProposal,
  checkWatches,
  rollbackRole,
  type Ask,
} from '../runtime/agent-therapy.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { replyFeedback, setReplyFeedback } from '../runtime/reply-feedback.ts'
import { replyVerdicts } from '../runtime/reply-verdicts.ts'
import { packQuery, packSchema } from '../runtime/pack-query.ts'
import { recordModelUsage } from '../runtime/model-usage.ts'
import { mayRun } from '../server/roles.ts'
import { tempPack } from './fixtures/pack.ts'

function fixture(t: TestContext) {
  const f = tempPack(t, { agents: ['Ada', 'Lin'] })
  const p = f.p,
    thread = f.threads.Ada
  const member = p.one('select owner from threads where id=?', thread).owner
  const task = p.message(thread, 'private question')
  const root = p.one('select root from tasks where id=?', task).root
  const run = randomUUID()
  p.run(
    'insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',
    run,
    thread,
    task,
    JSON.stringify({ provider: 'ollama', model: 'fixture' }),
    '{}',
  )
  const say = () =>
    p.event(thread, task, member, 'text', { text: 'private answer', segment: run, learnedVersion: 'v7' })
  return { f, p, thread, member, task, root, run, say }
}

test('ratings are private, editable, retry-safe, and survive a Pack reopen', async (t) => {
  const { f, p, thread, say } = fixture(t)
  const event = say(),
    input = { event, thread, expected: null, verdict: 'missed' }
  for (const name of ['replyFeedback', 'setReplyFeedback']) {
    for (const role of ['viewer', 'member', 'operator'] as const) assert.equal(mayRun(role, name), false)
    assert.equal(mayRun('admin', name), true)
  }
  setReplyFeedback(p, undefined, input)
  const stored = p.one('select * from reply_feedback')
  setReplyFeedback(p, undefined, input)
  assert.deepEqual(p.one('select * from reply_feedback'), stored)
  assert.throws(() => setReplyFeedback(p, undefined, { ...input, verdict: 'forgot' }), /changed/)
  assert.equal(replyFeedback(p, f.threads.Lin).length, 0)
  assert.throws(() => packSchema(p, 'reply_feedback'), /unavailable/)
  await assert.rejects(packQuery(p, 'select * from reply_feedback'), /authorized/)
  assert.equal(p.one('select count(*) n from message_reactions').n, 0)
  const reopened = f.reopen()
  assert.equal(replyFeedback(reopened, thread)[0].verdict, 'missed')
  let expected: string | null = 'missed'
  for (const verdict of replyVerdicts) {
    setReplyFeedback(reopened, undefined, { thread, event, expected, verdict })
    assert.equal(replyFeedback(reopened, thread)[0].verdict, verdict)
    expected = verdict
  }
  setReplyFeedback(reopened, undefined, { thread, event, expected, verdict: null })
  assert.equal(replyFeedback(reopened, thread).length, 0)
})

test('only visible agent text on this thread accepts an owner verdict', (t) => {
  const { f, p, thread, task, member, say } = fixture(t)
  const event = say(),
    input = { event, thread, expected: null, verdict: 'forgot' }
  const rate = (edits: object) => setReplyFeedback(p, undefined, { ...input, ...edits })
  assert.throws(() => rate({ thread: f.threads.Lin }), /no longer/)
  assert.throws(() => rate({ verdict: 'love' }))
  for (const bad of [
    p.event(thread, task, 'owner', 'text', { text: 'mine' }),
    p.event(thread, task, 'system', 'text', { text: 'notice' }),
    p.event(thread, task, member, 'status', { text: 'working' }),
    p.event(thread, task, member, 'text', { text: ' ' }),
    p.event(thread, task, member, 'text', { text: 'gone', pair: randomUUID() }),
  ])
    assert.throws(() => rate({ event: bad }), /no longer/)
  rate({})
  p.run('insert into hidden_messages(event) values(?)', event)
  assert.throws(() => rate({}), /no longer/)
  assert.equal(replyFeedback(p, thread).length, 0)
})

test('receipt binds evidence to the speaker and run, without transcript, arguments or later calls', (t) => {
  const { p, thread, task, member, run, root, say } = fixture(t)
  const w = tempPack(t).p
  w.db.exec('create table if not exists skill_uses(name,scope,version,pack,task,agent,run,at)')
  w.run(
    'insert into skill_uses(name,scope,version,pack,task,agent,run,at) values(?,?,?,?,?,?,?,?)',
    'review',
    'pack',
    3,
    p.id,
    task,
    member,
    run,
    1,
  )
  p.run("insert into kit_memory values('ref',?,'shared',2)", member)
  p.run(
    "insert into kit_versions values('ref',2,?,'fact','Title','private memory','active',?,1,'created')",
    member,
    randomUUID(),
  )
  p.run(
    "insert into source_context values(?,?,?,coalesce((select id from kit_sources where kind='memory' and owner is null and location='shared'),''))",
    run,
    'memory/ref',
    '2',
  )
  p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,evidence)
    values(?,'agent',?,'member',?,?,?,'pack.schema','native',0,1,'ok','private arguments')`,
    randomUUID(),
    member,
    thread,
    run,
    root,
  )
  const usage = {
    task,
    member,
    root,
    provider: 'ollama',
    model: 'fixture',
    surface: 'task',
    outcome: 'ok',
    tokens: { input: 120, cached: 40, output: 7, reasoning: 2, total: 127, cost: 0.03 },
  }
  recordModelUsage(p, usage)
  const event = say()
  recordModelUsage(p, usage)
  p.run('update model_usage set at=at+10000 where rowid=(select max(rowid) from model_usage)')
  setReplyFeedback(p, w, { thread, event, verdict: 'expensive', expected: null, model: 'fake', cost: 4321 })
  const raw = p.one('select evidence from reply_feedback').evidence
  assert.doesNotMatch(raw, /private question|private answer|private arguments|fake/)
  const x = JSON.parse(raw)
  assert.equal(x.task, task)
  assert.equal(x.root, root)
  assert.equal(x.segment, run)
  assert.equal(x.model, 'fixture')
  assert.equal(x.cost, 0.03)
  assert.equal(x.input, 120)
  assert.equal(x.learnedVersion, 'v7')
  assert.deepEqual(x.tools, [{ tool: 'pack.schema', outcome: 'ok', n: 1 }])
  assert.deepEqual(x.skills, [{ name: 'review', scope: 'pack', version: 3 }])
  assert.deepEqual(x.availableMemories, [{ doc: 'memory/ref', version: '2' }])
})

test('a quick reply uses its own conversation diagnostics and missing cost stays unknown', (t) => {
  const { p, thread, member } = fixture(t)
  const turn = p.event(thread, null, 'owner', 'text', { text: 'private question' })
  p.run(
    `insert into conversation_turns(id,thread,member,options,state,queued,diagnostics) values(?,?,?,'{}','completed',1,?)`,
    turn,
    thread,
    member,
    JSON.stringify({ binding: { provider: 'ollama', model: 'fast' }, usage: { input: 12, output: 2 }, modelCalls: 1 }),
  )
  const event = p.event(thread, null, member, 'text', { text: 'private answer', conversationTurn: turn })
  setReplyFeedback(p, undefined, { thread, event, verdict: 'nailed', expected: null })
  const x = JSON.parse(p.one('select evidence from reply_feedback').evidence)
  assert.equal(x.task, null)
  assert.equal(x.turn, turn)
  assert.equal(x.model, 'fast')
  assert.equal(x.input, 12)
  assert.equal(x.cost, null)
})

const owner = { actor: 'owner' } as const
const broker = async () => {
  throw Error('unexpected model call')
}

async function pair(t: TestContext, verdict = 'unnecessary') {
  const f = fixture(t)
  const { p, thread, member, say } = f
  const rate = (event: string) => setReplyFeedback(p, undefined, { thread, event, expected: null, verdict })
  const list = async () =>
    (
      (await therapyCommand(p, 'therapyList', { member }, broker)) as {
        feedback: { key: string; prompt: string; jobs: number }[]
      }
    ).feedback
  rate(say())
  rate(say())
  assert.equal((await list()).length, 0)
  const task = p.message(thread, 'Run the remaining tests.')
  const event = p.event(thread, task, member, 'text', { text: 'Run them?' })
  rate(event)
  const [sample] = await list()
  assert.equal(sample.jobs, 2)
  assert.equal(sample.prompt, 'Run the remaining tests.')
  assert.equal(p.rows('select * from therapy_cases').length, 0)
  const input = {
    member,
    note: 'Run the requested tests without asking again.',
    feedback: {
      key: sample.key,
      prompt: sample.prompt,
      expect: { askOwner: verdict === 'shouldAsk', appliesTo: ['tests'] },
    },
  }
  return { ...f, input, event, list }
}

function rehearsal(mode = 'improve') {
  const calls: string[] = []
  const ask: Ask = async (_, prompt, slot) => {
    const data = JSON.parse(prompt)
    if (slot === 'therapy')
      return JSON.stringify({ reply: 'I will run the requested tests.', role: 'Run requested tests directly.' })
    assert.equal(data.ownerMessage, 'Run the remaining tests.')
    const before = data.yourInstructions !== 'Run requested tests directly.'
    calls.push(before ? 'before' : 'after')
    if (before && mode === 'broken') return 'invalid'
    const miss = before
      ? mode !== 'already'
      : mode === 'worse' || (mode === 'flaky' && slot.startsWith('therapy-confirm'))
    return JSON.stringify({ reply: miss ? 'Run them?' : 'Tests passed.', tools: [] })
  }
  return { ask, calls }
}

for (const mode of ['already', 'broken', 'worse', 'flaky']) {
  test('a feedback fix cannot pass through submit or direct apply when ' + mode, async (t) => {
    const { p, input } = await pair(t)
    const { session } = openSession(p, owner, input)
    const { ask } = rehearsal(mode)
    const result = await therapyTurn(p, owner, { session, message: 'Fix it.' }, ask)
    const proposal = result.proposal!
    assert.equal(proposal.passed, false)
    await assert.rejects(submitProposal(p, owner, { session, summary: 'Fix it.' }, ask), /not pass/)
    assert.throws(() => applyProposal(p, owner, { session, proposal: proposal.id }), /not pass/)
  })
}

test('revised ratings invalidate an earlier selection and a rehearsed proposal', async (t) => {
  const { p, input, thread, event, list } = await pair(t)
  const { session } = openSession(p, owner, input)
  const { ask } = rehearsal()
  const { proposal } = await therapyTurn(p, owner, { session, message: 'Fix it.' }, ask)
  assert.equal(proposal?.passed, true)
  setReplyFeedback(p, undefined, { thread, event, verdict: 'nailed', expected: 'unnecessary' })
  assert.equal((await list()).length, 0)
  assert.throws(() => applyProposal(p, owner, { session, proposal: proposal!.id }), /feedback/)
  closeSession(p, owner, { session })
  assert.throws(() => openSession(p, owner, input), /feedback changed/)
})

test('cost signals require metering and retired memory makes its reply ineligible', async (t) => {
  const { p, run, input, thread, list } = await pair(t, 'expensive')
  assert.throws(() => openSession(p, owner, input), /metered/)
  p.run('insert into source_context values(?,?,?,?)', run, 'memory/retired', '2', '')
  assert.equal((await list()).length, 0)
  assert.equal(replyFeedback(p, thread).length, 1)
})

test('a reproduced miss and two passing fixes wait for approval and later jobs are checked separately', async (t) => {
  const { p, thread, member, input, list, f, root, task } = await pair(t)
  setTherapySettings(p, { autoApply: true })
  const { session } = (await therapyCommand(p, 'therapyOpen', input, broker)) as { session: string }
  const { ask, calls } = rehearsal()
  const { proposal } = await therapyTurn(p, owner, { session, message: 'Fix it.' }, ask)
  assert.equal(proposal!.passed, true)
  assert.deepEqual(calls, ['after', 'before', 'before', 'after'])
  const result = await submitProposal(p, owner, { session, summary: 'Verified.' }, ask)
  assert.equal(result.state, 'awaiting_owner')
  const now = Date.now()
  applyProposal(p, owner, { session, proposal: proposal!.id }, now)
  assert.equal((await list()).length, 0)
  assert.equal(p.one('select state from therapy_watch').state, 'watching')
  const later = p.message(thread, 'Run my tests.')
  p.event(thread, later, member, 'text', { text: 'Tests passed. https://example.com/?query=yes' })
  p.run("update tasks set state='completed' where id in (?,?)", later, task)
  p.run('update events set at=? where task=?', now + 10, later)
  p.run(
    "insert into durable_goals(root,original_criteria,checks,state,generation) values(?,'secret','[]','done',0)",
    root,
  )
  checkWatches(p, now + 20)
  const report = evaluate(f.dir, now + 100)
  const stats = report.periods[0].feedback[0]
  assert.equal(stats.ratings, 3)
  assert.equal(stats.verdicts.unnecessary, 3)
  assert.equal(stats.repeats, 1)
  assert.equal(stats.completed, 2)
  assert.equal(stats.goalsMet, 2)
  assert.equal(stats.applied, 1)
  assert.equal(stats.checked, 1)
  assert.equal(stats.passing, 1)
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const html = render(report, record(db, { proposals: [], observations: [] }, now + 100))
  assert.match(html, /Checks after a fix/)
  for (const s of ['private answer', 'private question', 'Run the remaining tests', member, root, session]) {
    assert.ok(!JSON.stringify(report).includes(s) && !html.includes(s))
  }
})

test('ask checks handle earlier text, delivered question cards, and URLs in later jobs', async (t) => {
  const { p, thread, member, input } = await pair(t, 'shouldAsk')
  const { session } = openSession(p, owner, input)
  const ask: Ask = async (_, prompt, slot) => {
    if (slot === 'therapy') return JSON.stringify({ reply: 'Ask first.', role: 'Ask before proceeding.' })
    return JSON.stringify({
      reply: 'Done.',
      tools: JSON.parse(prompt).yourInstructions === 'Ask before proceeding.' ? ['team.ask_owner'] : [],
    })
  }
  const { proposal } = await therapyTurn(p, owner, { session, message: 'Fix this.' }, ask)
  const now = Date.now()
  applyProposal(p, owner, { session, proposal: proposal!.id }, now)
  for (const kind of ['card', 'text', 'link', 'screened']) {
    const job = p.message(thread, 'Run my tests.')
    const row = p.one('select * from tasks where id=?', job)
    if (kind === 'card') {
      const id = p.askOwner(row, 'Use production?')
      p.run("update cards set state='submitted' where id=?", id)
    } else if (kind === 'text') p.event(thread, job, member, 'text', { text: 'Use production?' })
    else if (kind === 'screened') {
      const id = p.askOwner(row, 'Recheck?')
      p.run("update cards set scope=json_set(scope,'$.screen.decision','already_answered') where id=?", id)
    }
    p.event(thread, job, member, 'text', { text: 'Done. https://test.example/path?query=yes' })
    p.run("update tasks set state='completed' where id=?", job)
    p.run('update events set at=? where task=?', now + 10, job)
  }
  checkWatches(p, now + 20)
  const runs = JSON.parse(p.one('select runs from therapy_watch where session=?', session).runs)
  assert.deepEqual(
    runs.map((r: { pass: boolean }) => r.pass),
    [true, true, false, false],
  )
})

test('a session pins two ratings, older replies do not reopen an applied fix, and rollback restores the queue', async (t) => {
  const { p, thread, member, input, list } = await pair(t)
  const { session } = openSession(p, owner, input)
  for (const table of [
    'therapy_sessions',
    'therapy_cases',
    'therapy_proposals',
    'therapy_messages',
    'agent_role_versions',
  ]) {
    assert.throws(() => packSchema(p, table), /unavailable/)
    await assert.rejects(packQuery(p, 'select * from ' + table), /authorized/)
  }
  const { proposal } = await therapyTurn(p, owner, { session, message: 'Fix it.' }, rehearsal().ask)
  const rate = () => {
    const job = p.message(thread, 'Run these tests.')
    const event = p.event(thread, job, member, 'text', { text: 'Are you sure?' })
    setReplyFeedback(p, undefined, { thread, event, verdict: 'unnecessary', expected: null })
    return event
  }
  rate()
  const now = Date.now()
  applyProposal(p, owner, { session, proposal: proposal!.id }, now)
  const old = [rate(), rate()]
  for (const id of old) {
    p.run('update events set at=? where id=?', now - 200, id)
    p.run('update reply_feedback set at=? where event=?', now + 200, id)
  }
  assert.equal((await list()).length, 0)
  const version = p.one('select min(id) id from agent_role_versions where member=?', member).id
  rollbackRole(p, owner, { member, version }, now + 300)
  assert.equal((await list())[0].jobs, 5)
})
