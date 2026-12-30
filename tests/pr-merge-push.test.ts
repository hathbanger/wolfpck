import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { pullRequest } from '../runtime/toolkit/pull-request.ts'
import { noTypedWorkspace, typedWorkspace } from './fixtures/typed-workspace.ts'

const web = 'https://github.com/fixture/project.git'
const identity = {
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
}

/** A pull request whose target moved on by this many commits, each in a folder of its own. */
function setup(
  t: TestContext,
  ahead: number,
  onPush?: (push: () => string) => string,
  files: Record<string, string> = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-push-')))
  const repo = join(dir, 'homebase')
  const remote = join(dir, 'remote.git')
  const trace = join(dir, 'trace')
  const git = (cwd: string, args: string[], extra = {}) =>
    execFileSync('/usr/bin/git', args, { cwd, env: { ...identity, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
      .toString()
      .trim()
  git(dir, ['init', '-qb', 'staging', repo])
  git(dir, ['init', '-q', '--bare', remote])
  git(remote, ['config', 'uploadpack.allowFilter', 'true'])
  git(remote, ['config', 'uploadpack.allowAnySHA1InWant', 'true'])
  git(repo, ['remote', 'add', 'origin', web])
  const commit = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    git(repo, ['add', '-A'])
    git(repo, ['commit', '-qm', 'change'])
    return git(repo, ['rev-parse', 'HEAD'])
  }
  commit({
    'package.json': '{}',
    'a.test.mjs': "import assert from 'node:assert/strict';assert.ok(1)\n",
    ...files,
  })
  // Long enough that the history is still cut off after it is deepened, as on a real repository.
  const stream = Array.from({ length: ahead > 64 ? 400 : 1 }, (_, i) =>
    [
      'commit refs/heads/staging',
      'committer T <t@example.invalid> 1700000000 +0000',
      'data 1\nx',
      ...(i ? [] : ['from refs/heads/staging^0']),
      `M 100644 inline old/${i}/file.txt`,
      `data ${String(i).length}\n${i}\n`,
    ].join('\n'),
  ).join('\n')
  execFileSync('/usr/bin/git', ['fast-import', '--quiet'], { cwd: repo, env: identity, input: stream + '\n' })
  git(repo, ['reset', '-q', '--hard', 'staging'])
  const cut = git(repo, ['rev-parse', 'HEAD'])
  git(repo, ['checkout', '-qb', 'feature'])
  const head = commit({ 'mine/file.txt': 'mine\n' })
  git(repo, ['checkout', '-q', 'staging'])
  let target = cut
  for (let i = 0; i < ahead; i++) target = commit({ [`later/${i}/file.txt`]: i + '\n' })
  // Branches other people left at old commits. Git compares a push with every one of them.
  const left = git(repo, ['rev-list', '--reverse', `${cut}..staging`])
    .split('\n')
    .filter(Boolean)
  left.forEach((sha, i) => i < 10 && git(repo, ['branch', 'left-' + i, sha]))
  git(repo, ['push', '-q', remote, 'refs/heads/*:refs/heads/*'])
  // The checkout on the Mac is a different project history, so nothing is found there.
  rmSync(repo, { recursive: true })
  git(dir, ['init', '-qb', 'staging', repo])
  git(repo, ['remote', 'add', 'origin', web])
  commit({ 'unrelated.txt': 'x\n' })

  const packs = join(dir, 'profile', 'packs')
  const p = new Pack(packs, randomUUID(), 'North')
  saveWorkspace(p, 'North', resolveWorkspace({ homebase: repo }, packs).settings)
  t.after(() => (p.db.close(), rmSync(dir, { recursive: true, force: true })))
  const seen = { pushes: 0, reads: 0, deepened: false, shallow: false }
  const tip = () => git(remote, ['rev-parse', 'feature'])
  const commands = async (file: string, args: string[], cwd: string) => {
    if (file === '/usr/bin/git') {
      const mapped = args.map((arg) => (arg === web ? remote : arg))
      if (args.includes('--filter=tree:0')) seen.deepened = true
      if (args.includes('ls-remote')) seen.reads++
      if (!args.includes('push')) return git(cwd, mapped)
      seen.pushes++
      seen.shallow = existsSync(join(cwd, '.git', 'shallow'))
      const push = () => git(cwd, mapped, { GIT_TRACE: trace })
      return onPush ? onPush(push) : push()
    }
    const at = String(args[3])
    const repository = { full_name: 'fixture/project', default_branch: 'main' }
    if (at.endsWith('/pulls/17'))
      return JSON.stringify({
        number: 17,
        node_id: 'pr',
        state: 'open',
        base: { ref: 'staging', sha: cut, repo: repository },
        head: { ref: 'feature', sha: tip(), repo: repository },
      })
    if (at.endsWith('/branches/staging')) return JSON.stringify({ commit: { sha: target } })
    if (at.includes('/compare/')) return JSON.stringify({ merge_base_commit: { sha: cut } })
    if (at.includes('/contents/')) return JSON.stringify({ sha: git(remote, ['rev-parse', cut + ':pnpm-lock.yaml']) })
    throw Error('unexpected request')
  }
  const thread = p.agent('Ada', 'Engineer', 'A', { provider: 'ollama', model: 'fixture' })
  const c = {
    ...ownerPrincipal(p, p.one('select owner from threads where id=?', thread).owner),
    actor: 'agent' as const,
  }
  const edit = (before: string, after: string) =>
    pullRequest(
      p,
      c,
      {
        action: 'update',
        target: 'https://github.com/fixture/project/pull/17',
        revision: tip(),
        title: 'Change the app',
        edits: [{ path: 'packages/app/src/index.ts', before, after }],
      },
      AbortSignal.timeout(170_000),
      () => {},
      commands,
    )
  const merge = () =>
    pullRequest(
      p,
      c,
      {
        action: 'update',
        target: 'https://github.com/fixture/project/pull/17',
        revision: head,
        baseRevision: target,
        title: 'Merge staging',
        tests: ['a.test.mjs'],
      },
      AbortSignal.timeout(60_000),
      () => {},
      commands,
    )
  const parents = () => git(remote, ['show', '-s', '--format=%P', 'feature'])
  const extraFetches = () =>
    existsSync(trace)
      ? readFileSync(trace, 'utf8')
          .split('\n')
          .filter((line) => /run_command: .* fetch /.test(line))
      : []
  return { edit, merge, seen, tip, head, target, parents, extraFetches, trace }
}

test('pushing a merge asks the remote for nothing more, however far the target moved', async (t) => {
  const { merge, seen, tip, head, target, parents, extraFetches, trace } = setup(t, 90)
  const done = await merge()
  assert.ok(seen.deepened, 'the history had to be deepened')
  assert.ok(seen.shallow, 'and is still cut off, as on a large repository')
  assert.equal(tip(), done.revision)
  assert.equal(parents(), `${head} ${target}`)
  assert.match(readFileSync(trace, 'utf8'), /pack-objects/)
  assert.deepEqual(extraFetches(), [])
})

test('a short history needs no deepening and pushes the same way', async (t) => {
  const { merge, seen, tip, head, target, parents, extraFetches } = setup(t, 3)
  assert.equal((await merge()).revision, tip())
  assert.equal(seen.deepened, false)
  assert.equal(parents(), `${head} ${target}`)
  assert.deepEqual(extraFetches(), [])
})

const cutOff = () => Object.assign(Error('Command timed out: git'), { killed: true })

test('a push that is cut off before it lands is unconfirmed, and is not sent again', async (t) => {
  const { merge, seen, tip, head } = setup(t, 3, () => {
    throw cutOff()
  })
  await assert.rejects(merge(), /Recheck https:.*GitHub has not confirmed [0-9a-f]{40}/)
  assert.deepEqual([seen.pushes, seen.reads], [1, 1])
  assert.equal(tip(), head)
})

test('a push that is cut off after it landed is found at the destination', async (t) => {
  const { merge, seen, tip, head } = setup(t, 3, (push) => {
    push()
    throw cutOff()
  })
  const done = await merge()
  assert.equal(seen.pushes, 1)
  assert.notEqual(done.revision, head)
  assert.equal(tip(), done.revision)
})

test('new type errors stop an edit before it is published, once per version', { skip: noTypedWorkspace }, async (t) => {
  const { edit, seen, tip, head } = setup(t, 1, undefined, typedWorkspace)
  const bad = () => edit('BAD already\n', 'BAD already\nBAD fresh\n')
  await assert.rejects(bad(), /Nothing was pushed: 1 type error\. packages\/app\/src\/index\.ts:2 TS2304/)
  assert.deepEqual([seen.pushes, tip()], [0, head])
  const done = await bad()
  assert.equal(tip(), done.revision)
  assert.ok(done.checks.some((line: string) => /1 type error you were shown/.test(line)))
  const fixed = await edit('BAD already\nBAD fresh\n', 'export {}\n')
  assert.ok(fixed.checks.includes('Types passed'), fixed.checks.join('\n'))
})
