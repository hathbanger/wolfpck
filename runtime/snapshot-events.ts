import type { SnapshotEvent } from './pack-snapshot.ts'
import type { Row } from './toolkit/contracts.ts'

// Cap retained raw JSON per Pack. Larger histories still render in full.
const maxRetainedBodyUnits = 4 * 1024 * 1024

type ParsedEvent = { rawBody: string; event: SnapshotEvent }

export function snapshotEvents<P extends object>() {
  const prior = new WeakMap<P, Map<string, ParsedEvent>>()
  return (pack: P, rows: Row[], excludedThreads: Set<string>) => {
    const previous = prior.get(pack)
    const current = new Map<string, ParsedEvent>()
    const events: SnapshotEvent[] = []
    let bodyUnits = 0
    const fields = Object.keys(rows[0] ?? {}).filter(field => field !== 'body')
    for (const row of rows) {
      if (excludedThreads.has(row.thread)) continue
      const cached = previous?.get(row.id)
      const sameBody = cached && cached.rawBody === row.body
      const entry = sameBody && fields.every(field => cached.event[field as keyof SnapshotEvent] === row[field])
        ? cached
        : { rawBody: row.body, event: { ...row, body: sameBody ? cached.event.body : JSON.parse(row.body) } as SnapshotEvent }
      const units = typeof row.body === 'string' ? row.body.length + 1 : 1
      if (bodyUnits + units <= maxRetainedBodyUnits) {
        bodyUnits += units
        current.set(row.id, entry)
      }
      events.push(entry.event)
    }
    prior.set(pack, current)
    return events
  }
}
