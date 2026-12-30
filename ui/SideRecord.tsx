import { Clock3, Moon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { SideComposer } from './app/SideComposer'
import { useSideComposer, type SideHost } from './app/useSideComposer'
import { ChatReply } from './ChatReply'
import { ChatAttachments } from './FileUploads'
import { SentQuote } from './SentQuote'
import { HistoryRow, useTaskFeed } from './ConversationTask'
import { displayTime } from './display-time'
import { StateMark, useReading, useSideLabel } from './side-reading'
import { shortTime, sideWait } from './side-lines'
import { sideBlocks, type SideStep } from './side-record'
import { publicReplyProgress, taskFeedLabel } from './task-feed-activity'

const stepIcons = { asleep: Moon, awake: Clock3 }

export function SideSteps({ steps }: { steps: SideStep[] }) {
  return (
    <details className="side-steps">
      <summary>
        Worked · {steps.length} step{steps.length === 1 ? '' : 's'}
      </summary>
      <ol className="task-history-rows" aria-label="Steps">
        {steps.map(({ item, icon, note }) => (
          <HistoryRow key={item.id} item={item} icon={icon && stepIcons[icon]} note={note} />
        ))}
      </ol>
    </details>
  )
}

function LiveStep({ pack, task }: { pack: string; task: string }) {
  const { target, items } = useTaskFeed(pack, task, true, 0)
  const running = items.findLast((item) => item.kind === 'tool' && item.outcome === 'running')
  return (
    <section ref={target} className="side-live" data-state="working" aria-label="Current step">
      <StateMark state="working" />
      <span className="side-state">
        {publicReplyProgress(items).label ?? (running ? taskFeedLabel(running) : 'Working…')}
      </span>
    </section>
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
        {!continues && (mine ? 'You' : agent)}
        {returned && (entry.type === 'return' ? ' reported back' : ' reported, not done yet')}
        {entry.steered && ' · from the main chat'} <time>{displayTime(entry.at)}</time>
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
  useEffect(() => {
    if (list.current && atEnd.current) list.current.scrollTop = list.current.scrollHeight
  }, [value])
  useEffect(() => {
    const el = list.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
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
  // Your next message in a row needs no name, as in the chat.
  const mine = (at: number) => {
    const block = blocks[at]
    return !!block && 'entry' in block && block.entry.from === 'owner' && !block.entry.event
  }
  // The card below asks it in full.
  const label = useSideLabel(value)
  const now = value.state === 'needs you' ? '' : sideWait(value)
  const active = value.open && !['returning', 'stopping'].includes(value.state)
  return (
    <div className="side-chat" data-side-drop={writable || undefined}>
      <div className="side-head">
        <h3>{value.goal}</h3>
        <p className="side-now" data-state={value.state} role="status">
          <StateMark state={value.state} />
          <span className="side-state">{label}</span>
          {now && (
            <span className="side-wait">
              {now}
              {value.state === 'sleeping' && value.since && ' · since ' + shortTime(value.since)}
            </span>
          )}
        </p>
        {value.note && (
          <details className="side-own-note">
            <summary>{agent}’s own note</summary>
            <p>{value.note}</p>
          </details>
        )}
      </div>
      <div
        className="side-record"
        ref={list}
        role="log"
        aria-label="Record"
        tabIndex={0}
        onScroll={({ currentTarget: el }) => {
          atEnd.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24
        }}
      >
        {value.from > 0 && (
          <Button
            onClick={() => {
              atEnd.current = false
              earlier()
            }}
          >
            Show earlier
          </Button>
        )}
        {blocks.map((block, index) =>
          'steps' in block ? (
            <SideSteps key={block.at} steps={block.steps} />
          ) : 'failure' in block ? (
            <div key={block.at} className="side-failure">
              <strong>{block.failure}</strong>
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
        {value.state === 'working' && <LiveStep key={value.task} pack={pack} task={value.task} />}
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
                  Retry
                </button>
              )}
            </p>
          ) : asking ? (
            <div className="side-ends" role="group" aria-label="Stop this side quest?">
              <span>Stop it? What it did stays in the record.</span>
              <button
                type="button"
                autoFocus
                disabled={busy}
                onClick={() => void end('stop').then(() => setAsking(false))}
              >
                Stop
              </button>
              <button type="button" onClick={() => setAsking(false)}>
                Keep it
              </button>
            </div>
          ) : (
            <p className="side-ends">
              <button type="button" disabled={busy || !active} onClick={() => void end('bring_back')}>
                Bring back
              </button>
              <span>with a report ·</span>
              <button type="button" disabled={busy || !active} onClick={() => setAsking(true)}>
                Stop
              </button>
              <span>without one</span>
            </p>
          )}
        </div>
      )}
      {messageActions.actions}
    </div>
  )
}
