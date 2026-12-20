type Event = { id?: unknown; author?: unknown; kind?: unknown; task?: unknown; body?: Record<string, unknown> | null }
type Work = { id?: unknown; origin?: unknown; state?: unknown }

const open = new Set(['queued', 'running', 'waiting_for_user', 'cancelling'])

export function followUpTask(event: Event) {
  if (event.author !== 'owner' || event.kind !== 'text') return
  const task = event.task ?? event.body?.steeredTask
  return typeof task === 'string' ? task : undefined
}

export function latestFollowUps<T extends Work>(events: readonly Event[], work: Iterable<T>, shown: (task: T) => boolean) {
  const tasks = new Map([...work].filter(task => open.has(String(task.state)) && !shown(task)).map(task => [String(task.id), task]))
  const origins = new Map([...tasks].map(([id, task]) => [String(task.origin), id]))
  const started = new Set<string>()
  const latest = new Map<string, string>()
  for (const event of events) {
    const id = String(event.id)
    const origin = origins.get(id)
    if (origin) started.add(origin)
    const task = followUpTask(event)
    if (!task || !started.has(task) || origin === task) continue
    latest.set(task, id)
  }
  return new Map([...latest].map(([task, event]) => [event, tasks.get(task)!]))
}
