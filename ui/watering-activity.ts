import type { Row } from './cards'
import { operatorLaneLabel } from './operator-lane.ts'

export type WateringGroup = {
  key: string
  packWork?: boolean
  title: string
  operator: string
  state: string
  entries: { slot: Row; index: number }[]
}

// A task card can stand in for its finished reply. Decisions, owner turns
// and explicit reportbacks still belong in the conversation.
function personalMessage(row?: Row) {
  const body = row?.body
  return (
    row?.author === 'owner' ||
    body?.conversationTurn ||
    body?.peopleOwner ||
    body?.selectedResult ||
    body?.chiefOwnerReport ||
    body?.notifyOwner ||
    body?.ownerNotify ||
    body?.ownerQuestion ||
    body?.permissionCase
  )
}

function assignmentEntry(slot: Row, job: Row, source?: string, result?: Row) {
  // Forwarded files are stored as owner uploads attached to the system brief.
  if (slot.kind === 'upload') return !!job.origin && slot.body?.captionEvent === job.origin
  if (personalMessage(slot)) return false
  if (slot.kind === 'live_message') {
    if (source?.startsWith('work-proof/')) return true
    return (
      source === 'task/' + job.id && !job.pendingInput && job.state !== 'waiting_for_user' && !personalMessage(result)
    )
  }
  if (slot.kind === 'text') {
    if (slot.author === 'system') return slot.id === job.origin || !!slot.body?.taskAmendment
    return slot.author === job.owner && (slot.id === job.result || slot.body?.executionRevision != null)
  }
  return (
    slot.kind === 'error' ||
    slot.kind === 'coding_tool' ||
    (slot.kind === 'outcome' && (slot.body?.deckResumed || slot.body?.deckCleared))
  )
}

// The original assignment may already be outside the history window. Only
// divert explicitly attributed work. A personal answer, approval or question
// on the very same task must remain in the conversation.
export function wateringActivity(
  timeline: Row[],
  work: ReadonlyMap<string, Row>,
  updates?: ReadonlyMap<string, { key?: string; label: string }>,
  liveMessages: ReadonlyMap<string, Row> = new Map(),
  events: ReadonlyMap<string, Row> = new Map(),
) {
  const groups = new Map<string, WateringGroup>()
  const byEvent = new Map<string, string>()
  const groupedTasks = new Set<string>()
  if (!updates) return { groups, byEvent, groupedTasks }
  const origins = new Map<string, string>()
  for (const [task, job] of work) {
    if (job.assignmentKind && job.origin) origins.set(job.origin, task)
  }
  const marked = new Set<string>()
  for (const slot of timeline) {
    if (slot.kind === 'text' && slot.body?.wateringHole && slot.task) marked.add(slot.task)
  }
  for (const [index, slot] of timeline.entries()) {
    const item = updates.get(slot.id)
    const live = slot.kind === 'live_message' ? liveMessages.get(slot.id) : undefined
    const source = live?.source ?? item?.key
    const task = source?.startsWith('task/')
      ? source.slice(5)
      : source?.startsWith('work-proof/')
        ? origins.get(live?.anchor)
        : slot.task
    if (!task) continue
    const job = work.get(task)
    const assignedPage =
      slot.kind === 'orchestration_receipt' &&
      slot.body?.kind === 'page' &&
      !!job?.origin &&
      slot.body.sourceEvent === job.origin
    let operator: string
    if (job?.assignmentKind) {
      if (!assignedPage && !assignmentEntry(slot, job, source, events.get(job.result))) continue
      // The sender in the system header is for display only.
      operator =
        job.assignmentKind === 'chief'
          ? 'Chief'
          : events.get(job.origin)?.body?.text?.match(/^Assignment from ([^\r\n]+)/)?.[1] || 'Pack Alpha'
      if (live && source === 'task/' + task) groupedTasks.add(task)
    } else {
      if (!(job?.wateringHole || marked.has(task))) continue
      if (slot.kind === 'text') {
        if (!slot.body?.wateringHole && !operatorLaneLabel(slot)) continue
      } else if (!assignedPage && (!item || !['live_message', 'error', 'orchestration_receipt'].includes(slot.kind)))
        continue
      if (slot.kind === 'live_message' && (job?.pendingInput || job?.state === 'waiting_for_user')) continue
      operator = item?.label || slot.body?.operator || 'Operator'
    }
    const key = (job?.assignmentKind ? 'assignment/' : 'watering/') + task
    const group: WateringGroup = groups.get(key) ?? {
      key,
      packWork: !!job?.assignmentKind,
      title: job?.displayTitle || job?.title || 'Private assignment',
      operator,
      state: job?.state || '',
      entries: [],
    }
    group.entries.push({ slot, index })
    groups.set(key, group)
    byEvent.set(slot.id, key)
  }
  return { groups, byEvent, groupedTasks }
}
