import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import type { Engine } from '../runtime/engine.ts'
import { recordGithubSignIn } from '../runtime/github-sign-in.ts'
import { githubSignInError } from '../runtime/toolkit/github-repository.ts'
import { readJobPath } from '../runtime/turn/job-path.ts'
import { settleTurn } from '../runtime/turn/settle.ts'
import { tempPack } from './fixtures/pack.ts'

const signedOut = String(githubSignInError({ code: 4, stderr: '' })?.message)

// Records synthetic tool results, then runs the real settling step with a fixed reply.
function settle(
  t: TestContext,
  calls: [tool: string, outcome: string, summary: string][],
  kind?: 'care' | 'delegated',
) {
  const { p, threads } = tempPack(t, { agents: ['Bolt'] })
  const thread = threads.Bolt
  const request = 'Merge the synthetic pull request.'
  const id = p.tx(() => trackConversationWork(p, thread, p.message(thread, request), request))
  const task = p.tx(() => p.claim())!
  const segment = randomUUID()
  p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', segment, thread, id, '{}', segment, null, '{}')
  for (const call of calls) recordGithubSignIn(p, segment, thread, ...call)
  // Only the settling step is under test, so the watch and parent rows are left out.
  if (kind === 'care') {
    p.run('pragma foreign_keys=off')
    p.run("insert into watch_care(watch,task,disposition) values('synthetic-watch',?,'fixed')", id)
  }
  if (kind === 'delegated')
    p.finish = (_task: unknown, state: string) => void p.run('update tasks set state=? where id=?', state, id)
  const replies: string[] = []
  const engine = { contribute: (_p: unknown, _t: unknown, text: string) => replies.push(text) }
  const running = kind === 'delegated' ? { ...task, parent: 'synthetic-parent' } : task
  const channel = p.one('select * from threads where id=?', thread)
  settleTurn({ engine: engine as unknown as Engine, controller: new AbortController(), p, t: running }, {
    segment,
    ch: kind === 'delegated' ? { ...channel, peer: 'synthetic-peer' } : channel,
    principal: kind === 'care' ? { care: { watch: 'synthetic-watch' } } : {},
    result: { text: 'All done.', leaf: null, file: null },
    replies: [],
    taskUpdates: [],
    path: readJobPath(p, running),
    checkSources: () => {},
    stillOwnsSelection: () => false,
  } as unknown as Parameters<typeof settleTurn>[1])
  return {
    reply: replies.join('\n'),
    state: String(p.one('select state from tasks where id=?', id).state),
    errors: p
      .rows("select body from events where task=? and kind='error'", id)
      .map((row) => String(JSON.parse(String(row.body)).text))
      .join('\n'),
  }
}

test('a missing or expired sign-in names the access and the reconnect step', () => {
  for (const failure of [
    { code: 4, stderr: '' },
    { code: 1, stderr: 'gh: Bad credentials (HTTP 401)' },
  ]) {
    const error = githubSignInError(failure)
    assert.equal(error?.outcome, 'setup_required')
    assert.match(String(error?.message), /Missing GitHub access.*gh auth login --hostname github\.com/)
  }
})

test('other GitHub failures are not reported as a missing sign-in', () => {
  for (const stderr of ['gh: Not Found (HTTP 404)', 'gh: Forbidden (HTTP 403)', 'connect: connection refused'])
    assert.equal(githubSignInError({ code: 1, stderr }), undefined)
})

test('a job that lost the GitHub sign-in ends blocked and says how to reconnect', (t) => {
  const run = settle(t, [['github.repository', 'setup_required', signedOut]])
  assert.equal(run.state, 'blocked')
  assert.match(run.errors, /Blocked, not completed\. Missing GitHub access.*gh auth login/)
})

test('a later successful GitHub call clears it, and a watch listing does not', (t) => {
  const lost: [string, string, string] = ['github.repository', 'setup_required', signedOut]
  assert.equal(settle(t, [lost, ['github.repository', 'ok', 'Read files']]).state, 'completed')
  assert.equal(settle(t, [lost, ['github.watch', 'ok', 'Listed watches']]).state, 'blocked')
})

test('a PR care job that lost the sign-in ends blocked, and a signed-in one completes', (t) => {
  const lost = settle(t, [['github.repository', 'setup_required', signedOut]], 'care')
  assert.equal(lost.state, 'blocked')
  assert.match(lost.errors, /Missing GitHub access/)
  assert.equal(settle(t, [], 'care').state, 'completed')
})

test('a delegated job tells the delegating agent it lost the sign-in', (t) => {
  const lost = settle(t, [['github.repository', 'setup_required', signedOut]], 'delegated')
  assert.equal(lost.state, 'blocked')
  assert.match(lost.reply, /^Blocked, not completed\. Missing GitHub access[\s\S]*All done\./)
  const fine = settle(t, [], 'delegated')
  assert.equal(fine.reply, 'All done.')
  assert.notEqual(fine.state, 'blocked')
})

test('other GitHub failures and other tools do not block the job', (t) => {
  const run = settle(t, [
    ['github.repository', 'failed', 'gh: Not Found'],
    ['computer.run', 'failed', signedOut],
  ])
  assert.equal(run.state, 'completed')
  assert.equal(run.errors, '')
})
