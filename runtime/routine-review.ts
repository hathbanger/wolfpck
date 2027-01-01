// Owner input is a choice among fixed reporting preferences. No artifact text,
// references, permissions or task instructions are replayed into another run.
export const deliveryFocus = {
  keep: ['Keep format', 'Keep the useful format and refresh the evidence.'],
  proof: ['Show evidence', 'Name the source and what you verified. Identify any missing confirmation.'],
  change: ['Show changes', 'Lead with what changed since the last comparable check, or say what stayed the same.'],
  next: ['Give a next step', 'Finish with the next concrete check and who can do it.'],
  brief: ['Shorten', 'Lead with the result and cut repetition.'],
} as const

export type DeliveryFocus = keyof typeof deliveryFocus

export function deliveryGuidance(focus?: DeliveryFocus) {
  return (
    '\nFor a recurring report, give a concrete result and its evidence. If blocked or skipped, explain the gap and next check. Respect the original format, audience, privacy limits and quiet or brief-only delivery. Never send an extra copy for Workshop.' +
    (focus
      ? '\nThe owner reviewed the previous report. Within the original scope and format only, ' +
        deliveryFocus[focus][1].toLowerCase()
      : '')
  )
}
