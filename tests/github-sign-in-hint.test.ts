import assert from 'node:assert/strict'
import test from 'node:test'
import { githubSignInHint } from '../runtime/toolkit/handlers/computer.ts'

test('a command that cannot reach GitHub names the tools that can', () => {
  assert.match(
    githubSignInHint('gh', 'To get started with GitHub CLI, please run:  gh auth login'),
    /github\.pull_request/,
  )
  assert.match(githubSignInHint('git', "fatal: could not read Username for 'https://github.com'"), /github\.repository/)
  assert.equal(githubSignInHint('git', "fatal: ambiguous argument 'nope': unknown revision"), '')
  assert.equal(githubSignInHint('npm', 'gh auth login'), '')
})

test('GitHub CLI exit 4 still offers a way to read a PR or CI run when stderr is missing', () => {
  for (const command of [
    ['pr', 'view'],
    ['run', 'view'],
  ]) {
    const hint = githubSignInHint('gh', '', 4, command)
    assert.match(hint, /github\.pull_request/)
    assert.match(hint, /github\.repository/)
    assert.doesNotMatch(hint, /auth login|repeating it will fail|cannot use GitHub/)
  }
  assert.equal(githubSignInHint('gh', '', 1, ['pr', 'view']), '')
  assert.equal(githubSignInHint('bash', '', 4, ['gh']), '')
})

test('remote Git failures do not imply a missing login or a refreshed checkout', () => {
  for (const op of ['ls-remote', 'fetch']) {
    const hint = githubSignInHint('git', '', 128, [op, 'origin'])
    assert.match(hint, /remote/)
    assert.match(hint, /github\.repository/)
    assert.doesNotMatch(hint, /sign.in|credentials|authenticated|cannot use GitHub/i)
  }
  assert.equal(githubSignInHint('git', 'fatal: bad object', 128, ['cat-file']), '')
  assert.equal(githubSignInHint('git', 'fatal: missing ref', 128, ['fetch']), '')
  assert.equal(githubSignInHint('git', '', 1, ['fetch']), '')
})
