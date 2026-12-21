import test from 'node:test'
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { accountFlags, accountState } from '../runtime/codex-account.ts'
import { tempDir } from './fixtures/pack.ts'

test('Codex threads that share a home share one state index instead of re-indexing history per thread', (t) => {
  const root = tempDir(t, 'wolfpack-codex-state-')
  const profile = join(root, 'profile')
  const conversation = join(profile + '.codex-work', 'conversation-home')
  assert.equal(accountState(profile, conversation), conversation)
  const owner = accountState(profile, join(root, '.codex'))
  assert.equal(owner, join(profile + '.codex-work', 'account-state'))
  assert.equal(statSync(owner).mode & 0o777, 0o700)
  const threadA = join(profile + '.codex-work', 'pack', 'agent', 'a')
  const threadB = join(profile + '.codex-work', 'pack', 'agent', 'b')
  const flag = (dir: string, key: string) => {
    const args = accountFlags('m', join(dir, 'chat-model.json'), dir, 'read-only', owner)
    return args[args.indexOf(key + '=' + JSON.stringify(key === 'sqlite_home' ? owner : dir))]
  }
  assert.ok(flag(threadA, 'sqlite_home'))
  assert.ok(flag(threadB, 'sqlite_home'))
  assert.ok(flag(threadA, 'log_dir'))
  assert.ok(accountFlags('m', 'c', threadA).includes('sqlite_home=' + JSON.stringify(threadA)))
})
