type Row = Record<string, any>

export type SyncDelta = {
  seq: number
  reset?: boolean
  events?: Row[]
  removedEvents?: string[]
  tasks?: Row[]
  roots?: Row[]
  cards?: Row[]
  conversationWork?: Row[]
  conversationTurns?: Row[]
  liveMessages?: Row[]
}

const keyed = ['tasks', 'roots', 'cards', 'conversationWork', 'conversationTurns', 'liveMessages'] as const

function upsert(rows: Row[] | undefined, changes: Row[] | undefined) {
  if (!changes?.length) return rows
  const next = [...(rows ?? [])]
  const index = new Map(next.map((row, n) => [row.id, n]))
  for (const row of changes) {
    const at = index.get(row.id)
    if (at === undefined) {
      index.set(row.id, next.length)
      next.push(row)
    } else next[at] = row
  }
  return next
}

export function applySyncDelta(snapshot: Row, delta: SyncDelta): Row {
  const removed = new Set(delta.removedEvents ?? [])
  const changed = new Map((delta.events ?? []).map(event => [event.id, event]))
  const newest = new Map<string, number>()
  for (const event of snapshot.events as Row[]) newest.set(event.thread, Math.max(newest.get(event.thread) ?? -Infinity, event.at))
  const events: Row[] = []
  for (const event of snapshot.events as Row[]) {
    if (removed.has(event.id)) continue
    const update = changed.get(event.id)
    events.push(update ?? event)
    changed.delete(event.id)
  }
  for (const event of changed.values())
    if (!removed.has(event.id) && event.at >= (newest.get(event.thread) ?? -Infinity)) events.push(event)
  const next: Row = { ...snapshot, events, syncSeq: delta.seq }
  for (const key of keyed) {
    const rows = upsert(snapshot[key], delta[key])
    if (rows) next[key] = rows
  }
  return next
}

export function syncedRecently(windowAt: number, now: number, limit = 10_000) {
  return now - windowAt < limit
}
