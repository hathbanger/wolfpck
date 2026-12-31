import assert from 'node:assert/strict'
import test from 'node:test'
import { sandboxGithubNotice } from '../runtime/toolkit/sandbox-github.ts'

const loggedOut = 'To get started with GitHub CLI, please run:  gh auth login'
const noUsername = "fatal: could not read Username for 'https://github.com': terminal prompts disabled"

test('a GitHub auth failure inside a command says the sandbox has no sign-in', () => {
  for (const [command, stderr] of [
    ['gh', loggedOut],
    ['git', noUsername],
    ['bash', loggedOut],
  ])
    assert.match(sandboxGithubNotice(command, 1, stderr), /never get the GitHub sign-in/)
})

test('full access commands keep the owner login, so they get no note', () => {
  assert.equal(sandboxGithubNotice('gh', 1, loggedOut, true), '')
  assert.equal(sandboxGithubNotice('git', 128, noUsername, true), '')
})

test('success, other failures and other programs get no note', () => {
  assert.equal(sandboxGithubNotice('gh', 0, loggedOut), '')
  assert.equal(sandboxGithubNotice('git', 128, "fatal: couldn't find remote ref missing"), '')
  assert.equal(sandboxGithubNotice('git', 128, "fatal: could not read Username for 'https://example.com'"), '')
  assert.equal(sandboxGithubNotice('node', 1, loggedOut), '')
})

test('an empty GitHub CLI diagnostic still explains exit 4 only for sandboxed gh', () => {
  assert.match(sandboxGithubNotice('gh', 4, ''), /github\.pull_request/)
  assert.equal(sandboxGithubNotice('gh', 4, '', true), '')
  assert.equal(sandboxGithubNotice('git', 4, ''), '')
  assert.equal(sandboxGithubNotice('bash', 4, ''), '')
})
