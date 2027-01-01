import type { DeliveryFocus } from './routine-review.ts'

// Owner ratings describe a report. A separate, explicit preference can change
// the next run. Neither ratings nor reasons are added to an agent's prompt.
export const usefulnessReasons = {
  decision: 'Made a decision',
  acted: 'Took action',
  time: 'Saved time',
  caught: 'Caught a problem',
  wrong: 'Incorrect',
  proof: 'Missing evidence',
  repeat: 'Already knew',
  unclear: 'Too much detail',
  next: 'No next step',
} as const
export type Reason = keyof typeof usefulnessReasons
export const reasonsFor = {
  useful: ['decision', 'acted', 'time', 'caught'],
  missed: ['wrong', 'proof', 'repeat', 'unclear', 'next'],
} as const satisfies Record<string, readonly Reason[]>
export type Verdict = keyof typeof reasonsFor
export type Usefulness = {
  report: string
  revision: string | null
  verdict: Verdict | null
  reason: Reason | null
  at: number | null
}
export type RatingHistory = {
  source: string
  routine: string
  slot: number
  at: number
  verdict: Verdict
  reason: Reason | null
  // Only a received preference from another visible, rated report qualifies.
  prior: { verdict: Verdict; slot: number; focus: DeliveryFocus } | null
}
export function ratingSummary(rows: RatingHistory[]) {
  const useful = rows.filter((r) => r.verdict === 'useful').length
  const pairs = rows.filter((r) => r.prior)
  return {
    useful,
    missed: rows.length - useful,
    total: rows.length,
    improved: pairs.filter((r) => r.prior?.verdict === 'missed' && r.verdict === 'useful').length,
    declined: pairs.filter((r) => r.prior?.verdict === 'useful' && r.verdict === 'missed').length,
    compared: pairs.length,
  }
}
