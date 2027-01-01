import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { managedHomebase, resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { hostPathExecutable } from '../runtime/toolkit/host-executable.ts'
import { agentPrincipal, invoke } from '../runtime/toolkit/host.ts'

const repo = 'example/widgets'
const site = 'https://github.com/' + repo
const rest = 'https://api.github.com/repos/' + repo
const [old, now, later] = ['b', 'c', 'd'].map((letter) => letter.repeat(40))
const run = 102
const job = 1102
const warning = (number: number, head = now, read = old) =>
  `Pull request #${number} is now at ${head}. This read is from ${read}.`
const listed = (number: number, head: string, at = rest) => ({
  number,
  url: `${at}/pulls/${number}`,
  head: { sha: head },
})
const pull = (number: number, head: string, over: Row = {}): Row => ({
  number,
  html_url: `${site}/pull/${number}`,
  state: 'open',
  draft: false,
  changed_files: 1,
  head: { sha: head, ref: 'resize', repo: { full_name: repo } },
  base: { sha: 'a'.repeat(40), ref: 'main', repo: { full_name: repo } },
  ...over,
})

/** A job in an ordinary chat, with no pull request assigned to it. */
function chat(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'moved-pulls-')))
  const packs = join(dir, 'profile', 'packs')
  mkdirSync(packs, { recursive: true })
  const p = new Pack(packs, randomUUID(), 'Widgets')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const checkout = managedHomebase(packs, p.id)
  mkdirSync(checkout, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main', checkout])
  execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', site + '.git'])
  saveWorkspace(
    p,
    'Widgets',
    resolveWorkspace({ homebase: checkout }, packs, { path: checkout, repository: repo }).settings,
  )
  const thread = p.agent('Ada', 'Engineer', 'A', { provider: 'ollama', model: 'fixture' })
  const task = p.tx(() => p.message(thread, 'Which check blocks the pull request?'))
  const segment = randomUUID()
  p.run("update tasks set state='running' where id=?", task)
  p.run("insert into segments(id,thread,task,binding,manifest) values(?,?,?,'{}','{}')", segment, thread, task)
  const c = agentPrincipal(p, p.one('select * from tasks where id=?', task), segment)
  const theJob = {
    id: job,
    run_id: run,
    run_attempt: 1,
    name: 'checks',
    head_sha: old,
    html_url: `${site}/actions/runs/${run}/job/${job}`,
    status: 'completed',
    conclusion: 'failure',
    steps: [{ number: 2, name: 'Format', status: 'completed', conclusion: 'failure' }],
  }
  const github: Record<string, unknown> = {
    [`actions/jobs/${job}`]: theJob,
    [`actions/runs/${run}/jobs?per_page=30&page=1`]: { total_count: 1, jobs: [theJob] },
    [`actions/runs/${run}`]: {
      id: run,
      url: `${rest}/actions/runs/${run}`,
      head_sha: old,
      pull_requests: [listed(42, now)],
    },
    [`check-runs/${job}/annotations?per_page=30`]: [],
  }
  const asked: string[] = []
  const provider = {
    resolveRemotes: async () => [{ name: 'origin', github: repo, url: site }],
    connect: async () => async (endpoint: string) => {
      asked.push(endpoint)
      if (!(endpoint in github)) throw Error('HTTP 404')
      return github[endpoint]
    },
    readJobLog: async () => '2026-12-18T10:20:00Z ##[error]widget.ts needs formatting\n',
  }
  const tool = async (id: Parameters<typeof invoke>[2], input: Row, principal: Principal = c) => {
    const result = await invoke(p, principal, id, input, undefined, undefined, false, undefined, provider as never)
    assert.equal(result.outcome, 'ok', result.summary)
    return result.data as Row
  }
  /** What a read says about the pull request, and what it asked GitHub for besides the job itself. */
  const read = async (input: Row = {}) => {
    asked.length = 0
    const data = await tool('github.repository', { action: 'job_log', job, ...input })
    return {
      said: (data.items as Row[]).find((item) => item.moved)?.moved ?? data.text ?? undefined,
      moved: (data.items as Row[]).find((item) => item.moved)?.moved,
      text: data.text as string | null,
      extra: asked.filter((one) => one === `actions/runs/${run}` || one.startsWith('pulls/')),
    }
  }
  const look = (number: number) => tool('github.issue_update', { action: 'inspect', target: `${site}/pull/${number}` })
  const list = (...pulls: Row[]) =>
    (github[`actions/runs/${run}`] = { url: `${rest}/actions/runs/${run}`, pull_requests: pulls })
  return { p, c, github, tool, read, look, list, theJob }
}
/** The comments and reviews an inspect also reads. */
const quiet = (number: number) =>
  Object.fromEntries(
    [
      `issues/${number}/comments?per_page=5&page=1`,
      `pulls/${number}/comments?per_page=5&page=1`,
      `pulls/${number}/reviews?per_page=5&page=1`,
    ].map((path) => [path, []]),
  )

