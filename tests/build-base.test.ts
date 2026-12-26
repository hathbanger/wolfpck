import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { buildBase, host } from '../runtime/build-base.ts'
import { gitBinary, sandbox } from '../runtime/build-worktrees.ts'
import { fixture, git, treeOf } from './fixtures/build-worktrees.ts'

const skip = process.platform !== 'darwin'
const url = 'https://github.com/acme/app.git'
// Git starts a local transport through a shell, which some test sandboxes refuse.
const noShell = (() => {
  try {
    execFileSync('/bin/sh', ['-c', ':'], { stdio: 'ignore' })
    return false
  } catch {
    return true
  }
})()

const run = (cwd: string, args: string[]) =>
  execFileSync(gitBinary(), args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

// Stands in for GitHub: `tip` is what it advertises, `blocked` refuses every request.
function remote(t: TestContext) {
  const state = { tip: '', blocked: false }
  t.mock.method(host, 'git', (root: string, args: string[]) => {
    if (!args.includes(url)) return run(root, args)
    if (state.blocked)
      throw Object.assign(Error('failed'), { stderr: 'fatal: unable to access GitHub: Could not resolve host' })
    // The fake's commits are already in the object store, so a fetch has nothing to copy.
    return args[0] === 'ls-remote' ? state.tip + '\trefs/heads/main' : ''
  })
  const setup = (home: string) => {
    state.tip = git(home, 'rev-parse', 'HEAD')
    git(home, 'remote', 'add', 'origin', url)
  }
  const advance = (home: string) =>
    (state.tip = git(home, 'commit-tree', 'HEAD^{tree}', '-p', state.tip, '-m', 'upstream'))
  return { state, setup, advance }
}

const unsandboxed = (_root: string, _common: string, cwd: string, args: string[], input = '') =>
  execFileSync(gitBinary(), args, { cwd, input, encoding: 'utf8' })

test('the base is the fetched commit, and local branches do not move', (t) => {
  const r = remote(t)
  const { home } = fixture(t, r.setup)
  const start = git(home, 'rev-parse', 'HEAD')
  assert.equal(buildBase(home)?.commit, start)
  const moved = r.advance(home)
  const base = buildBase(home)
  assert.equal(base?.commit, moved)
  assert.equal(base?.current, true)
  assert.match(base!.note, new RegExp(moved.slice(0, 12) + ', the latest origin/main'))
  assert.equal(git(home, 'rev-parse', 'HEAD'), start)
  writeFileSync(join(home, 'local.txt'), 'local\n')
  git(home, 'add', 'local.txt')
  git(home, 'commit', '-qm', 'local')
  const diverged = buildBase(home)
  assert.equal(diverged?.commit, git(home, 'rev-parse', 'HEAD'))
  assert.deepEqual(diverged?.merge, [moved])
})

test('a failed fetch names the failure and the local commit', (t) => {
  const r = remote(t)
  const { home } = fixture(t, r.setup)
  r.advance(home)
  r.state.blocked = true
  const base = buildBase(home)
  assert.equal(base?.current, false)
  assert.equal(base?.commit, git(home, 'rev-parse', 'HEAD'))
  assert.match(base!.note, /Could not resolve host/)
  assert.ok(base!.note.includes(base!.commit.slice(0, 12)))
  git(home, 'remote', 'set-url', 'origin', 'https://example.com/acme/app.git')
  assert.match(buildBase(home)!.note, /not a github\.com repository/)
})

test('a real fetch brings in a branch that moved', { skip: noShell }, (t) => {
  let upstream = ''
  t.mock.method(host, 'git', (root: string, args: string[]) =>
    run(
      root,
      args.map((arg) => (arg === url ? upstream : arg)),
    ),
  )
  let other = ''
  const { home } = fixture(t, (home, dir) => {
    upstream = join(dir, 'upstream.git')
    other = join(dir, 'other')
    git(dir, 'clone', '-q', '--bare', home, upstream)
    git(dir, 'clone', '-q', upstream, other)
    git(home, 'remote', 'add', 'origin', url)
  })
  writeFileSync(join(other, 'upstream.txt'), 'upstream\n')
  git(other, 'add', 'upstream.txt')
  git(other, 'commit', '-qm', 'upstream')
  git(other, 'push', '-q', 'origin', 'main')
  const moved = git(other, 'rev-parse', 'HEAD')
  const base = buildBase(home)
  assert.equal(base?.current, true, base?.note)
  assert.equal(base?.commit, moved)
  assert.equal(git(home, 'cat-file', '-t', moved), 'commit')
})

test('Build worktrees start from the base branch after it moves', { skip }, (t) => {
  const r = remote(t)
  t.mock.method(sandbox, 'git', unsandboxed)
  const { home, p, thread, next } = fixture(t, r.setup)
  const moved = r.advance(home)
  const input = next()
  assert.equal(git(treeOf(input), 'rev-parse', 'HEAD'), moved)
  assert.ok(input.includes(moved.slice(0, 12)))
  assert.notEqual(git(home, 'rev-parse', 'HEAD'), moved)
  next()
  const notes = p.rows("select body from events where thread=? and author='system'", thread)
  assert.equal(notes.filter((e) => String(e.body).includes(moved.slice(0, 12))).length, 1)
})

test('a blocked fetch tells the owner from the first turn and forbids a pull request', { skip }, (t) => {
  const r = remote(t)
  r.state.blocked = true
  t.mock.method(sandbox, 'git', unsandboxed)
  const { p, thread, next } = fixture(t, r.setup)
  const notes = () =>
    p
      .rows("select body from events where thread=? and author='system'", thread)
      .filter((e) => String(e.body).includes('couldn’t fetch the latest base branch'))
  assert.equal(notes().length, 1, 'posted with the planning turn')
  const plan = String(p.one("select input from tasks where thread=? and state='queued'", thread).input)
  assert.match(plan, /Say this first in your reply\. Do not push or open a pull request/)
  assert.match(next(), /Do not push or open a pull request/)
  assert.equal(notes().length, 1)
})
