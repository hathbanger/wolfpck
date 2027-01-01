import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { managedHomebase, resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { removeLesson, teach } from '../runtime/taught-lessons.ts'
import { Pack } from '../runtime/store.ts'
import { GithubWriteRejected } from '../runtime/toolkit/github-repository.ts'
import { Engine } from '../runtime/engine.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { suspendsForTeam } from '../runtime/toolkit/adapters.ts'
import { startAnswer } from '../runtime/toolkit/workflow-runs.ts'
import type { Read } from '../runtime/authority/decide.ts'
import { approved, readPlainly, verdict } from './fixtures/owner-reader.ts'

const repo = 'example/site'
const head = 'a'.repeat(40)
const rollback = 'b'.repeat(40)
const workflowFile = 'name: Deploy\non:\n  workflow_dispatch:\n    inputs:\n      commit:\n'

function fixture(t: TestContext, binding: Parameters<Pack['agent']>[3] = { provider: 'ollama', model: 'fixture' }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-runs-')))
  const packs = join(dir, 'profile', 'packs')
  mkdirSync(packs, { recursive: true })
  const p = new Pack(packs, randomUUID(), 'Site')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const checkout = managedHomebase(packs, p.id)
  mkdirSync(checkout, { recursive: true })
  saveWorkspace(
    p,
    'Site',
    resolveWorkspace({ homebase: checkout }, packs, { path: checkout, repository: repo }).settings,
  )
  const thread = p.agent('Grid', 'Releases', 'G', binding)
  const task = p.tx(() => p.message(thread, 'Test the rollback'))
  const state = { head, file: workflowFile, posts: [] as unknown[], reject: false, lost: false }
  const provider = {
    async resolveRemotes() {
      return [{ name: 'origin', github: repo, url: `https://github.com/${repo}` }]
    },
    async readJobLog(): Promise<string> {
      return assert.fail('No log is read here')
    },
    async connect() {
      return async (endpoint: string, method = 'GET', body?: unknown) => {
        if (method === 'POST') {
          assert.equal(endpoint, 'actions/workflows/7/dispatches')
          state.posts.push(body)
          if (state.reject) throw new GithubWriteRejected('422')
          if (state.lost) throw Error('connection lost')
          return { workflow_run_id: 99 }
        }
        if (endpoint === '') return { default_branch: 'main' }
        if (endpoint === 'branches/main') return { commit: { sha: state.head } }
        if (/^actions\/workflows\/(?:7|deploy\.yml)$/.test(endpoint))
          return { id: 7, path: '.github/workflows/deploy.yml', name: 'Deploy', state: 'active' }
        if (endpoint.startsWith('contents/.github/workflows/deploy.yml?ref='))
          return { content: Buffer.from(state.file).toString('base64') }
        return assert.fail(endpoint)
      }
    },
  }
  const principal = (id = task) => {
    const run = randomUUID()
    p.run("update tasks set state='running' where id=?", id)
    const row = p.one('select * from tasks where id=?', id)
    p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, row.thread, id)
    return agentPrincipal(p, row, run)
  }
  const call = (input: Record<string, unknown>, c = principal()) =>
    invoke(p, c, 'github.run_workflow', input, undefined, undefined, false, undefined, provider)
  const ask = async () => {
    const asked = await call({
      workflow: 'deploy.yml',
      inputs: { commit: rollback },
      reason: 'Prove the rollback works',
    })
    assert.equal(asked.outcome, 'ok', asked.summary)
    return asked.data as { card: string; state: string }
  }
  const answer = (card: string, words: string) => {
    const row = p.one('select c.*,t.thread from cards c join tasks t on t.id=c.task where c.id=?', card)
    p.tx(() => p.answerAssignmentQuestion(row, words))
  }
  return { p, thread, task, state, principal, call, ask, answer }
}

test('one yes starts exactly the run on the card, once', async (t) => {
  const { p, task, state, call, ask, answer } = fixture(t)
  const asked = await ask()
  assert.ok(suspendsForTeam('github.run_workflow', asked))
  assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
  const scope = JSON.parse(p.one('select scope from cards where id=?', asked.card).scope)
  assert.equal(scope.question, `Start “Deploy” on ${repo} now?`)
  for (const shown of [head, 'commit: ' + rollback, 'Prove the rollback works'])
    assert.ok(scope.context.includes(shown))
  assert.equal(state.posts.length, 0)

  answer(asked.card, startAnswer)
  const started = await call({ approval: asked.card })
  assert.equal(started.outcome, 'ok', started.summary)
  assert.deepEqual(started.provenance, [`https://github.com/${repo}/actions/runs/99`])
  assert.ok(!suspendsForTeam('github.run_workflow', started.data))
  assert.deepEqual(state.posts, [{ ref: 'main', inputs: { commit: rollback }, return_run_details: true }])

  assert.equal((await call({ approval: asked.card })).outcome, 'conflict')
  assert.equal(state.posts.length, 1)
})

