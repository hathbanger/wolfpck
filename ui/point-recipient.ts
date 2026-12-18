import type { Row } from './cards'

// A capture never inherits Quick Agent's remembered choice. An unavailable
// origin or override must require another explicit choice, not silently retarget.
export function pointRecipientThread(threads: Row[], origin?: string, override?: string) {
  if (override !== undefined) return threads.find(thread => thread.owner === override)
  if (origin) return threads.find(thread => thread.id === origin)
}
