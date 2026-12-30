import { ArrowLeft, CircleAlert, CircleHelp, Moon, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { ChatReply } from './ChatReply'
import { displayTime } from './display-time'
import { RightSidebar } from './RightSidebar'
import { needsAttention, openSides, sideLabels, sideWait, stripLines } from './side-lines'
import './side-sessions.css'

/** Reads again after the chat's data changed. A burst of changes is one read. */
function useReading<T>(read: () => Promise<T>, version: unknown) {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState('')
  const [turn, setTurn] = useState(0)
  const latest = useRef(0)
  const first = useRef(true)
  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        const id = ++latest.current
        read().then(
          (next) => {
            if (id !== latest.current) return
            setValue(next)
            setError('')
          },
          (failure) => id === latest.current && setError(String(failure.message ?? failure)),
        )
      },
      first.current ? 0 : 300,
    )
    first.current = false
    return () => window.clearTimeout(timer)
  }, [read, version, turn])
  useEffect(() => () => void latest.current++, [])
  return { value, error, again: () => setTurn((count) => count + 1) }
}

function useSides(pack: string, thread: string, version: unknown) {
  const read = useCallback(
    (): Promise<{ on: boolean; sides: Row[] }> => api.command('sideList', { pack, thread }),
    [pack, thread],
  )
  return useReading(read, version)
}

function StateMark({ state }: { state: string }) {
  if (state === 'needs you') return <CircleHelp size={14} aria-hidden="true" />
  if (state === 'stuck') return <CircleAlert size={14} aria-hidden="true" />
  if (state === 'sleeping') return <Moon size={14} aria-hidden="true" />
  return <span className="side-dot" aria-hidden="true" />
}

function SideLine({ side, open }: { side: Row; open: (id: string) => void }) {
  const wait = sideWait(side)
  return (
    <button
      type="button"
      className="side-line"
      data-state={side.state}
      title={[side.goal, sideLabels[side.state], wait].filter(Boolean).join('\n')}
      onClick={() => open(side.id)}
    >
      <StateMark state={side.state} />
      <span className="side-goal">{side.goal}</span>
      <span className="side-state">{sideLabels[side.state]}</span>
      {wait && <span className="side-wait">{wait}</span>}
    </button>
  )
}

