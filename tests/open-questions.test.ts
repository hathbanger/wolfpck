import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { withdrawQuestion } from '../runtime/unanswered-questions.ts'
import { pauseForUpdate, resumeAfterRestart } from '../runtime/restart-recovery.ts'
import { checkedScreen, ownerWords, setQuestionReader } from '../runtime/question-screen.ts'
import { hasOpenQuestion } from '../runtime/open-questions.ts'
import { actionReceipts } from '../runtime/orchestration-receipts.ts'
import { pendingDecisions } from '../runtime/pack-inbox.ts'
import { agentStillWorking } from '../runtime/public-issue-handoff.ts'
import { limits, JobBudgetError } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { failTurn } from '../runtime/turn/failure.ts'
import { handoff } from './fixtures/handoff.ts'
import { tempPack } from './fixtures/pack.ts'

type Codex = NonNullable<ConstructorParameters<typeof Engine>[3]>
type Input = Parameters<Codex['turn']>[0]
type Verdict = { decision: string; quote?: string; reason?: string }

function fixture(t: TestContext, request = 'Tidy the chart page.') {
  const f = tempPack(t, { agents: ['Ash', 'Brook'], binding: { provider: 'codex-account', model: 'fixture' } })
  t.after(() => setQuestionReader(undefined))
  const say = (text: string, thread = f.threads.Ash) =>
    f.p.tx(() =>
      f.p.message(thread, text, true, undefined, false, undefined, undefined, undefined, { peopleOwner: true }),
    )
  const task = say(request)
  const row = (id = task) => f.p.one('select * from tasks where id=?', id)
  const cards = (id = task) =>
    f.p.rows('select * from cards where task=? order by rowid', id).map((card): Row => ({
      ...card,
      thread: row(id).thread,
      scope: JSON.parse(card.scope),
      answer: card.answer && JSON.parse(card.answer),
    }))
  const answer = (card: Row, text: string) => f.p.tx(() => f.p.answerAssignmentQuestion(card, text))
  const claim = () => f.p.tx(() => f.p.claim())
  const prompts: string[] = []
  // Runs the real engine. Only the model is a stand-in.
  const turn = async (model: (tools: Tools) => Promise<void>, text = 'The page is tidy.') => {
    const running = claim()
    assert.ok(running, 'there is work to claim')
    let failure: unknown
    const engine = new Engine(new Set([f.p]), async () => assert.fail('No broker call is expected.'), undefined, {
      available: () => true,
      turn: (async (input: Input) => {
        input.opened(uuid())
        input.reserve()
        prompts.push(JSON.stringify(input))
        const call = async (tool: string, args: object) => (await input.toolkit!.call(tool, args)) as Row
        await model({
          ask: (question, more = {}) => call('team.ask_owner', { question, ...more }),
          look: () => call('assignment.brief', {}),
        }).catch((error) => {
          failure = error
        })
        return { id: uuid(), text, draft: undefined, usage: undefined, context: undefined, rateLimits: undefined }
      }) as Codex['turn'],
    })
    await engine.run(f.p, running, new AbortController())
    if (failure) throw failure
    return row(running.id).state as string
  }
  const reads = (...verdicts: (Verdict | string | Error)[]) => {
    const seen: string[] = []
    setQuestionReader(async (_p, _task, _system, prompt) => {
      seen.push(prompt)
      const next = verdicts.length > 1 ? verdicts.shift()! : verdicts[0]
      if (next instanceof Error) throw next
      return typeof next === 'string' ? next : JSON.stringify({ quote: '', reason: 'Because.', ...next })
    })
    return seen
  }
  return {
    ...f,
    get p() {
      return f.p
    },
    task,
    say,
    row,
    cards,
    answer,
    claim,
    turn,
    prompts,
    reads,
  }
}
type Tools = { ask: (question: string, more?: object) => Promise<Row>; look: () => Promise<Row> }
const quiet = async () => {}

