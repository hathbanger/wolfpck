import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { retryReviewRun } from '../runtime/apps/watch-review-retry.ts'
import { Pack } from '../runtime/store.ts'
import { KitError, type Principal, type Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'

const head = 'a'.repeat(40)
const url = 'https://github.com/example/project/pull/17'
const request = { target: url, revision: head, runId: 5, attempt: 1, note: 'The registry timed out.' }

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'rerun-checks-'))
  const p = new Pack(dir, randomUUID(), 'Reruns')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = p.agent('Tally', 'Engineer', 'T', { provider: 'ollama', model: 'fixture' })
  const task = p.tx(() =>
    p.message(thread, 'Get #17 green', true, undefined, false, undefined, undefined, undefined, { peopleOwner: true }),
  )
  p.run("update tasks set state='running' where id=?", task)
  const run = randomUUID()
  p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", run, thread, task)
  const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), run)
  const state = {
    posts: 0,
    lost: false,
    queued: 0,
    repository: 'example/project',
    run: {
      id: 5,
      head_sha: head,
      head_branch: 'fix',
      event: 'pull_request',
      run_attempt: 1,
      status: 'completed',
      conclusion: 'failure',
    } as Row,
    pull: { state: 'open', head: { sha: head, ref: 'fix', repo: { full_name: 'example/project' } } } as Row,
  }
  const openApi = async () => async (endpoint: string, method?: string) => {
    if (endpoint === 'pulls/17') return state.pull
    if (endpoint === 'actions/runs/5') return state.run
    if (endpoint.startsWith('actions/variables/')) return { value: '6' }
    if (endpoint.startsWith('actions/runs?status=queued')) return { total_count: state.queued }
    assert.deepEqual([endpoint, method], ['actions/runs/5/rerun-failed-jobs', 'POST'])
    state.posts++
    state.run = { ...state.run, run_attempt: 2, status: 'queued', conclusion: null }
    // What the real connection throws when GitHub's answer never arrives.
    if (state.lost) throw new KitError('failed', 'GitHub did not answer.')
    return null
  }
  const rerun = (input = {}, who: Principal = c) =>
    retryReviewRun(
      p,
      who,
      { ...request, ...input },
      new AbortController().signal,
      who.guard,
      openApi as never,
      new Set(),
      async () => state.repository,
    )
  return { p, c, task, state, rerun }
}

test('a wolf that may push to a pull request restarts its failed checks, once', async (t) => {
  const { state, rerun } = setup(t)
  assert.match((await rerun()).confirmation, /restarted the failed checks/)
  assert.equal(state.posts, 1)
  await assert.rejects(rerun(), /did not confirm that this run failed/)
  state.run = { ...state.run, status: 'completed', conclusion: 'failure' }
  await assert.rejects(rerun({ attempt: 2 }), /already restarted once/)
  assert.equal(state.posts, 1)
})

test('a restart whose answer was lost is not sent again', async (t) => {
  const { state, rerun } = setup(t)
  state.lost = true
  await assert.rejects(rerun(), { outcome: 'unknown' })
  await assert.rejects(rerun(), { outcome: 'stale' })
  assert.equal(state.posts, 1)
})

test('two jobs at the same moment restart it once', async (t) => {
  const { state, rerun } = setup(t)
  const both = await Promise.allSettled([rerun(), rerun()])
  assert.deepEqual(both.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
  assert.equal(state.posts, 1)
})

test('a full CI queue holds a restart back like a push', async (t) => {
  const { state, rerun } = setup(t)
  state.queued = 6
  await assert.rejects(rerun(), /Nothing was restarted/)
  assert.equal(state.posts, 0)
  state.queued = 5
  await rerun()
  assert.equal(state.posts, 1)
})

test('what blocks a push blocks a restart', async (t) => {
  const { p, c, task, state, rerun } = setup(t)
  await assert.rejects(rerun({}, { ...c, readOnlyTask: true, readOnlyScope: 'task' }), { outcome: 'denied' })
  await assert.rejects(rerun({ target: 'https://github.com/other/project/pull/17' }), /own repository/)
  p.run('insert into kit_denials(member,resource) values(?,?)', c.member, 'github.pull_request')
  await assert.rejects(rerun(), { outcome: 'denied' })
  p.run('delete from kit_denials')
  p.run("update tasks set state='completed' where id=?", task)
  await assert.rejects(rerun(), /Run stopped/)
  assert.equal(state.posts, 0)
})

for (const [name, change] of [
  ['another commit', { head_sha: 'b'.repeat(40) }],
  ['another branch', { head_branch: 'other' }],
  ['a deployment', { event: 'push' }],
  ['a run that is still going', { status: 'in_progress', conclusion: null }],
  ['a run that passed', { conclusion: 'success' }],
] as const)
  test(`${name} is not restarted`, async (t) => {
    const { state, rerun } = setup(t)
    state.run = { ...state.run, ...change }
    await assert.rejects(rerun(), { outcome: 'stale' })
    assert.equal(state.posts, 0)
  })

test('a pull request from a fork or a closed one is not restarted', async (t) => {
  const { state, rerun } = setup(t)
  const pull = state.pull
  state.pull = { ...pull, state: 'closed' }
  await assert.rejects(rerun(), { outcome: 'stale' })
  state.pull = { ...pull, head: { ...pull.head, repo: { full_name: 'someone/project' } } }
  await assert.rejects(rerun(), { outcome: 'stale' })
  assert.equal(state.posts, 0)
})
