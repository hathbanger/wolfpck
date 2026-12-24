import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { gitDirectories, runCommand } from '../runtime/toolkit/computer.ts'
import { fixture, git, parallelEdits } from './fixtures/build-worktrees.ts'

// A runner that is already sandboxed cannot start a second sandbox.
const skip =
  process.platform !== 'darwin' ||
  spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0

test('sandboxed checkout gives a worktree a member can commit in', { skip }, async (t) => {
  const { home, next } = fixture(t)
  const [tree] = parallelEdits(home, next)
  const workspace = { root: home, excluded: [], gitDirs: await gitDirectories(home) }
  const commit = await runCommand(
    'git',
    ['-C', tree, 'commit', '-qam', 'Member change'],
    '',
    new AbortController().signal,
    [],
    workspace,
  )
  assert.equal(commit.exitCode, 0, commit.stderr)
  assert.equal(git(tree, 'log', '-1', '--format=%s'), 'Member change')
})