test('asking leaves the turn running, and unfinished work waits for the answer instead of completing', async (t) => {
  const f = fixture(t)
  const state = await f.turn(async ({ ask, look }) => {
    const asked = await ask('Which color?', { answers: ['Red', 'Blue'] })
    assert.equal(asked.outcome, 'ok', asked.summary)
    assert.equal(f.row().state, 'running')
    assert.equal((await look()).outcome, 'ok')
    assert.equal(pendingDecisions(f.p).length, 1, 'the owner can answer while the agent works')
    assert.match(JSON.stringify(actionReceipts(f.p)), /Which color\?/, 'the chat shows the question as its next step')
    assert.equal(agentStillWorking(f.p, f.cards()[0]!.id), true)
  })
  assert.equal(state, 'waiting_for_input')
  assert.equal(agentStillWorking(f.p, f.cards()[0]!.id), false)
  assert.equal(f.claim(), undefined)
  const [card] = f.cards()
  f.answer(card, 'Blue')
  assert.throws(() => f.answer(card, 'Red'), /already closed/)
  assert.equal(await f.turn(quiet), 'completed')
  assert.match(f.prompts[1], /Blue/)
  assert.equal(f.claim(), undefined, 'one answer wakes the work once')
})

test('an answer that arrives during the turn reaches the agent once and needs no second turn', async (t) => {
  const f = fixture(t)
  const state = await f.turn(async ({ ask, look }) => {
    await ask('Which color?')
    f.answer(f.cards()[0], 'Blue')
    assert.equal(f.row().state, 'running')
    const [first, second] = [await look(), await look()]
    assert.deepEqual(
      first.ownerAnswers.map((item: Row) => [item.question, item.answer]),
      [['Which color?', 'Blue']],
    )
    assert.equal(second.ownerAnswers, undefined)
  })
  assert.equal(state, 'completed')
  assert.equal(f.claim(), undefined)
})

test('an answer after the last tool call starts one more turn', async (t) => {
  const f = fixture(t)
  const state = await f.turn(async ({ ask }) => {
    await ask('Which color?')
    f.answer(f.cards()[0], 'Blue')
  })
  assert.equal(state, 'queued')
  assert.equal(await f.turn(async ({ look }) => assert.equal((await look()).ownerAnswers, undefined)), 'completed')
  assert.match(f.prompts[1], /Blue/)
  assert.equal(f.claim(), undefined)
})

test('a second question waits its turn, and repeating one never posts it twice', async (t) => {
  const f = fixture(t)
  await f.turn(async ({ ask }) => {
    const first = await ask('Which color?')
    assert.equal((await ask('Which color?')).data.card, first.data.card)
    const second = await ask('Which font?')
    assert.equal((await ask('Which font?')).data.card, second.data.card)
  })
  assert.deepEqual(
    f.cards().map((card) => card.state),
    ['pending', 'queued'],
  )
  assert.equal(pendingDecisions(f.p).length, 1)
  f.answer(f.cards()[0], 'Blue')
  assert.deepEqual(
    f.cards().map((card) => card.state),
    ['submitted', 'pending'],
  )
  assert.equal(pendingDecisions(f.p).length, 1)
  assert.equal(await f.turn(quiet), 'waiting_for_input', 'the second question still holds the work')
  assert.match(f.prompts[1], /has not answered these questions yet.*Which font/)
  f.answer(f.cards()[1], 'Serif')
  assert.equal(await f.turn(quiet), 'completed')
})

test('a withdrawn question lets the next one through, and a running agent hears about it', async (t) => {
  const f = fixture(t)
  await f.turn(async ({ ask, look }) => {
    await ask('Which color?')
    await ask('Which font?')
    const [first] = f.cards()
    f.p.tx(() => withdrawQuestion(f.p, { ...first, root: f.row().root }, 'The owner did not answer.'))
    assert.equal(f.row().state, 'running')
    assert.deepEqual((await look()).ownerAnswers, [{ question: 'Which color?', closed: 'The owner did not answer.' }])
  })
  assert.deepEqual(
    f.cards().map((card) => card.state),
    ['cancelled', 'pending'],
  )
  assert.equal(f.row().state, 'waiting_for_input')
})

