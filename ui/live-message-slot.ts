type Entry = { id?: unknown; task?: unknown; author?: unknown }

export function liveMessageSlot(timeline: Entry[], anchor: string, task: string | undefined, view: string, order: Map<unknown, number>) {
  let slot = timeline.findIndex(e => e.id === anchor) + 1
  const own = order.get(view) ?? Infinity
  while (task && slot < timeline.length) {
    const next = timeline[slot]
    if (next.task !== task || next.author === 'owner' || (order.get(next.id) ?? Infinity) > own) break
    slot++
  }
  return slot
}