export function SideStrip({
  pack,
  thread,
  version,
  typing,
  open,
}: {
  pack: string
  thread: string
  version: unknown
  typing: () => boolean
  open: (id?: string) => void
}) {
  const { value } = useSides(pack, thread, version)
  const held = useRef<number>(undefined)
  const sides = openSides(value?.sides ?? [])
  const { lines, shown, more } = stripLines(sides, typing() ? held.current : undefined)
  if (value) held.current = lines
  const waiting = sides.filter(needsAttention).length
  return (
    <>
      <p className="sr-only" role="status">
        {waiting > 0 && `${waiting} side session${waiting === 1 ? ' needs' : 's need'} attention`}
      </p>
      {lines > 0 && (
        <section className="side-strip" aria-label="Side sessions" style={{ minHeight: lines * 28 }}>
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

function Entry({ entry, agent, pack }: { entry: Row; agent: string; pack: string }) {
  if (entry.hidden) return <p className="side-note">{entry.hidden}</p>
  if (entry.type === 'call')
    return (
      <p className="side-note" data-failed={!['ok', 'pending'].includes(entry.outcome) || undefined}>
        {entry.summary || entry.tool}
      </p>
    )
  if (entry.type === 'wait')
    return (
      <p className="side-note">
        {entry.stuck ? 'Was stuck on' : 'Waited for'}: {entry.missing}
      </p>
    )
  const returned = entry.type === 'return'
  const text = returned ? entry.outcome : entry.text
  if (!text) return null
  if (entry.from === 'system') return <p className="side-note">{text}</p>
  const mine = entry.from === 'owner'
  return (
    <article className={mine ? 'side-said side-mine' : 'side-said'}>
      <h4>
        {mine ? 'You' : agent}
        {entry.type === 'return' && ' reported back'}
        <time>{displayTime(entry.at)}</time>
      </h4>
      <ChatReply
        text={text}
        full
        initiallyExpanded
        agentReply={!mine}
        before={null}
        pack={pack}
        sharedOnly={false}
        onError={() => {}}
      />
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

const drafts = new Map<string, string>()
// The last send nobody confirmed. The same text goes out again under its key, so it cannot arrive twice.
const attempts = new Map<string, { text: string; key: string }>()

function Record({
  pack,
  id,
  agent,
  version,
  editable,
}: {
  pack: string
  id: string
  agent: string
  version: unknown
  editable: boolean
}) {
  const [from, setFrom] = useState<number>()
  const read = useCallback((): Promise<Row> => api.command('sideRead', { pack, id, from }), [pack, id, from])
  const { value, error, again } = useReading(read, version)
  const [draft, setDraft] = useState(drafts.get(id) ?? '')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useEffect(() => {
    if (from === undefined && value) setFrom(value.from)
  }, [from, value])
  useEffect(() => {
    if (list.current && atEnd.current) list.current.scrollTop = list.current.scrollHeight
  }, [value])
  const write = (text: string) => {
    drafts.set(id, text)
    setDraft(text)
  }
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
  async function send() {
    if (!draft.trim() || busy || !value) return
    atEnd.current = true
    const text = draft
    const before = attempts.get(id)
    const attempt = before?.text === text ? before : { text, key: crypto.randomUUID() }
    attempts.set(id, attempt)
    if (!(await run(() => api.command('message', { pack, thread: value.thread, key: attempt.key, text })))) return
    attempts.delete(id)
    // Somebody may have gone on typing while it was sent.
    if (drafts.get(id) === text) drafts.delete(id)
    setDraft((now) => (now === text ? '' : now))
  }
  const end = (how: 'bring_back' | 'stop') => run(() => api.command('sideEnd', { pack, id, how }))
  if (!value)
    return (
      <p className="side-empty" role="status">
        {error || 'Loading…'}
      </p>
    )
  // The state above the record already says what it waits for now.
  const waiting =
    ['sleeping', 'stuck'].includes(value.state) &&
    value.entries.findLast((entry: Row) => entry.type === 'wait' && !entry.ended)
  const above = (entry: Row) =>
    entry === waiting || entry.type === 'stuck' || (entry.from === 'system' && entry.text === value.goal)
  const active = value.open && !['returning', 'stopping'].includes(value.state)
  return (
    <>
      <div className="side-head">
        <h3>{value.goal}</h3>
        <p className="side-now" data-state={value.state} role="status">
          <StateMark state={value.state} />
          {sideLabels[value.state]}
          {waiting && <span className="side-wait">{waiting.missing}</span>}
        </p>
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
              setFrom(Math.max(0, value.from - 60))
            }}
          >
            Show earlier
          </Button>
        )}
        {value.entries.map(
          (entry: Row, at: number) =>
            !above(entry) && <Entry key={value.from + at} entry={entry} agent={agent} pack={pack} />,
        )}
      </div>
      {(failed || error) && (
        <p className="side-failed" role="alert">
          {failed || error}
        </p>
      )}
      {editable && value.open && (
        <div className="side-actions">
          <textarea
            rows={2}
            aria-label="Message this side session"
            placeholder="Message this side session…"
            value={draft}
            onChange={(event) => write(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
              event.preventDefault()
              void send()
            }}
          />
          {asking ? (
            <div role="group" aria-label="Stop this side session?">
              <span>Stop it? What it did stays in the record.</span>
              <Button autoFocus disabled={busy} onClick={() => void end('stop').then(() => setAsking(false))}>
                Stop
              </Button>
              <Button variant="ghost" onClick={() => setAsking(false)}>
                Keep it
              </Button>
            </div>
          ) : (
            <div>
              <Button variant="default" disabled={busy || !draft.trim()} onClick={() => void send()}>
                Send
              </Button>
              <Button disabled={busy || !active} onClick={() => void end('bring_back')}>
                Bring back
              </Button>
              <Button variant="ghost" disabled={busy || !active} onClick={() => setAsking(true)}>
                Stop
              </Button>
            </div>
          )}
        </div>
      )}
    </>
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
            ? 'No open side sessions. Type /side and a goal in the chat to start one.'
            : 'Side sessions are off in this Pack.'}
        </p>
      )}
      <ul>
        {active.map((side) => (
          <li key={side.id}>
            <SideLine side={side} open={open} />
          </li>
        ))}
      </ul>
      {!!ended.length && (
        <details>
          <summary>Ended</summary>
          <ul>
            {ended.map((side) => (
              <li key={side.id}>
                <SideLine side={side} open={open} />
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
  editable,
  open,
  close,
}: {
  pack: string
  thread: string
  id: string
  agent: string
  version: unknown
  editable: boolean
  open: (id?: string) => void
  close: () => void
}) {
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => closeButton.current?.focus({ preventScroll: true }), [id])
  return (
    <RightSidebar label={id ? 'Side session' : 'Side sessions'} className="side-panel" close={close} defaultWidth={360}>
      <header>
        {id ? (
          <button type="button" aria-label="All side sessions" title="All side sessions" onClick={() => open()}>
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
        ) : null}
        <h2>{id ? 'Side session' : 'Side sessions'}</h2>
        <button type="button" ref={closeButton} aria-label="Close" onClick={close}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      {id ? (
        <Record key={id} pack={pack} id={id} agent={agent} version={version} editable={editable} />
      ) : (
        <SideList pack={pack} thread={thread} version={version} open={open} />
      )}
    </RightSidebar>
  )
}
