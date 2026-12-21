import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim().split('\n').filter(Boolean)

test('the checkout root lists every tracked entry and ignores everything else', () => {
  const lines = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8').split('\n')
  assert.equal(lines[0], '/*')
  const listed = lines.filter((line) => line.startsWith('!/')).map((line) => line.slice(2).replace(/\/$/, '')).filter((name) => !name.includes('/'))
  const tracked = git('ls-tree', '--name-only', 'HEAD')
  assert.deepEqual(tracked.filter((name) => !listed.includes(name)), [], 'add a !/name line to .gitignore for each new top-level entry')
  assert.deepEqual(git('check-ignore', '.agent-snapshot-1234/', 'issue-99.patch', 'wolfpack-proof-abc/', 'notes.bundle'),
    ['.agent-snapshot-1234/', 'issue-99.patch', 'wolfpack-proof-abc/', 'notes.bundle'])
  assert.deepEqual(git('ls-files', '--cached', '--ignored', '--exclude-standard'), [], 'no tracked file is ignored')
})
