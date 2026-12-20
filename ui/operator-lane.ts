type Slot = { id?: unknown; kind?: unknown; author?: unknown; task?: unknown; body?: Record<string, unknown> | null }
type Work = { state?: unknown }
type OperatorUpdate = { label: string; key?: string; state?: string }

export type OperatorRun = { head: string; label: string; ids: string[]; work?: Map<string, string> }

export function operatorLaneLabel(slot: Slot) {
  if (slot.kind !== 'text' || slot.body?.lane !== 'operator') return
  const label = slot.body.operator
  return typeof label === 'string' && label.trim() ? label.trim() : 'Operator'
}

const workStates: ReadonlyArray<readonly [string, string]> = [
  ['queued', 'queued'], ['running', 'running'], ['cancelling', 'stopping'],
  ['waiting_for_user', 'waiting for you'], ['failed', 'failed'], ['blocked', 'blocked'],
  ['stopped', 'stopped'], ['interrupted', 'interrupted'], ['completed', 'completed'], ['cancelled', 'cancelled'],
]

export function operatorUpdate(slot: Slot, context: {
  events: ReadonlyMap<unknown, Slot>
  labels: ReadonlyMap<string, string>
  work: ReadonlyMap<string, Work>
  turns: ReadonlyMap<string, Work>
  source?: string
}): OperatorUpdate | undefined {
  const { events, labels, work, turns, source } = context
  const eventLabel = (id: unknown) => operatorLaneLabel(events.get(id) ?? {})
  const forTask = (id: unknown) => {
    if (typeof id !== 'string') return
    const label = labels.get(id)
    if (label) return { label, key: 'task/' + id, state: String(work.get(id)?.state ?? '') }
  }
  const forTurn = (id: unknown) => {
    if (typeof id !== 'string') return
    const label = eventLabel(id)
    if (label) return { label, key: 'turn/' + id, state: String(turns.get(id)?.state ?? '') }
  }
  const label = operatorLaneLabel(slot)
  if (label) {
    const task = forTask(slot.task)
    if (task?.label === label) return task
    return forTurn(slot.body?.conversationTurn ?? slot.id) ?? { label }
  }
  if (slot.kind === 'live_message' && source?.startsWith('task/')) return forTask(source.slice(5))
  if (slot.kind === 'error' && slot.author !== 'owner')
    return typeof slot.body?.conversationTurn === 'string' ? forTurn(slot.body.conversationTurn) : forTask(slot.task)
  if (slot.kind === 'orchestration_receipt') {
    const origin = eventLabel(slot.body?.sourceEvent ?? slot.body?.anchorEvent)
    return origin ? { label: origin } : undefined
  }
}

export function operatorLanes(
  slots: readonly Slot[],
  inherited: ReadonlyMap<string, string> = new Map(),
  updates?: ReadonlyMap<string, OperatorUpdate>,
) {
  const runs = new Map<string, OperatorRun>()
  let run: OperatorRun | undefined
  for (const slot of slots) {
    const id = String(slot.id)
    const item = updates?.get(id)
    const label = updates ? item?.label : operatorLaneLabel(slot) ?? inherited.get(id)
    if (!label) {
      run = undefined
      continue
    }
    if (!run || (!updates && run.label !== label))
      run = { head: id, label, ids: [], ...(updates && { work: new Map<string, string>() }) }
    run.ids.push(id)
    if (item?.key && item.state) run.work?.set(item.key, item.state)
    runs.set(id, run)
  }
  return runs
}

export function operatorLaneSummary(run: OperatorRun) {
  const count = run.ids.length + (run.ids.length === 1 ? ' update' : ' updates')
  if (!run.work) return run.label + ' · ' + count
  const counts = new Map<string, number>()
  for (const state of run.work.values()) counts.set(state, (counts.get(state) ?? 0) + 1)
  return ['Work updates', count, ...workStates.flatMap(([state, label]) =>
    counts.has(state) ? [`${counts.get(state)} ${label}`] : [])].join(' · ')
}

export function operatorWork(tasks: Iterable<{ id?: unknown; origin?: unknown }>, events: ReadonlyMap<unknown, Slot>) {
  const lanes = new Map<string, string>()
  for (const task of tasks) {
    const label = operatorLaneLabel(events.get(task.origin) ?? {})
    if (label) lanes.set(String(task.id), label)
  }
  return lanes
}
