import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

type Field = { value: unknown } | { ref: WeakRef<object> }
type Base = { version: string; rev: number; fields: Map<string, Field> }
const contents = (field: Field) => ('ref' in field ? field.ref.deref() : field.value)

export function snapshotSections() {
  const recent = new Map<string, Base[]>()

  function prepare(input: Record<string, unknown>, device: string) {
    if (
      input.history !== 'window' ||
      typeof input.pack !== 'string' ||
      (input.sectionVersion !== null && typeof input.sectionVersion !== 'string')
    )
      return
    const key = JSON.stringify([device, input.pack])
    const older = recent.get(key) ?? []
    const base = older.find((entry) => entry.version === input.sectionVersion)
    // No valid base implies a full window even if the rev happens to match
    // (for example after a daemon restart or while switching devices).
    if (!base || input.rev !== base.rev) delete input.rev
    if (!base && input.transcriptVersion !== undefined) input.transcriptVersion = null
    return { key, pack: input.pack, base }
  }

  function project(result: unknown, request: ReturnType<typeof prepare>) {
    if (!request || !result || typeof result !== 'object') return result
    const snapshot = result as Record<string, unknown> & { rev?: number; pack?: { id: string } }
    if (
      snapshot.unchanged ||
      snapshot.deploymentMaintenance ||
      snapshot.pack?.id !== request.pack ||
      typeof snapshot.rev !== 'number'
    )
      return result
    const { key, base } = request
    const fields = new Map<string, Field>()
    const set: Record<string, unknown> = Object.create(null)
    for (const [section, value] of Object.entries(snapshot)) {
      if (section === 'rev' || value === undefined) continue
      const before = base?.fields.get(section)
      // Worker results reuse unchanged sections. Reactions are a fresh device
      // projection at this boundary, so compare that small section by value.
      if (
        !before ||
        (section === 'messageReactions' ? !isDeepStrictEqual(contents(before), value) : contents(before) !== value)
      )
        set[section] = value
      fields.set(section, value && typeof value === 'object' ? { ref: new WeakRef(value) } : { value })
    }
    const remove = base ? [...base.fields.keys()].filter((section) => !fields.has(section)) : []
    const version = randomUUID()
    const retained = recent.get(key) ?? []
    recent.delete(key)
    recent.set(key, [...retained.slice(-2), { version, rev: snapshot.rev, fields }])
    if (recent.size > 24) recent.delete(recent.keys().next().value!)
    return base
      ? { rev: snapshot.rev, sectionVersion: version, sectionPatch: { base: base.version, set, remove } }
      : { ...snapshot, sectionVersion: version }
  }

  return { prepare, project }
}
