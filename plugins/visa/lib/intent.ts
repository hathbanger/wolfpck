export function visaEnrollmentRequest(text: unknown): boolean {
  if (typeof text !== 'string') return false
  const request = text.trim().replace(/[.!?]+$/, '').trim()
    .replace(/^(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?/i, '')
  return /^(?:\/visa\s+(?:connect|enroll)|(?:connect|enroll|register)(?: yourself)? (?:to|with|in|on) (?:my )?visa(?: cli)?(?: account)?)$/i.test(request)
}
