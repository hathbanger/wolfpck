import type { ReactNode } from 'react'
import { ChevronRight, Waves } from 'lucide-react'
import type { Row } from './cards'
import type { WateringGroup } from './watering-activity'
import type { TranscriptViewState } from './app/useTranscriptView'
import './watering-activity.css'

export function WateringActivity({
  groups,
  view,
  render,
  start,
  thread,
}: {
  groups: Map<string, WateringGroup>
  view: TranscriptViewState
  start: number
  thread: string
  render: (slot: Row, index: number) => ReactNode
}) {
  const list = [...groups.values()]
    .filter((g) => g.entries.at(-1)!.index >= start)
    .sort((a, b) => b.entries.at(-1)!.index - a.entries.at(-1)!.index)
  if (!list.length) return null
  const root = 'watering/thread/' + thread
  const open = view.openOperatorLanes
  const expanded = open.has(root) || list.some((g) => open.has(g.key))
  const count = list.reduce((sum, g) => sum + g.entries.filter((e) => e.index >= start).length, 0)
  function toggle(key: string) {
    view.setOpenOperatorLanes((current) => {
      const next = new Set(current)
      if (key === root && expanded) {
        next.delete(root)
        for (const group of groups.values()) next.delete(group.key)
      } else {
        next.add(root)
        if (key !== root && !next.delete(key)) next.add(key)
      }
      return next
    })
  }
  return (
    <section className="wh-activity" aria-label="Watering Hole assignments">
      <button className="wh-summary" type="button" aria-expanded={expanded} onClick={() => toggle(root)}>
        <Waves size={16} /> <b>Watering Hole</b>
        <span>
          {list.length} {list.length === 1 ? 'assignment' : 'assignments'} · {count}{' '}
          {count === 1 ? 'update' : 'updates'}
        </span>
        <ChevronRight size={15} />
      </button>
      {expanded && (
        <div className="wh-list">
          {list.map((group) => {
            const entries = group.entries.filter((e) => e.index >= start)
            const active = open.has(group.key)
            return (
              <div key={group.key}>
                <button type="button" className="wh-job" aria-expanded={active} onClick={() => toggle(group.key)}>
                  <ChevronRight size={14} />
                  <span>
                    <b>{group.title}</b>
                    <small>
                      {group.operator} · {entries.length} {entries.length === 1 ? 'update' : 'updates'}
                      {group.state && ' · ' + group.state.replaceAll('_', ' ')}
                    </small>
                  </span>
                </button>
                {active && (
                  <div className="wh-detail">
                    {entries.map(({ slot, index }) => (
                      <div key={slot.id}>{render(slot, index - start)}</div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
