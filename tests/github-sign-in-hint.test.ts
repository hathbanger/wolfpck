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
