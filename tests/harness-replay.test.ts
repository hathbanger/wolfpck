import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { registerOwnerGoal } from '../runtime/durable-goals.ts'
import { Engine } from '../runtime/engine.ts'
import { recordModelUsage } from '../runtime/model-usage.ts'
import { recordScreened, replaceScreened } from '../runtime/open-questions.ts'
import { assessOwnerGoal, captureGoalReceipt } from '../runtime/owner-goal-assessment.ts'
import { screenInstructions } from '../runtime/question-screen.ts'
import { fitPromptParts } from '../runtime/turn/prompt.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { directlyOffered, replay } from '../scripts/harness-replay.ts'
import { tempPack } from './fixtures/pack.ts'

const window = () => ({ from: 0, to: Date.now() + 1000, limit: 2, sample: 0 })

test('github.pr covers existing pull requests and only the separate open tool can create a new one', () => {
  const direct = new Set(['github.pr'])
  const offered = (action?: string) => directlyOffered(direct, 'github.pull_request', action)
  for (const action of ['inspect', 'check', 'update']) assert.equal(offered(action), true)
  assert.equal(offered(), undefined)
  assert.equal(offered('open'), false)
  direct.add('github.pr_open')
  assert.equal(offered('open'), true)
})

test('the replay CLI compares actual offers, access and model decisions while the original Pack stays open', async (t) => {
  const { p, dir, threads } = tempPack(t, { agents: ['Fern'] })
  const thread = threads.Fern
  const id = p.message(thread, 'private recorded request')
  const task = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, id, '{}')
  for (let i = 0; i < 3; i++) {
    const call = randomUUID()
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,'unified',?,?,?,'pack.query','local',0,?,?,'ok')`,
      call,
      task.owner,
      thread,
      run,
      task.root,
      Date.now(),
      Date.now(),
    )
  }
  recordModelUsage(p, {
    task: id,
    member: task.owner,
    root: task.root,
    surface: 'task',
    provider: 'ollama',
    model: 'old',
    tier: 'standard',
    outcome: 'ok',
  })
  p.run("insert into kit_disabled values('pack.query')")
  const card = () =>
    JSON.parse(execFileSync(process.execPath, ['scripts/harness-scorecard.ts', dir, '--json'], { encoding: 'utf8' }))
  const running = card()
  assert.equal(running['Jobs with no question sent to the owner (%)'], 100)
  assert.equal(running['Jobs completed by collection with no owner question (%)'], 0)
  const question = 'Which branch?'
  const screened = recordScreened(
    p,
    task,
    { question, assignmentQuestion: true },
    { decision: 'agent_can_settle', quote: '', reason: 'Local state' },
  )
  assert.equal(card()['Questions still settled without the owner'], 1)
  replaceScreened(p, id, question, screened)
  const replaced = card()
  assert.equal(replaced['Questions still settled without the owner'], 0)
  assert.equal(replaced['Screened questions asked again by the agent'], 1)
  p.run("update tasks set state='completed' where id=?", id)
  assert.equal(card()['Jobs completed by collection with no owner question (%)'], 100)
  const version = () => p.one('pragma data_version').data_version
  const before = version()
  const raw = execFileSync(
    process.execPath,
    ['scripts/harness-replay.ts', dir, '--from', '2000-01-01', '--to', '2100-01-01', '--json', '--limit', '1'],
    { encoding: 'utf8' },
  )
  assert.equal(version(), before)
  assert.ok(!raw.includes('private recorded request'))
  const { decisions } = JSON.parse(raw)
  assert.equal(decisions.permission.changed, 3)
  assert.equal(decisions.permission.examples.length, 1)
  assert.equal(decisions.offer.changed, 3)
  assert.equal(decisions.prompt.skipped['no recorded sizes'], 1)
  assert.equal(decisions.binding.examples[0].task, id)
  assert.equal(decisions.binding.examples[0].after, 'ollama/fixture/standard')
  assert.equal(
    (await replay(dir, { ...window(), from: Date.now() + 100, to: Date.now() + 500 })).decisions.permission.total,
    0,
  )
})

test('an actual turn stores numeric sizes, replays at parity and detects a changed byte count', async (t) => {
  const { p, dir, threads } = tempPack(t, { agents: ['Fern'] })
  const id = p.message(threads.Fern, 'Please produce the private naïve example')
  const engine = new Engine(
    new Set([p]),
    async () => ({ type: 'application/json', content: '{}' }),
    async (input) => {
      input.opened?.(join(dir, 'fixture-session'), randomUUID())
      return {
        text: 'Here it is.',
        leaf: 'fixture',
        id: 'fixture',
        file: join(dir, 'fixture-session'),
        usage: undefined,
      }
    },
  )
  await engine.run(p, p.claim()!, new AbortController())
  const { trace } = p.one("select json_extract(manifest,'$.promptMeasure') trace from segments where task=?", id)
  assert.ok(trace && !trace.includes('naïve') && !trace.includes('Fern'))
  const result = await replay(dir, window())
  assert.equal(result.decisions.prompt.compared, 1)
  assert.equal(result.decisions.prompt.changed, 0)
  p.run("update segments set manifest=json_set(manifest,'$.promptMeasure.actual',1) where task=?", id)
  assert.equal((await replay(dir, window())).decisions.prompt.changed, 1)
  assert.deepEqual(fitPromptParts(25, 30, [8, 2, 4, 3]), { accepted: [false, true, false, true], bytes: 30 })
})

test('model sampling is explicit and bounded, omits later owner replies and rechecks durable receipts', async (t) => {
  const binding = { provider: 'codex-account', model: 'fixture' } as const
  const { p, dir, threads } = tempPack(t, { agents: ['Fern'], binding })
  const thread = threads.Fern
  const text = '/goal Report the running task count.'
  const id = p.message(thread, text)
  registerOwnerGoal(p, id, text)
  const task = p.claim()!
  const run = randomUUID(),
    call = randomUUID()
  p.run(
    'insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',
    run,
    thread,
    id,
    JSON.stringify(binding),
    '{}',
  )
  p.run(
    `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
    values(?,'agent',?,'unified',?,?,?,'pack.query','local',0,?,?,'ok')`,
    call,
    task.owner,
    thread,
    run,
    task.root,
    Date.now(),
    Date.now(),
  )
  captureGoalReceipt(
    p,
    id,
    thread,
    run,
    call,
    task.owner,
    Date.now() + 60_000,
    'pack.query',
    { sql: 'select count(*) from tasks' },
    [{ count: 1 }],
  )
  await assessOwnerGoal(
    p,
    task,
    run,
    () => true,
    async () => JSON.stringify({ verdict: 'met', evidence: [call] }),
    'One task.',
  )
  for (let i = 0; i < 2; i++) {
    const card = randomUUID()
    p.run(
      "insert into cards(id,task,kind,scope,state) values(?,?,'input',?,'pending')",
      card,
      id,
      JSON.stringify({ question: 'Do I count this task ' + i + '?' }),
    )
    p.event(thread, id, task.owner, 'card', { id: card })
  }
  p.event(thread, id, 'owner', 'text', { text: 'Later private answer' })
  let calls = 0
  const sample = async (model: string, system: string, prompt: string) => {
    calls++
    assert.equal(model, 'fixture')
    assert.ok(!prompt.includes('Later private answer'))
    if (system === screenInstructions) {
      assert.ok(prompt.includes('running task count'))
      return JSON.stringify({ decision: 'agent_can_settle', quote: '', reason: 'It can be looked up.' })
    }
    assert.equal(JSON.parse(prompt).receipts[0].id, call)
    return JSON.stringify({ verdict: 'waiting', evidence: [] })
  }
  const off = await replay(dir, window(), sample)
  assert.equal(calls, 0)
  assert.equal(off.decisions.question.total, 2)
  assert.equal(off.decisions.goal.total, 1)
  await assert.rejects(replay(dir, { ...window(), sample: 1 }, sample), /model/)
  const options = { ...window(), sample: 1, model: 'fixture' }
  const result = await replay(dir, options, sample)
  assert.equal(calls, 2)
  assert.equal(result.decisions.goal.changed, 1)
  assert.equal(result.decisions.question.changed, 1)
  assert.equal(result.decisions.question.skipped['outside sample'], 1)
  assert.ok(!JSON.stringify(result).includes('running task count'))
  p.run('update durable_goal_receipts set expires=0')
  const expired = await replay(dir, options, sample)
  assert.equal(expired.decisions.goal.compared, 0)
  assert.equal(calls, 3)
})

test('replay connects the Workshop and does not invent a denial for a missing historic teammate roster', async (t) => {
  const { p, dir, threads } = tempPack(t, { agents: ['Fern', 'Ash'] })
  const workshop = createWorkshop(dir, new Set([p]), developmentCheckout)
  t.after(() => workshop.db.close())
  const id = p.message(threads.Fern, 'Get a second opinion and check team procedures.')
  const task = p.claim()!
  const run = randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, threads.Fern, id, '{}')
  for (const tool of ['skills.list', 'team.consult']) {
    p.run(
      `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome)
      values(?,'agent',?,'unified',?,?,?,?,'local',0,?,?,'ok')`,
      randomUUID(),
      task.owner,
      threads.Fern,
      run,
      task.root,
      tool,
      Date.now(),
      Date.now(),
    )
  }
  const old = await replay(dir, window())
  assert.equal(old.decisions.permission.changed, 0)
  assert.equal(old.decisions.permission.skipped['missing turn roster'], 1)
  const member = p.one('select owner from threads where id=?', threads.Ash).owner
  p.run('update segments set manifest=? where id=?', JSON.stringify({ toolContext: { consult: [member] } }), run)
  const result = await replay(dir, window())
  assert.equal(result.decisions.permission.compared, 2)
  assert.equal(result.decisions.permission.changed, 0)
})
