import type { ReactNode } from 'react'
import { ChevronRight, Network, Waves } from 'lucide-react'
import type { Row } from './cards'
import type { WateringGroup } from './watering-activity'
import type { TranscriptViewState } from './app/useTranscriptView'
import './watering-activity.css'

type Props = {
  groups: Map<string, WateringGroup>
  view: TranscriptViewState
  start: number
  thread: string
  render: (slot: Row, index: number) => ReactNode
}

export function WateringActivity(props: Props) {
  const list = [...props.groups.values()]
    .filter((g) => g.entries.at(-1)!.index >= props.start)
    .sort((a, b) => b.entries.at(-1)!.index - a.entries.at(-1)!.index)
  if (!list.length) return null
  return (
    <div className="wh-activity">
      <Assignments {...props} list={list.filter((g) => !g.packWork)} />
      <Assignments {...props} list={list.filter((g) => g.packWork)} packWork />
    </div>
  )
}

function Assignments({
  view,
  render,
  start,
  thread,
  list,
  packWork,
}: Props & { list: WateringGroup[]; packWork?: boolean }) {
  if (!list.length) return null
  const root = (packWork ? 'assignment/thread/' : 'watering/thread/') + thread
  const title = packWork ? 'Pack work' : 'Watering Hole'
  const running = list.filter((g) => g.state === 'running').length
  const stopped = list.filter((g) => ['failed', 'blocked', 'interrupted'].includes(g.state)).length
  const open = view.openOperatorLanes
  const expanded = open.has(root) || list.some((g) => open.has(g.key))
  const count = list.reduce((sum, g) => sum + g.entries.filter((e) => e.index >= start).length, 0)
  function toggle(key: string) {
    view.setOpenOperatorLanes((current) => {
      const next = new Set(current)
      if (key === root && expanded) {
        next.delete(root)
        for (const group of list) next.delete(group.key)
      } else {
        next.add(root)
        if (key !== root && !next.delete(key)) next.add(key)
      }
      return next
    })
  }
  return (
    <section aria-label={title + ' assignments'}>
      <button className="wh-summary" type="button" aria-expanded={expanded} onClick={() => toggle(root)}>
        {packWork ? <Network size={16} /> : <Waves size={16} />} <b>{title}</b>
        <span>
          {list.length} {list.length === 1 ? 'assignment' : 'assignments'}
          {packWork && (running || stopped) ? (
            <>
              {running > 0 && <span className="wh-running"> · {running} running</span>}
              {stopped > 0 && <span> · {stopped} stopped</span>}
            </>
          ) : (
            <>
              {' '}
              · {count} {count === 1 ? 'update' : 'updates'}
            </>
          )}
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
                      {packWork && 'From '}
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
