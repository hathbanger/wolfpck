// This internal Pi route is not a public binding. Do not add it to the binding
// schema until the broker can authorize an exact Personal Coding Plan enrollment
// and trusted subscriber-origin requests. A Standard key is metered even here.
// https://docs.z.ai/devpack/notice/api-key-management
export const zaiCodingPlanProvider = 'zai-coding-plan'
export const zaiPiProvider = 'zai'
export const zaiCodingPlanEndpoint = 'https://api.z.ai/api/coding/paas/v4/chat/completions'
export const zaiCodingPlanModels = ['glm-5.4', 'glm-5.3-flash'] as const
export type ZaiCodingPlanModel = (typeof zaiCodingPlanModels)[number]

export function isZaiCodingPlanModel(model: string): model is ZaiCodingPlanModel {
  return zaiCodingPlanModels.some((allowed) => allowed === model)
}

// Broker-internal only. The broker must obtain evidence from the provider's
// trusted enrollment path, never from chat, request metadata, or a quota view.
// No verifier is configured yet: absent evidence deliberately rejects every key.
export type ZaiCredentialVersion = Readonly<{ ref: string; version: number }>
export type ZaiEnrollmentEvidence = Readonly<{
  credential: ZaiCredentialVersion
  keyType: 'personal-coding-plan' | 'standard' | 'compatible' | 'team' | 'unknown'
}>

export function matchesZaiEnrollment(
  actual: ZaiCredentialVersion,
  verified: ZaiEnrollmentEvidence | undefined,
): boolean {
  return (
    verified?.keyType === 'personal-coding-plan' &&
    actual.ref.trim().length > 0 &&
    Number.isSafeInteger(actual.version) &&
    actual.version > 0 &&
    verified.credential.ref === actual.ref &&
    verified.credential.version === actual.version
  )
}

type Block =
  | { kind: 'allowance'; resetAt?: number; notBefore?: number }
  | { kind: 'temporary'; notBefore?: number }
  | { kind: 'review' }
  | { kind: 'other' }

function retryAfterAt(value: string | null, now: number): number | undefined {
  if (!value) return undefined
  const text = value.trim()
  // RFC 9110 delay-seconds or IMF-fixdate. Date.parse also accepts many
  // ambiguous forms (including local time); don't accept those as evidence.
  const at = /^\d+$/.test(text)
    ? now + Number(text) * 1000
    : /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(text)
      ? Date.parse(text)
      : NaN
  return Number.isSafeInteger(at) && at > now ? at : undefined
}

function resetAt(message: string, now: number): number | undefined {
  // The documented reset placeholder doesn't guarantee a timezone. Only
  // accept an explicit offset; never interpret an unzoned value in host time.
  const stamp =
    /\byour limit will reset at (\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))(?![\w:+-])/i.exec(
      message,
    )?.[1]
  if (!stamp) return undefined
  const at = Date.parse(stamp.replace(' ', 'T'))
  return Number.isSafeInteger(at) && at > now ? at : undefined
}

// https://docs.z.ai/api-reference/api-code. This classification has no network
// side effects and carries no provider text. Only documented allowance codes
// may mark a plan exhausted. None of these outcomes permits a paid fallback.
export function classifyZaiCodingPlanFailure(
  status: number,
  body: unknown,
  retryAfter: string | null,
  now: number,
): Block {
  if (status === 401 || status === 403) return { kind: 'review' }
  if (status !== 429) return { kind: 'other' }
  const error = body && typeof body === 'object' && 'error' in body ? body.error : undefined
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  const id = typeof code === 'number' || typeof code === 'string' ? String(code) : ''
  if (id === '1308' || id === '1310') {
    const message =
      error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : ''
    const reset = resetAt(message, now)
    const notBefore = retryAfterAt(retryAfter, now)
    return {
      kind: 'allowance',
      ...(reset === undefined ? {} : { resetAt: reset }),
      ...(notBefore === undefined ? {} : { notBefore }),
    }
  }
  if (id === '' || id === '1302' || id === '1305') {
    const notBefore = retryAfterAt(retryAfter, now)
    return { kind: 'temporary', ...(notBefore === undefined ? {} : { notBefore }) }
  }
  // Expiry, model entitlement, fair use, overage/extra spend, and any
  // unknown explicit 429 code require review, not automatic retry.
  return { kind: 'review' }
}