test('a lesson’s yes ends with the lesson, and words written after it are read first', async (t) => {
  for (const change of ['remove', 'write', 'none']) {
    const { p, thread, task, state, call, ask } = fixture(t)
    const taughtBy = await ask()
    const row = (id: string) => p.one('select c.*,t.thread from cards c join tasks t on t.id=c.task where c.id=?', id)
    p.tx(() => p.answerAssignmentQuestion(row(taughtBy.card), startAnswer, false, { signedIn: true }))
    const lesson = teach(p, taughtBy.card, 'I can start the deploy.')
    assert.equal((await call({ approval: taughtBy.card })).outcome, 'ok')
    const { card } = await ask()
    p.tx(() => p.answerAssignmentQuestion(row(card), startAnswer, false, { lesson }))
    p.run(
      `insert into taught_catches(id,lesson,card,question,answer,state,version,at) values('c',?,?,'','','open',1,1)`,
      lesson,
      card,
    )
    readPlainly(p, () => verdict('unclear'))
    if (change === 'remove') removeLesson(p, lesson)
    if (change === 'write') p.event(thread, task, 'owner', 'text', { text: 'Wait with that.' })
    await call({ approval: card })
    assert.equal(state.posts.length, change === 'none' ? 2 : 1, change)
  }
})

test('a typed yes starts the run on the card once, read against that exact run', async (t) => {
  const { p, state, call, ask, answer } = fixture(t)
  const calls = readPlainly(p, (said) => approved(said.at(-1)!.text))
  const asked = await ask()
  answer(asked.card, 'go for it')
  assert.equal((await call({ approval: asked.card })).outcome, 'ok')
  assert.equal(state.posts.length, 1)
  assert.deepEqual(calls[0].action.facts, {
    repository: repo,
    workflow: '.github/workflows/deploy.yml',
    branch: 'main',
    commit: head,
    inputs: JSON.stringify({ commit: rollback }),
  })
  assert.ok(calls[0].said[0].asked!.context!.includes('commit: ' + rollback))
  assert.equal((await call({ approval: asked.card })).outcome, 'conflict')
})

test('doubt, a condition, disagreement or an outage keeps the card open and says why', async (t) => {
  const { p, thread, task, state, call, ask, answer } = fixture(t)
  let read: Read = async () => verdict('unclear')
  readPlainly(p, (...args) => read(...args))
  const { card } = await ask()
  let turn = 0
  const ways: [string, Read, RegExp][] = [
    ['what does it change?', async () => verdict('not_asked'), /could not tell whether “what does it change\?”/],
    ['hm', async () => verdict('unclear'), /could not tell/],
    ['once CI is green', async (said) => approved(said.at(-1)!.text, ['checks']), /condition I cannot check/],
    ['ok', async () => (turn++ % 2 ? approved('ok') : verdict('held', 'ok')), /could not tell/],
    ['yes', async () => assert.fail('No model'), /could not check your answer/],
  ]
  for (const [words, reading, why] of ways) {
    read = reading
    answer(card, words)
    const again = await call({ approval: card })
    assert.equal(again.outcome, 'ok', again.summary)
    assert.deepEqual([(again.data as { state: string }).state, (again.data as { card: string }).card], ['asked', card])
    const now = p.one('select * from cards where id=?', card)
    assert.equal(now.state, 'pending', words)
    assert.match(JSON.parse(now.scope).notice, why)
    assert.equal(JSON.parse(now.scope).context.split('Workflow: ').length, 2)
    assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
    assert.equal(
      p.rows(
        "select 1 from events where thread=? and kind='card' and id not in (select event from hidden_messages)",
        thread,
      ).length,
      1,
      'the card shows once',
    )
  }
  assert.equal(state.posts.length, 0)
  answer(card, startAnswer)
  assert.equal((await call({ approval: card })).outcome, 'ok')
  assert.equal(state.posts.length, 1)
})