test('a log, a job and a job list read in any chat say that the pull request has moved', async (t) => {
  for (const input of [{}, { action: 'job_diagnostics' }, { action: 'jobs', job: undefined, run }]) {
    const { read } = chat(t)
    const first = await read(input)
    assert.ok(first.said.includes(warning(42)), first.said)
    assert.deepEqual(first.extra, [`actions/runs/${run}`])
    const again = await read(input)
    assert.ok(again.said.includes(warning(42)))
    assert.deepEqual(again.extra, [], 'the newer head is known by now')
  }
})

test('a job that already saw the newer head needs no extra read', async (t) => {
  const { github, read, look } = chat(t)
  Object.assign(github, quiet(42), { 'pulls/42': pull(42, old) })
  await look(42)
  github['pulls/42'] = pull(42, now)
  await look(42)
  const { moved, extra } = await read()
  assert.equal(moved, warning(42))
  assert.deepEqual(extra, [])
})

test('only the open pull requests that moved are named', async (t) => {
  const { read, list } = chat(t)
  list(listed(42, now), listed(43, old), listed(44, later))
  assert.equal((await read()).moved, `${warning(42)} ${warning(44, later)}`)
})

test('nothing is said when it cannot be known', async (t) => {
  const { read, list, github } = chat(t)
  for (const pulls of [
    [],
    [listed(42, old)],
    // A run in a fork can list pull requests of the original repository.
    [listed(42, now, 'https://api.github.com/repos/original/widgets')],
    [{ number: 42, url: `${rest}/pulls/42`, head: {} }],
  ]) {
    list(...pulls)
    const { moved, extra } = await read()
    assert.equal(moved, undefined)
    assert.deepEqual(extra, [`actions/runs/${run}`])
  }
  delete github[`actions/runs/${run}`]
  assert.equal((await read()).moved, undefined)
  assert.equal((await read({ action: 'job_diagnostics' })).text?.includes('is now at'), false)
})

test('a fork is looked up by the pull request this job read, and a closed one is left out', async (t) => {
  const { github, read, look, list } = chat(t)
  const fork = { head: { sha: old, ref: 'resize', repo: { full_name: 'visitor/widgets' } } }
  list()
  Object.assign(github, quiet(42), { 'pulls/42': pull(42, old, fork) })
  await look(42)
  const same = await read()
  assert.equal(same.moved, undefined)
  assert.deepEqual(same.extra, ['pulls/42'])
  github['pulls/42'] = pull(42, now, { head: { ...fork.head, sha: now }, state: 'closed' })
  assert.equal((await read()).moved, undefined)
  const open = chat(t)
  open.list()
  Object.assign(open.github, quiet(42), { 'pulls/42': pull(42, old, fork) })
  await open.look(42)
  open.github['pulls/42'] = pull(42, now, { head: { ...fork.head, sha: now } })
  const { moved, extra } = await open.read()
  assert.equal(moved, warning(42))
  assert.deepEqual(extra, ['pulls/42'])
})

test('a commit that is the newest again, or newer than GitHub’s list, gives no warning', async (t) => {
  const { github, read, look, list } = chat(t)
  Object.assign(github, quiet(42))
  for (const head of [now, old]) {
    github['pulls/42'] = pull(42, head)
    await look(42)
  }
  list(listed(42, now))
  assert.equal((await read()).moved, undefined)
  list(listed(42, later))
  assert.equal((await read()).moved, warning(42, later))
})

