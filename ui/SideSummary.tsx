import {
  Activity,
  Check,
  ChevronDown,
  Clock3,
  Layers,
  ListChecks,
  MessagesSquare,
  NotebookPen,
  Timer,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Row } from './cards'
import { Face } from './Chrome'
import { useTaskFeed } from './ConversationTask'
import { displayTime } from './display-time'
import { StateMark } from './side-reading'
import { indicatorState, shortTime, sideElapsed, sideLabel, sideWait } from './side-lines'
import { publicReplyProgress, taskFeedLabel } from './task-feed-activity'

function Objective({ goal }: { goal: string }) {
  const title = useRef<HTMLHeadingElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const node = title.current
    if (!node || expanded) return
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [goal, expanded])
  return (
    <div className="side-objective" data-expanded={expanded}>
      <h3 ref={title}>{goal}</h3>
      {(clipped || expanded) && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Show full objective'} <ChevronDown size={13} aria-hidden />
        </button>
      )}
    </div>
  )
}

// Only the public feed can describe work in flight. A tool receipt is past activity.
function CurrentStep({ pack, task }: { pack: string; task: string }) {
  const { target, items, state } = useTaskFeed(pack, task, true, 0)
  const running = items.findLast((item) => item.kind === 'tool' && item.outcome === 'running')
  const label =
    state === 'failed'
      ? 'Activity unavailable'
      : (publicReplyProgress(items).label ?? (running && taskFeedLabel(running)))
  return (
    <section ref={target} className="side-live" aria-label="Current step">
      {label && (
        <>
          <Activity size={14} aria-hidden />
          <span>{label}</span>
        </>
      )}
    </section>
  )
}

export function SideSummary({
  value,
  pack,
  agent,
  wolf,
  steps,
  messagesOnly,
  onFilter,
}: {
  value: Row
  pack: string
  agent: string
  wolf?: Row
  steps: number
  messagesOnly: boolean
  onFilter: (messagesOnly: boolean) => void
}) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!value.open) return
    const timer = window.setInterval(() => tick((n) => n + 1), 15000)
    return () => window.clearInterval(timer)
  }, [value.open])
  const elapsed = sideElapsed(value)
  const wait = value.state === 'needs you' ? '' : sideWait(value)
  return (
    <>
      <div className="side-head" data-state={indicatorState(value)} data-met={value.met}>
        <div className="side-identity">
          <Face agent={wolf} />
          <strong>{agent}</strong>
          <div className="side-now" data-state={indicatorState(value)} role="status">
            <span className="side-state" data-state={indicatorState(value)}>
              {value.met === true ? <Check size={14} aria-hidden /> : <StateMark state={indicatorState(value)} />}
              {sideLabel(value)}
            </span>
            {wait && (
              <span className="side-reason">
                <Clock3 size={13} aria-hidden />
                <span>
                  {wait}
                  {value.state === 'sleeping' && value.since && ' · since ' + shortTime(value.since)}
                </span>
              </span>
            )}
          </div>
        </div>
        <Objective goal={value.goal} />
        {value.state === 'working' && <CurrentStep key={value.task} pack={pack} task={value.task} />}
        {value.note && (
          <details className="side-own-note">
            <summary>
              <NotebookPen size={13} aria-hidden />
              {agent}’s own note <ChevronDown size={13} aria-hidden />
            </summary>
            <p>{value.note}</p>
          </details>
        )}
      </div>
      <div className="side-tools">
        <div className="side-views" role="group" aria-label="Record view">
          <button
            type="button"
            aria-pressed={!messagesOnly}
            onClick={() => onFilter(false)}
            title="Messages and work steps"
          >
            <Layers size={13} aria-hidden /> All activity
          </button>
          <button
            type="button"
            aria-pressed={messagesOnly}
            onClick={() => onFilter(true)}
            title="Hide work steps. Keep messages, questions and unresolved errors."
          >
            <MessagesSquare size={13} aria-hidden /> Messages
          </button>
        </div>
        <div className="side-metrics">
          {steps > 0 && (
            <span className="side-step-count" title={value.from ? 'Work steps in the loaded history' : 'Work steps'}>
              <ListChecks size={14} aria-hidden />
              {steps}
              {value.from ? '+' : ''} {steps === 1 && !value.from ? 'step' : 'steps'}
            </span>
          )}
          {elapsed && (
            <span
              className="side-elapsed"
              title={`Started ${displayTime(value.started)}${value.ended ? ' · Ended ' + displayTime(value.ended) : ''}`}
            >
              <Timer size={14} aria-hidden />
              <time dateTime={`PT${elapsed.minutes}M`} aria-label={`Elapsed ${elapsed.label}`}>
                {elapsed.label}
              </time>
            </span>
          )}
        </div>
      </div>
    </>
  )
}
