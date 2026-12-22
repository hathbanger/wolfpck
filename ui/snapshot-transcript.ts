import type { PackSnapshotPatch, PackSnapshotView, SnapshotEvent } from '../runtime/pack-snapshot'

type PatchedSnapshot = Omit<PackSnapshotView, 'events'> & { events?: SnapshotEvent[]; transcriptPatch?: PackSnapshotPatch }

export type SnapshotTranscript = { pack: string; version: string; events: SnapshotEvent[] }

export function restoreSnapshotTranscript(snapshot: PatchedSnapshot, before: SnapshotTranscript | undefined): PackSnapshotView | undefined {
  const patch = snapshot.transcriptPatch
  if (patch === undefined) return snapshot as PackSnapshotView
  if (!before || patch?.base !== before.version || snapshot.pack?.id !== before.pack ||
      !Number.isSafeInteger(patch.start) || patch.start < 0 ||
      !Number.isSafeInteger(patch.remove) || patch.remove < 0 ||
      patch.start + patch.remove > before.events.length || !Array.isArray(patch.events)) return undefined
  const { transcriptPatch, ...rest } = snapshot
  const events = patch.remove || patch.events.length
    ? [...before.events.slice(0, patch.start), ...patch.events, ...before.events.slice(patch.start + patch.remove)]
    : before.events
  return { ...rest, events }
}

export function readSnapshotTranscript(snapshot: PackSnapshotView): SnapshotTranscript | undefined {
  if (typeof snapshot.pack?.id === 'string' && typeof snapshot.transcriptVersion === 'string' && Array.isArray(snapshot.events)) {
    return { pack: snapshot.pack.id, version: snapshot.transcriptVersion, events: snapshot.events }
  }
}
