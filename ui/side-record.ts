import type { TaskFeedItem } from '../runtime/task-trace.ts'
import type { Row } from './cards'
import { waitLine } from './side-lines.ts'
import { breadcrumbText, taskFeedLabel } from './task-feed-activity.ts'

export type SideStep = { item: TaskFeedItem; icon?: 'asleep' | 'awake'; note?: string }
export type SideBlock =
  | { at: number; steps: SideStep[] }
  | { at: number; entry: Row }
  | { at: number; failure: string; note?: string; details?: string }

// Stops saved before the owner's text and the exact reason were kept apart.
const causes: Record<string, string> = { unassigned: 'It stopped because it couldn’t hand work to a teammate.' }

const fromAgent = (entry: Row) => entry.type === 'text' && !['owner', 'system'].includes(entry.from) && !entry.notice

/** Nothing the agent did afterwards shows that it got past this. */
function stands(entry: Row, later: Row[]) {
  if (entry.type === 'error')
    return !later.some((next) => ['call', 'wait', 'return'].includes(next.type) || fromAgent(next))
  return entry.outcome === 'setup_required' && !later.some((next) => next.tool === entry.tool && next.outcome === 'ok')
}

/** What the agent did by itself. The rest of the record is what somebody said, asked or has to know. */
function step(entry: Row, id: string): SideStep | undefined {
  const at = Date.parse(entry.at)
  const update = (text: string, icon?: SideStep['icon']): SideStep => ({
    item: { id, kind: 'update', at, text },
    ...(icon && { icon }),
  })
  if (entry.hidden) return update(entry.hidden)
  if (entry.type === 'call')
    return {
      item: { id, kind: 'tool', at, tool: entry.tool, outcome: entry.outcome },
      // A refused or held call explains itself to the agent, not to the owner.
      ...(['failed', 'partial', 'unknown', 'setup_required'].includes(entry.outcome) && { note: entry.summary }),
    }
  if (entry.type === 'wait') {
    const line = waitLine(entry.for)
    return { ...update(line[0].toUpperCase() + line.slice(1), 'asleep'), note: entry.missing }
  }
  if (entry.type === 'task_continuation') return update('Woke up to check again', 'awake')
  if (entry.type === 'error') return update('Stopped, then went on')
  if (entry.resumed) return update(entry.text)
  if (entry.notice) return update(breadcrumbText(entry.text))
}

/** The record as the owner reads it: messages and cards, with the work between them in groups. */
export function sideBlocks(entries: Row[], start = 0): SideBlock[] {
  const blocks: SideBlock[] = []
  const said = new Set(entries.flatMap((entry) => (entry.type === 'text' && entry.id) || []))
  // Files sent with a message are shown in that message.
  const captioned = new Map<string, Row>()
  for (const { event } of entries)
    if (event?.kind === 'upload' && said.has(event.body.captionEvent)) captioned.set(event.body.captionEvent, event)
  entries.forEach((entry, index) => {
    const at = start + index
    if (entry.type === 'live_message' || (captioned.get(entry.event?.body.captionEvent) === entry.event && entry.event))
      return
    if (!entry.hidden && stands(entry, entries.slice(index + 1))) {
      const tool = entry.type === 'call'
      const known = entry.detail ? undefined : causes[entry.cause]
      const details = entry.detail ?? (known && entry.text)
      blocks.push(
        tool
          ? { at, failure: taskFeedLabel(step(entry, String(at))!.item), note: entry.summary }
          : { at, failure: known ?? entry.text, ...(details && { details }) },
      )
      return
    }
    const done = step(entry, String(at))
    if (!done) {
      if (entry.event || entry.text || entry.outcome) {
        const files = captioned.get(entry.id)
        blocks.push({ at, entry: files ? { ...entry, files } : entry })
      }
      return
    }
    const last = blocks.at(-1)
    if (last && 'steps' in last) last.steps.push(done)
    else blocks.push({ at, steps: [done] })
  })
  return blocks
}