test('cancelling the work closes its open and waiting questions', async (t) => {
  const f = fixture(t)
  await f.turn(async ({ ask }) => {
    await ask('Which color?')
    await ask('Which font?')
  })
  f.p.cancel(f.row().root)
  assert.deepEqual(
    f.cards().map((card) => card.state),
    ['cancelled', 'cancelled'],
  )
  assert.throws(() => f.answer({ ...f.cards()[0], state: 'pending' }, 'Blue'), /already closed/)
  assert.equal(f.claim(), undefined)
})

for (const [name, stop] of [
  ['a restart', (f: ReturnType<typeof fixture>) => void f.reopen()],
  [
    'a deploy pause',
    (f: ReturnType<typeof fixture>) => void pauseForUpdate(f.p, f.row() as Parameters<typeof pauseForUpdate>[1]),
  ],
] as const)
  test(`${name} keeps an open question and the answer given meanwhile`, async (t) => {
    const f = fixture(t)
    const running = f.claim()!
    const run = uuid()
    f.p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, running.thread, running.id, '{}')
    const ask = (question: string) => invoke(f.p, agentPrincipal(f.p, running, run), 'team.ask_owner', { question })
    assert.equal((await ask('Which color?')).outcome, 'ok')
    assert.equal((await ask('Which font?')).outcome, 'ok')
    stop(f)
    if (name === 'a restart') resumeAfterRestart(f.p)
    assert.equal(f.row().state, 'queued')
    f.answer(f.cards()[0], 'Blue')
    assert.equal(await f.turn(quiet), 'waiting_for_input')
    assert.match(f.prompts[0], /Blue/)
    assert.match(f.prompts[0], /has not answered these questions yet.*Which font/)
    f.answer(f.cards()[1], 'Serif')
    assert.equal(await f.turn(quiet), 'completed')
    assert.equal(f.claim(), undefined)
  })

test('running out of budget with a question open waits for the answer, which pays for more work', async (t) => {
  const f = fixture(t)
  const spend = (answered: boolean) => {
    const running = f.claim()!
    const card = f.p.askOwner(running, answered ? 'Which font?' : 'Which color?')
    if (answered)
      f.answer(
        f.cards().find(({ id }) => id === card)!,
        'Serif',
      )
    f.p.run('update roots set ms=? where id=?', limits.computeMs * 5, running.root)
    const turn = { p: f.p, t: running, controller: new AbortController(), engine: {} }
    const plan = {
      live: { suspended: false, binding: { provider: 'test', model: 'test' } },
      ch: f.p.one('select * from threads where id=?', running.thread),
      path: {},
      stillOwnsSelection: () => false,
    }
    failTurn(turn as never, plan as never, new JobBudgetError('Root job budget exhausted'))
  }
  spend(false)
  assert.equal(f.row().state, 'waiting_for_input')
  f.answer(f.cards()[0], 'Blue')
  assert.equal(f.row().state, 'queued')
  spend(true)
  assert.equal(f.row().state, 'queued')
  assert.equal(f.p.rows("select 1 from events where kind='error'").length, 0)
  assert.equal(await f.turn(quiet), 'completed')
})

test('a delegate with an open question returns one result, after the answer', async (t) => {
  const f = await handoff(t)
  const asked = await f.call('team.ask_owner', { question: 'Which chart?' })
  assert.equal(asked.outcome, 'ok', asked.summary)
  const state = () => f.p.one('select state from tasks where id=?', f.child).state
  f.p.finish(f.p.one('select * from tasks where id=?', f.child), 'review_pending')
  assert.equal(state(), 'waiting_for_input')
  const sent = () => f.p.rows("select 1 from outbox where json_extract(body,'$.kind')='answer'").length
  assert.equal(sent(), 0)
  const card = f.p.one('select c.*,t.thread from cards c join tasks t on t.id=c.task where c.task=?', f.child)
  f.p.tx(() => f.p.answerAssignmentQuestion(card, 'The first'))
  assert.equal(state(), 'queued')
})

