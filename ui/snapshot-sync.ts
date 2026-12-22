import type { PackSnapshotView, PackSyncDelta as SyncDelta } from '../runtime/pack-snapshot'

export type { SyncDelta }

const keyed = ['tasks', 'roots', 'cards', 'conversationWork', 'conversationTurns', 'liveMessages'] as const

function upsert<T extends { id: string }>(rows: T[] | undefined, changes: T[] | undefined) {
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

export function applySyncDelta<T extends PackSnapshotView>(snapshot: T, delta: SyncDelta): T {
  const removed = new Set(delta.removedEvents ?? [])
  const changed = new Map((delta.events ?? []).map(event => [event.id, event]))
  const newest = new Map<string, number>()
  for (const event of snapshot.events) newest.set(event.thread, Math.max(newest.get(event.thread) ?? -Infinity, event.at))
  const events: PackSnapshotView['events'] = []
  for (const event of snapshot.events) {
    if (removed.has(event.id)) continue
    const update = changed.get(event.id)
    events.push(update ?? event)
    changed.delete(event.id)
  }
  for (const event of changed.values())
    if (!removed.has(event.id) && event.at >= (newest.get(event.thread) ?? -Infinity)) events.push(event)
  const next: T = { ...snapshot, events, syncSeq: delta.seq }
  const apply = <K extends (typeof keyed)[number]>(key: K) => {
    const rows = upsert<{ id: string }>(snapshot[key], delta[key])
    if (rows) next[key] = rows as T[K]
  }
  keyed.forEach(apply)
  return next
}

export function syncedRecently(windowAt: number, now: number, limit = 10_000) {
  return now - windowAt < limit
}
