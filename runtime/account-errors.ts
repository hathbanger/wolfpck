// Older events used this for any incomplete native process, regardless of cause.
export const legacyAccountError =
  'Codex account turn did not complete. Check Codex sign-in and try again.'

export const accountTurnBusy = 'Codex is finishing a previous turn. Try again when it stops.'

export const accountSignInNeeded =
  'Sign in with ChatGPT from the Wolfpack checklist on the host.'
export const accountSignInExpired =
  'Your Codex sign-in expired. ' + accountSignInNeeded
export const accountReadUnavailable =
  'Wolfpack couldn’t read the account from Codex. Check that Codex is running and try again.'

// Store only known, owner-facing messages. Provider errors can contain account details.
export function expiredCodexLogin(reason: string) {
  return /refresh_token_(?:reused|expired|invalidated)|refresh token (?:was |has (?:already )?been )?(?:already used|used|expired|revoked)|token_expired|log out and sign in again|\b401\b|\bunauthorized\b/i.test(reason)
}

/** The host is signed out of a plan. Nothing on that plan can run until someone signs in. */
export class AccountSignedOut extends Error {
  readonly provider: 'codex-account' | 'claude-code' | 'antigravity'

  constructor(provider: AccountSignedOut['provider'], message: string) {
    super(message)
    this.provider = provider
  }
}

const oldSignInHint = 'Run codex login in Terminal and sign in with ChatGPT on this Mac.'

export function canRetryAccountError(text: unknown) {
  return [accountSignInNeeded, accountSignInExpired, accountReadUnavailable,
    oldSignInHint, 'Your Codex sign-in expired. ' + oldSignInHint,
    'Couldn’t read the Codex account on this Mac. Open Codex and check your sign-in.',
    'Sign in with ChatGPT in Codex on this Mac, then refresh.',
    'Sign in to Codex again on this Mac.',
  ].some(message => message === text)
}

/** The model's program was busy, dropped out or gave no reply. Trying again later is safe. */
export class ProviderStopped extends Error {}
export class IncompleteAccountTurn extends ProviderStopped {}
export class AccountDeadlineError extends Error {
  constructor() {
    super('Codex reached the time allowance for this run before returning a reply.')
  }
}

/** Native guard declined the launch while the previous account turn was exiting. */
export class AccountTurnBusy extends ProviderStopped {
  constructor() {
    super('Another Codex turn is using this agent. Retry when it finishes.')
  }
}
