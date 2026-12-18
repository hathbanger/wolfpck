import assert from 'node:assert/strict'
import test from 'node:test'
import {
  accountSignInExpired,
  canRetryAccountError,
  expiredCodexLogin,
} from '../runtime/account-errors.ts'

test('a reused Codex refresh token gets a sign-in instruction and a retry on the same message', () => {
  assert(expiredCodexLogin('Your access token could not be refreshed because your refresh token was already used.'))
  assert(expiredCodexLogin('refresh_token_reused'))
  assert(!expiredCodexLogin('model/list timed out'))
  assert(!expiredCodexLogin('usage limit reached'))
  assert(canRetryAccountError(accountSignInExpired))
  assert(canRetryAccountError('Couldn’t read the Codex account on this Mac. Open Codex and check your sign-in.'))
  assert(!canRetryAccountError('Reconcile unknown operation first'))
})
