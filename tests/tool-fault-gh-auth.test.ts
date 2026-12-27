import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeFault } from '../runtime/toolkit/tool-fault.ts'

const failure = (program: string, code: number) =>
  Object.assign(Error('Command failed'), { cmd: '/usr/local/bin/' + program + ' api user', code })

test('a signed-out gh names the missing access and how to reconnect', () => {
  const message = describeFault('github.repository', failure('gh', 4))
  assert.match(message, /GitHub access is missing/)
  assert.match(message, /gh auth login/)
})

test('other command failures do not ask for a sign-in', () => {
  for (const error of [failure('gh', 1), failure('git', 4)])
    assert.doesNotMatch(describeFault('github.repository', error), /gh auth login/)
})
