import test from 'node:test'
import assert from 'node:assert/strict'
import { KitError } from '../runtime/toolkit/contracts.ts'
import { baseReadFailure } from '../runtime/toolkit/pr-base-read.ts'

test('PR base read guidance distinguishes refusal from hidden or missing resources without echoing provider output', () => {
  const failure = (status: number, branch?: string) =>
    baseReadFailure({ stderr: `private diagnostic (HTTP ${status})` }, 'example/project', branch)
  assert.equal(failure(403, 'main').outcome, 'denied')
  assert.match(failure(403, 'main').message, /branch main in example\/project.*403.*same GitHub identity/)
  assert.match(failure(401).message, /default branch name.*401.*sign-in/)
  assert.match(failure(404, 'missing').message, /404.*private resource/)
  assert.doesNotMatch(failure(500).message, /private diagnostic/)
  const limited = new KitError('limited', 'Wait before retrying.')
  assert.equal(baseReadFailure(limited, 'example/project'), limited)
})
