import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Clock3,
  CornerUpLeft,
  ListChecks,
  Moon,
  RotateCcw,
  Square,
  TriangleAlert,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { SideComposer } from './app/SideComposer'
import { useSideComposer, type SideHost } from './app/useSideComposer'
import { ChatReply } from './ChatReply'
import { ChatAttachments } from './FileUploads'
import { SentQuote } from './SentQuote'
import { HistoryRow } from './ConversationTask'
import { displayTime } from './display-time'
import { useReading } from './side-reading'
import { shortTime } from './side-lines'
import { sideBlocks, type SideStep } from './side-record'
import { Face } from './Chrome'
import { SideSummary } from './SideSummary'
import { taskFeedLabel } from './task-feed-activity'

const stepIcons = { asleep: Moon, awake: Clock3 }

export function SideSteps({ steps, timeline = false }: { steps: SideStep[]; timeline?: boolean }) {
  const count = (outcome: string) => steps.filter(({ item }) => item.kind === 'tool' && item.outcome === outcome).length
  const failures = timeline ? count('failed') : 0
  const denied = timeline ? count('denied') : 0
  const last = steps.at(-1)?.item
  const preview = timeline && !failures && !denied && last?.kind === 'tool' ? taskFeedLabel(last) : ''
  return (
    <details className="side-steps">
      <summary>
        {timeline && <ListChecks size={15} aria-hidden />}
        {timeline ? '' : 'Worked · '}
        {steps.length} step{steps.length === 1 ? '' : 's'}
        {preview && (
          <span className="side-step-preview" title={preview}>
            {preview}
          </span>
        )}
        {failures > 0 && <span className="side-step-errors">{failures} failed</span>}
        {denied > 0 && <span className="side-step-errors">{denied} denied</span>}
        {timeline && <ChevronDown size={14} aria-hidden />}
      </summary>
      <ol className="task-history-rows" aria-label="Steps">
        {steps.map(({ item, icon, note }) => (
          <HistoryRow key={item.id} item={item} icon={icon && stepIcons[icon]} note={note} />
        ))}
      </ol>
    </details>
  )
}

export function SideEntry({
  entry,
  agent,
  pack,
  thread,
  card,
  member = () => undefined,
  source,
  open = () => {},
  addText,
  frame,
  continues = false,
  wolf,
}: {
  entry: Row
  agent: string
  pack: string
  thread: string
  card: (event: Row) => ReactNode
  member?: (id: string) => Row | undefined
  source?: Row
  open?: (id: string) => void
  addText?: (text: string) => void
  frame?: HTMLAttributes<HTMLElement>
  continues?: boolean
  wolf?: Row
}) {
  const upload = entry.type === 'upload' ? entry.event : entry.files
  const files = upload && <ChatAttachments event={{ ...upload, thread }} pack={pack} addText={addText} />
  const drawn = entry.type === 'upload' ? files : entry.event && card(entry.event)
  const returned = entry.type === 'return' || entry.type === 'progress'
  const text = returned ? entry.outcome : entry.text
  if (!drawn && !text) return null
  if (!drawn && entry.from === 'system') return <p className="side-note">{text}</p>
  const mine = entry.from === 'owner'
  return (
    <article id={entry.id} className={'entry entry-text' + (mine ? ' mine' : '')} {...frame}>
      <div className="by">
        {wolf && !mine && <Face agent={wolf} />}
        {!continues && (mine ? 'You' : agent)}
        {returned &&
          (wolf ? (
            <span className="side-report-tag">{entry.type === 'return' ? 'Report' : 'Progress'}</span>
          ) : entry.type === 'return' ? (
            ' reported back'
          ) : (
            ' reported, not done yet'
          ))}
        {entry.steered && ' · from the main chat'}{' '}
        <time dateTime={entry.at} title={displayTime(entry.at)}>
          {wolf ? shortTime(entry.at) : displayTime(entry.at)}
        </time>
      </div>
      {drawn || (
        <ChatReply
          text={text}
          initiallyExpanded={!!entry.full}
          agentReply={!mine}
          mentions={mine ? entry.mentions : undefined}
          linkPreviews={!entry.suppressLinkPreview}
          before={entry.quote && <SentQuote quote={entry.quote} member={member} source={source} open={open} />}
          pack={pack}
          sharedOnly={false}
          onError={() => {}}
        >
          {files}
        </ChatReply>
      )}
      {returned && !!entry.open?.length && (
        <ul>
          {entry.open.map((item: Row) => (
            <li key={item.what}>Still open: {item.what}</li>
          ))}
        </ul>
      )}
    </article>
  )
}

