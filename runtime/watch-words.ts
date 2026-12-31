import type { PullChange } from './toolkit/side-tool-input.ts'

// The one place that says what a watch waits for. Its card in the chat, its row in Routines and its agent read the same.

/** Something that can wake a watch: words, or a moment. `held` says why it cannot right now, until somebody lifts that. */
export type Wake = ({ text: string } | { at: number }) & { held?: string }

const listed = (items: string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} or ${items.at(-1)}` : items[0]
const gets: Partial<Record<PullChange, string>> = { review: 'a review', comment: 'a comment', head: 'a new commit' }
const becomes: Partial<Record<PullChange, string>> = { merged: 'merged', closed: 'closed' }

export function pullWords(number: number, changes: readonly PullChange[]) {
  const named = (words: Partial<Record<PullChange, string>>) => changes.flatMap((change) => words[change] ?? [])
  const parts = [
    ...(changes.includes('checks') ? ['’s checks finish'] : []),
    ...(named(gets).length ? [` gets ${listed(named(gets))}`] : []),
    ...(changes.includes('target') ? [' conflicts or gets another target'] : []),
    ...(named(becomes).length ? [` is ${listed(named(becomes))}`] : []),
  ]
  return 'when ' + listed(parts.map((part, i) => (i ? 'it' : '#' + number) + part))
}

function moment(at: number, now: number) {
  const date = new Date(at)
  const clock = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (date.toDateString() === new Date(now).toDateString()) return 'at ' + clock
  return `on ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} at ${clock}`
}

/** One line about a watch in a list. */
export function watchLine(watch: {
  status?: string
  watchStatus?: string
  nextAt?: number | null
  watchWakes?: Wake[]
}) {
  const wakes = wakeWords(watch.watchWakes ?? [])
  if (watch.watchStatus === 'done' || watch.status === 'stopped') return 'On change'
  if (wakes) return 'Wakes ' + wakes
  if (watch.status === 'watching') return 'Nothing can wake it now'
  return watch.status === 'finishing' ? 'Checking now' : 'Checks once'
}

/** "when #7’s checks finish or at 14:00". Empty when nothing can wake it. */
export const wakeWords = (wakes: readonly Wake[], now = Date.now()) =>
  wakes.length
    ? listed([
        ...new Set(
          wakes.map((wake) => ('at' in wake ? moment(wake.at, now) : wake.text) + (wake.held ? ` (${wake.held})` : '')),
        ),
      ])
    : ''
