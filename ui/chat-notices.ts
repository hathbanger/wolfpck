import { accountSignInExpired, accountSignInNeeded } from '../runtime/account-errors.ts'
import { allowanceText, automaticResume, groupToolLimit } from '../runtime/allowance-notice.ts'
import type { Row } from './cards'

// Operate only on the visible timeline. Raw events remain available in task history.
export function checkpointNotices(timeline: Row[], taskCards?: ReadonlyMap<string, string>) {
  const checkpoints = new Map<string, { last: Row; count: number }>()
  const superseded = new Set<Row>()
  for (const e of timeline) {
    const checkpoint = e.body?.inputBudgetCheckpoint
    if (e.kind !== 'status' || e.author !== 'system' || !e.task ||
      !Number.isFinite(checkpoint?.input) || !Number.isFinite(checkpoint?.budget)) continue
    const previous = checkpoints.get(e.task)
    if (previous) superseded.add(previous.last)
    checkpoints.set(e.task, { last:e, count:(previous?.count ?? 0) + 1 })
  }
  if (!checkpoints.size) return timeline
  const notices = new Map<Row, Row>()
  const cards = taskCards && new Map(timeline.filter(e => e.kind === 'live_message').map(e => [e.id, e]))
  for (const [task, group] of checkpoints) {
    const { input, budget } = group.last.body.inputBudgetCheckpoint
    const saved = group.count === 1 ? 'a Codex checkpoint' : group.count+' Codex checkpoints'
    const text = 'Wolfpack saved '+saved+' for this task. The last checkpoint followed '+
      Math.round(input/1000)+'K input tokens against a '+Math.round(budget/1000)+'K budget.'
    // Keep an inline fallback if the work card is outside this history window.
    const card = cards?.get(taskCards?.get(task))
    if (card) {
      superseded.add(group.last)
      notices.set(card, { ...card, checkpointText: text })
    } else notices.set(group.last, { ...group.last, body:{ ...group.last.body, text } })
  }
  return timeline.filter(e => !superseded.has(e)).map(e => notices.get(e) ?? e)
}

export function allowanceNotice(e: Row, tasks: Row[], events: Row[], group = false) {
  const legacy = e.body.text === 'Root job budget exhausted'
  if (e.kind !== 'error' || (!e.body.budgetLimit && !e.body.toolBudgetLimit && !legacy)) return
  const task = tasks.find(t => t.id === e.task && t.thread === e.thread)
  // Group retries share the allowance and its original notice across attempts.
  if (group && e.body.toolBudgetLimit)
    return { text:groupToolLimit, attempt:undefined, automatic:false }
  const current = task && ['blocked','interrupted'].includes(task.state) &&
    (e.body.budgetEpoch == null || e.body.budgetEpoch === task.epoch) &&
    events.findLast(row => row.task === e.task && row.kind === 'error')?.id === e.id
  const message = legacy ? 'This task reached its model-call or runtime allowance.' : String(e.body.text ?? '')
  return { text:allowanceText(message, !!current), attempt:current ? task.epoch : undefined, automatic:message.includes(automaticResume) }
}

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
