// Only these fixed descriptions may cross the provider boundary.
const reasons = {
  credit: 'The provider reported insufficient API credits for this project.',
  subscriptionQuota: 'Vercel Token Pass subscription allowance is exhausted.',
  auth: 'The provider rejected this API key. Check the credential.',
  access: 'This key lacks permission for the requested operation.',
  rate: 'The provider rate limit was reached. Try again later.',
  model: 'This model is unavailable for this account.',
  network: 'Couldn’t reach the provider. Check the connection and try again.',
  timeout: 'The provider timed out. Try again.',
  other: 'The provider could not complete this request.',
}
export function providerError(raw: unknown, status?: number, provider?: string) {
  const text = typeof raw === 'string' ? raw : ''
  if (provider === 'vercel-token-pass' && (status === 403 || status === 402) &&
      /token[- ]pass/i.test(text) && /exhaust|no remaining|used up|insufficient|quota.*(?:exceed|reach)|allowance.*(?:exceed|reach)/i.test(text)) return reasons.subscriptionQuota
  if (
    status === 402 ||
    /insufficient.quota|insufficient.credit|no (?:remaining )?credits|out of credits|credit balance|billing.hard.limit|exceeded your current quota/i.test(
      text,
    )
  )
    return reasons.credit
  if (
    status === 401 ||
    /invalid.api.key|incorrect api key|authentication.error/i.test(text)
  )
    return reasons.auth
  if (status === 403) return reasons.access
  if (status === 429 || /rate.limit/i.test(text)) return reasons.rate
  if (status === 404 || /model.not.found|model.*does not exist/i.test(text))
    return reasons.model
  if (/timed?\s*out|TimeoutError/i.test(text)) return reasons.timeout
  if (/network|ECONN|fetch failed/i.test(text)) return reasons.network
  return reasons.other
}
export const safeProviderErrors = Object.values(reasons)

// Native subscription clients report quota separately from API permission and
// transient request limits. Preserve the observed reset without storing raw
// provider output, which can include account details.
export class NativeSubscriptionQuotaError extends Error {
  readonly provider: 'codex-account' | 'claude-code'
  readonly resetsAt?: number

  constructor(provider: 'codex-account' | 'claude-code', resetsAt?: number) {
    super(provider === 'codex-account' ? 'Codex reported an account usage limit.' : 'Claude Code subscription allowance is exhausted.')
    this.provider=provider
    this.resetsAt=resetsAt
  }
}
