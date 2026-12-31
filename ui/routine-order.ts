import { watchLine } from '../runtime/watch-words.ts'

type Item = {
  id: string
  kind: string
  title: string
  past?: boolean
  next?: number | null
  record: { status?: string; nextAt?: number | null; watchTitle?: string | null }
}

// The server retries due schedules. The timestamp alone doesn't tell us why they haven't started.
export const due = (next: number, now: number) => next <= now + 2_000
export const held = (r: Item['record'], now = Date.now()) =>
  r.status === 'scheduled' && r.nextAt != null && due(r.nextAt, now)

type Routine = Parameters<typeof watchLine>[0] & { status: string; name?: string }

/** What a watch waits for, unless its check is due and only its agent is busy. */
export const watchCadence = (r: Parameters<typeof watchLine>[0], now = Date.now()) =>
  held(r, now) ? 'Check due' : watchLine(r)

export function chatStatus(r: Routine, now = Date.now()) {
  if (r.status === 'stopped') return 'Stopped'
  if (r.watchStatus === 'done') return 'Verified'
  if (held(r, now)) return `Waiting for ${r.name} to be free`
  if (r.watchStatus === 'blocked') return 'Blocked'
  if (r.status === 'watching') return 'Waiting'
  if (r.status === 'scheduled') return
  return r.status === 'ended' ? 'Finished' : r.status[0].toUpperCase() + r.status.slice(1)
}

/** What runs next comes first. The time of a watch or a held item moves by itself, so those go by title instead. Past items keep the server's order. */
export function steadyOrder<T extends Item>(items: T[], now = Date.now()): T[] {
  const at = (item: T) =>
    item.past
      ? Infinity
      : item.kind === 'watch' || item.record.watchTitle || (item.kind === 'chat' && held(item.record, now))
        ? 0
        : (item.next ?? Infinity)
  return items.sort((a, b) => {
    const [left, right] = [at(a), at(b)]
    if (left !== right) return left - right
    return left ? 0 : a.title.localeCompare(b.title, undefined, { numeric: true }) || a.id.localeCompare(b.id)
  })
}

// A due time says nothing about whether the wolf is busy. Only a run can tell us that work started.
const active = {
  waiting_for_input: 'Needs input',
  waiting_for_approval: 'Needs approval',
  running: 'Running',
  waiting_for_teammate: 'Waiting for teammate',
  waiting_for_event: 'Waiting for event',
  queued: 'Queued',
} as const
type Active = keyof typeof active
const priority = Object.keys(active) as Active[]
const routineGroups = ['Needs attention', 'Right now', 'Today', 'Tomorrow', 'Later', 'Paused'] as const
type Group = (typeof routineGroups)[number]
type Current = { id: string; next?: number | null; status?: string; record: { lastRun?: string } }
type Run = { routine: string; state: string }

function scheduleState(item: Current, now: number) {
  if (item.status === 'Paused' || item.status === 'Needs an agent' || item.status === 'Finishing') return item.status
  if (item.next == null) return 'No next run'
  return due(item.next, now) ? 'Due now' : 'Scheduled'
}

export function currentSchedule<T extends Current>(items: T[], runs: Run[], now: number) {
  const running = new Map<string, Active>()
  // A routine can have both manual and scheduled runs. Keep requests for input visible.
  function consider(id: string, state?: string) {
    if (!state || !Object.hasOwn(active, state)) return
    const next = state as Active
    const previous = running.get(id)
    if (!previous || priority.indexOf(next) < priority.indexOf(previous)) running.set(id, next)
  }
  for (const { routine, state } of runs) consider(routine, state)
  const tomorrow = new Date(now)
  tomorrow.setHours(24, 0, 0, 0)
  const later = new Date(tomorrow)
  later.setDate(later.getDate() + 1)
  return items
    .map((item) => {
      consider(item.id, item.record.lastRun)
      const run = running.get(item.id)
      const state = run ? active[run] : scheduleState(item, now)
      let group: Group
      if (
        state === 'Needs input' ||
        state === 'Needs approval' ||
        state === 'Needs an agent' ||
        state === 'No next run'
      )
        group = 'Needs attention'
      else if (state === 'Paused') group = 'Paused'
      else if (state !== 'Scheduled' || item.next == null) group = 'Right now'
      else if (item.next < tomorrow.getTime()) group = 'Today'
      else if (item.next < later.getTime()) group = 'Tomorrow'
      else group = 'Later'
      return { item, group, state, paused: item.status === 'Paused' }
    })
    .sort((a, b) => routineGroups.indexOf(a.group) - routineGroups.indexOf(b.group))
}