test('a lead that asked the owner stays open when a teammate’s reply would close it', async (t) => {
  const { reopenUnsettled } = await import('../runtime/open-questions.ts')
  const f = fixture(t)
  const running = f.claim()!
  f.p.askOwner(running, 'Which color?')
  f.p.run("update tasks set state='completed' where id=?", running.id)
  reopenUnsettled(f.p, running.id)
  assert.equal(f.row().state, 'waiting_for_input')
  f.answer(f.cards()[0], 'Blue')
  f.p.run("update tasks set state='completed' where id=?", running.id)
  reopenUnsettled(f.p, running.id)
  assert.equal(f.row().state, 'completed', 'a settled question does not reopen the work')
})

test('an approval gets its own card behind an ordinary question, and only one can be open', async (t) => {
  const { checkApprovalOpen } = await import('../runtime/open-questions.ts')
  const f = fixture(t)
  const running = f.claim()!
  const words = 'Start the release?'
  const ordinary = f.p.askOwner(running, words)
  checkApprovalOpen(f.p, running.id)
  const approval = f.p.askOwner(running, words, ['Start it', 'No'], undefined, 'Release 12', undefined, true)
  assert.notEqual(approval, ordinary)
  assert.throws(() => checkApprovalOpen(f.p, running.id), /already has an approval/)
  f.p.finish(running, 'waiting_for_input')
  f.answer(f.cards()[0], 'Start it')
  const [first, second] = f.cards()
  assert.deepEqual([first.state, second.state, second.answer], ['submitted', 'pending', null])
})

test('a question the owner already answered is not posted; the agent gets their exact words', async (t) => {
  const f = fixture(t, 'Tidy the chart page. Use the blue palette everywhere.')
  const seen = f.reads({ decision: 'already_answered', quote: 'Use the blue  palette everywhere.' })
  const state = await f.turn(async ({ ask }) => {
    const asked = await ask('Which color?', { answer: 'I found two palettes.', answers: ['Red', 'Blue'] })
    assert.equal(asked.outcome, 'ok', asked.summary)
    assert.equal(asked.data.quote, 'Use the blue palette everywhere.')
    assert.match(asked.summary, /not approval/)
  })
  assert.equal(state, 'completed')
  assert.match(seen[0], /Use the blue palette everywhere/)
  const [card] = f.cards()
  assert.deepEqual([card.state, card.answer], ['screened', null])
  assert.deepEqual(pendingDecisions(f.p), [])
  assert.equal(f.p.rows("select 1 from events where body like '%two palettes%'").length, 0)
  assert.equal(f.p.rows('select 1 from grants').length, 0)
  assert.equal(
    f.p.rows("select 1 from events where author='owner' and json_extract(body,'$.request') is not null").length,
    0,
  )
})

test('asking again after a screen posts the question', async (t) => {
  const f = fixture(t)
  const seen = f.reads({ decision: 'agent_can_settle' })
  const state = await f.turn(async ({ ask }) => {
    const first = await ask('Which color?')
    assert.equal((await ask('Which shade of blue?', { screened: first.data.settled })).data.open, true)
    await ask('Which font?')
    assert.ok((await ask('Which font?')).data.card)
  })
  assert.equal(state, 'waiting_for_input')
  assert.equal(seen.length, 2)
  assert.deepEqual(
    f.cards().map((card) => [card.scope.question, card.state]),
    [
      ['Which color?', 'replaced'],
      ['Which shade of blue?', 'pending'],
      ['Which font?', 'replaced'],
      ['Which font?', 'queued'],
    ],
  )
})

