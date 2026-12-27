import type { PackSnapshotView } from '../runtime/pack-snapshot.ts'

export type SnapshotSectionBase = { pack: string; version: string; snapshot: PackSnapshotView }
export type SectionSnapshotReply = PackSnapshotView & {
  unchanged?: boolean
  sectionVersion?: string
  sectionPatch?: { base: string; set: Record<string, unknown>; remove: string[] }
}

export function restoreSnapshotSections(reply: SectionSnapshotReply, pack: string, before?: SnapshotSectionBase) {
  const patch = reply.sectionPatch
  if (patch === undefined) return reply
  if (
    !patch ||
    !before ||
    before.pack !== pack ||
    patch.base !== before.version ||
    typeof reply.sectionVersion !== 'string' ||
    !Number.isSafeInteger(reply.rev) ||
    !patch.set ||
    typeof patch.set !== 'object' ||
    Array.isArray(patch.set) ||
    !Array.isArray(patch.remove) ||
    patch.remove.some((key) => typeof key !== 'string')
  )
    return
  const result = { ...before.snapshot, ...patch.set, rev: reply.rev, sectionVersion: reply.sectionVersion }
  for (const key of patch.remove) delete (result as Record<string, unknown>)[key]
  if (result.pack?.id !== pack) return
  return result
}

export function readSnapshotSections(reply: SectionSnapshotReply, pack: string): SnapshotSectionBase | undefined {
  if (typeof reply.sectionVersion !== 'string' || reply.pack?.id !== pack) return
  const { sectionVersion, ...snapshot } = reply
  return { pack, version: sectionVersion, snapshot }
}