test('a job that ends without using a typed answer puts the card back, unless the answer was no', async (t) => {
  const { p, task, state, ask, answer } = fixture(t, { provider: 'codex-account', model: 'fixture' })
  let read: Read = async () => verdict('unclear')
  const calls = readPlainly(p, (...args) => read(...args))
  const engine = new Engine(new Set([p]), async () => assert.fail('No broker'), undefined, {
    available: () => true,
    turn: async (request) => {
      request.opened(randomUUID())
      request.reserve()
      return { id: randomUUID(), text: 'It deploys the site.' } as never
    },
  })
  const { card } = await ask()
  const ways: [string, Read, RegExp][] = [
    ['what does it change?', async () => verdict('not_asked'), /could not tell whether “what does it change\?”/],
    ['yep', async () => approved('yep'), /You said yes, but I finished without doing this/],
    ['hm', async () => assert.fail('No model'), /could not check your answer/],
  ]
  for (const [words, reading, why] of ways) {
    read = reading
    answer(card, words)
    await engine.run(p, p.claim()!, new AbortController())
    const now = p.one('select * from cards where id=?', card)
    assert.equal(now.state, 'pending', words)
    assert.match(JSON.parse(now.scope).notice, why)
    assert.equal(p.one('select state from tasks where id=?', task).state, 'waiting_for_input')
  }
  read = async (said) => verdict('held', said.at(-1)!.text)
  answer(card, 'no, leave it')
  await engine.run(p, p.claim()!, new AbortController())
  assert.equal(p.one('select state from cards where id=?', card).state, 'submitted')
  assert.equal(p.one('select state from tasks where id=?', task).state, 'completed')
  assert.equal(calls.at(-1)!.action.kind, 'card_answer')
  assert.equal(state.posts.length, 0)
})

test('nothing starts without a clear yes to that card', async (t) => {
  const { p, state, principal, call, ask, answer } = fixture(t)
  readPlainly(p, (said) => verdict('held', said[0].text))
  const first = await ask()
  assert.equal((await call({ approval: first.card })).outcome, 'denied')
  p.run("update tasks set state='waiting_for_input' where id=(select task from cards where id=?)", first.card)
  answer(first.card, 'Sounds fine, but wait for me')
  assert.equal((await call({ approval: first.card })).outcome, 'denied')

  const second = await ask()
  answer(second.card, startAnswer)
  assert.equal((await call({ approval: second.card, inputs: { commit: head } })).outcome, 'failed')
  const other = p.agent('Fern', 'Docs', 'F', { provider: 'ollama', model: 'fixture' })
  const elsewhere = p.tx(() => p.message(other, 'Write docs'))
  assert.equal((await call({ approval: second.card }, principal(elsewhere))).outcome, 'denied')
  state.head = 'c'.repeat(40)
  assert.equal((await call({ approval: second.card })).outcome, 'stale')
  state.head = head
  p.run("update events set at=at-7*3600000 where json_extract(body,'$.request')=?", second.card)
  assert.equal((await call({ approval: second.card })).outcome, 'stale')
  assert.equal(state.posts.length, 0)
})

test('a start GitHub never confirmed is not repeated', async (t) => {
  const { state, call, ask, answer } = fixture(t)
  const asked = await ask()
  answer(asked.card, startAnswer)
  state.lost = true
  assert.equal((await call({ approval: asked.card })).outcome, 'unknown')
  state.lost = false
  assert.equal((await call({ approval: asked.card })).outcome, 'conflict')
  assert.equal(state.posts.length, 1)
})

test('the owner is not asked about a run that cannot start, or by a session without authority', async (t) => {
  const { p, state, principal, call } = fixture(t)
  const cards = () => p.rows('select 1 from cards').length
  state.file = 'name: CI\non: push\n'
  assert.equal((await call({ workflow: 'deploy.yml' })).outcome, 'failed')
  state.file = workflowFile
  assert.equal((await call({ workflow: 'deploy.yml', inputs: { api_key: 'fixture-value' } })).outcome, 'denied')
  assert.notEqual((await call({ workflow: 'deploy.yml', inputs: { commit: 'x\ny' } })).outcome, 'ok')
  for (const limit of [
    { readOnlyTask: true },
    { scheduled: true },
    { externalConversation: true },
    { ownerRestraint: true },
  ])
    assert.equal(
      (await call({ workflow: 'deploy.yml' }, { ...principal(), ...limit })).outcome,
      'denied',
      JSON.stringify(limit),
    )
  assert.equal(cards(), 0)
})
