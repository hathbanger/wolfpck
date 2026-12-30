import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { terminalChat } from '../runtime/terminal-chat.ts'
import type { Engine } from '../runtime/engine.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { readJobPath } from '../runtime/turn/job-path.ts'
import { settleTurn } from '../runtime/turn/settle.ts'
import { chatOutcome, exitCodes } from '../server/pack-cli.ts'

const request = 'Review the synthetic chart for inconsistent labels.'

// One lead turn: the real team.consult calls, then the real settling step with a fixed reply.
async function delegate(
  t: TestContext,
  calls: { member: 'Worker' | 'Second'; mode: 'ask' | 'assign' }[],
  { resume = false, continued = true, then = '', unsettled = false } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'wp-blocked-delegation-'))
  const p = new Pack(dir, uuid(), 'Disposable Pack')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const add = (name: string) => {
    const thread = p.agent(name, 'Reviewer', name[0], { provider: 'ollama', model: 'fixture' })
    return { thread, id: String(p.one('select owner from threads where id=?', thread).owner), name }
  }
  const lead = add('Lead'),
    worker = add('Worker'),
    second = add('Second')
  p.run("insert into kit_denials(member,resource) values(?,'team.consult')", worker.id)
  const id = p.tx(() => trackConversationWork(p, lead.thread, p.message(lead.thread, request), request))
  const task = p.tx(() => p.claim())!
  assert.equal(task.id, id)
  const segment = uuid()
  p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', segment, lead.thread, id, '{}', segment, null, '{}')
  const principal = agentPrincipal(
    p,
    task,
    segment,
    [worker, second].map(({ id, name }) => ({ id, name })),
  )
  const outcomes: string[] = []
  for (const call of calls)
    outcomes.push((await invoke(p, principal, 'team.consult', { ...call, topic: request, focus: 'fact' })).outcome)
  const children: number = p.one('select count(*) n from tasks where parent=?', id).n
  // A successful handoff parks the lead. Resume it so the same turn can settle.
  if (children) {
    p.run("update tasks set state='completed' where parent=?", id)
    p.run("update tasks set state='running' where id=?", id)
  }
  if (then)
    p.run(
      "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome) values(?,'agent',?,'default',?,?,?,?,'fixture',0,?,'ok')",
      uuid(),
      lead.id,
      lead.thread,
      segment,
      task.root,
      then,
      Date.now(),
    )
  if (unsettled) p.askOwner(task, 'Who should take it instead?', ['Second', 'Nobody'])
  // A parked lead settles in a new segment of the same task.
  const settling = resume ? uuid() : segment
  if (resume)
    p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', settling, lead.thread, id, '{}', settling, null, '{}')
  if (continued) p.run("insert into run_stops values(?,-1,?,'unassigned',null,0,0,0,0)", id, task.root)
  settleTurn({ engine: {} as Engine, controller: new AbortController(), p, t: task }, {
    segment: settling,
    ch: p.one('select * from threads where id=?', lead.thread),
    principal: {},
    result: { text: 'Here is where the assignment stands.', leaf: null, file: null },
    replies: [],
    taskUpdates: [],
    path: readJobPath(p, task),
    checkSources: () => {},
    stillOwnsSelection: () => false,
  } as unknown as Parameters<typeof settleTurn>[1])
  const state: string = p.one('select state from tasks where id=?', id).state
  const errors: string[] = p
    .rows("select body from events where task=? and kind='error'", id)
    .map((row) => JSON.parse(String(row.body)).text)
  // What `chat --wait` reads back and prints.
  const view = await terminalChat(p, lead.thread, { action: 'read', after: 0 }, async () => {})
  const messages: string = (view as { messages: { text: string }[] }).messages.map((m) => m.text).join('\n')
  return { id, outcomes, state, errors, children, messages }
}

const waited = (id: string, state: string, openWork = 0) =>
  chatOutcome(id, {
    pack: 'p',
    agent: 'Lead',
    messages: [],
    questions: [],
    turns: [],
    tasks: [
      {
        id,
        title: request,
        state,
        openWork,
        revision: 1,
        appliedRevision: 1,
        updatedAt: 1,
        result: 'event',
        resultText: 'Done.',
      },
    ],
  })

test('a refused assignment first goes back to the lead, who still has the work', async (t) => {
  const run = await delegate(t, [{ member: 'Worker', mode: 'assign' }], { continued: false })
  assert.equal(run.state, 'queued')
  assert.deepEqual(run.errors, [])
})

test('a refused assignment with nothing handed out ends blocked and names the action and agent', async (t) => {
  const run = await delegate(t, [{ member: 'Worker', mode: 'assign' }])
  assert.deepEqual(run.outcomes, ['denied'])
  assert.equal(run.children, 0)
  assert.equal(run.state, 'blocked')
  assert.match(run.errors.join('\n'), /Lead was not permitted to assign work \(team\.consult\)/)
  assert.equal(waited(run.id, run.state)?.code, exitCodes.failed)
  assert.match(run.messages, /Lead was not permitted to assign work \(team\.consult\)/)
})

test('a successful question after a refused assignment does not count as assigned work', async (t) => {
  const run = await delegate(t, [
    { member: 'Worker', mode: 'assign' },
    { member: 'Second', mode: 'ask' },
  ])
  assert.deepEqual(run.outcomes, ['denied', 'ok'])
  assert.equal(run.children, 1)
  assert.equal(run.state, 'blocked')
})

test('a refusal and a real assignment are both remembered after the task resumes', async (t) => {
  const refused = await delegate(t, [{ member: 'Worker', mode: 'assign' }], { resume: true })
  assert.equal(refused.state, 'blocked')
  const assigned = await delegate(
    t,
    [
      { member: 'Worker', mode: 'assign' },
      { member: 'Second', mode: 'assign' },
    ],
    { resume: true },
  )
  assert.equal(assigned.state, 'completed')
  assert.deepEqual(assigned.errors, [])
})

test('a refusal followed by a successful assignment still completes with exit 0', async (t) => {
  const run = await delegate(t, [
    { member: 'Worker', mode: 'assign' },
    { member: 'Second', mode: 'assign' },
  ])
  assert.deepEqual(run.outcomes, ['denied', 'ok'])
  assert.equal(run.children, 1)
  assert.equal(run.state, 'completed')
  assert.deepEqual(run.errors, [])
  assert.equal(waited(run.id, run.state)?.code, exitCodes.done)
})

test('a refused question, or no delegation at all, still completes', async (t) => {
  for (const calls of [[{ member: 'Worker', mode: 'ask' }], []] as const) {
    const run = await delegate(t, [...calls])
    assert.equal(run.state, 'completed')
    assert.deepEqual(run.errors, [])
  }
})

test('a lead that did the refused work itself, or asked the owner, is not blocked', async (t) => {
  const call = [{ member: 'Worker', mode: 'assign' }] as const
  for (const then of ['github.issue_update', 'computer.run', 'knowledge.search']) {
    const run = await delegate(t, [...call], { then })
    assert.equal(run.state, 'completed', then)
    assert.deepEqual(run.errors, [])
  }
  for (const then of ['toolkit.list', 'team.consult', 'work.side'])
    assert.equal((await delegate(t, [...call], { then })).state, 'blocked', then)
  assert.equal((await delegate(t, [...call], { unsettled: true })).state, 'waiting_for_input')
})

test('chat --wait keeps following a blocked task while its work is still open', () => {
  assert.equal(waited('t', 'blocked', 1), undefined)
})
