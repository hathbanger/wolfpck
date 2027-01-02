import { ArrowLeft, Maximize2, Minimize2, X } from 'lucide-react'
import { createContext, useContext, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from './Button'
import { displayTime } from './display-time'
import { api, type Row } from './cards'
import { RightSidebar } from './RightSidebar'
import { SideRecord } from './SideRecord'
import type { SideHost } from './app/useSideComposer'
import { StateMark, useReading, useSideLabel } from './side-reading'
import { indicatorState, needsAttention, openSides, sideElapsed, sideLabel, sideWait, stripLines } from './side-lines'
import './side-sessions.css'

type SideListing = { on: boolean; sides: Row[]; tools?: { questions: boolean; reportQuests: boolean } }
const ChatSidesContext = createContext<SideListing | undefined>(undefined)
export const useChatSides = () => useContext(ChatSidesContext)

// One scoped read serves the status strip, question buttons and inline report actions.
export function ChatSides({
  pack,
  thread,
  version,
  timeline,
  children,
}: {
  pack: string
  thread: string
  version: unknown
  timeline: Row[]
  children: ReactNode
}) {
  const refs = timeline
    .filter((e) => e.kind === 'outcome' && e.body.sideReturn)
    .map((e) => e.body.sideReturn)
    .join(',')
  const read = useCallback(async () => {
    if (!thread) return
    // Keep the entire loaded window on one permission snapshot.
    const listing: SideListing = await api.command('sideList', {
      pack,
      thread,
      chat: true,
      returnIds: refs ? refs.split(',') : [],
    })
    return { pack, thread, listing }
  }, [pack, thread, refs])
  const { value } = useReading(read, version)
  const listing = value?.pack === pack && value.thread === thread ? value.listing : undefined
  return <ChatSidesContext.Provider value={listing}>{children}</ChatSidesContext.Provider>
}

function useSides(pack: string, thread: string, version: unknown) {
  const read = useCallback(
    (): Promise<{ on: boolean; sides: Row[] }> => api.command('sideList', { pack, thread }),
    [pack, thread],
  )
  return useReading(read, version)
}

function SideLine({ side, open }: { side: Row; open: (id: string) => void }) {
  const label = useSideLabel(side)
  const wait = sideWait(side)
  return (
    <button
      type="button"
      className="side-line"
      data-state={indicatorState(side)}
      title={[side.goal, label, wait].filter(Boolean).join('\n')}
      onClick={() => open(side.id)}
    >
      <StateMark state={indicatorState(side)} />
      <span className="side-goal">{side.title || side.goal}</span>
      <span className="side-state">{label}</span>
      {wait && <span className="side-wait">{wait}</span>}
    </button>
  )
}

export function SideStrip({ typing, open }: { typing: () => boolean; open: (id?: string) => void }) {
  const value = useChatSides()
  const held = useRef<number>(undefined)
  const sides = openSides(value?.sides ?? [])
  const { lines, shown, more } = stripLines(sides, typing() ? held.current : undefined)
  if (value) held.current = lines
  const waiting = sides.filter(needsAttention).length
  return (
    <>
      <p className="sr-only" role="status">
        {waiting > 0 && `${waiting} side quest${waiting === 1 ? ' needs' : 's need'} attention`}
      </p>
      {lines > 0 && (
        <section className="side-strip" aria-label="Side quests" style={{ minHeight: lines * 28 }}>
          <ul>
            {shown.map((side, at) => (
              <li key={side.id}>
                <SideLine side={side} open={open} />
                {more > 0 && at === shown.length - 1 && (
                  <button type="button" className="side-more" onClick={() => open()}>
                    {more} more
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function SidePanelRow({ side, open, now }: { side: Row; open: (id: string) => void; now: number }) {
  const wait = sideWait(side)
  const elapsed = sideElapsed(side, now)
  return (
    <button type="button" className="side-line side-panel-row" onClick={() => open(side.id)}>
      <StateMark state={side.failed ? 'stuck' : indicatorState(side)} />
      <span className="side-row-body">
        <strong className="side-goal" title={side.goal}>
          {side.title || side.goal}
        </strong>
        <span className="side-row-state">{side.failed ? 'Failed' : sideLabel(side, now)}</span>
        {wait && <span>{wait}</span>}
        <span className="side-row-meta">
          <span>
            Last activity: <time dateTime={side.lastActivity}>{displayTime(side.lastActivity, new Date(now))}</time>
          </span>
          <span>
            Elapsed: {elapsed ? <time dateTime={`PT${elapsed.minutes}M`}>{elapsed.label}</time> : 'Unavailable'}
          </span>
        </span>
      </span>
    </button>
  )
}

function SideList({
  pack,
  thread,
  version,
  open,
}: {
  pack: string
  thread: string
  version: unknown
  open: (id: string) => void
}) {
  const { value, error } = useSides(pack, thread, version)
  const [, setTick] = useState(0)
  const now = Date.now()
  const hasOpen = value?.sides.some((side) => !side.ended)
  useEffect(() => {
    if (!hasOpen) return
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 15_000)
    return () => window.clearInterval(timer)
  }, [hasOpen])
  if (!value)
    return (
      <p className="side-empty" role="status">
        {error || 'Loading…'}
      </p>
    )
  const active = openSides(value.sides)
  const ended = value.sides.filter((side) => side.ended)
  return (
    <div className="side-list">
      {!active.length && (
        <p className="side-empty">
          {value.on
            ? 'No open side quests. Type /quest and a goal in the chat to start one.'
            : 'Side quests are off in this Pack.'}
        </p>
      )}
      <ul>
        {active.map((side) => (
          <li key={side.id}>
            <SidePanelRow side={side} open={open} now={now} />
          </li>
        ))}
      </ul>
      {!!ended.length && (
        <details>
          <summary>Ended</summary>
          <ul>
            {ended.map((side) => (
              <li key={side.id}>
                <SidePanelRow side={side} open={open} now={now} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

export function SidePanel({
  pack,
  thread,
  id,
  agent,
  version,
  host,
  editable,
  open,
  card,
  close,
}: {
  pack: string
  thread: string
  id: string
  agent: string
  version: unknown
  host: SideHost
  editable: boolean
  open: (id?: string) => void
  card: (event: Row) => ReactNode
  close: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const sizeLabel = expanded ? 'Restore panel width' : 'Expand panel'
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => closeButton.current?.focus({ preventScroll: true }), [id])
  return (
    <RightSidebar
      label={id ? 'Side quest' : 'Side quests'}
      className="side-panel"
      close={close}
      defaultWidth={408}
      expanded={expanded}
    >
      <header>
        {id ? (
          <Button
            type="button"
            variant="ghost"
            aria-label="All side quests"
            title="All side quests"
            onClick={() => open()}
          >
            <ArrowLeft size={16} aria-hidden="true" />
          </Button>
        ) : null}
        <h2>{id ? 'Side quest' : 'Side quests'}</h2>
        <Button
          type="button"
          variant="ghost"
          aria-label={sizeLabel}
          title={sizeLabel}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <Minimize2 size={15} aria-hidden /> : <Maximize2 size={15} aria-hidden />}
        </Button>
        <Button type="button" variant="ghost" ref={closeButton} aria-label="Close" onClick={close}>
          <X size={16} aria-hidden="true" />
        </Button>
      </header>
      {id ? (
        <SideRecord
          key={id}
          pack={pack}
          id={id}
          agent={agent}
          version={version}
          host={host}
          editable={editable}
          card={card}
        />
      ) : (
        <SideList pack={pack} thread={thread} version={version} open={open} />
      )}
    </RightSidebar>
  )
}
