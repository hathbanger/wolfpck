import { accountSignInExpired, accountSignInNeeded } from '../runtime/account-errors.ts'

// Collapse notices in the transcript, without changing persisted events or turn state.
export function duplicateSignInNotices(events: readonly {
  id?: string; kind?: string; task?: string; body?: { text?: unknown; cause?: unknown; conversationTurn?: string }
}[], inlineErrors: ReadonlySet<string>) {
  const duplicates = new Set<string>()
  const byTurn = new Map<string, string>()
  for (const { id, kind, task, body } of events) {
    if (!id || kind !== 'error' ||
      (body?.cause !== 'signed-out' && body?.text !== accountSignInNeeded && body?.text !== accountSignInExpired)) continue
    const turn = body.conversationTurn ? 'conversation:' + body.conversationTurn : task && 'task:' + task
    if (!turn) continue
    const previous = byTurn.get(turn)
    if (previous && inlineErrors.has(previous)) duplicates.add(id)
    else {
      if (previous) duplicates.add(previous)
      byTurn.set(turn, id)
    }
  }
  return duplicates
}
