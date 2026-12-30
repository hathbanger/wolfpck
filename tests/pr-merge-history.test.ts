import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fetchMergeHistory } from '../runtime/toolkit/pr-merge-history.ts'
import { fetchMergeFiles } from '../runtime/toolkit/pr-merge-objects.ts'

const env = {
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
}
const at =
  (cwd: string) =>
  (...args: string[]) =>
    execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()

test('a branch merges from where it was cut, not from an older commit the short history shares', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-history-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const origin = join(dir, 'origin')
  execFileSync('git', ['init', '-qb', 'main', origin], { env })
  const source = at(origin)
  source('config', 'uploadpack.allowFilter', 'true')
  source('config', 'uploadpack.allowAnySHA1InWant', 'true')
  const commit = (message: string, files: Record<string, string> = {}) => {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(origin, path), text)
    source('add', '.')
    source('commit', '-q', '--allow-empty', '-m', message)
    return source('rev-parse', 'HEAD')
  }
  commit('first', { 'shared.txt': 'one\n', 'mine.txt': 'one\n' })
  // An old side branch that the target merges late, so it is close to the target and far behind the cut.
  source('branch', 'side')
  for (let i = 0; i < 20; i++) commit('before ' + i, { 'shared.txt': 'before ' + i + '\n' })
  const parted = source('rev-parse', 'HEAD')
  source('checkout', '-qb', 'feature')
  const head = commit('feature', { 'mine.txt': 'feature\n' })
  source('checkout', '-q', 'main')
  for (let i = 0; i < 90; i++) commit('after ' + i, { 'shared.txt': 'after ' + i + '\n' })
  source('merge', '-q', '--no-ff', '-m', 'late', 'side')
  source('checkout', '-q', 'side')
  commit('side', { 'side.txt': 'side\n' })
  source('checkout', '-q', 'main')
  source('merge', '-q', '--no-ff', '-m', 'late', 'side')
  const base = source('rev-parse', 'HEAD')

  const refs = ['refs/heads/feature:refs/w/head', 'refs/heads/main:refs/w/base']
  const prepare = (name: string) => {
    const work = join(dir, name)
    execFileSync('git', ['init', '-q', work], { env })
    const git = at(work)
    git('remote', 'add', 'origin', 'file://' + origin)
    git('fetch', '-q', '--no-tags', '--depth=64', '--filter=blob:none', 'origin', ...refs)
    git('checkout', '-q', '--detach', head)
    return { work, git, run: async (...args: string[]) => git(...args) }
  }
  const conflicts = (git: (...args: string[]) => string) => {
    try {
      git('merge', '--no-ff', '--no-commit', '--no-edit', base)
    } catch {
      // Read the conflicts below.
    }
    return git('diff', '--name-only', '--diff-filter=U')
  }

  const short = prepare('short')
  assert.notEqual(short.git('merge-base', '--all', head, base), parted)
  assert.equal(conflicts(short.git), 'shared.txt')

  const whole = prepare('whole')
  let verified = 0
  const verify = async () => void verified++
  assert.equal(await fetchMergeHistory(whole.run, whole.work, { head, base, refs, parted }, verify), true)
  assert.equal(whole.git('merge-base', '--all', head, base), parted)
  assert.ok(verified > 0)
  await fetchMergeFiles(whole.run, head, base)
  assert.equal(conflicts(whole.git), '')

  const unknown = prepare('unknown')
  assert.equal(await fetchMergeHistory(unknown.run, unknown.work, { head, base, refs }, verify), true)
  assert.equal(unknown.git('merge-base', '--all', head, base), parted, 'without GitHub’s answer it reads everything')
})

test('branches with nothing in common are reported as such', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-unrelated-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('git', ['init', '-qb', 'main', dir], { env })
  const git = at(dir)
  git('commit', '-q', '--allow-empty', '-m', 'one')
  const head = git('rev-parse', 'HEAD')
  git('checkout', '-q', '--orphan', 'other')
  git('commit', '-q', '--allow-empty', '-m', 'two')
  const base = git('rev-parse', 'HEAD')
  assert.equal(
    await fetchMergeHistory(
      async (...args) => git(...args),
      dir,
      { head, base, refs: [] },
      async () => {},
    ),
    false,
  )
})
