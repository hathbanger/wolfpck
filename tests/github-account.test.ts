import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { Pack } from '../runtime/store.ts'
import { githubSignInError, inspectRepository, type RepositoryProvider } from '../runtime/toolkit/github-repository.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'
import { fixtureBinding, tempDir } from './fixtures/pack.ts'

const head = 'a'.repeat(40)

// A fake GitHub: one signed-in account and one pull request head commit.
function provider(login: () => Promise<string>): RepositoryProvider {
  return {
    resolveRemotes: async () => [{ name: 'origin', github: 'synthetic/repo' }],
    connect: async () => async (endpoint: string) => {
      if (endpoint === 'git/commits/' + head) return { sha: head }
      if (endpoint === 'git/trees/' + head) return { tree: [{ path: 'change.ts', mode: '100644' }] }
      throw Error('Unexpected request: ' + endpoint)
    },
    readJobLog: async () => '',
    login,
  } as unknown as RepositoryProvider
}

// Consecutive jobs for the same agent on the same Pack.
function jobs(t: TestContext) {
  const id = randomUUID()
  const data = join(tempDir(t), 'packs', id)
  mkdirSync(data, { recursive: true })
  const p = new Pack(data, id, 'Disposable Pack')
  t.after(() => p.db.close())
  const thread = p.agent('Bolt', 'Bolt', 'B', fixtureBinding)
  // The homebase is only identified, never read: the remote is fake. A system folder
  // is used because some test runners keep temporary folders inside hidden ones.
  p.run("update pack_workspace set homebase='/usr/share', location='local' where id=1")
  return (request: string) => {
    const job = p.tx(() => trackConversationWork(p, thread, p.message(thread, request), request))
    const task = p.tx(() => p.claim())!
    assert.equal(task.id, job)
    const segment = randomUUID()
    p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', segment, thread, job, '{}', segment, null, '{}')
    const principal = agentPrincipal(p, task, segment)
    return {
      id: job,
      read: (input: Record<string, unknown>, from: RepositoryProvider) =>
        inspectRepository(p, principal, input, new AbortController().signal, new Set(), from),
      status: (from: RepositoryProvider) =>
        invoke(
          p,
          principal,
          'computer.run',
          {
            command: 'gh',
            args: ['auth', 'status'],
            location: 'inputs',
          },
          undefined,
          undefined,
          false,
          undefined,
          from,
        ),
      deny: () => p.run('insert into kit_denials(member,resource) values(?,?)', principal.member, 'github.repository'),
      done: () => p.finish(task, 'completed'),
    }
  }
}

test('two consecutive jobs report the same login and read the pull request head', async (t) => {
  const next = jobs(t)
  const github = provider(async () => 'synthetic-bot')
  const seen: string[] = []
  for (const request of ['Review one synthetic change', 'Inspect another synthetic branch']) {
    const job = next(request)
    const account = await job.read({ action: 'account' }, github)
    const files = await job.read({ action: 'files', revision: head }, github)
    assert.deepEqual(account.items, [{ login: 'synthetic-bot' }])
    assert.equal(files.revision, head)
    assert.match(String(files.text), /change\.ts/)
    seen.push(job.id)
    job.done()
  }
  assert.notEqual(seen[0], seen[1])
})

test('a job without the sign-in gets the reconnect step, not a login', async (t) => {
  const signedOut = provider(async () => {
    throw githubSignInError({ code: 4 })
  })
  const job = jobs(t)('Review one synthetic change')
  await assert.rejects(job.read({ action: 'account' }, signedOut), /Missing GitHub access.*gh auth login/)
})

test('sandboxed GitHub status uses the authorized account read without spawning a command', async (t) => {
  const job = jobs(t)('Check GitHub sign-in')
  let reads = 0
  const github = provider(async () => {
    reads++
    return 'synthetic-bot'
  })
  const status = await job.status(github)
  assert.equal(status.outcome, 'ok', status.summary)
  assert.match(JSON.stringify(status.data), /synthetic-bot.*do not receive that login/)
  assert.equal(reads, 1)
  job.deny()
  const denied = await job.status(github)
  assert.equal(denied.outcome, 'denied', denied.summary)
  assert.equal(reads, 1)
})

test('sandboxed GitHub status does not return the account after grant revocation', async (t) => {
  const job = jobs(t)('Check GitHub sign-in')
  const status = await job.status(
    provider(async () => {
      job.deny()
      return 'synthetic-bot'
    }),
  )
  assert.equal(status.outcome, 'denied', status.summary)
  assert.doesNotMatch(JSON.stringify(status), /synthetic-bot/)
})

test('sandboxed GitHub status explains a missing host sign-in without returning account data', async (t) => {
  const job = jobs(t)('Check GitHub sign-in')
  const status = await job.status(
    provider(async () => {
      throw githubSignInError({ code: 4 })
    }),
  )
  assert.equal(status.outcome, 'setup_required', status.summary)
  assert.match(status.summary, /Missing GitHub access.*gh auth login/)
  assert.equal(status.data, null)
})

test('branches gives the latest commit of one branch, or a page of them, with names whole or absent', async (t) => {
  const job = jobs(t)('What is the latest commit on main?')
  const other = 'b'.repeat(40)
  const asked: string[] = []
  const from = {
    ...provider(async () => 'octocat'),
    connect: async () => async (endpoint: string) => {
      asked.push(endpoint)
      if (endpoint === 'branches/feat%2Fone')
        return { name: 'feat/one', commit: { sha: head, commit: { committer: { date: '2026-12-01T00:00:00Z' } } } }
      if (endpoint === 'branches/gone') return { name: 'renamed', commit: { sha: head } }
      return [
        { name: 'npm_and_yarn-d4928a4996', commit: { sha: head } },
        { name: 'ghp_' + 'a1'.repeat(18), commit: { sha: other } },
      ]
    },
  } as unknown as RepositoryProvider
  const one = await job.read({ action: 'branches', base: 'feat/one' }, from)
  assert.deepEqual(one.items, [{ branch: 'feat/one', commit: head, committedAt: '2026-12-01T00:00:00Z' }])
  const all = await job.read({ action: 'branches' }, from)
  assert.deepEqual(all.items, [
    { branch: 'npm_and_yarn-d4928a4996', commit: head },
    { branch: null, commit: other },
  ])
  assert.equal(all.next, null)
  await assert.rejects(job.read({ action: 'branches', base: 'gone' }, from), /did not return that branch/)
  await assert.rejects(job.read({ action: 'branches', base: '../../user' }, from), /valid Git branch/)
  assert(!asked.some((endpoint) => endpoint.includes('user')))
})
