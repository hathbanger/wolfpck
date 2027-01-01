import { ArrowDown, ArrowUp, CornerDownLeft, MessageSquare, Search, UserRound, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { api, type Row } from '../cards'
import { Face } from '../Chrome'
import { displayTime } from '../display-time'

type Sender = 'all' | 'you' | 'wolf'
type Match = { id: string; thread: string; author: string; at: number; text: string }
type FinderProps = { pack: string; thread: string; agent: Row; jump: (event: string) => void }
const limit = 40

function Excerpt({ text, query }: { text: string; query: string }) {
  const term = query.trim().split(/\s+/)[0]
  const line = text.replace(/\*\*|__|`/g, '')
  const at = term ? line.toLowerCase().indexOf(term.toLowerCase()) : -1
  const start = Math.max(0, at - 32)
  const end = start + 140
  return (
    <span className="chat-find-snippet">
      {start > 0 && '…'}
      {at < 0 ? (
        line.slice(0, end)
      ) : (
        <>
          {line.slice(start, at)}
          <mark>{line.slice(at, at + term.length)}</mark>
          {line.slice(at + term.length, end)}
        </>
      )}
      {line.length > end && '…'}
    </span>
  )
}

function FindDialog({ pack, thread, agent, jump, close }: FinderProps & { close: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useId()
  const [query, setQuery] = useState('')
  const [sender, setSender] = useState<Sender>('all')
  const [index, setIndex] = useState(0)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{ key: string; rows: Match[]; failed?: boolean }>()
  const text = query.trim()
  const key = JSON.stringify([text, sender, retry])
  const short = text.length === 1
  useEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    input.current?.focus()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    if (short) return
    let current = true
    const load = window.setTimeout(
      () => {
        api
          .command('messageSearch', {
            pack,
            thread,
            query: text,
            limit: limit + 1,
            ...(sender !== 'all' && { sender }),
          })
          .then(
            ({ matches }: { matches: Match[] }) => {
              if (!current) return
              // Older servers only understand Pack-wide queries. Never display their other threads here.
              const rows = matches.filter(
                (m) =>
                  m.thread === thread &&
                  ((sender !== 'wolf' && m.author === 'owner') || (sender !== 'you' && m.author === agent.id)),
              )
              setResult({ key, rows })
            },
            () => current && setResult({ key, rows: [], failed: true }),
          )
      },
      text ? 160 : 0,
    )
    return () => {
      current = false
      window.clearTimeout(load)
    }
  }, [key, text, sender, short, pack, thread, agent.id])
  const ready = result?.key === key ? result : undefined
  const rows = ready?.rows.slice(0, limit) ?? []
  const pick = (hit: Match) => {
    box.current?.close()
    close()
    jump(hit.id)
  }
  useEffect(() => {
    if (ready) box.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [index, ready])
  const title = 'Find in ' + agent.name + '’s chat'
  return (
    <dialog
      ref={box}
      className="chat-find"
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === box.current) close()
      }}
    >
      <div className="chat-find-body">
        <div className="chat-find-field">
          <Search size={18} aria-hidden />
          <input
            ref={input}
            role="combobox"
            aria-label={title}
            aria-expanded={rows.length > 0}
            aria-autocomplete="list"
            aria-controls={list}
            aria-activedescendant={rows[index] ? list + '-' + index : undefined}
            placeholder={'Find in ' + agent.name + '’s chat…'}
            value={query}
            maxLength={500}
            onChange={(e) => {
              setQuery(e.currentTarget.value)
              setIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !rows.length) return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
              } else if (e.key === 'Enter' && rows[index]) {
                e.preventDefault()
                pick(rows[index])
              }
            }}
          />
          <button type="button" aria-label="Close search" onClick={close}>
            <X size={17} aria-hidden />
          </button>
        </div>
        <div className="chat-find-filters" role="group" aria-label="Filter by sender">
          {(['all', 'you', 'wolf'] as const).map((s) => (
            <button
              type="button"
              key={s}
              aria-pressed={sender === s}
              onClick={() => {
                setSender(s)
                setIndex(0)
                input.current?.focus()
              }}
            >
              {s === 'all' ? (
                <>
                  <MessageSquare size={13} aria-hidden />
                  All
                </>
              ) : s === 'you' ? (
                <>
                  <UserRound size={13} aria-hidden />
                  You
                </>
              ) : (
                <>
                  <Face agent={agent} />
                  <span>{agent.name}</span>
                </>
              )}
            </button>
          ))}
          <small role="status">
            {short
              ? 'Type 2+ characters'
              : !ready
                ? 'Searching…'
                : ready.failed
                  ? 'Search unavailable'
                  : !text
                    ? 'Recent messages'
                    : `${rows.length}${ready.rows.length > limit ? '+' : ''} ${rows.length === 1 ? 'match' : 'matches'}`}
          </small>
        </div>
        {ready && !rows.length && (
          <div className="chat-find-empty">
            {ready.failed ? (
              <button
                type="button"
                onClick={() => {
                  setRetry((n) => n + 1)
                  input.current?.focus()
                }}
              >
                Try again
              </button>
            ) : text ? (
              'No matching messages. Try fewer words.'
            ) : (
              'No recent messages.'
            )}
          </div>
        )}
        <div id={list} className="chat-find-results" role="listbox" aria-label="Chat messages">
          {rows.map((m, i) => (
            <div id={list + '-' + i} key={m.id} role="option" aria-selected={i === index} onClick={() => pick(m)}>
              {m.author === 'owner' ? (
                <UserRound className="chat-find-user" size={18} aria-hidden />
              ) : (
                <Face agent={agent} />
              )}
              <span>
                <strong>{m.author === 'owner' ? 'You' : agent.name}</strong> <time>{displayTime(m.at)}</time>
                <Excerpt text={m.text} query={text} />
              </span>
              <CornerDownLeft size={15} aria-hidden />
            </div>
          ))}
        </div>
        <div className="chat-find-help">
          <ArrowUp size={13} aria-hidden />
          <ArrowDown size={13} aria-hidden /> Navigate <CornerDownLeft size={13} aria-hidden /> Jump to message{' '}
          <span>Esc to close</span>
        </div>
      </div>
    </dialog>
  )
}

export function ChatFinder(props: FinderProps) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.altKey ||
        e.shiftKey ||
        e.isComposing ||
        !(e.metaKey || e.ctrlKey) ||
        e.key.toLowerCase() !== 'f'
      )
        return
      if (
        document.querySelector('dialog[open], [role="menu"], .popover[open]') ||
        (e.target instanceof Element && e.target.closest('.right-sidebar'))
      )
        return
      e.preventDefault()
      setOpen(true)
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [])
  return (
    <>
      <button
        className="chat-find-open"
        type="button"
        aria-label="Find in chat"
        title="Find in chat (⌘F)"
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+F Control+F"
        onClick={() => setOpen(true)}
      >
        <Search size={15} aria-hidden />
        <span>Find</span>
      </button>
      {open && <FindDialog {...props} close={() => setOpen(false)} />}
    </>
  )
}
