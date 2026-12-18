import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Row } from '../runtime/toolkit/contracts.ts'

type Snapshot = { pack?: { id: string }; events?: Row[] }
type Transcript = { version: string; events: Row[] }

export function snapshotTranscripts() {
  const packs = new Map<string, Transcript[]>()

  function prepare(input: Record<string, unknown>) {
    if (input.transcriptVersion === null) {
      delete input.rev
      return
    }
    if (typeof input.transcriptVersion !== 'string' || typeof input.pack !== 'string') return
    // A renderer reconnect can race the resync event. Unknown bases must not reuse a daemon revision.
    if (!packs.get(input.pack)?.some(entry => entry.version === input.transcriptVersion)) delete input.rev
  }

  function project(result: unknown, base: unknown) {
    if (base !== null && typeof base !== 'string') return result
    const snapshot = result as Snapshot | null
    if (!snapshot?.pack?.id || !Array.isArray(snapshot.events)) return result

    const { events, ...rest } = snapshot
    const pack = snapshot.pack.id
    const history = packs.get(pack) ?? []
    const previous = history.find(entry => entry.version === base)
    const latest = history.at(-1)
    const current = latest?.events === events ? latest : { version: randomUUID(), events }
    const retained = current === latest ? history : [...history.slice(-1), current]
    // Keep exact bases for recently used Packs and let a cache miss return full history.
    packs.delete(pack)
    packs.set(pack, retained)
    if (packs.size > 8) {
      const oldest = packs.keys().next().value
      if (oldest !== undefined) packs.delete(oldest)
    }
    if (!previous) return { ...snapshot, transcriptVersion: current.version }

    const before = previous.events
    const same = (left: Row, right: Row) => left === right || (left.id === right.id && isDeepStrictEqual(left, right))
    const shorter = Math.min(before.length, events.length)
    let start = 0
    while (start < shorter && same(before[start], events[start])) start++
    let end = 0
    while (end < shorter - start && same(before[before.length - 1 - end], events[events.length - 1 - end])) end++
    if (events.length - start - end === events.length && events.length > 0) {
      return { ...snapshot, transcriptVersion: current.version }
    }
    return {
      ...rest,
      transcriptVersion: current.version,
      transcriptPatch: {
        base: previous.version, start, remove: before.length - start - end,
        events: events.slice(start, events.length - end),
      },
    }
  }

  return { prepare, project }
}
