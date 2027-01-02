import type { Row } from './cards'
import { quoteSnippet } from './reply-preview.ts'

/** Older transcripts predate questPhase. Keep recognizing their start and end events. */
export function questPhase(event: Row): 'start' | 'end' | undefined {
  const { side, questPhase: phase, sideReturn, text } = event.body
  if (event.kind !== 'outcome' || event.author !== 'system' || typeof side !== 'string') return
  if (phase === 'start' || phase === 'end') return phase
  if (text?.startsWith('Started a side quest: ')) return 'start'
  if (sideReturn || /^(?:Done|Ended before it was done): /.test(text ?? '')) return 'end'
}

export const sideLabels: Record<string, string> = {
  working: 'Working',
  waiting: 'Waiting for a teammate',
  sleeping: 'Asleep',
  stuck: 'Stuck',
  'needs you': 'Needs you',
  returning: 'Reporting back',
  stopping: 'Stopping',
  returned: 'Ended',
  stopped: 'Stopped',
  resting: 'Resting',
}

/** An ended one says whether its goal was met, where that is known. */
export function sideLabel({ state, met, waitingOn, restart, externalBlocker }: Row, now = Date.now()): string {
  if (met !== undefined && met !== null) return met ? 'Done' : 'Ended before it was done'
  if (externalBlocker && (state === 'sleeping' || state === 'stuck')) return 'Blocked'
  if (state === 'stuck' && restart === 'help') return 'Getting help'
  if (state !== 'waiting' || !waitingOn?.length) return sideLabels[state]
  const { name, at } = waitingOn[0]
  const who = waitingOn.length > 1 ? `${name} +${waitingOn.length - 1}` : name
  const minutes = at == null ? 0 : Math.floor((now - at) / 60000)
  const elapsed = minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`
  return 'Waiting on ' + who + (minutes > 0 ? ' · ' + elapsed : '')
}

/** Time since creation, frozen at closure even when the list is reopened later. */
export function sideElapsed({ started, ended }: Row, now = Date.now()) {
  const from = Date.parse(started)
  const to = ended == null ? now : Date.parse(ended)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null
  const minutes = Math.max(0, Math.floor((to - from) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor(minutes / 60) % 24
  const label = [days && `${days}d`, hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`].filter(Boolean).join(' ')
  return { minutes, label: label || '<1m' }
}

const order = ['needs you', 'stuck', 'waiting', 'working', 'returning', 'stopping', 'sleeping']
export const needsAttention = (side: Row) =>
  side.state === 'needs you' || (side.state === 'stuck' && side.restart !== 'help')
export const indicatorState = (side: Row) => (side.restart === 'help' ? 'working' : side.state)

/** Open sessions, the ones that need somebody first. */
export const openSides = (sides: Row[]) =>
  sides.filter((side) => !side.ended).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))

const shared: Record<string, string> = { screen: 'the screen', browser: 'the browser', homebase: 'the homebase' }
const watched: Record<string, string> = { checks: 'checks', review: 'reviews', comment: 'comments' }
const listed = (items: string[], word: string) =>
  items.length > 1 ? items.slice(0, -1).join(', ') + ` ${word} ` + items.at(-1) : (items[0] ?? '')

/** A time today is only a time. */
export function shortTime(at: string) {
  const date = new Date(at)
  const today = date.toDateString() === new Date().toDateString()
  return date.toLocaleString(undefined, {
    ...(!today && { month: 'short', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  })
}

function awaited(wait: Row) {
  if (wait.on === 'job') return 'a teammate'
  if (wait.on === 'turn') return 'its turn with ' + (shared[wait.what] ?? 'something in use')
  if (wait.on !== 'pull_request') return []
  const changes = (wait.changes ?? []).flatMap((change: string) => watched[change] ?? [])
  return (listed(changes, 'and') || 'a change') + ' on ' + (wait.number ? '#' + wait.number : 'a pull request')
}

/** What it sleeps on, from the conditions it set. */
export function waitLine(waits: Row[] = []) {
  const things = listed([...new Set(waits.flatMap(awaited))], 'or')
  const at = waits.find(({ on }) => on === 'time')?.at
  if (!things) return at ? 'waiting until ' + shortTime(at) : 'waiting for a message'
  return 'waiting for ' + things + (at ? ', or until ' + shortTime(at) : '')
}

const restarts: Record<string, (side: Row) => string> = {
  help: () => 'Checking in the main chat',
  message: () => 'Send a message to start it again',
  'job-paused': (side) => `On hold while “${side.heldBy}” is paused in the main chat`,
  'pack-paused': () => 'It can go on once the Pack is resumed',
  unconfirmed: () => 'Something it did was never confirmed, so it can’t go on by itself',
  allowance: () => 'It used up its allowance',
  over: () => 'It can’t go on from here',
}

/** One short line for the owner. The note it wrote for itself is never part of it. */
export function sideWait(side: Row): string {
  if (side.state === 'waiting') {
    const first = side.waitingOn?.[0]
    if (!first) return ''
    const phases: Record<string, string> = {
      queued: 'Question queued',
      awaiting_delivery: 'Sending question',
      running: 'Checking now',
      waiting_for_approval: 'Needs approval',
      waiting_for_input: 'Needs an answer',
      paused: 'Question paused',
      waiting_for_teammate: 'Waiting for another teammate',
      completed: 'Returning answer',
    }
    return phases[first.state] ?? 'Reply pending'
  }
  if (side.state === 'needs you') {
    const asked = side.question ?? side.lastSaid
    return asked ? quoteSnippet(asked) : ''
  }
  if (side.state === 'stuck' && side.externalBlocker && side.restart === 'message')
    return 'Waiting for an update outside Wolfpack'
  if (side.state === 'stuck') return restarts[side.restart]?.(side) ?? ''
  return side.state === 'sleeping' ? waitLine(side.waits) : ''
}

/** While somebody types, the strip keeps the height it had, so nothing under their eyes moves. */
export function stripLines(open: Row[], held?: number) {
  const lines = held ?? Math.min(open.length, 3)
  const shown = open.slice(0, lines)
  return { lines, shown, more: lines ? open.length - shown.length : 0 }
}
