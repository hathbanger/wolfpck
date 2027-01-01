import type { Row } from './cards'
import { operatorLaneLabel } from './operator-lane.ts'

export type WateringGroup = {
  key: string
  title: string
  operator: string
  state: string
  entries: { slot: Row; index: number }[]
}

// The original assignment may already be outside the history window. Only
// divert explicitly attributed work. A personal answer, approval or question
// on the very same task must remain in the conversation.
export function wateringActivity(
  timeline: Row[],
  work: ReadonlyMap<string, Row>,
  updates?: ReadonlyMap<string, { key?: string; label: string }>,
) {
  const groups = new Map<string, WateringGroup>()
  const byEvent = new Map<string, string>()
  if (!updates) return { groups, byEvent }
  const marked = new Set<string>()
  for (const slot of timeline) {
    if (slot.kind === 'text' && slot.body?.wateringHole && slot.task) marked.add(slot.task)
  }
  for (const [index, slot] of timeline.entries()) {
    const item = updates.get(slot.id)
    const task = item?.key?.startsWith('task/') ? item.key.slice(5) : slot.task
    const job = work.get(task)
    if (!task || !(job?.wateringHole || marked.has(task))) continue
    if (slot.kind === 'text') {
      if (!slot.body?.wateringHole && !operatorLaneLabel(slot)) continue
    } else if (!item || !['live_message', 'error', 'orchestration_receipt'].includes(slot.kind)) continue
    if (slot.kind === 'live_message' && (job?.pendingInput || job?.state === 'waiting_for_user')) continue
    const key = 'watering/' + task
    const group: WateringGroup = groups.get(key) ?? {
      key,
      title: job?.displayTitle || job?.title || 'Private assignment',
      operator: item?.label || slot.body?.operator || 'Operator',
      state: job?.state || '',
      entries: [],
    }
    group.entries.push({ slot, index })
    groups.set(key, group)
    byEvent.set(slot.id, key)
  }
  return { groups, byEvent }
}