test('a rerun keeps its commit, so it is still reported as old', async (t) => {
  const { read, theJob } = chat(t)
  Object.assign(theJob, { run_attempt: 2 })
  assert.equal((await read()).moved, warning(42))
})

test('a report of another app already lists its pull requests', async (t) => {
  const { github, read } = chat(t)
  github['check-runs/90'] = {
    id: 90,
    url: `${rest}/check-runs/90`,
    name: 'Licence check',
    status: 'completed',
    conclusion: 'failure',
    head_sha: old,
    app: { slug: 'licences', name: 'Licences' },
    output: { title: 'No policy' },
    pull_requests: [listed(42, now)],
  }
  const { moved, extra } = await read({ job: 90 })
  assert.equal(moved, warning(42))
  assert.deepEqual(extra, [])
})

test('github.pr and github.issues notice a head that moves between the status and the log', async (t) => {
  // Only a program in a folder that nobody else can change is run by name, and the temporary folder may be open to all.
  const bin = mkdtempSync(join(homedir(), '.wolfpack-gh-fixture-'))
  t.after(() => rmSync(bin, { recursive: true, force: true }))
  const gh = join(bin, 'gh')
  writeFileSync(gh, `#!/bin/sh\nprintf 'HTTP/2.0 200 OK\\r\\n\\r\\n'\ncat '${join(bin, 'answer.json')}'\n`)
  chmodSync(gh, 0o755)
  const before = process.env.PATH
  process.env.PATH = bin + ':' + before
  t.after(() => void (process.env.PATH = before))
  if (hostPathExecutable(['gh']) !== gh) return t.skip('The home directory cannot hold a trusted stand-in for gh.')
  const list = (...nodes: Row[]) => ({
    totalCount: nodes.length,
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes,
  })
  const head = (sha: string, checks: string[]) => {
    const rollup = checks.length
      ? {
          state: 'FAILURE',
          contexts: list(
            ...checks.map((name) => ({
              name,
              status: 'COMPLETED',
              conclusion: 'FAILURE',
              isRequired: true,
              databaseId: job,
              detailsUrl: `${site}/actions/runs/${run}/job/${job}`,
            })),
          ),
        }
      : null
    const item = {
      __typename: 'PullRequest',
      id: 'PR_42',
      number: 42,
      title: 'Resize widgets',
      body: '',
      prState: 'OPEN',
      updatedAt: '2026-12-18T10:18:00Z',
      author: { login: 'someone', __typename: 'User' },
      baseRefName: 'main',
      mergeable: 'MERGEABLE',
      isDraft: false,
      reviewDecision: null,
      headRefOid: sha,
      headRepository: { id: 'R_1' },
      labels: list(),
      assignees: list(),
      comments: list(),
      reviews: list(),
      reviewThreads: list(),
      closingIssuesReferences: list(),
      commits: list({ commit: { oid: sha, statusCheckRollup: rollup } }),
    }
    writeFileSync(
      join(bin, 'answer.json'),
      JSON.stringify({ data: { repository: { id: 'R_1', nameWithOwner: repo, homepageUrl: null, item } } }),
    )
  }
  const pr = `${site}/pull/42`
  for (const checks of [['checks'], ['checks', 'other']])
    for (const input of [{}, { find: 'formatting' }]) {
      const { tool } = chat(t)
      head(old, checks)
      assert.match((await tool('github.pr', { action: 'status', pr })).text, /Failing checks/)
      head(now, [])
      const { text } = await tool('github.pr', { action: 'log', pr, ...input })
      assert.match(text, /widget\.ts needs formatting/)
      assert.equal(text.split(warning(42)).length, 2, 'said once: ' + text)
    }
  // Two looks with github.issues are enough to know, without another request.
  const { tool, read } = chat(t)
  for (const sha of [old, now]) {
    head(sha, [])
    await tool('github.issues', { number: 42, evidence: true })
  }
  const { moved, extra } = await read()
  assert.equal(moved, warning(42))
  assert.deepEqual(extra, [])
})
