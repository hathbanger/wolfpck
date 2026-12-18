// A closed vocabulary authored by the runtime at the rejection site. No values
// from the request, provider output, or diagnostic prose may enter this contract.
export const handoffReasons = {
  'owner-turn-required': [
    'denied',
    'The handoff was stopped because there was no eligible owner turn. Use the original owner conversation after any pending reply arrives.',
  ],
  'request-context': [
    'denied',
    'The handoff was stopped by a conversation or assignment guard. Use an eligible handoff in the source conversation.',
  ],
  'approval-required': [
    'denied',
    'The handoff lacked specific owner authorization. Keep the guard; only the source conversation can authorize the intended action.',
  ],
  'topic-not-shared': [
    'denied',
    'The selected topic was not in shared assignment context. The source agent can select a shared excerpt and retry if still authorized.',
  ],
  'reply-not-shared': [
    'denied',
    'The selected reply was not offered to this recipient. Select an authorized reply in the source conversation.',
  ],
  'invalid-input': [
    'failed',
    'The handoff input failed validation. Correct it in the source conversation before retrying.',
  ],
  'tool-grant-required': [
    'denied',
    'A required Toolkit grant blocked the handoff. If the handoff is still wanted, review the effective grants in the source Pack. No access was changed.',
  ],
  'runtime-fault': [
    'failed',
    'The handoff runtime failed unexpectedly. Reproduce in a disposable Pack using the typed observation; do not request the source denial text.',
  ],
} as const

export type HandoffReason = keyof typeof handoffReasons
export function verifiedHandoffReason(
  reason: unknown,
  outcome: unknown,
): HandoffReason | undefined {
  if (typeof reason !== 'string' || !Object.hasOwn(handoffReasons, reason))
    return
  const code = reason as HandoffReason
  if (handoffReasons[code][0] === outcome) return code
}
