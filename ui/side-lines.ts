import type { Row } from './cards'

export const sideLabels: Record<string, string> = {
  working: 'Working',
  sleeping: 'Asleep',
  stuck: 'Stuck',
  'needs you': 'Needs you',
  returning: 'Reporting back',
  stopping: 'Stopping',
  returned: 'Brought back',
  stopped: 'Stopped',
}

const order = ['needs you', 'stuck', 'working', 'returning', 'stopping', 'sleeping']
export const needsAttention = (side: Row) => side.state === 'needs you' || side.state === 'stuck'

/** Open sessions, the ones that need somebody first. */
export const openSides = (sides: Row[]) =>
  sides.filter((side) => !side.ended).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))

const conditions: Record<string, (wait: Row) => string> = {
  pull_request: () => 'a pull request',
  job: () => 'a teammate',
  time: ({ at }) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
}

export function sideWait(side: Row): string {
  if (side.state === 'needs you') return side.lastSaid ?? ''
  if (side.state !== 'sleeping' && side.state !== 'stuck') return ''
  const waits = (side.waitingFor ?? []).flatMap((wait: Row) => conditions[wait.on]?.(wait) ?? [])
  return side.missing || waits.join(' or ')
}

/** While somebody types, the strip keeps the height it had, so nothing under their eyes moves. */
export function stripLines(open: Row[], held?: number) {
  const lines = held ?? Math.min(open.length, 3)
  const shown = open.slice(0, lines)
  return { lines, shown, more: lines ? open.length - shown.length : 0 }
}
