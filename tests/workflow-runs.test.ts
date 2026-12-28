import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { managedHomebase, resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { GithubWriteRejected } from '../runtime/toolkit/github-repository.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { suspendsForTeam } from '../runtime/toolkit/adapters.ts'
import { startAnswer } from '../runtime/toolkit/workflow-runs.ts'

const repo = 'example/site'
const head = 'a'.repeat(40)
const rollback = 'b'.repeat(40)
const workflowFile = 'name: Deploy\non:\n  workflow_dispatch:\n    inputs:\n      commit:\n'

function fixture(t: TestContext) {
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
  const thread = p.agent('Grid', 'Releases', 'G', { provider: 'ollama', model: 'fixture' })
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

test('nothing starts without a clear yes to that card', async (t) => {
  const { p, state, principal, call, ask, answer } = fixture(t)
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