export function SideRecord({
  pack,
  id,
  agent,
  version,
  host,
  editable,
  card,
}: {
  pack: string
  id: string
  agent: string
  version: unknown
  host: SideHost
  editable: boolean
  card: (event: Row) => ReactNode
}) {
  const [from, setFrom] = useState<number>()
  const read = useCallback((): Promise<Row> => api.command('sideRead', { pack, id, from }), [pack, id, from])
  const { value, error, again } = useReading(read, version)
  useEffect(() => {
    if (from === undefined && value) setFrom(value.from)
  }, [from, value])
  if (!value)
    return (
      <p className="side-empty" role="status">
        {error || 'Loading…'}
      </p>
    )
  return (
    <SideChat
      value={value}
      error={error}
      again={again}
      earlier={() => setFrom(Math.max(0, value.from - 60))}
      {...{ pack, id, agent, host, editable, card }}
    />
  )
}

function SideChat({
  value,
  error,
  again,
  earlier,
  pack,
  id,
  agent,
  host,
  editable,
  card,
}: {
  value: Row
  error: string
  again: () => void
  earlier: () => void
  pack: string
  id: string
  agent: string
  host: SideHost
  editable: boolean
  card: (event: Row) => ReactNode
}) {
  const [messagesOnly, setMessagesOnly] = useState(false)
  const [scrolledUp, setScrolledUp] = useState(false)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const side = useSideComposer({
    host,
    thread: value.thread,
    entries: value.entries,
    scroll: list,
    follow: atEnd,
    fail: setFailed,
    again,
  })
  const { messageActions, events, view, compose } = side
  // A message to one that ended starts it again.
  const writable = editable
  // The shorter view may scroll to the end as soon as the groups are hidden.
  // Remember each view before the DOM changes. Null means follow new entries.
  const positions = useRef<Record<'activity' | 'messages', number | null>>({ activity: null, messages: null })
  const viewKey = messagesOnly ? 'messages' : 'activity'
  function changeView(next: boolean) {
    if (messagesOnly === next || !list.current) return
    positions.current[viewKey] = atEnd.current ? null : list.current.scrollTop
    setMessagesOnly(next)
  }
  useLayoutEffect(() => {
    const saved = positions.current[viewKey]
    if (!list.current) return
    atEnd.current = saved === null
    if (saved !== null) list.current.scrollTop = saved
  }, [viewKey])
  const viewport = useRef({ width: 0, height: 0 })
  const followLatest = useCallback(() => {
    const el = list.current
    if (!el) return
    viewport.current = { width: el.clientWidth, height: el.clientHeight }
    if (atEnd.current) el.scrollTop = el.scrollHeight
    setScrolledUp(el.scrollHeight - el.clientHeight - el.scrollTop >= 24)
  }, [])
  useLayoutEffect(followLatest, [value, messagesOnly, followLatest])
  useEffect(() => {
    const el = list.current
    if (!el) return
    const observer = new ResizeObserver(followLatest)
    observer.observe(el)
    return () => observer.disconnect()
  }, [followLatest])
  async function run(work: () => Promise<unknown>) {
    setBusy(true)
    setFailed('')
    try {
      await work()
      again()
      return true
    } catch (failure) {
      setFailed((failure as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }
  const end = (how: 'bring_back' | 'stop') => run(() => api.command('sideEnd', { pack, id, how }))
  // The state above the record already says what it waits for now.
  const waiting =
    ['sleeping', 'stuck'].includes(value.state) &&
    value.entries.findLast((entry: Row) => entry.type === 'wait' && !entry.ended)
  const above = (entry: Row) => entry === waiting || entry.type === 'stuck' || entry.goal
  const blocks = sideBlocks(
    value.entries.map((entry: Row) => (above(entry) ? { type: 'live_message' } : entry)),
    value.from,
  )
  const steps = blocks.reduce((count, block) => count + ('steps' in block ? block.steps.length : 0), 0)
  const hasContent = blocks.some((block) => !messagesOnly || !('steps' in block))
  // Your next message in a row needs no name, as in the chat.
  const mine = (at: number) => {
    const block = blocks[at]
    return !!block && 'entry' in block && block.entry.from === 'owner' && !block.entry.event
  }
  const active = value.open && !['returning', 'stopping'].includes(value.state)
  return (
    <div className="side-chat" data-side-drop={writable || undefined}>
      <SideSummary
        value={value}
        pack={pack}
        agent={agent}
        wolf={host.shell.agent}
        steps={steps}
        messagesOnly={messagesOnly}
        onFilter={changeView}
      />
      <div className="side-history">
        <div
          className="side-record"
          data-view={viewKey}
          ref={list}
          role="log"
          aria-label="Record"
          tabIndex={0}
          onScroll={({ currentTarget: el }) => {
            // Reflow can scroll the log before ResizeObserver fires. Keep following if the reader was at the end.
            if (
              atEnd.current &&
              (el.clientWidth !== viewport.current.width || el.clientHeight !== viewport.current.height)
            )
              return
            atEnd.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24
            setScrolledUp(!atEnd.current)
          }}
        >
          {value.from > 0 && (
            <Button
              variant="ghost"
              className="side-earlier"
              onClick={() => {
                atEnd.current = false
                earlier()
              }}
            >
              <ArrowUp size={13} aria-hidden /> Show earlier
            </Button>
          )}
          {!hasContent && (
            <p className="side-no-messages">
              {value.from ? 'No messages in this part of the record.' : 'No messages yet.'}
            </p>
          )}
          {blocks.map((block, index) =>
            'steps' in block ? (
              <SideSteps key={block.at} steps={block.steps} timeline />
            ) : 'failure' in block ? (
              <div key={block.at} className="side-failure">
                <strong>
                  <TriangleAlert size={14} aria-hidden />
                  {block.failure}
                </strong>
                {block.note && <p>{block.note}</p>}
                {block.details && (
                  <details>
                    <summary>Details</summary>
                    <p>{block.details}</p>
                  </details>
                )}
              </div>
            ) : (
              <SideEntry
                key={block.at}
                entry={block.entry}
                agent={agent}
                wolf={host.shell.agent}
                pack={pack}
                thread={value.thread}
                continues={mine(index) && mine(index - 1) && !block.entry.steered}
                card={card}
                member={host.shell.member}
                source={events.find((event) => event.id === block.entry.quote?.id)}
                open={view.jumpToChatMessage}
                addText={writable ? compose.addPreviewToDraft : undefined}
                frame={
                  writable && block.entry.id
                    ? messageActions.props({
                        ...block.entry,
                        kind: 'text',
                        author: block.entry.from,
                        body: { text: block.entry.text },
                      })
                    : undefined
                }
              />
            ),
          )}
        </div>
        {scrolledUp && (
          <button
            type="button"
            className="side-latest"
            onClick={() => {
              const el = list.current
              if (!el) return
              atEnd.current = true
              el.scrollTop = el.scrollHeight
              el.focus({ preventScroll: true })
              setScrolledUp(false)
            }}
          >
            <ArrowDown size={14} aria-hidden /> Latest
          </button>
        )}
      </div>
      {(failed || error) && (
        <p className="side-failed" role="alert">
          {failed || error}
        </p>
      )}
      {writable && (
        <div className="side-actions">
          <SideComposer side={side} agent={agent} />
          {!value.open ? (
            <p className="side-ends">
              <span>A message starts it again.</span>
              {value.retry !== undefined && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      api.command('retry', { pack, id: value.task, thread: value.thread, attempt: value.retry }),
                    )
                  }
                >
                  <RotateCcw size={14} aria-hidden /> Retry
                </button>
              )}
            </p>
          ) : asking ? (
            <div className="side-ends" role="group" aria-label="Stop this side quest?">
              <span>Stop without a report? The history stays here.</span>
              <button
                type="button"
                className="side-stop"
                disabled={busy}
                onClick={() => void end('stop').then(() => setAsking(false))}
              >
                <Square size={12} aria-hidden /> Stop
              </button>
              <button type="button" autoFocus disabled={busy} onClick={() => setAsking(false)}>
                <Check size={14} aria-hidden /> Keep it
              </button>
            </div>
          ) : (
            <p className="side-ends">
              <button
                type="button"
                className="side-return"
                title="End the quest and request a report in the main chat"
                disabled={busy || !active}
                onClick={() => void end('bring_back')}
              >
                <CornerUpLeft size={15} aria-hidden /> Bring back with report
              </button>
              <button
                type="button"
                className="side-stop"
                title="Stop without a report"
                disabled={busy || !active}
                onClick={() => setAsking(true)}
              >
                <Square size={12} aria-hidden /> Stop
              </button>
            </p>
          )}
        </div>
      )}
      {messageActions.actions}
    </div>
  )
}