test('the owner sees what an agent settled and can overrule it, during the work or after it', async (t) => {
  const f = fixture(t)
  f.reads({ decision: 'agent_can_settle', reason: 'A color is easy to change.' })
  const state = await f.turn(async ({ ask, look }) => {
    for (const [question, choice] of [
      ['Which color?', 'Red'],
      ['Which font?', 'Sans'],
    ]) {
      const { data } = await ask(question)
      const recorded = await ask(question, { screened: data.settled, choice })
      assert.equal(recorded.data.recorded, data.settled, recorded.summary)
    }
    assert.equal(f.cards()[0].scope.screen.choice, 'Red')
    f.answer(f.cards()[0], 'Blue')
    assert.equal((await look()).ownerAnswers[0].answer, 'Blue')
  })
  assert.equal(state, 'completed')
  const shown = f.p.rows("select body from events where kind='card'").map((event) => JSON.parse(event.body))
  assert.deepEqual(
    shown.map((body) => [body.screened, body.ownerQuestion]),
    [
      [true, undefined],
      [true, undefined],
    ],
  )
  f.answer(f.cards()[1], 'Serif')
  assert.equal(await f.turn(quiet), 'completed')
  assert.match(f.prompts[1], /You settled these yourself and the owner has since decided/)
  assert.match(f.prompts[1], /Serif/)
  assert.equal(f.claim(), undefined)
})

test('an unreadable, invented, slow or missing screen sends the question to the owner', async (t) => {
  for (const reply of [
    'I think so',
    Error('The model is busy'),
    { decision: 'already_answered', quote: 'You may use red.' },
    { decision: 'already_answered', quote: '' },
    { decision: 'needs_them' },
  ]) {
    const f = fixture(t)
    f.reads(reply)
    await f.turn(async ({ ask }) => assert.equal((await ask('Which color?')).data.open, true))
    assert.deepEqual(
      f.cards().map((card) => card.state),
      ['pending'],
    )
  }
  const said = [{ text: 'Ship it on Friday,\nnot before.' }]
  const reply = (quote: string) => JSON.stringify({ decision: 'already_answered', quote, reason: 'Said so.' })
  assert.equal(checkedScreen(reply('Friday, not before.'), said)?.quote, 'Friday, not before.')
  assert.equal(checkedScreen(reply('Ship it today'), said), undefined)
  assert.equal(checkedScreen(reply('Yes'), [{ text: 'Yes, tidy the page first.' }]), undefined)
  assert.equal(checkedScreen(reply('Yes'), [{ text: 'Yes' }]), undefined)
  const answered = checkedScreen(reply('Yes'), [{ text: 'Yes', answering: 'Use blue?' }])
  assert.deepEqual([answered?.quote, answered?.answering], ['Yes', 'Use blue?'])
})

test('one job is screened three times at most', async (t) => {
  const f = fixture(t)
  const seen = f.reads({ decision: 'agent_can_settle' })
  await f.turn(async ({ ask }) => {
    for (const n of [1, 2, 3]) assert.ok((await ask(`Question ${n}?`)).data.settled)
    assert.equal((await ask('Question 4?')).data.open, true)
  })
  assert.equal(seen.length, 3)
})

test('the reader sees only words this agent may already read', async (t) => {
  const f = fixture(t, 'Tidy the chart page.')
  f.say('Brook only: the launch moved to May.', f.threads.Brook)
  const hidden = f.say('Forget I said green.')
  f.p.run(
    "insert into hidden_messages(event) select id from events where task=? and author='owner' and kind='text'",
    hidden,
  )
  assert.deepEqual(ownerWords(f.p, f.row()), [{ text: 'Tidy the chart page.' }])

  const chain = await handoff(t)
  const lead = chain.p.one('select thread from tasks where id=?', chain.id).thread
  chain.p.message(lead, 'Private to the lead: do not mention the budget.')
  const passed = ownerWords(chain.p, chain.p.one('select * from tasks where id=?', chain.child))
  assert.ok(!JSON.stringify(passed).includes('budget'))
})

test('no question is lost when the task it belongs to is still open', async (t) => {
  const f = fixture(t)
  const running = f.claim()!
  f.p.askOwner(running, 'Which color?')
  f.p.finish(running, 'completed')
  assert.equal(f.row().state, 'waiting_for_input')
  assert.equal(hasOpenQuestion(f.p, running.id), true)
})
