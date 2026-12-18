import type { OrchestrationReceipt } from '../runtime/orchestration-receipts.ts'
import type { Row } from './cards'

export function receiptInsertionIndex(
  timeline: readonly Row[],
  receipt: Pick<OrchestrationReceipt, 'at' | 'anchorEvent'>,
) {
  if (!receipt.anchorEvent) return timeline.findLastIndex(event => event.at <= receipt.at) + 1
  const anchor = timeline.findIndex(event => event.id === receipt.anchorEvent)
  // If the request isn't in this transcript, don't show its receipt on its own.
  return anchor < 0 ? undefined : anchor + 1
}
