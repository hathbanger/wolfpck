type Slot = { id?: unknown; kind?: unknown; body?: Record<string, unknown> | null }

export type OperatorRun = { head: string; label: string; ids: string[] }

export function operatorLaneLabel(slot: Slot) {
  if (slot.kind !== 'text' || slot.body?.lane !== 'operator') return
  const label = slot.body.operator
  return typeof label === 'string' && label.trim() ? label.trim() : 'Operator'
}

export function operatorLanes(slots: readonly Slot[]) {
  const runs = new Map<string, OperatorRun>()
  let run: OperatorRun | undefined
  for (const slot of slots) {
    const label = operatorLaneLabel(slot)
    if (!label) {
      run = undefined
      continue
    }
    const id = String(slot.id)
    if (run?.label !== label) run = { head: id, label, ids: [] }
    run.ids.push(id)
    runs.set(id, run)
  }
  return runs
}

export function operatorLaneSummary(run: OperatorRun) {
  return run.label + ' · ' + run.ids.length + (run.ids.length === 1 ? ' update' : ' updates')
}
