import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { gitBinary, sandbox } from '../runtime/build-worktrees.ts'
import { fixture, git, parallelEdits, treeOf } from './fixtures/build-worktrees.ts'

const skip = process.platform !== 'darwin'
const unsandboxed = (_root: string, _common: string, cwd: string, args: string[], input = '') =>
  execFileSync(gitBinary(), args, { cwd, input, encoding: 'utf8' })

test('a Build gives each member a separate worktree whose commits merge', { skip }, (t) => {
  t.mock.method(sandbox, 'git', unsandboxed)
  const { home, next } = fixture(t)
  const trees = parallelEdits(home, next)
  for (const [i, tree] of trees.entries()) {
    git(tree, 'checkout', '-q', '--', 'app.txt')
    writeFileSync(join(tree, `member-${i}.txt`), 'work\n')
    git(tree, 'add', `member-${i}.txt`)
    git(tree, 'commit', '-qm', 'Member ' + i)
  }
  const checkpoint = next()
  assert.match(checkpoint, /^Build checkpoint/)
  const branches = [...checkpoint.matchAll(/branch (build\/[a-z0-9-]+) in/g)].map((match) => match[1])
  assert.equal(branches.length, 2)
  for (const branch of branches) git(home, 'merge', '--no-edit', branch)
  assert.ok(existsSync(join(home, 'member-0.txt')) && existsSync(join(home, 'member-1.txt')))
  assert.equal(treeOf(next()), trees[0], 'the next cycle reuses the worktree')
})

test('a blocked worktree names the command and reason once and writes nothing outside', { skip }, (t) => {
  const { dir, home, p, thread, next } = fixture(t)
  const outside = join(dir, 'outside')
  mkdirSync(outside)
  symlinkSync(outside, join(home, '.worktrees'))
  const input = next()
  assert.match(input, /Blocked command: git worktree add \.worktrees\/\S+\. Reason: .*symbolic link/)
  assert.doesNotMatch(input, /Your own git worktree/)
  assert.deepEqual(readdirSync(outside), [])
  const notices = p.rows("select body from events where thread=? and author='system'", thread)
  assert.equal(notices.filter((e) => String(e.body).includes('Blocked command')).length, 1)
})
